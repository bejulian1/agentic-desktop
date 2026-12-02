import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { killGroup } from "../../agent/command.ts";
import { JsonRpcError } from "../../rpc/jsonrpc-stdio.ts";

const MAX_TERMINALS = 8;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const KILL_GRACE_MS = 500;

interface ExitStatus {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}

interface TerminalMetadata {
  id: string;
  command: string;
  args: readonly string[];
  cwd: string;
  startedAt: number;
}

interface TerminalHooks {
  onCreate?(terminal: AcpTerminal): void;
  onData?(terminalId: string, chunk: string): void;
  onExit?(terminalId: string, exit: ExitStatus): void;
  onRelease?(terminalId: string): void;
}

export class AcpTerminal {
  private output = Buffer.alloc(0);
  private truncated = false;
  private exitStatus: ExitStatus | null = null;
  private killTimer?: NodeJS.Timeout;
  private readonly child: ChildProcess;
  private readonly limit: number;
  private readonly dataListeners = new Set<(chunk: string) => void>();
  private readonly exitListeners = new Set<(exit: ExitStatus) => void>();
  readonly metadata: Readonly<TerminalMetadata>;
  readonly exited: Promise<ExitStatus>;
  readonly started: Promise<void>;

  constructor(child: ChildProcess, metadata: TerminalMetadata, limit: number, timeoutMs: number) {
    this.child = child;
    this.metadata = metadata;
    this.limit = limit;
    const decoders = [child.stdout!, child.stderr!].map((stream) => {
      const decoder = new StringDecoder("utf8");
      stream.on("data", (chunk: Buffer) => {
        this.append(chunk);
        this.emitData(decoder.write(chunk));
      });
      return decoder;
    });
    this.started = new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", () => reject(new JsonRpcError(-32001, "Could not start terminal command")));
    });
    const timeout = setTimeout(() => this.stop(), timeoutMs).unref();
    this.exited = new Promise((resolve) => {
      let drain: NodeJS.Timeout | undefined;
      child.once("exit", () => {
        // A descendant can keep the pipes open after the command exits, also one that left the
        // process group. Give the output a moment to drain, then stop waiting for those pipes.
        this.kill("SIGKILL");
        drain = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
        }, KILL_GRACE_MS).unref();
      });
      child.once("close", (exitCode, signal) => {
        clearTimeout(timeout);
        clearTimeout(drain);
        clearTimeout(this.killTimer);
        for (const decoder of decoders) this.emitData(decoder.end());
        this.exitStatus = { exitCode, signal };
        resolve(this.exitStatus);
        for (const listener of this.exitListeners) listener(this.exitStatus);
        this.dataListeners.clear();
        this.exitListeners.clear();
      });
    });
  }

  private emitData(chunk: string): void {
    if (chunk) for (const listener of this.dataListeners) listener(chunk);
  }

  onData(listener: (chunk: string) => void): () => void {
    if (!this.exitStatus) this.dataListeners.add(listener);
    return () => { this.dataListeners.delete(listener); };
  }

  onExit(listener: (exit: ExitStatus) => void): () => void {
    if (this.exitStatus) listener(this.exitStatus);
    else this.exitListeners.add(listener);
    return () => { this.exitListeners.delete(listener); };
  }

  private append(chunk: Buffer): void {
    const excess = this.output.length + chunk.length - this.limit;
    if (excess <= 0) {
      this.output = Buffer.concat([this.output, chunk]);
      return;
    }
    this.truncated = true;
    const retained = excess < this.output.length
      ? Buffer.concat([this.output.subarray(excess), chunk])
      : chunk.subarray(excess - this.output.length);
    let start = 0;
    while (start < retained.length && (retained[start] & 0xc0) === 0x80) start++;
    this.output = Buffer.from(retained.subarray(start));
  }

  snapshot() {
    return { output: this.output.toString("utf8"), truncated: this.truncated, exitStatus: this.exitStatus };
  }

  stop(): void {
    if (this.exitStatus || this.killTimer) return;
    this.kill("SIGTERM");
    this.killTimer = setTimeout(() => this.kill("SIGKILL"), KILL_GRACE_MS).unref();
  }

  private kill(signal: NodeJS.Signals): void {
    if (!this.child.pid) return;
    if (process.platform === "win32") this.child.kill(signal);
    else killGroup(this.child.pid, signal);
  }
}

export class AcpTerminals {
  private readonly entries = new Map<string, AcpTerminal>();
  private readonly timeoutMs: number;
  private readonly hooks: TerminalHooks;

  constructor(timeoutMs: number, hooks: TerminalHooks = {}) {
    this.timeoutMs = timeoutMs;
    this.hooks = hooks;
  }

  async create(command: string, args: string[], cwd: string, env: Record<string, string>, outputByteLimit: number) {
    if (this.entries.size >= MAX_TERMINALS) throw new JsonRpcError(-32001, "Too many terminals in this session");
    const child = spawn(command, args, { cwd, env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const terminalId = randomUUID();
    const terminal = new AcpTerminal(child, { id: terminalId, command, args: [...args], cwd, startedAt: Date.now() },
      Math.min(outputByteLimit, MAX_OUTPUT_BYTES), this.timeoutMs);
    this.entries.set(terminalId, terminal);
    try {
      await terminal.started;
      this.hooks.onCreate?.(terminal);
      terminal.onData((chunk) => this.hooks.onData?.(terminalId, chunk));
      terminal.onExit((exit) => this.hooks.onExit?.(terminalId, exit));
      return { terminalId };
    } catch (error) {
      await this.release(terminalId);
      throw error;
    }
  }

  get(id: string): AcpTerminal {
    const terminal = this.entries.get(id);
    if (!terminal) throw new JsonRpcError(-32002, "Unknown terminal");
    return terminal;
  }

  async release(id: string) {
    const terminal = this.get(id);
    terminal.stop();
    await terminal.exited;
    if (this.entries.delete(id)) this.hooks.onRelease?.(id);
    return {};
  }

  stopAll(): void {
    for (const terminal of this.entries.values()) terminal.stop();
  }

  async close(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.release(id)));
  }
}
