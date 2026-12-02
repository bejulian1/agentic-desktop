import type { AcpClient } from "./client.ts";

export interface RuntimeKey { threadId: string; cwd: string; processKey: string }

export interface Runtime {
  key: RuntimeKey;
  client: AcpClient;
  startedAt: number;
  lastUsed: number;
  busy: boolean;
  idle?: NodeJS.Timeout;
}

export interface PoolOptions {
  maxLive: number;
  idleMs(key: RuntimeKey): number;
  spawn(key: RuntimeKey, signal: AbortSignal): Promise<AcpClient>;
  onWait?(threadId: string, live: number): void;
}

type Slot =
  | { kind: "starting"; controller: AbortController; work: Promise<void> }
  | { kind: "ready"; runtime: Runtime }
  | { kind: "closing"; work: Promise<void> };

interface Waiter {
  key: RuntimeKey;
  signal: AbortSignal;
  resolve(runtime: Runtime): void;
  reject(reason: unknown): void;
  abort(): void;
}

export class AcpSessionPool {
  private readonly slots = new Map<string, Slot>();
  private readonly waiters = new Set<Waiter>();
  private readonly options: PoolOptions;
  private readonly lifetime = new AbortController();
  private closing?: Promise<void>;

  constructor(options: PoolOptions) {
    if (!Number.isSafeInteger(options.maxLive) || options.maxLive < 1) throw new RangeError("Invalid ACP process limit");
    this.options = options;
  }

  async acquire(key: RuntimeKey, signal: AbortSignal): Promise<Runtime> {
    this.lifetime.signal.throwIfAborted();
    signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<Runtime>();
    const waiter: Waiter = {
      key, signal, resolve, reject,
      abort: () => {
        this.removeWaiter(waiter);
        reject(signal.reason);
        this.drain();
      },
    };
    this.waiters.add(waiter);
    signal.addEventListener("abort", waiter.abort, { once: true });
    this.drain();
    if (this.waiters.has(waiter) && this.slots.size >= this.options.maxLive &&
      [...this.slots.values()].every((slot) => slot.kind === "starting" || (slot.kind === "ready" && slot.runtime.busy))) {
      try {
        this.options.onWait?.(key.threadId, this.slots.size);
      } catch (error) {
        this.removeWaiter(waiter);
        reject(error);
        this.drain();
      }
    }
    return promise;
  }

  release(runtime: Runtime, healthy: boolean): void {
    const { threadId } = runtime.key;
    const slot = this.slots.get(threadId);
    if (slot?.kind !== "ready" || slot.runtime !== runtime || !runtime.busy) return;
    runtime.busy = false;
    runtime.lastUsed = Date.now();
    if (!healthy || runtime.client.signal.aborted) {
      void this.evict(threadId).catch(() => undefined);
      return;
    }
    // Idle slots are in release order, including releases in the same millisecond.
    this.slots.delete(threadId);
    this.slots.set(threadId, slot);
    runtime.idle = setTimeout(() => {
      void this.evict(threadId).catch(() => undefined);
    }, this.options.idleMs(runtime.key)).unref();
    this.drain();
  }

  evict(threadId: string, beforeClose?: (client: AcpClient) => Promise<unknown>): Promise<void> {
    const slot = this.slots.get(threadId);
    if (!slot) return Promise.resolve();
    if (slot.kind === "starting") slot.controller.abort(new Error("ACP runtime evicted"));
    if (slot.kind !== "ready") return slot.work;

    const { runtime } = slot;
    clearTimeout(runtime.idle);
    // Count the slot until the child has exited, even when a replacement is waiting.
    const work = Promise.resolve().then(async () => {
      try {
        await beforeClose?.(runtime.client);
      } finally {
        await runtime.client.close();
      }
    }).finally(() => {
      this.slots.delete(threadId);
      this.drain();
    });
    this.slots.set(threadId, { kind: "closing", work });
    return work;
  }

  async evictIdle(): Promise<number> {
    const closing: Promise<void>[] = [];
    for (const slot of this.slots.values()) {
      if (slot.kind === "closing") closing.push(slot.work);
      else if (slot.kind === "ready" && !slot.runtime.busy) closing.push(this.evict(slot.runtime.key.threadId));
    }
    await Promise.all(closing);
    return closing.length;
  }

  info(threadId: string): { pid?: number; startedAt: number; busy: boolean } | undefined {
    const slot = this.slots.get(threadId);
    if (slot?.kind !== "ready") return undefined;
    const { client, startedAt, busy } = slot.runtime;
    return { pid: client.pid, startedAt, busy };
  }

  client(threadId: string): AcpClient | undefined {
    const slot = this.slots.get(threadId);
    if (slot?.kind !== "ready" || slot.runtime.client.signal.aborted) return undefined;
    return slot.runtime.client;
  }

  closeAll(): Promise<void> {
    if (this.closing) return this.closing;
    this.lifetime.abort(new Error("ACP session pool closed"));
    for (const waiter of this.waiters) {
      this.removeWaiter(waiter);
      waiter.reject(this.lifetime.signal.reason);
    }
    this.closing = Promise.allSettled([...this.slots.keys()].map((threadId) => this.evict(threadId))).then(() => undefined);
    return this.closing;
  }

  private removeWaiter(waiter: Waiter): void {
    this.waiters.delete(waiter);
    waiter.signal.removeEventListener("abort", waiter.abort);
  }

  private drain(): void {
    if (this.lifetime.signal.aborted) return;
    for (const waiter of this.waiters) {
      const { threadId, cwd, processKey } = waiter.key;
      const slot = this.slots.get(threadId);
      if (slot?.kind === "ready") {
        const { runtime } = slot;
        if (runtime.busy) continue;
        if (runtime.client.signal.aborted || runtime.key.cwd !== cwd || runtime.key.processKey !== processKey) {
          void this.evict(threadId).catch(() => undefined);
          continue;
        }
        clearTimeout(runtime.idle);
        runtime.idle = undefined;
        runtime.busy = true;
        runtime.lastUsed = Date.now();
        this.removeWaiter(waiter);
        waiter.resolve(runtime);
      } else if (slot) {
        continue;
      } else if (this.slots.size < this.options.maxLive) {
        this.removeWaiter(waiter);
        this.start(waiter);
      } else {
        const slots = [...this.slots.values()];
        if (slots.some((candidate) => candidate.kind === "closing")) return;
        const idle = slots.find((candidate) => candidate.kind === "ready" && !candidate.runtime.busy);
        if (idle?.kind === "ready") void this.evict(idle.runtime.key.threadId).catch(() => undefined);
        return;
      }
    }
  }

  private start(waiter: Waiter): void {
    const { key } = waiter;
    const controller = new AbortController();
    const signal = AbortSignal.any([waiter.signal, controller.signal]);
    const work = Promise.resolve().then(async () => {
      let client: AcpClient | undefined;
      try {
        signal.throwIfAborted();
        const startedAt = Date.now();
        client = await this.options.spawn(key, signal);
        signal.throwIfAborted();
        client.signal.throwIfAborted();
        const runtime = { key, client, startedAt, lastUsed: Date.now(), busy: true };
        this.slots.set(key.threadId, { kind: "ready", runtime });
        waiter.resolve(runtime);
      } catch (error) {
        await client?.close().catch(() => undefined);
        this.slots.delete(key.threadId);
        waiter.reject(error);
        this.drain();
      }
    });
    this.slots.set(key.threadId, { kind: "starting", controller, work });
  }
}
