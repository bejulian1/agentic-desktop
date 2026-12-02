import { execFile } from "node:child_process";
import { accessSync, constants, closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { sourceText } from "../../../../shared/i18n.ts";
import type { AcpSlashCommand, DriverAvailability, DriverCapabilities, DriverModelInfo } from "../../../../shared/protocol.ts";
import { renderTranscript } from "../../agent/context.ts";
import type { EnvScrub } from "../../env.ts";
import { sanitizedChildEnv } from "../../rpc/jsonrpc-stdio.ts";
import { managedHarnessFile } from "../../updates/npm-harness.ts";
import type { AgentDriver, DriverEventSink, DriverPrompt, DriverTurnRequest, DriverTurnResult, DriverVerification } from "../types.ts";
import { PiRpcClient, model, record, type PiRecord } from "./client.ts";
import { parsePiCompact, piCommands } from "./commands.ts";
import { dialogId } from "./extension-ui.ts";
import { PiTurn } from "./turn.ts";

const exec = promisify(execFile);
const IDLE_TTL_MS = 5 * 60_000;
const PROBE_TIMEOUT_MS = 2500;
const MODEL_LIST_FLAGS = ["--offline", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--list-models"];

export interface PiAgentDriverOptions {
  command?: string;
  /** Arguments prepended to Pi flags, e.g. the script path when command is Node. */
  args?: readonly string[];
  env?: Record<string, string>;
  scrub?: () => EnvScrub;
  idleTtlMs?: number;
  commandTimeoutMs?: number;
  /** Home of the app's managed harness installs (updates/npm-harness.ts); an updated Pi there wins over PATH. */
  harnessHome?: string;
}

interface Session {
  client: PiRpcClient;
  cwd: string;
  externalId: string | null;
  commands?: AcpSlashCommand[];
  turn?: PiTurn;
  idle?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
}

/**
 * Resume only a Pi session file recorded for this working directory. Pi resolves any other
 * `--session` value itself: relative paths against cwd, bare IDs by prefix across every project,
 * where a match elsewhere asks y/N on stdin, the RPC channel. Those start fresh with replayed history.
 */
function resumable(id: string | null, cwd: string): string | null {
  if (!id || !path.isAbsolute(id) || path.extname(id) !== ".jsonl") return null;
  let file: number | undefined;
  try {
    file = openSync(id, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(file).isFile()) return null;
    const bytes = Buffer.alloc(16 * 1024);
    const size = readSync(file, bytes);
    const lf = bytes.subarray(0, size).indexOf(0x0a);
    if (lf === -1) return null;
    const header = record(JSON.parse(bytes.subarray(0, lf).toString("utf8")));
    return header?.type === "session" && header.cwd === cwd ? id : null;
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

function modelList(stdout: string): DriverModelInfo[] | null {
  const lines = stdout.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n");
  const header = lines.findIndex((line) => /^provider\s+model\s+context\b/i.test(line.trim()));
  if (header === -1) return lines.some((line) => /^No models available\b/i.test(line)) ? [] : null;
  return lines.slice(header + 1).flatMap((line) => {
    const [provider, id] = line.trim().split(/\s+/);
    return provider && id ? [{ id: `${provider}/${id}`, name: id }] : [];
  });
}

function sessionId(state: PiRecord): string | undefined {
  return [state.sessionFile, state.sessionPath, state.sessionId].find((item): item is string => typeof item === "string" && !!item);
}

export class PiAgentDriver implements AgentDriver {
  readonly id = "pi";
  readonly kind: "pi" = "pi";
  readonly name = "Pi";
  readonly capabilities: DriverCapabilities = {
    streaming: true, thinking: true, planMode: false, steer: true,
    resumeSession: true, mcpForwarding: false, multiModel: true,
  };

  private readonly options: PiAgentDriverOptions;
  private readonly sessions = new Map<string, Session>();
  private readonly running = new Set<string>();
  private closing?: Promise<void>;

  constructor(options: PiAgentDriverOptions = {}) {
    this.options = options;
  }

  discover(signal: AbortSignal): Promise<DriverAvailability> {
    return this.probe(signal);
  }

  async probe(signal: AbortSignal): Promise<DriverAvailability> {
    const { id, kind, name, capabilities } = this;
    const base = { id, kind, name, capabilities, checkedAt: Date.now(), models: [] };
    let installed = false;
    let version: string | undefined;
    let scratch: string | undefined;
    try {
      const { command, args, env, scrub } = this.processOptions();
      const environment = sanitizedChildEnv({ ...env, PI_OFFLINE: "1" }, scrub);
      const options = { cwd: tmpdir(), env: environment,
        signal, timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL" as const, maxBuffer: 1024 * 1024, windowsHide: true };
      const versionCheck = exec(command, [...args, "--version"], options);
      installed = versionCheck.child.pid !== undefined;
      const reported = await versionCheck;
      version = reported.stdout.match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0];
      // Even offline Pi can initialize or migrate its auth and catalog files when listing models.
      // Run the listing against a private snapshot, without settings that could load packages.
      const home = environment.HOME ?? environment.USERPROFILE ?? homedir();
      const agentDirFlag = args.lastIndexOf("--agent-dir");
      const configuredDir = agentDirFlag === -1 ? environment.PI_CODING_AGENT_DIR : args[agentDirFlag + 1];
      const agentDir = path.resolve(configuredDir?.replace(/^~(?=[/\\]|$)/, home) || path.join(home, ".pi", "agent"));
      scratch = await mkdtemp(path.join(tmpdir(), "ad-pi-discover-"));
      for (const file of ["auth.json", "models.json", "models-store.json"]) {
        signal.throwIfAborted();
        await copyFile(path.join(agentDir, file), path.join(scratch, file)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      const probeArgs = args.filter((arg, index) => arg !== "--agent-dir" && args[index - 1] !== "--agent-dir");
      const listing = await exec(command, [...probeArgs, ...MODEL_LIST_FLAGS], {
        ...options, cwd: scratch, env: { ...environment, PI_CODING_AGENT_DIR: scratch },
      });
      const models = modelList(listing.stdout);
      if (models === null) throw new Error("Invalid model listing");
      return { ...base, installed, version, command, models, authState: models.length ? "ready" : "needs-auth",
        ...(!models.length && { authHint: "Sign in to a model provider in Pi." }) };
    } catch (error) {
      signal.throwIfAborted();
      if (!installed && (error as NodeJS.ErrnoException).code === "ENOENT") {
        return { ...base, installed, authState: "not-installed" };
      }
      return { ...base, installed, version, authState: "error", error: version ? "Could not list Pi models" : "Could not read the Pi version" };
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }

  async startTurn(request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal): Promise<DriverTurnResult> {
    signal.throwIfAborted();
    const { threadId } = request;
    if (this.closing) throw new Error("Pi driver is closed");
    if (this.running.has(threadId)) throw new Error("Pi already has an active turn in this thread");
    this.running.add(threadId);
    let session = this.sessions.get(threadId);
    let keepSession = false;
    const stop = () => { void session?.turn?.cancel().catch(() => undefined); };
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (session && (session.closing || session.client.signal.aborted || session.cwd !== request.cwd ||
        session.externalId !== request.externalSessionId)) {
        await this.closeSession(threadId);
        session = undefined;
      }
      signal.throwIfAborted();
      if (this.closing) throw new Error("Pi driver is closed");

      const fresh = !session;
      session ??= this.openSession(request);
      clearTimeout(session.idle);
      const { client } = session;
      const turn = new PiTurn(client, sink);
      session.turn = turn;
      const resumed = session.externalId !== null;
      if (fresh) await client.start();
      const state = await client.getState(signal);
      const externalId = sessionId(state) ?? null;
      if (session.externalId !== externalId || request.externalSessionId !== externalId) sink.onExternalSessionId(externalId);
      session.externalId = externalId;
      turn.syncContext(state.contextUsage);
      if (request.modelId) await this.selectModel(client, request.modelId, state, signal);
      if (request.reasoning !== null) {
        const level = request.reasoning === "none" ? "off" : request.reasoning;
        if (level !== state.thinkingLevel) await client.setThinkingLevel(level, signal);
      }

      // The command list only feeds the palette. A failed lookup must not fail the user's turn;
      // the next turn asks again. A crashed process still fails here and is explained below.
      let commands = session.commands;
      if (!commands) {
        try {
          commands = session.commands = await piCommands(client, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (client.signal.aborted) throw error;
          commands = [];
        }
      }
      sink.onSessionState?.({ commands, sessionId: externalId, resumed, phase: "running" });
      const compact = parsePiCompact(request.text);
      if (compact) {
        await turn.compact(compact.instructions, signal);
        signal.throwIfAborted();
        sink.onNotice?.(sourceText("Samtalen er komprimert."));
      } else {
        const commandName = /^\/([^\s]+)/.exec(request.text)?.[1];
        const slashCommand = commandName && commands.some(({ name }) => name === commandName);
        const history = fresh && !resumed && !slashCommand ? renderTranscript([...request.history]).slice(-32_000) : "";
        const prompt = history ? { ...request, text: `Previous conversation:\n${history}\n\nNew message:\n${request.text}` } : request;
        await turn.run(prompt, signal);
      }
      const stats = await client.getSessionStats(AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]))
        .catch(() => undefined);
      signal.throwIfAborted();
      turn.syncContext(stats?.contextUsage);
      const latestId = stats && sessionId(stats);
      if (latestId && latestId !== session.externalId) {
        sink.onExternalSessionId(latestId);
        session.externalId = latestId;
      }
      keepSession = !client.signal.aborted && !session.closing;
      sink.onSessionState?.({ phase: "idle", sessionId: session.externalId });
      return { externalSessionId: session.externalId };
    } catch (error) {
      if (!signal.aborted) sink.onSessionState?.({ phase: "closed" });
      throw signal.aborted ? error : session?.turn?.explain(error) ?? error;
    } finally {
      signal.removeEventListener("abort", stop);
      try {
        if (session && this.sessions.get(threadId) === session) {
          session.turn?.closeDialogs();
          if (keepSession) {
            session.turn = undefined;
            session.idle = setTimeout(() => { void this.closeSession(threadId); }, this.options.idleTtlMs ?? IDLE_TTL_MS);
            session.idle.unref();
          } else {
            await this.closeSession(threadId);
          }
        }
      } finally {
        this.running.delete(threadId);
      }
    }
  }

  async steer(threadId: string, prompt: DriverPrompt, signal: AbortSignal): Promise<void> {
    const turn = this.sessions.get(threadId)?.turn;
    if (!turn) throw new Error("Pi has no active turn in this thread");
    // A manual compaction needs its own turn. Runner keeps rejected steering in the queue.
    if (parsePiCompact(prompt.text)) throw new Error("Pi cannot compact during an active turn");
    await turn.steer(prompt, signal);
  }

  async cancel(threadId: string): Promise<void> {
    if (this.sessions.get(threadId)?.turn) await this.closeSession(threadId);
  }

  async closeSession(threadId: string): Promise<void> {
    const session = this.sessions.get(threadId);
    if (!session) return;
    clearTimeout(session.idle);
    session.closing ??= session.turn?.cancel() ?? session.client.close();
    try {
      await session.closing;
    } finally {
      if (this.sessions.get(threadId) === session) this.sessions.delete(threadId);
    }
  }

  /** Closes the Pi processes between turns, so the next turn runs an updated Pi. */
  async closeIdleSessions(): Promise<void> {
    await Promise.all([...this.sessions].filter(([threadId, session]) => !session.turn && !this.running.has(threadId))
      .map(([threadId]) => this.closeSession(threadId)));
  }

  /**
   * Step 3 of setup: the offline model listing, then Pi's RPC mode in a neutral folder without a
   * saved session, asked only for its models. No prompt is sent.
   */
  async verify(signal: AbortSignal): Promise<DriverVerification> {
    const found = await this.probe(signal);
    if (!found.installed || found.authState !== "ready") {
      return { ok: false, modelCount: found.models.length, version: found.version ?? null, needsAuth: found.authState === "needs-auth", error: found.error };
    }
    const options = this.processOptions();
    const cwd = await mkdtemp(path.join(tmpdir(), "ad-pi-verify-"));
    const client = new PiRpcClient({
      ...options, args: [...options.args, "--mode", "rpc", "--no-session"], cwd, timeoutMs: PROBE_TIMEOUT_MS * 4,
      onEvent: (event) => {
        const id = dialogId(event);
        if (id) void client.respondToExtension(id, { cancelled: true }).catch(() => undefined);
      },
    });
    try {
      await client.start();
      const models = await client.getAvailableModels(signal);
      return { ok: models.length > 0, modelCount: models.length, version: found.version ?? null, needsAuth: !models.length,
        ...(!models.length && { error: "Pi has no models. Sign in with /login." }) };
    } catch (error) {
      signal.throwIfAborted();
      return { ok: false, modelCount: found.models.length, version: found.version ?? null, error: (error as Error).message.slice(0, 500) };
    } finally {
      await client.close().catch(() => undefined);
      await rm(cwd, { recursive: true, force: true });
    }
  }

  closeAll(): Promise<void> {
    this.closing ??= Promise.all([...this.sessions.keys()].map((threadId) => this.closeSession(threadId))).then(() => undefined);
    return this.closing;
  }

  close(): Promise<void> { return this.closeAll(); }

  private openSession(request: DriverTurnRequest): Session {
    const externalId = resumable(request.externalSessionId, request.cwd);
    const options = this.processOptions();
    const args = [...options.args, "--mode", "rpc", ...(externalId ? ["--session", externalId] : [])];
    const client = new PiRpcClient({
      ...options, args, cwd: request.cwd, timeoutMs: this.options.commandTimeoutMs,
      onEvent: (event) => {
        const { turn } = session;
        if (!turn) {
          // Nobody can answer a dialog between turns (e.g. from an agent_settled handler), and Pi
          // would wait on it forever.
          const id = dialogId(event);
          if (id) void client.respondToExtension(id, { cancelled: true }).catch(() => undefined);
          return;
        }
        try {
          turn.handle(event);
        } catch (error) {
          turn.fail(error);
        }
      },
    });
    const session: Session = { client, cwd: request.cwd, externalId };
    this.sessions.set(request.threadId, session);
    return session;
  }

  private processOptions() {
    const command = this.options.command ?? (process.env.AD_PI_COMMAND || this.managedCommand() || "pi");
    let args = this.options.args;
    if (!args && process.env.AD_PI_ARGS) {
      const parsed: unknown = JSON.parse(process.env.AD_PI_ARGS);
      if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
        throw new Error("AD_PI_ARGS must be a JSON array of strings");
      }
      args = parsed;
    }
    return { command, args: args ?? [], env: this.options.env, scrub: this.options.scrub?.() };
  }

  private managedCommand(): string | undefined {
    if (!this.options.harnessHome) return undefined;
    const file = managedHarnessFile("pi", this.options.harnessHome, process.env);
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile() ? file : undefined;
    } catch {
      return undefined;
    }
  }

  private async selectModel(client: PiRpcClient, selected: string, state: PiRecord, signal: AbortSignal): Promise<void> {
    const current = model(state.model);
    if (current && selected === `${current.provider}/${current.id}`) return;
    const models = await client.getAvailableModels(signal);
    const exact = models.find(({ provider, id }) => selected === `${provider}/${id}`);
    const byId = models.filter(({ id }) => id === selected);
    const chosen = exact ?? (byId.length === 1 ? byId[0] : undefined);
    if (!chosen) throw new Error(`Pi model is unavailable or ambiguous: ${selected}`);
    if (current?.provider !== chosen.provider || current.id !== chosen.id) await client.setModel(chosen.provider, chosen.id, signal);
  }
}
