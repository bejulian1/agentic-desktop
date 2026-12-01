import type { DriverAvailability } from "../../../shared/protocol.ts";
import type { AgentDriver } from "./types.ts";

const DEFAULT_TTL_MS = 30_000;
const DISCOVERY_CONCURRENCY = 4;
const PROBE_TIMEOUT_MS = 10_000;

export type DriverListing = Pick<AgentDriver, "id" | "kind" | "name" | "description" | "capabilities"> & {
  availability: DriverAvailability | null;
};

interface Entry {
  driver: AgentDriver;
  lifetime: AbortController;
  active: Set<string>;
  availability?: DriverAvailability;
}

export class DriverRegistry {
  private entries = new Map<string, Entry>();
  private discovery?: Promise<DriverAvailability[]>;
  private lifetime = new AbortController();
  private closing?: Promise<void>;

  register(driver: AgentDriver): void {
    this.lifetime.signal.throwIfAborted();
    if (this.entries.has(driver.id)) throw new Error(`Driver already registered: ${driver.id}`);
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

  get(id: string): AgentDriver | undefined { return this.entries.get(id)?.driver; }

  list(): AgentDriver[] { return [...this.entries.values()].map(({ driver }) => driver); }

  listings(): DriverListing[] {
    return [...this.entries.values()].map(({ driver, availability }) => {
      const { id, kind, name, description, capabilities } = driver;
      return { id, kind, name, description, capabilities: availability?.capabilities ?? capabilities, availability: availability ?? null };
    });
  }

  discoverAll({ force = false }: { force?: boolean } = {}): Promise<DriverAvailability[]> {
    this.lifetime.signal.throwIfAborted();
    if (this.discovery) return this.discovery;
    const seen = new Set<Entry>();
    const collect = () => [...this.entries.values()].filter((entry) => !seen.has(entry) &&
      (force || !entry.availability || Date.now() - entry.availability.checkedAt >= DEFAULT_TTL_MS));
    const pending = collect();
    const cached = () => [...this.entries.values()].flatMap(({ availability }) => availability ? [availability] : []);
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
