import { sourceText } from "../../../shared/i18n.ts";
import { UPDATE_LOG_LIMIT, type UpdateItemStatus, type UpdateTargetKind } from "../../../shared/protocol.ts";
import type { DriverRegistry } from "../drivers/registry.ts";
import { HttpError } from "../errors.ts";

export type InstalledHarness = Pick<UpdateItemStatus, "installedVersion" | "canAutoUpdate">;
type CheckResult = Pick<UpdateItemStatus, "installedVersion" | "latestVersion" | "updateAvailable" | "releaseUrl" | "releaseNotes" | "assets" | "error">
  & Partial<Pick<UpdateItemStatus, "canAutoUpdate">>;

export interface UpdateProvider {
  id: string;
  kind: UpdateTargetKind;
  name: string;
  driverId?: string;
  installedVersion?: string | null;
  canAutoUpdate?: boolean;
  detectInstalled?(signal: AbortSignal): Promise<InstalledHarness>;
  check(signal: AbortSignal): Promise<CheckResult>;
  update?(onLog: (line: string) => void, signal: AbortSignal): Promise<void | string>;
  isRunning?(): boolean;
}

interface Entry {
  provider: UpdateProvider;
  item: UpdateItemStatus;
  check?: Promise<void>;
  updating?: true;
}

const CACHE_TTL = 15 * 60_000;
const CHECK_TIMEOUT = 20_000;
const MAX_CHECKS = 3;
const MAX_UPDATES = 3;
const UPDATE_TIMEOUT = 10 * 60_000;
const CLOSE_TIMEOUT = 5000;

export const updateError = (error: unknown) => (error as Error | undefined)?.name === "TimeoutError"
  ? sourceText("Tidsavbrudd")
  : (error instanceof Error ? error.message : String(error)).slice(0, 500);

export class UpdateRegistry {
  private entries = new Map<string, Entry>();
  private shutdown = new AbortController();
  private checkQueue: Array<() => void> = [];
  private checking = 0;
  private updateQueue: Array<() => void> = [];
  private applying = 0;
  private discovery?: Promise<void>;
  private pending = new Set<Promise<void>>();

  private publish: (items: UpdateItemStatus[]) => void;
  private onLog?: (id: string, line: string, sequence: number) => void;
  private drivers?: Pick<DriverRegistry, "activeRunsForDriver"> & Partial<Pick<DriverRegistry, "closeIdleSessions">>;

  constructor(
    publish: (items: UpdateItemStatus[]) => void,
    onLog?: (id: string, line: string, sequence: number) => void,
    drivers?: Pick<DriverRegistry, "activeRunsForDriver"> & Partial<Pick<DriverRegistry, "closeIdleSessions">>,
  ) {
    this.publish = publish;
    this.onLog = onLog;
    this.drivers = drivers;
  }

  register(provider: UpdateProvider): void {
    if (this.entries.has(provider.id)) throw new Error(`Duplicate update provider: ${provider.id}`);
    this.entries.set(provider.id, { provider, item: this.idle(provider) });
    this.publish(this.list());
  }

  private idle(provider: UpdateProvider, installedVersion = provider.installedVersion ?? null): UpdateItemStatus {
    return {
      id: provider.id, kind: provider.kind, name: provider.name, installedVersion, latestVersion: null,
      updateAvailable: false, status: "idle", canAutoUpdate: !!provider.update && (provider.canAutoUpdate ?? true),
    };
  }

  list(): UpdateItemStatus[] {
    return Array.from(this.entries.values(), ({ item }) => item);
  }

  private select(ids?: string[]): Entry[] {
    if (!ids) return [...this.entries.values()];
    return [...new Set(ids)].map((id) => {
      const entry = this.entries.get(id);
      if (!entry) throw new HttpError(404, "Fant ikke oppdateringskilden");
      return entry;
    });
  }

  private set(entry: Entry, item: UpdateItemStatus): void {
    entry.item = item;
    this.publish(this.list());
  }

  async listDiscovered(): Promise<UpdateItemStatus[]> {
    await (this.discovery ??= this.track(this.discoverInstalled()));
    return this.list();
  }

  private async discoverInstalled(): Promise<void> {
    await Promise.allSettled([...this.entries.values()].map(async (entry) => {
      if (!entry.provider.detectInstalled || entry.check || entry.updating || entry.item.checkedAt) return;
      const initial = entry.item;
      const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(CHECK_TIMEOUT)]);
      const installed = await entry.provider.detectInstalled(signal);
      // Local discovery must not replace a newer check or update snapshot.
      if (entry.item === initial && !entry.check && !entry.updating && !signal.aborted && installed.installedVersion) {
        this.set(entry, { ...initial, ...installed });
      }
    }));
  }

  async checkAll({ ids, force }: { ids?: string[]; force?: boolean } = {}): Promise<UpdateItemStatus[]> {
    const entries = this.select(ids);
    await Promise.allSettled(entries.map((entry) => this.check(entry, force)));
    return this.list();
  }

  private check(entry: Entry, force = false): Promise<void> | undefined {
    if (this.shutdown.signal.aborted || entry.updating) return;
    if (entry.check) return entry.check;
    if (!force && entry.item.checkedAt && Date.now() - entry.item.checkedAt < CACHE_TTL) return;
    entry.check = this.track(new Promise<void>((resolve) => {
      this.checkQueue.push(() => {
        this.checking++;
        void this.performCheck(entry).finally(() => {
          entry.check = undefined;
          this.checking--;
          resolve();
          this.drainChecks();
        }).catch(() => undefined);
      });
    }));
    this.drainChecks();
    return entry.check;
  }

  private drainChecks(): void {
    while (this.checking < MAX_CHECKS && this.checkQueue.length) this.checkQueue.shift()!();
  }

  private async performCheck(entry: Entry): Promise<void> {
    const { provider } = entry;
    if (this.shutdown.signal.aborted) return;
    this.set(entry, { ...entry.item, status: "checking", error: undefined, reason: undefined });
    try {
      const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(CHECK_TIMEOUT)]);
      const result = await provider.check(signal);
      signal.throwIfAborted();
      this.set(entry, {
        ...this.idle(provider), ...result, checkedAt: Date.now(),
        logs: entry.item.logs, logSequence: entry.item.logSequence,
        status: result.error ? "error" : result.updateAvailable ? "available" : result.installedVersion ? "up-to-date" : "idle",
      });
    } catch (error) {
      this.failed(entry, error);
    }
  }

  private failed(entry: Entry, error: unknown): void {
    this.set(entry, {
      ...entry.item, status: "error", checkedAt: Date.now(),
      error: updateError(error),
    });
  }

  async updateMany(ids?: string[]): Promise<UpdateItemStatus[]> {
    this.shutdown.signal.throwIfAborted();
    const selected = this.select(ids);
    const entries = ids === undefined
      ? selected.filter(({ item, updating, check, provider }) => item.kind !== "app" && item.canAutoUpdate && item.updateAvailable &&
          !updating && !check && !provider.isRunning?.())
      : selected;
    for (const entry of entries) {
      if (!entry.provider.update || !entry.item.canAutoUpdate) throw new HttpError(409, "Oppdateringskilden krever manuell installasjon");
      if (entry.updating || entry.check || entry.provider.isRunning?.()) throw new HttpError(409, "Oppdateringskilden er i bruk");
    }
    for (const entry of entries) entry.updating = true;
    const completed = entries.map((entry) => this.track(new Promise<void>((resolve) => {
      this.updateQueue.push(() => {
        this.applying++;
        void this.performUpdate(entry).finally(() => {
          this.applying--;
          resolve();
          this.drainUpdates();
        }).catch(() => undefined);
      });
    })));
    this.drainUpdates();
    await Promise.all(completed);
    return this.list();
  }

  private drainUpdates(): void {
    while (this.applying < MAX_UPDATES && this.updateQueue.length) this.updateQueue.shift()!();
  }

  private async performUpdate(entry: Entry): Promise<void> {
    const { provider } = entry;
    try {
      if (this.shutdown.signal.aborted) return;
      if (provider.driverId && (this.drivers?.activeRunsForDriver(provider.driverId) ?? 0) > 0) {
        this.set(entry, {
          ...entry.item, status: "skipped", error: undefined,
          reason: sourceText("Hoppet over fordi agenten har en aktiv kjøring"),
        });
        return;
      }
      this.set(entry, { ...entry.item, status: "updating", error: undefined, reason: undefined, logs: [] });
      const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(UPDATE_TIMEOUT)]);
      const installedVersion = await provider.update!((line) => {
        if (signal.aborted) return;
        const sequence = (entry.item.logSequence ?? 0) + 1;
        line = line.slice(0, 4096);
        const logs = [...(entry.item.logs ?? []).slice(1 - UPDATE_LOG_LIMIT), line];
        entry.item = { ...entry.item, logs, logSequence: sequence };
        this.onLog?.(provider.id, line, sequence);
      }, signal);
      signal.throwIfAborted();
      entry.item = { ...entry.item, installedVersion: installedVersion ?? entry.item.installedVersion };
      // Idle adapter processes still run the old files. A run that started meanwhile keeps its own.
      if (provider.driverId) await this.drivers?.closeIdleSessions?.(provider.driverId).catch(() => false);
    } catch (error) {
      this.failed(entry, error);
      return;
    } finally {
      entry.updating = undefined;
    }
    await this.check(entry, true);
  }

  /** True while an update of this driver's harness is queued or running. Its files change; do not start a run. */
  isUpdating(driverId: string): boolean {
    return [...this.entries.values()].some(({ provider, updating }) => !!updating && provider.driverId === driverId);
  }

  private track(work: Promise<void>): Promise<void> {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work)).catch(() => undefined);
    return work;
  }

  /** Stops checks and updates, and resolves once their processes are gone. */
  async close(): Promise<void> {
    this.shutdown.abort();
    // Bounded, so a provider that ignores its signal cannot hold up shutdown.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, CLOSE_TIMEOUT); });
    const settled = async () => { while (this.pending.size) await Promise.allSettled(this.pending); };
    await Promise.race([settled(), deadline]).finally(() => clearTimeout(timer));
  }
}
