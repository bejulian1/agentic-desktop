import type { DriverAvailability, DriverListing, DriverSetupStatus, Settings } from "../../../shared/protocol.ts";
import type { AgentDriver } from "./types.ts";

const DEFAULT_TTL_MS = 30_000;
const DISCOVERY_CONCURRENCY = 4;
const PROBE_TIMEOUT_MS = 10_000;

export type { DriverListing } from "../../../shared/protocol.ts";

interface RuntimeDriver extends AgentDriver {
  configureRuntimeSettings?(settings: () => Settings): void;
  closeIdleProcesses?(): Promise<number>;
}

interface Entry {
  driver: RuntimeDriver;
  lifetime: AbortController;
  active: Set<string>;
  availability?: DriverAvailability;
}

export class DriverRegistry {
  private entries = new Map<string, Entry>();
  private discovery?: Promise<DriverAvailability[]>;
  private lifetime = new AbortController();
  private closing?: Promise<void>;
  private runtimeSettings?: () => Settings;
  /** Adds each driver's setup steps (drivers/setup.ts) to what the registry reports. */
  setupStatus?: (driver: AgentDriver, availability: DriverAvailability | undefined) => DriverSetupStatus | undefined;

  configureRuntimeSettings(settings: () => Settings): void {
    this.runtimeSettings = settings;
    for (const { driver } of this.entries.values()) driver.configureRuntimeSettings?.(settings);
  }

  /** Each driver checks individual processes, including idle workspaces beside active runs. */
  async closeIdleProcesses(): Promise<number> {
    const counts = await Promise.all([...this.entries.values()].filter(({ driver }) => driver.kind !== "direct")
      .map(({ driver }) => driver.closeIdleProcesses?.() ?? Promise.resolve(0)));
    return counts.reduce((sum, count) => sum + count, 0);
  }

  register(driver: RuntimeDriver): void {
    this.lifetime.signal.throwIfAborted();
    if (this.entries.has(driver.id)) throw new Error(`Driver already registered: ${driver.id}`);
    if (this.runtimeSettings) driver.configureRuntimeSettings?.(this.runtimeSettings);
    this.entries.set(driver.id, { driver, lifetime: new AbortController(), active: new Set() });
  }

  async unregister(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.active.size) throw new Error(`Driver has active runs: ${id}`);
    this.entries.delete(id);
    entry.lifetime.abort(new Error("Driver unregistered"));
    await entry.driver.close();
    return true;
  }

  defaultExternalDriverId(settings: Settings): string | undefined {
    const enabled = settings.enabledExternalDrivers ?? [];
    const ready = [...this.entries.values()].filter(({ driver, availability }) =>
      driver.kind !== "direct" && enabled.includes(driver.id) && availability?.installed && availability.authState === "ready" &&
      (!this.setupStatus || this.setupStatus(driver, availability)?.nextStep === null));
    return ready.find(({ driver }) => driver.id === settings.acpDefaultDriverId)?.driver.id ?? ready[0]?.driver.id;
  }

  get(id: string): AgentDriver | undefined { return this.entries.get(id)?.driver; }

  list(): AgentDriver[] { return [...this.entries.values()].map(({ driver }) => driver); }

  listings(): DriverListing[] {
    return [...this.entries.values()].map(({ driver, availability }) => {
      const { id, kind, name, description, capabilities } = driver;
      const setup = this.setupStatus?.(driver, availability);
      return {
        id, kind, name, description, capabilities: availability?.capabilities ?? capabilities,
        availability: availability ? this.withSetup(availability, setup) : null, ...(setup && { setup }),
      };
    });
  }

  /** The last discovery of each driver, with its setup steps. */
  available(): DriverAvailability[] {
    return [...this.entries.values()].flatMap(({ driver, availability }) =>
      availability ? [this.withSetup(availability, this.setupStatus?.(driver, availability))] : []);
  }

  availability(id: string): DriverAvailability | undefined { return this.entries.get(id)?.availability; }

  private withSetup(availability: DriverAvailability, setup: DriverSetupStatus | undefined): DriverAvailability {
    return setup ? { ...availability, setup } : availability;
  }

  /** Probes one driver again now, e.g. after a login or an install. */
  async refresh(id: string): Promise<DriverAvailability | undefined> {
    this.lifetime.signal.throwIfAborted();
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    // A discovery in progress may already be probing this entry with older state.
    await this.discovery?.catch(() => undefined);
    const found = await this.probe(entry);
    if (this.entries.get(id) === entry) entry.availability = found;
    return found;
  }

  /** After a harness update: stop the driver's idle processes, so the next turn runs the new files. */
  async closeIdleSessions(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry?.driver.closeIdleSessions || entry.active.size) return false;
    await entry.driver.closeIdleSessions();
    return true;
  }

  discoverAll({ force = false }: { force?: boolean } = {}): Promise<DriverAvailability[]> {
    this.lifetime.signal.throwIfAborted();
    if (this.discovery) return this.discovery;
    const seen = new Set<Entry>();
    const collect = () => [...this.entries.values()].filter((entry) => !seen.has(entry) &&
      (force || !entry.availability || Date.now() - entry.availability.checkedAt >= DEFAULT_TTL_MS));
    const pending = collect();
    const cached = () => this.available();
    if (!pending.length) return Promise.resolve(cached());
    const discover = async () => {
      const worker = async (batch: Entry[]) => {
        for (let entry = batch.shift(); entry && !this.lifetime.signal.aborted; entry = batch.shift()) {
          seen.add(entry);
          if (entry.lifetime.signal.aborted) continue;
          const found = await this.probe(entry);
          if (this.entries.get(entry.driver.id) === entry) entry.availability = found;
        }
      };
      for (let batch = pending; batch.length && !this.lifetime.signal.aborted; batch = collect()) {
        await Promise.allSettled(Array.from({ length: Math.min(DISCOVERY_CONCURRENCY, batch.length) }, () => worker(batch)));
      }
      return cached();
    };
    this.discovery = discover().finally(() => { this.discovery = undefined; });
    return this.discovery;
  }

  activeRunsForDriver(id: string): number { return this.entries.get(id)?.active.size ?? 0; }

  markRunActive(driverId: string, threadId: string): void {
    this.lifetime.signal.throwIfAborted();
    const entry = this.entries.get(driverId);
    if (!entry) throw new Error(`Unknown driver: ${driverId}`);
    entry.active.add(threadId);
  }

  markRunInactive(driverId: string, threadId: string): void {
    this.entries.get(driverId)?.active.delete(threadId);
  }

  closeAll(): Promise<void> {
    this.closing ??= (async () => {
      this.lifetime.abort(new Error("Driver registry closed"));
      const results = await Promise.allSettled(this.list().map(async (driver) => driver.close()));
      await this.discovery;
      const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "Could not close all agent drivers");
    })();
    return this.closing;
  }

  private async probe({ driver, lifetime }: Entry): Promise<DriverAvailability> {
    const { id, kind, name, description, capabilities } = driver;
    const signal = AbortSignal.any([this.lifetime.signal, lifetime.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
    let abort: (() => void) | undefined;
    try {
      const interrupted = new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      });
      const result = await Promise.race([interrupted, driver.discover(signal)]);
      return { ...result, id, kind, name, description, checkedAt: Date.now() };
    } catch {
      return { id, kind, name, description, capabilities, checkedAt: Date.now(), installed: false,
        authState: "error", models: [], error: "Driver discovery failed" };
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  }
}
