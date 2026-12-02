import { constants, realpathSync } from "node:fs";
import { access, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sourceText } from "../../../../shared/i18n.ts";
import type { CustomAcpAgentConfig, DriverAvailability, DriverCapabilities, PermissionMode } from "../../../../shared/protocol.ts";
import { RunRedaction } from "../../agent/redact.ts";
import type { EnvScrub } from "../../env.ts";
import { sanitizedChildEnv } from "../../rpc/jsonrpc-stdio.ts";
import { managedHarnessFile } from "../../updates/npm-harness.ts";
import { classifyDriverFailure, DriverError } from "../failure.ts";
import type { AgentDriver, DriverEventSink, DriverTurnRequest, DriverVerification } from "../types.ts";
import { AcpClient, type AcpMcpServer, type AcpPeerInfo } from "./client.ts";

const DEFAULT_IDLE_TTL_MS = 10 * 60 * 1000;

export interface AcpAdapter extends CustomAcpAgentConfig {
  authHint?: string;
  /** Older names of the adapter's executable, tried after `command`. */
  fallbackCommands?: readonly string[];
  /** The usage the adapter reports counts cached tokens inside inputTokens (OpenAI, Gemini). */
  inputIncludesCache?: boolean;
  /** false: session/new may open a login (Gemini), so setup only initializes the agent. */
  verifySession?: boolean;
  /** The CLI an adapter drives, passed to it in this variable once found (Codex: CODEX_PATH). */
  cliPath?: { binary: string; env: string };
  /** Arguments for an older CLI that only knows an experimental ACP flag (setup detects it). */
  legacyArgs?: string[];
}

export interface AcpDriverOptions {
  dataDir: string;
  commandTimeoutMs: number;
  idleTtlMs?: number;
  scrub(): EnvScrub;
  permissionCap?(threadId: string): PermissionMode | null;
  mcpServers?(request: DriverTurnRequest, cap: PermissionMode | null): Promise<AcpMcpServer[]>;
  availabilityChanged?(): void;
  /** Home of the app's managed harness installs (updates/npm-harness.ts); they win over PATH. */
  harnessHome?: string;
}

interface Workspace {
  client?: AcpClient;
  pending: number;
  tail: Promise<void>;
  idle?: NodeJS.Timeout;
}

interface Run {
  controller: AbortController;
  work: Promise<void>;
}

export async function findExecutable(command: string, searchPath: string | undefined, signal?: AbortSignal): Promise<string | undefined> {
  if (!command || command.includes("\0")) return undefined;
  const candidates = path.isAbsolute(command) ? [command]
    : /[/\\]/.test(command) ? []
    : (searchPath ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir)).map((dir) => path.join(dir, command));
  for (const candidate of candidates) {
    signal?.throwIfAborted();
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // Try the next PATH entry. Discovery never launches the executable.
    }
  }
}

async function waitFor(pending: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let abort!: () => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    await Promise.race([pending, interrupted]);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export class AcpAgentDriver implements AgentDriver {
  readonly kind = "acp" as const;
  readonly capabilities: DriverCapabilities = {
    streaming: true, thinking: true, planMode: true, steer: false,
    resumeSession: false, mcpForwarding: true, multiModel: false,
  };

  private readonly workspaces = new Map<string, Workspace>();
  private readonly runs = new Map<string, Run>();
  private readonly retiring = new Map<string, Promise<void>>();
  private readonly lifetime = new AbortController();
  private readonly adapter: AcpAdapter;
  private readonly options: AcpDriverOptions;
  private closing?: Promise<void>;
  private peer: AcpPeerInfo = {};
  private legacy = false;

  constructor(adapter: AcpAdapter, options: AcpDriverOptions) {
    this.adapter = adapter;
    this.options = options;
  }

  get id(): string { return this.adapter.id; }
  private get args(): string[] | undefined { return this.legacy && this.adapter.legacyArgs ? this.adapter.legacyArgs : this.adapter.args; }

  /** Setup found a CLI that only lists the older ACP flag; the next process starts with it. */
  useLegacyArgs(legacy: boolean): void { this.legacy = legacy; }
  get name(): string { return this.adapter.name; }

  async discover(signal: AbortSignal): Promise<DriverAvailability> {
    const { id, kind, name, capabilities, adapter, peer } = this;
    const env = sanitizedChildEnv(adapter.env, this.options.scrub());
    const found = await this.resolveCommand(env, signal);
    const command = found?.file;
    signal.throwIfAborted();
    return {
      id, kind, name, installed: !!command,
      command: found?.name ?? adapter.command, version: command ? peer.version ?? null : null,
      authState: command ? peer.authState ?? "ready" : "not-installed",
      authHint: adapter.authHint ?? "Sign in with the configured agent CLI on this machine.",
      models: command ? peer.models ?? [] : [],
      capabilities: { ...capabilities, ...(command ? peer.capabilities : undefined) },
      checkedAt: Date.now(),
    };
  }

  async startTurn(request: DriverTurnRequest, sink: DriverEventSink, runSignal: AbortSignal) {
    this.lifetime.signal.throwIfAborted();
    if (this.runs.has(request.threadId)) {
      throw new DriverError({
        kind: "busy", message: sourceText("Tråden har allerede en aktiv kjøring hos agenten."), retryable: false,
      });
    }
    const cwd = realpathSync(request.cwd);
    const workspace = this.workspaces.get(cwd) ?? { pending: 0, tail: this.retiring.get(cwd) ?? Promise.resolve() };
    this.workspaces.set(cwd, workspace);
    clearTimeout(workspace.idle);
    workspace.pending++;

    const prior = workspace.tail;
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    workspace.tail = prior.then(() => done);
    const controller = new AbortController();
    const signal = AbortSignal.any([runSignal, controller.signal, this.lifetime.signal]);
    const work = (async () => {
      try {
        await waitFor(prior, signal);
        await this.runWithRecovery(workspace, { ...request, cwd }, sink, signal);
      } finally {
        release();
        this.runs.delete(request.threadId);
        workspace.pending--;
        if (!workspace.pending && this.workspaces.get(cwd) === workspace) {
          workspace.idle = setTimeout(() => void this.retire(cwd, workspace).catch(() => undefined),
            this.options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS).unref();
        }
      }
    })();
    this.runs.set(request.threadId, { controller, work });
    await work;
    return {};
  }

  private async runWithRecovery(workspace: Workspace, request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal): Promise<void> {
    try {
      await this.run(workspace, request, sink, signal);
      return;
    } catch (error) {
      if (signal.aborted || !(error instanceof DriverError) || !error.failure.retryable ||
        (error.failure.kind !== "crashed" && error.failure.kind !== "protocol")) throw error;
    }
    // run() has reaped the failed client and the workspace is still held by this turn.
    sink.onSessionState?.({ phase: "starting" });
    sink.onNotice?.(sourceText("Agentprosessen stoppet. Starter den på nytt…"));
    await this.run(workspace, request, sink, signal);
  }

  private async run(workspace: Workspace, request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal): Promise<void> {
    let client = workspace.client;
    let scrub: EnvScrub | undefined;
    try {
      if (!client || client.signal.aborted) {
        await client?.close();
        signal.throwIfAborted();
        scrub = this.options.scrub();
        const env = sanitizedChildEnv(this.adapter.env, scrub);
        const command = (await this.resolveCommand(env, signal))?.file;
        if (!command) {
          throw new DriverError({
            kind: "not-installed", message: sourceText("Fant ikke agentens program. Fullfør oppsettet."),
            retryable: false, action: "setup",
          });
        }
        signal.throwIfAborted();
        client = workspace.client = new AcpClient({
          command, args: this.args, cwd: request.cwd, env: await this.spawnEnv(command, env, signal), scrub,
          dataDir: this.options.dataDir, commandTimeoutMs: this.options.commandTimeoutMs,
          onPeerInfo: (peer) => this.updatePeer(peer), inputIncludesCache: this.adapter.inputIncludesCache,
        });
        await client.start(signal);
      }
      const cap = this.options.permissionCap?.(request.threadId) ?? null;
      const mcp = await this.options.mcpServers?.(request, cap) ?? [];
      signal.throwIfAborted();
      await client.turn(request, sink, signal, cap, mcp);
    } catch (error) {
      // Without an acknowledgement the peer may still be handling the request.
      await client?.close().catch(() => undefined);
      if (workspace.client === client) workspace.client = undefined;
      if (signal.aborted || (error instanceof DriverError && error.failure.detail)) throw error;
      // Startup and session negotiation fail before client.turn() can classify the prompt outcome.
      const redaction = new RunRedaction();
      for (const value of (scrub ?? this.options.scrub()).values) redaction.add(value);
      for (const [name, value] of Object.entries(this.adapter.env ?? {})) {
        if (/key|token|secret|password|passwd|credential/i.test(name)) redaction.add(value);
      }
      const failure = classifyDriverFailure(error, {
        stderrTail: client?.stderrTail(), redact: (value) => redaction.text(value),
        aborted: signal.aborted, startedOutput: false,
      });
      if (error instanceof DriverError && failure === error.failure) throw error;
      throw new DriverError(failure, { cause: error });
    }
    // A prompt that acknowledged cancellation leaves the connection reusable.
    signal.throwIfAborted();
  }

  // The app's managed install of a bare command (what «Oppdater» installs) comes first, then PATH.
  private async resolveCommand(env: Record<string, string>, signal: AbortSignal): Promise<{ name: string; file: string } | undefined> {
    const names = [this.adapter.command, ...this.adapter.fallbackCommands ?? []];
    const home = this.options.harnessHome;
    if (home) {
      for (const name of names.filter((name) => name && !/[/\\\0]/.test(name))) {
        const file = await findExecutable(managedHarnessFile(name, home, env), undefined, signal);
        if (file) return { name, file };
      }
    }
    for (const name of names) {
      const file = await findExecutable(name, env.PATH, signal);
      if (file) return { name, file };
    }
  }

  // A managed install keeps its CLI next to the adapter (setup installs both into one prefix).
  private async spawnEnv(command: string, env: Record<string, string>, signal: AbortSignal): Promise<Record<string, string>> {
    const extra: Record<string, string> = { ...this.adapter.env };
    const home = this.options.harnessHome;
    const managed = home && this.resolvedManaged(command, env, home);
    if (managed) extra.PATH = [path.dirname(command), extra.PATH ?? env.PATH].filter(Boolean).join(path.delimiter);
    const cli = this.adapter.cliPath;
    if (cli && !extra[cli.env] && !env[cli.env]) {
      const file = (managed ? await findExecutable(path.join(path.dirname(command), cli.binary), undefined, signal) : undefined) ??
        (home ? await findExecutable(managedHarnessFile(cli.binary, home, env), undefined, signal) : undefined) ??
        await findExecutable(cli.binary, env.PATH, signal);
      if (file) extra[cli.env] = file;
    }
    return extra;
  }

  private resolvedManaged(command: string, env: Record<string, string>, home: string): boolean {
    return [this.adapter.command, ...this.adapter.fallbackCommands ?? []].some((name) =>
      !!name && !/[/\\\0]/.test(name) && managedHarnessFile(name, home, env) === command);
  }

  async verify(signal: AbortSignal): Promise<DriverVerification> {
    const scrub = this.options.scrub();
    const env = sanitizedChildEnv(this.adapter.env, scrub);
    const command = (await this.resolveCommand(env, signal))?.file;
    if (!command) return { ok: false, modelCount: 0, error: "The configured ACP adapter executable is unavailable" };
    // A neutral folder: the check must not read or change a project.
    const cwd = await mkdtemp(path.join(tmpdir(), "ad-acp-verify-"));
    const client = new AcpClient({
      command, args: this.args, cwd, env: await this.spawnEnv(command, env, signal), scrub,
      dataDir: this.options.dataDir, commandTimeoutMs: this.options.commandTimeoutMs,
      onPeerInfo: (peer) => this.updatePeer(peer), inputIncludesCache: this.adapter.inputIncludesCache,
    });
    const stop = () => void client.close().catch(() => undefined);
    signal.addEventListener("abort", stop, { once: true });
    try {
      await client.start(signal);
      const result = await client.verify(cwd, signal, this.adapter.verifySession !== false);
      const modelCount = result.models || (this.peer.models?.length ?? 0);
      if (result.needsAuth) return { ok: false, modelCount: 0, version: this.peer.version ?? null, needsAuth: true };
      if (this.adapter.verifySession !== false) this.updatePeer({ authState: "ready" });
      return { ok: true, modelCount, version: this.peer.version ?? null };
    } catch (error) {
      signal.throwIfAborted();
      return { ok: false, modelCount: 0, version: this.peer.version ?? null, error: (error as Error).message.slice(0, 500) };
    } finally {
      signal.removeEventListener("abort", stop);
      await client.close().catch(() => undefined);
      await rm(cwd, { recursive: true, force: true });
    }
  }

  clearAuthState(): void {
    if (this.peer.authState !== "needs-auth") return;
    const { authState: _, ...peer } = this.peer;
    this.peer = peer;
    this.options.availabilityChanged?.();
  }

  private updatePeer(update: AcpPeerInfo): void {
    const peer = { ...this.peer, ...update, capabilities: { ...this.peer.capabilities, ...update.capabilities } };
    if (JSON.stringify(peer) === JSON.stringify(this.peer)) return;
    this.peer = peer;
    this.options.availabilityChanged?.();
  }

  async cancel(threadId: string): Promise<void> {
    this.runs.get(threadId)?.controller.abort(new DOMException("ACP turn cancelled", "AbortError"));
  }

  async closeSession(threadId: string): Promise<void> {
    const run = this.runs.get(threadId);
    if (run) {
      await this.cancel(threadId);
      await run.work.catch(() => undefined);
    }
    const work = [...this.workspaces].map(async ([cwd, workspace]) => {
      const client = workspace.client;
      if (!client) return;
      try {
        if (await client.closeSession(threadId) && !client.hasSessions && !workspace.pending) await this.retire(cwd, workspace);
      } catch {
        // If the peer advertised close but did not finish it, reap it once no turns are waiting.
        if (!workspace.pending) await this.retire(cwd, workspace);
      }
    });
    await Promise.all(work);
  }

  close(): Promise<void> { return this.closeAll(); }

  /** Retires every adapter process without a waiting turn; the next turn starts the updated one. */
  async closeIdleSessions(): Promise<void> {
    await Promise.all([...this.workspaces].filter(([, workspace]) => !workspace.pending)
      .map(([cwd, workspace]) => this.retire(cwd, workspace)));
  }

  closeAll(): Promise<void> {
    this.closing ??= (async () => {
      this.lifetime.abort(new Error("ACP driver closed"));
      const retired = [...this.workspaces].map(([cwd, workspace]) => this.retire(cwd, workspace));
      await Promise.allSettled([...retired, ...this.retiring.values(), ...[...this.runs.values()].map(({ work }) => work)]);
    })();
    return this.closing;
  }

  private retire(cwd: string, workspace: Workspace): Promise<void> {
    if (this.workspaces.get(cwd) !== workspace) return Promise.resolve();
    this.workspaces.delete(cwd);
    clearTimeout(workspace.idle);
    const closing = (workspace.client?.close() ?? Promise.resolve()).finally(() => {
      if (this.retiring.get(cwd) === closing) this.retiring.delete(cwd);
    });
    this.retiring.set(cwd, closing);
    return closing;
  }
}
