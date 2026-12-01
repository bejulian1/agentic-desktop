import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { childEnv, type EnvScrub } from "../env.ts";
import { RunRedaction } from "../agent/redact.ts";

export const MAX_LINE = 16 * 1024 * 1024;
const STDERR_TAIL = 8 * 1024;
const GRACE_MS = 2000;
const DEFAULT_TIMEOUT = 30_000;
const posix = process.platform !== "win32";

export type JsonRpcId = string | number | null;
export type JsonRpcParams = Record<string, unknown> | readonly unknown[];

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

export interface StdioProcessOptions {
  command: string;
  args?: readonly string[];
  cwd?: string;
  /** Explicit driver-specific overrides. Internal AD_* names and known app secrets are removed. */
  env?: Record<string, string>;
  scrub?: EnvScrub;
  /** Receives a bounded, redacted tail of complete stderr lines. */
  onStderr?: (tail: string) => void;
  /** Called once when the transport stops for any reason, before the process group is reaped. */
  onClose?: (error: Error) => void;
}

export type JsonRpcStdioOptions = StdioProcessOptions;

export interface JsonLinesStdioOptions extends StdioProcessOptions {
  /** One parsed JSON value per LF-terminated stdout line, in order. */
  onMessage: (message: unknown) => void;
  /** A stdout line that is not valid UTF-8 JSON. */
  onParseError?: () => void;
}

export function sanitizedChildEnv(extra: Record<string, string> = {}, scrub: EnvScrub = { names: [], values: [] }): Record<string, string> {
  const knownNames = [...scrub.names];
  const names = new Set(knownNames.map((name) => name.toUpperCase()));
  const values = new Set([...scrub.values].filter(Boolean));
  const safeExtra = Object.fromEntries(Object.entries(extra).filter(([name, value]) =>
    !/^AD_|^AGENTIC_DESKTOP_/i.test(name) && !names.has(name.toUpperCase()) && !values.has(value)));
  return Object.fromEntries(Object.entries(childEnv({ names: knownNames, values }, safeExtra)).filter(([name]) => !/^AGENTIC_DESKTOP_/i.test(name) && !names.has(name.toUpperCase())));
}

type RequestHandler = (params: JsonRpcParams | undefined, context: { id: JsonRpcId; signal: AbortSignal }) => unknown;
type NotificationHandler = (params: JsonRpcParams | undefined) => void | Promise<void>;
interface Pending { resolve(result: unknown): void; reject(error: unknown): void }

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const validId = (id: unknown): id is JsonRpcId => id === null || typeof id === "string" || Number.isFinite(id);
const validParams = (params: unknown): params is JsonRpcParams | undefined =>
  params === undefined || object(params) || Array.isArray(params);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Byte framing keeps multibyte UTF-8 and JSON's legal U+2028/U+2029 inside a single line. */
export class LineFramer {
  private buffer = Buffer.alloc(0);
  private size = 0;
  private dropping = false;

  private readonly limit: number;
  private readonly line: (line: Buffer) => void;
  private readonly overflow: () => void;

  constructor(limit: number, line: (line: Buffer) => void, overflow: () => void) {
    this.limit = limit;
    this.line = line;
    this.overflow = overflow;
  }

  push(chunk: Buffer): void {
    for (let offset = 0; offset < chunk.length;) {
      const lf = chunk.indexOf(0x0a, offset);
      const end = lf === -1 ? chunk.length : lf;
      const size = this.size + end - offset;
      if (!this.dropping) {
        if (size > this.limit) {
          this.dropping = true;
          this.size = 0;
          this.overflow();
        } else if (lf !== -1 && this.size === 0) {
          this.line(chunk.subarray(offset, end));
        } else {
          if (size > this.buffer.length) {
            const next = Buffer.allocUnsafe(Math.min(this.limit, Math.max(size, this.buffer.length * 2, 1024)));
            this.buffer.copy(next, 0, 0, this.size);
            this.buffer = next;
          }
          chunk.copy(this.buffer, this.size, offset, end);
          this.size = size;
          if (lf !== -1) this.line(this.buffer.subarray(0, size));
        }
      }
      if (lf !== -1) {
        this.size = 0;
        this.dropping = false;
      }
      offset = end + 1;
    }
  }

  flush(): void {
    if (this.size && !this.dropping) this.line(this.buffer.subarray(0, this.size));
    this.size = 0;
  }
}

/**
 * Newline-delimited JSON over a child's stdio, for peers that do not speak JSON-RPC 2.0. Owns the
 * process: sanitized environment, byte framing, redacted stderr tail and process-group teardown.
 */
export class JsonLinesStdio {
  private child?: ChildProcessWithoutNullStreams;
  private lifetime = new AbortController();
  private teardown?: Promise<void>;
  private stderr = "";
  private redaction = new RunRedaction();

  private readonly options: JsonLinesStdioOptions;

  constructor(options: JsonLinesStdioOptions) {
    const scrub = options.scrub && { names: [...options.scrub.names], values: [...options.scrub.values] };
    this.options = { ...options, scrub };
    for (const value of scrub?.values ?? []) this.redaction.add(value);
    for (const [name, value] of Object.entries(options.env ?? {})) {
      if (/key|token|secret|password|passwd|credential|^AD_|^AGENTIC_DESKTOP_/i.test(name)) this.redaction.add(value);
    }
  }

  get pid(): number | undefined { return this.child?.pid; }
  /** Aborted with the close reason once the transport stops. */
  get signal(): AbortSignal { return this.lifetime.signal; }
  tail(): string { return this.stderr; }

  async start(): Promise<void> {
    if (this.child || this.lifetime.signal.aborted) throw new Error("Stdio transport cannot be restarted");
    const { command, args, cwd, env, scrub } = this.options;
    const child = spawn(command, [...(args ?? [])], {
      cwd, env: sanitizedChildEnv(env, scrub), stdio: "pipe", detached: posix, windowsHide: true,
    });
    this.child = child;
    const stdout = new LineFramer(MAX_LINE, (line) => this.receive(line), () => this.disconnect(new Error("JSON line exceeds the size limit")));
    const stderr = new LineFramer(STDERR_TAIL, (line) => this.addStderr(line), () => undefined);
    child.stdout.on("data", (chunk: Buffer) => {
      if (!this.lifetime.signal.aborted) stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.stderr.once("end", () => stderr.flush());
    child.stdin.on("error", (error) => this.disconnect(error));
    child.on("error", (error) => this.disconnect(error));
    child.once("exit", (code, signal) => this.disconnect(new Error(`Stdio child exited (${signal ?? code})`)));
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      child.once("error", onError);
      child.once("spawn", () => {
        child.off("error", onError);
        resolve();
      });
    });
    this.lifetime.signal.throwIfAborted();
  }

  async send(message: object): Promise<void> {
    this.lifetime.signal.throwIfAborted();
    const stdin = this.child?.stdin;
    if (!stdin?.writable) throw new Error("Stdio child is not running");
    // JSON.stringify escapes LF, so a message can never split into two frames. U+2028/U+2029 are
    // legal raw in JSON strings, but readline-based peers split lines on them; escape them as well.
    const line = JSON.stringify(message).replace(/[\u2028\u2029]/g, (char) => char === "\u2028" ? "\\u2028" : "\\u2029");
    if (Buffer.byteLength(line) > MAX_LINE) throw new Error("JSON line exceeds the size limit");
    await new Promise<void>((resolve, reject) => {
      stdin.write(line + "\n", (error) => error ? reject(error) : resolve());
    });
  }

  close(): Promise<void> {
    this.disconnect(new Error("Stdio transport closed"));
    return this.teardown!;
  }

  private disconnect(error: Error): void {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort(error);
    this.teardown = this.stopProcess();
    this.options.onClose?.(error);
  }

  private receive(line: Buffer): void {
    if (!line.length || this.lifetime.signal.aborted) return;
    let message: unknown;
    try {
      message = JSON.parse(utf8.decode(line));
    } catch {
      this.options.onParseError?.();
      return;
    }
    this.options.onMessage(message);
  }

  private addStderr(line: Buffer): void {
    const redacted = this.redaction.text(line.toString("utf8"))
      .replace(/\b((?:authorization\s*:\s*)?bearer)\s+[^\s",;]+/gi, "$1 [skjult]") + "\n";
    if (redacted.length > STDERR_TAIL) return;
    let tail = this.stderr + redacted;
    if (tail.length > STDERR_TAIL) tail = tail.slice(tail.indexOf("\n", tail.length - STDERR_TAIL - 1) + 1);
    this.stderr = tail;
    this.options.onStderr?.(tail);
  }

  private async stopProcess(): Promise<void> {
    const child = this.child;
    if (!child?.pid) return;
    const pid = posix ? -child.pid : child.pid;
    const signal = (value: NodeJS.Signals | 0) => {
      try { return process.kill(pid, value); }
      catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
    };
    const waitForGroup = async () => {
      const until = Date.now() + GRACE_MS;
      while (signal(0)) {
        if (Date.now() >= until) return false;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return true;
    };
    child.stdin.end();
    if (await waitForGroup()) return;
    signal("SIGTERM");
    if (await waitForGroup()) return;
    signal("SIGKILL");
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        child.off("exit", done);
        resolve();
      };
      const timer = setTimeout(done, GRACE_MS);
      child.once("exit", done);
    });
  }
}

/** One transport per process. Register handlers before start() for peers that speak on launch. */
export class JsonRpcStdioTransport {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private requests = new Map<string, RequestHandler>();
  private notifications = new Map<string, Set<NotificationHandler>>();
  private readonly io: JsonLinesStdio;

  constructor(options: JsonRpcStdioOptions) {
    this.io = new JsonLinesStdio({
      ...options,
      onMessage: (message) => this.receive(message),
      onParseError: () => this.reply({ id: null, error: { code: -32700, message: "Parse error" } }),
      onClose: (error) => {
        for (const pending of this.pending.values()) pending.reject(error);
        options.onClose?.(error);
      },
    });
  }

  get pid(): number | undefined { return this.io.pid; }
  /** Aborted with the close reason once the transport stops. */
  get signal(): AbortSignal { return this.io.signal; }
  tail(): string { return this.io.tail(); }

  start(): Promise<void> { return this.io.start(); }

  async request<T = unknown>(method: string, params?: JsonRpcParams, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    const { signal, timeoutMs = DEFAULT_TIMEOUT } = options;
    signal?.throwIfAborted();
    this.io.signal.throwIfAborted();
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid JSON-RPC request timeout");
    if (!Number.isSafeInteger(this.nextId)) throw new RangeError("JSON-RPC request IDs exhausted");
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const settle = (error: unknown, result?: unknown) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error !== undefined) reject(error);
        else resolve(result as T);
      };
      const onAbort = () => settle(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      const timer = setTimeout(() => settle(new DOMException(`JSON-RPC request timed out: ${method}`, "TimeoutError")), timeoutMs);
      this.pending.set(id, { resolve: (result) => settle(undefined, result), reject: (error) => settle(error) });
      signal?.addEventListener("abort", onAbort, { once: true });
      void this.write({ id, method, params }).catch((error) => settle(error));
    });
  }

  notify(method: string, params?: JsonRpcParams): Promise<void> {
    return this.write({ method, params });
  }

  onRequest(method: string, handler: RequestHandler): () => void {
    if (this.requests.has(method)) throw new Error(`JSON-RPC request handler already registered: ${method}`);
    this.requests.set(method, handler);
    return () => { if (this.requests.get(method) === handler) this.requests.delete(method); };
  }

  onNotification(method: string, handler: NotificationHandler): () => void {
    const handlers = this.notifications.get(method) ?? new Set<NotificationHandler>();
    handlers.add(handler);
    this.notifications.set(method, handlers);
    return () => {
      handlers.delete(handler);
      if (!handlers.size && this.notifications.get(method) === handlers) this.notifications.delete(method);
    };
  }

  close(): Promise<void> { return this.io.close(); }

  private write(message: object): Promise<void> {
    return this.io.send({ jsonrpc: "2.0", ...message });
  }

  private receive(message: unknown): void {
    if (!object(message) || message.jsonrpc !== "2.0") {
      this.reply({ id: null, error: { code: -32600, message: "Invalid request" } });
      return;
    }
    const { id, method, params, result, error } = message;
    if (typeof method === "string" && !("result" in message || "error" in message)) {
      if (id === undefined) {
        if (validParams(params)) {
          for (const handler of this.notifications.get(method) ?? []) {
            void Promise.resolve().then(() => handler(params)).catch(() => undefined);
          }
        }
      } else if (validId(id)) {
        void this.answer(id, method, params);
      } else {
        this.reply({ id: null, error: { code: -32600, message: "Invalid request" } });
      }
      return;
    }
    if (typeof id !== "number") return;
    const pending = this.pending.get(id);
    if (!pending) return;
    if (object(error) && typeof error.code === "number" && typeof error.message === "string" && !("result" in message)) {
      pending.reject(new JsonRpcError(error.code, error.message, error.data));
    } else if ("result" in message && !("error" in message)) pending.resolve(result);
    else pending.reject(new JsonRpcError(-32600, "Invalid JSON-RPC response"));
  }

  private async answer(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    try {
      if (!validParams(params)) throw new JsonRpcError(-32602, "Invalid params");
      const handler = this.requests.get(method);
      if (!handler) throw new JsonRpcError(-32601, "Method not found");
      const result = await handler(params, { id, signal: this.io.signal });
      await this.write({ id, result: result ?? null });
    } catch (error) {
      // Handler failures stay local: only an explicit JsonRpcError reaches the peer.
      const rpcError = error instanceof JsonRpcError ? error : new JsonRpcError(-32603, "Internal error");
      this.reply({ id, error: { code: rpcError.code, message: rpcError.message, ...(rpcError.data !== undefined && { data: rpcError.data }) } });
    }
  }

  private reply(message: object): void {
    void this.write(message).catch(() => undefined);
  }
}
