import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, ftruncateSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ApprovalDecision, PermissionMode } from "../../../../shared/protocol.ts";
import { lowerMode } from "../../agent/permissions.ts";
import type { EnvScrub } from "../../env.ts";
import { guardPath, isInside, isProtectedCommand, isProtectedPath, type SafePath } from "../../paths.ts";
import { JsonRpcError, sanitizedChildEnv, type JsonRpcStdioTransport } from "../../rpc/jsonrpc-stdio.ts";
import type { DriverEventSink, DriverTurnRequest } from "../types.ts";
import { AcpTerminals } from "./terminal.ts";

const MAX_FILE_BYTES = 1024 * 1024;
const CANCELLED = { outcome: { outcome: "cancelled" } };

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function list(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }

function invalid(): JsonRpcError { return new JsonRpcError(-32602, "Invalid ACP callback parameters"); }
function forbidden(): JsonRpcError { return new JsonRpcError(-32001, "Operation denied by workspace permissions"); }

function string(value: unknown, max = 4096): string {
  if (typeof value !== "string" || !value || value.length > max || value.includes("\0")) throw invalid();
  return value;
}

function count(value: unknown, fallback: number, min = 0): number {
  if (value == null) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw invalid();
  return value;
}

function guarded(root: string, input: string, dataDir: string): SafePath {
  const lexical = path.resolve(root, input);
  if (!isInside(root, lexical) || isProtectedPath(path.relative(root, lexical))) throw forbidden();
  try {
    const resolved = guardPath(root, lexical, dataDir);
    if (isProtectedPath(resolved.rel)) throw forbidden();
    return resolved;
  } catch {
    throw forbidden();
  }
}

// Opens a directory and checks the descriptor lands on the real path guardPath resolved. With
// create, missing folders are made one level at a time beneath an already pinned parent, so a
// symlink swapped in along the way is refused instead of followed.
function openDirectory(dir: string, create: boolean): number {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let fd: number;
  try {
    fd = openSync(dir, flags);
  } catch (error) {
    if (!create || (error as NodeJS.ErrnoException).code !== "ENOENT" || path.dirname(dir) === dir) throw error;
    const parent = openDirectory(path.dirname(dir), true);
    try {
      const child = path.join(`/proc/self/fd/${parent}`, path.basename(dir));
      try { mkdirSync(child); } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError;
      }
      fd = openSync(child, flags);
    } finally {
      closeSync(parent);
    }
  }
  if (realpathSync(`/proc/self/fd/${fd}`) !== dir) {
    closeSync(fd);
    throw forbidden();
  }
  return fd;
}

function openFile<T>(safe: SafePath, write: boolean, use: (fd: number) => T): T {
  let fd: number | undefined;
  let parent: number | undefined;
  try {
    let target = safe.abs;
    if (process.platform === "linux") {
      // Pin the resolved parent before creating a file. Check the descriptor before doing I/O.
      parent = openDirectory(path.dirname(safe.abs), write);
      target = path.join(`/proc/self/fd/${parent}`, path.basename(safe.abs));
    } else if (write) {
      mkdirSync(path.dirname(safe.abs), { recursive: true });
    }
    fd = openSync(target, (write ? constants.O_WRONLY | constants.O_CREAT : constants.O_RDONLY)
      | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    if (process.platform === "linux" && realpathSync(`/proc/self/fd/${fd}`) !== safe.abs) throw forbidden();
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES) throw forbidden();
    return use(fd);
  } catch (error) {
    if (error instanceof JsonRpcError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new JsonRpcError(-32002, "Workspace file or parent directory not found");
    throw new JsonRpcError(-32001, "Could not access workspace file");
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (parent !== undefined) closeSync(parent);
  }
}

function readText(safe: SafePath): string {
  return openFile(safe, false, (fd) => {
    const bytes = Buffer.allocUnsafe(MAX_FILE_BYTES + 1);
    let offset = 0;
    for (let read = readSync(fd, bytes, offset, bytes.length - offset, null); read > 0;
      read = readSync(fd, bytes, offset, bytes.length - offset, null)) {
      offset += read;
      if (offset > MAX_FILE_BYTES) throw forbidden();
    }
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset)); }
    catch { throw new JsonRpcError(-32001, "Workspace file is not UTF-8 text"); }
  });
}

interface CallbackOptions {
  request: DriverTurnRequest;
  sink: DriverEventSink;
  signal: AbortSignal;
  dataDir: string;
  permissionCap: PermissionMode | null;
  scrub: EnvScrub;
  terminals: AcpTerminals;
}

export class AcpCallbacks {
  private readonly options: CallbackOptions;

  constructor(options: CallbackOptions) { this.options = options; }

  private async approval(callId: string, title: string, detail: string): Promise<ApprovalDecision | "cancelled"> {
    const { sink, signal } = this.options;
    if (signal.aborted) return "cancelled";
    const cancellation = Promise.withResolvers<"cancelled">();
    const abort = () => cancellation.resolve("cancelled");
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await Promise.race([sink.onRequestApproval({ callId, title, detail }), cancellation.promise]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  private async authorize(kind: "write" | "execute", title: string, detail: string): Promise<void> {
    const { request, signal, permissionCap } = this.options;
    if (request.planMode || permissionCap === "ask" || (permissionCap === "accept-edits" && kind === "execute")) throw forbidden();
    const mode = permissionCap ? lowerMode(request.permissionMode, permissionCap) : request.permissionMode;
    if (mode === "ask" || (mode === "accept-edits" && kind === "execute")) {
      const decision = await this.approval(randomUUID(), title, detail);
      if (decision !== "allow" && decision !== "allow-always") throw forbidden();
    }
    signal.throwIfAborted();
  }

  async permission(params: Record<string, unknown>) {
    const { request, signal, permissionCap } = this.options;
    const call = record(params.toolCall);
    const id = string(call.toolCallId);
    if (!Array.isArray(params.options) || params.options.length > 64) throw invalid();
    const options = params.options.map(record);
    if (signal.aborted) return CANCELLED;
    const select = (kind: "allow_once" | "reject_once") => {
      const option = options.find((item) => item.kind === kind && typeof item.optionId === "string" && item.optionId);
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : CANCELLED;
    };
    const readOnly = call.kind === "read" || call.kind === "search" || call.kind === "think";
    const edits = call.kind === "edit" || call.kind === "delete" || call.kind === "move";
    if ((request.planMode || permissionCap === "ask") && !readOnly) return select("reject_once");
    if (permissionCap === "accept-edits" && !readOnly && !edits) return select("reject_once");
    if (select("allow_once") === CANCELLED) return select("reject_once");
    const title = typeof call.title === "string" ? call.title.slice(0, 500) : "ACP tool";
    const detail = JSON.stringify({ kind: call.kind, input: call.rawInput, locations: call.locations }).slice(0, 8000);
    const decision = await this.approval(id, title, detail);
    if (signal.aborted || decision === "cancelled") return CANCELLED;
    return select(decision === "deny" ? "reject_once" : "allow_once");
  }

  read(params: Record<string, unknown>) {
    const { request, dataDir } = this.options;
    const safe = guarded(request.cwd, string(params.path), dataDir);
    const line = count(params.line, 1, 1);
    const limit = count(params.limit, MAX_FILE_BYTES);
    const text = readText(safe);
    if (params.line == null && params.limit == null) return { content: text };
    return { content: text.split("\n").slice(line - 1, line - 1 + limit).join("\n") };
  }

  async write(params: Record<string, unknown>) {
    const { request, dataDir } = this.options;
    const input = string(params.path);
    const safe = guarded(request.cwd, input, dataDir);
    const { content } = params;
    if (typeof content !== "string" || Buffer.byteLength(content) > MAX_FILE_BYTES) throw invalid();
    await this.authorize("write", "Write workspace file", safe.rel);
    const current = guarded(request.cwd, input, dataDir);
    if (current.abs !== safe.abs) throw forbidden();
    openFile(current, true, (fd) => {
      ftruncateSync(fd);
      writeFileSync(fd, content, "utf8");
    });
    return {};
  }

  async createTerminal(params: Record<string, unknown>) {
    const { request, dataDir, scrub, terminals } = this.options;
    const command = string(params.command, 1024);
    const args = params.args ?? [];
    const variables = params.env ?? [];
    if (!Array.isArray(args) || args.length > 128 || !Array.isArray(variables) || variables.length > 64) throw invalid();
    const argv = args.map((arg) => arg === "" ? arg : string(arg));
    const overrides = Object.fromEntries(variables.map((item) => {
      const { name, value } = record(item);
      if (typeof name !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_]{0,255}$/.test(name)
        || typeof value !== "string" || value.length > 4096 || value.includes("\0")) throw invalid();
      return [name, value];
    }));
    const input = params.cwd == null ? request.cwd : string(params.cwd);
    const cwd = guarded(request.cwd, input, dataDir);
    if (!statSync(cwd.abs, { throwIfNoEntry: false })?.isDirectory()) throw invalid();
    if (isProtectedCommand([command, ...argv].join(" "), dataDir)) throw forbidden();
    await this.authorize("execute", "Run terminal command", JSON.stringify({ command, args: argv, cwd: cwd.rel, env: Object.keys(overrides) }));
    if (guarded(request.cwd, input, dataDir).abs !== cwd.abs) throw forbidden();
    const outputLimit = count(params.outputByteLimit, 128 * 1024);
    return terminals.create(command, argv, cwd.abs, sanitizedChildEnv(overrides, scrub), outputLimit);
  }

  terminal(method: "output" | "wait_for_exit" | "kill" | "release", params: Record<string, unknown>) {
    const { terminals } = this.options;
    const id = string(params.terminalId);
    if (method === "release") return terminals.release(id);
    const terminal = terminals.get(id);
    if (method === "output") return terminal.snapshot();
    if (method === "wait_for_exit") return terminal.exited;
    terminal.stop();
    return {};
  }
}

export function registerCallbacks(rpc: JsonRpcStdioTransport, callbacks: (sessionId: unknown, cancellable?: boolean) => AcpCallbacks): void {
  rpc.onRequest("session/request_permission", (params) => callbacks(record(params).sessionId, true).permission(record(params)));
  rpc.onRequest("fs/read_text_file", (params) => callbacks(record(params).sessionId).read(record(params)));
  rpc.onRequest("fs/write_text_file", (params) => callbacks(record(params).sessionId).write(record(params)));
  rpc.onRequest("terminal/create", (params) => callbacks(record(params).sessionId).createTerminal(record(params)));
  for (const method of ["output", "wait_for_exit", "kill", "release"] as const) {
    rpc.onRequest(`terminal/${method}`, (params) => callbacks(record(params).sessionId).terminal(method, record(params)));
  }
}
