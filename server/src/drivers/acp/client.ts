import { renderTranscript } from "../../agent/context.ts";
import { RunRedaction } from "../../agent/redact.ts";
import { JsonRpcError, JsonRpcStdioTransport, type JsonRpcStdioOptions } from "../../rpc/jsonrpc-stdio.ts";
import { sourceText } from "../../../../shared/i18n.ts";
import type { DriverAuthState, DriverCapabilities, DriverModelInfo, PermissionMode } from "../../../../shared/protocol.ts";
import { classifyDriverFailure, DriverError } from "../failure.ts";
import type { DriverEventSink, DriverToolFinish, DriverTurnRequest } from "../types.ts";
import { AcpCallbacks, list, record, registerCallbacks } from "./callbacks.ts";
import { SessionGrants } from "./grants.ts";
import {
  applySessionConfig, configOption, configSelections, modeIds, reasoningStepsFor, selections, sessionInfo, setLiveMode, text, type AcpSession,
} from "./session-config.ts";
import { AcpTerminals } from "./terminal.ts";
import { agentTerminalHub } from "./terminal-hub.ts";
import {
  applyReplaySessionUpdate, applySessionUpdate, restoreReplaySession, sessionUpdateState,
  type AcpSessionMetadata, type AcpToolTrack,
} from "./updates.ts";
import { reportAcpUsage } from "./usage.ts";

const PROTOCOL_VERSION = 1;
const CANCEL_GRACE_MS = 1500;
const PROMPT_TIMEOUT_MS = 60 * 60 * 1000;
const AUTH_REQUIRED = -32000;

export interface AcpPeerInfo {
  version?: string;
  authState?: DriverAuthState;
  models?: DriverModelInfo[];
  capabilities?: Partial<DriverCapabilities>;
}

export type AcpMcpServer =
  | { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }
  | { type: "http"; name: string; url: string; headers: Array<{ name: string; value: string }> };

interface Options extends JsonRpcStdioOptions {
  dataDir: string;
  commandTimeoutMs: number;
  onPeerInfo(info: AcpPeerInfo): void;
  /** OpenAI and Gemini count cached tokens inside inputTokens; Anthropic and OpenCode do not. */
  inputIncludesCache?: boolean;
}

interface PromptTurn {
  session: AcpSession;
  signal: AbortSignal;
  sink: DriverEventSink;
  callbacks: AcpCallbacks;
  cwd: string;
  tools: Map<string, AcpToolTrack>;
  terminalTools: Map<string, string>;
  startedOutput: boolean;
  linkTerminal(terminalId: string, toolCallId: string): void;
  markOutput(): void;
}

export class AcpClient {
  private readonly rpc: JsonRpcStdioTransport;
  private readonly redaction = new RunRedaction();
  private readonly sessions = new Map<string, AcpSession>();
  private readonly grants = new SessionGrants();
  private readonly modeRestrictions = new WeakMap<AcpSession, PermissionMode | "plan">();
  private readonly options: Options;
  private capabilities: Record<string, unknown> = {};
  private authMethods: unknown[] = [];
  private authAttempted = false;
  private active?: PromptTurn;
  private opening?: { expectedId?: string; sessions: Map<string, AcpSessionMetadata> };

  constructor(options: Options) {
    this.options = options;
    this.rpc = new JsonRpcStdioTransport(options);
    for (const value of options.scrub?.values ?? []) this.redaction.add(value);
    for (const [name, value] of Object.entries(options.env ?? {})) {
      if (/key|token|secret|password|passwd|credential/i.test(name)) this.redaction.add(value);
    }
    registerCallbacks(this.rpc, (sessionId, cancellable) => {
      const turn = this.active;
      // A permission request that arrives after cancellation still gets the cancelled outcome ACP expects.
      if (!turn || turn.session.id !== sessionId || (turn.signal.aborted && !cancellable)) throw new JsonRpcError(-32002, "No active ACP session");
      return turn.callbacks;
    });
    this.rpc.onNotification("session/update", (params) => this.update(record(params)));
  }

  get signal(): AbortSignal { return this.rpc.signal; }
  get hasSessions(): boolean { return this.sessions.size > 0; }
  get pid(): number | undefined { return this.rpc.pid; }
  stderrTail(): string { return this.rpc.tail(); }

  async start(signal: AbortSignal): Promise<void> {
    await this.rpc.start();
    const result = record(await this.rpc.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    }, { signal }));
    if (result.protocolVersion !== PROTOCOL_VERSION) throw new Error("The agent does not support ACP protocol version 1");
    this.capabilities = record(result.agentCapabilities);
    this.authMethods = list(result.authMethods);
    const version = text(record(result.agentInfo).version)?.slice(0, 160);
    this.options.onPeerInfo({
      version: version && this.redaction.text(version),
      capabilities: { resumeSession: this.capabilities.loadSession === true },
    });
  }

  async turn(request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal, permissionCap: PermissionMode | null,
    servers: AcpMcpServer[]): Promise<void> {
    const { session, created } = await this.openSession(request, servers, signal);
    const previous = this.sessions.get(request.threadId);
    if (previous && previous.id !== session.id) this.grants.clear(previous.id);
    this.sessions.set(request.threadId, session);
    const restriction = request.planMode ? "plan" : permissionCap;
    if (restriction) this.modeRestrictions.set(session, restriction);
    else this.modeRestrictions.delete(session);
    if (request.externalSessionId !== session.id) sink.onExternalSessionId(session.id);
    await applySessionConfig(this.rpc, session, request, permissionCap, signal);
    sink.onSessionState?.({ sessionId: session.id, resumed: !created, ...sessionUpdateState(session) });

    const prompt = this.promptBlocks(request, created);
    const finished = new AbortController();
    const callbackSignal = AbortSignal.any([signal, this.rpc.signal, finished.signal]);
    const terminalTools = new Map<string, string>();
    // ── [T15] terminal link ──
    const terminalOutput = new Map<string, {
      redact: ReturnType<RunRedaction["stream"]>;
      buffered: string;
      exited: boolean;
      timer?: NodeJS.Timeout;
    }>();
    const releasedUnlinked = new Set<string>();
    const pendingToolFinishes = new Map<string, DriverToolFinish>();
    const flushTerminal = (terminalId: string) => {
      const output = terminalOutput.get(terminalId);
      const toolCallId = terminalTools.get(terminalId);
      if (!output || !toolCallId) return;
      clearTimeout(output.timer);
      output.timer = undefined;
      const chunk = output.buffered;
      output.buffered = "";
      if (chunk) sink.onToolOutput(toolCallId, chunk);
    };
    const finishTool = (toolCallId: string) => {
      const tool = pendingToolFinishes.get(toolCallId);
      if (!tool) return;
      for (const [terminalId, linkedToolId] of terminalTools) {
        if (linkedToolId === toolCallId && !terminalOutput.get(terminalId)?.exited) return;
      }
      pendingToolFinishes.delete(toolCallId);
      sink.onToolFinish(tool);
    };
    const terminals = new AcpTerminals(this.options.commandTimeoutMs, {
      onCreate: (terminal) => {
        agentTerminalHub.register(request.threadId, terminal, (value) => this.redaction.text(value), this.redaction.stream());
        terminalOutput.set(terminal.metadata.id, { redact: this.redaction.stream(), buffered: "", exited: false });
      },
      onData: (terminalId, chunk) => {
        const output = terminalOutput.get(terminalId);
        if (!output) return;
        const safe = output.redact(chunk);
        if (!safe) return;
        output.buffered += safe;
        if (terminalTools.has(terminalId)) {
          output.timer ??= setTimeout(() => flushTerminal(terminalId), 100).unref();
        } else {
          output.buffered = output.buffered.slice(-64 * 1024);
        }
      },
      onExit: (terminalId) => {
        const output = terminalOutput.get(terminalId);
        if (!output) return;
        output.buffered += output.redact("", true);
        output.exited = true;
        flushTerminal(terminalId);
        const toolCallId = terminalTools.get(terminalId);
        if (toolCallId) finishTool(toolCallId);
      },
      onRelease: (terminalId) => {
        if (terminalTools.delete(terminalId)) {
          terminalOutput.delete(terminalId);
        } else if (terminalOutput.has(terminalId)) {
          releasedUnlinked.add(terminalId);
          if (releasedUnlinked.size > 10) {
            const oldest = releasedUnlinked.values().next().value!;
            releasedUnlinked.delete(oldest);
            terminalOutput.delete(oldest);
          }
        }
      },
    });
    const callbacks = new AcpCallbacks({
      request, sink, signal: callbackSignal, permissionCap, dataDir: this.options.dataDir,
      scrub: this.options.scrub ?? { names: [], values: [] }, terminals,
      grants: this.grants, redaction: this.redaction,
    });
    signal.throwIfAborted();
    const activeTurn: PromptTurn = {
      session,
      // The terminal listener runs after the normal tool update, so the tool card already exists.
      sink: { ...sink, onToolFinish: (tool) => { pendingToolFinishes.set(tool.id, tool); } },
      signal: callbackSignal,
      callbacks,
      cwd: request.cwd,
      tools: new Map(),
      terminalTools,
      startedOutput: false,
      linkTerminal: (terminalId, toolCallId) => {
        if (!terminalOutput.has(terminalId) || terminalTools.has(terminalId)) return;
        terminalTools.set(terminalId, toolCallId);
        flushTerminal(terminalId);
        if (releasedUnlinked.delete(terminalId)) {
          terminalTools.delete(terminalId);
          terminalOutput.delete(terminalId);
        }
      },
      markOutput: () => { activeTurn.startedOutput = true; },
    };
    this.active = activeTurn;
    const offTerminalUpdates = this.rpc.onNotification("session/update", (params) => {
      const { sessionId, update } = record(params);
      if (callbackSignal.aborted || sessionId !== session.id) return;
      const change = record(update);
      if (change.sessionUpdate !== "tool_call" && change.sessionUpdate !== "tool_call_update") return;
      const toolCallId = text(change.toolCallId);
      const tool = toolCallId && activeTurn.tools.get(toolCallId);
      if (!toolCallId || !tool || (tool.done && !pendingToolFinishes.has(toolCallId))) return;
      for (const content of list(change.content)) {
        const block = record(content);
        if (block.type === "terminal" && typeof block.terminalId === "string") activeTurn.linkTerminal(block.terminalId, toolCallId);
      }
      finishTool(toolCallId);
    });
    finished.signal.addEventListener("abort", () => {
      offTerminalUpdates();
      for (const terminalId of terminalTools.keys()) flushTerminal(terminalId);
    }, { once: true });
    const costBefore = session.costUsd;
    let cancelTimer: NodeJS.Timeout | undefined;
    const cancel = () => {
      terminals.stopAll();
      void this.rpc.notify("session/cancel", { sessionId: session.id }).catch(() => undefined);
      cancelTimer = setTimeout(() => void this.close(), CANCEL_GRACE_MS).unref();
    };
    signal.addEventListener("abort", cancel, { once: true });
    // ── [T04] turn outcome ──
    try {
      const result = record(await this.rpc.request("session/prompt", { sessionId: session.id, prompt }, { timeoutMs: PROMPT_TIMEOUT_MS }));
      if (!signal.aborted) {
        switch (result.stopReason) {
          case "max_tokens":
          case "max_turn_requests":
            sink.onStopReason?.(result.stopReason);
            sink.onNotice?.(sourceText("Agenten stoppet fordi svaret ble for langt."));
            break;
          case "refusal":
            sink.onStopReason?.("refusal");
            throw new DriverError({
              kind: "refused", message: sourceText("Agenten avslo forespørselen."), retryable: false,
            });
          case "cancelled":
            sink.onStopReason?.("cancelled");
            throw new DriverError({
              kind: "agent-cancelled", message: sourceText("Agenten avbrøt turen."), retryable: false, action: "retry",
            });
          case "end_turn":
            sink.onStopReason?.("end_turn");
            break;
        }
        reportAcpUsage(record(result.usage), sink, session, costBefore, {
          inputIncludesCache: this.options.inputIncludesCache,
          redaction: this.redaction,
        });
        this.reportSession(session);
      }
    } catch (error) {
      if (signal.aborted && error instanceof JsonRpcError && error.code === -32800) return;
      if (signal.aborted) throw error;
      if (error instanceof JsonRpcError && error.code === AUTH_REQUIRED) throw this.loginRequired();
      const failure = classifyDriverFailure(error, {
        stderrTail: this.redaction.text(this.stderrTail()),
        redact: (value) => this.redaction.text(value),
        aborted: signal.aborted,
        startedOutput: activeTurn.startedOutput,
      });
      throw new DriverError(failure, { cause: error });
    } finally {
      this.active = undefined;
      finished.abort();
      clearTimeout(cancelTimer);
      signal.removeEventListener("abort", cancel);
      await terminals.close();
    }
  }

  private async openSession(request: DriverTurnRequest, servers: AcpMcpServer[], signal: AbortSignal) {
    const http = record(this.capabilities.mcpCapabilities).http === true;
    const mcpServers = servers.filter((server) => !("type" in server) || http);
    const mcpKey = JSON.stringify(mcpServers);
    const { cwd, externalSessionId } = request;
    const cached = this.sessions.get(request.threadId);
    const params = { cwd, mcpServers };
    const open = async (method: "session/load" | "session/new", expectedId?: string) => {
      const opening = { expectedId, sessions: new Map<string, AcpSessionMetadata>() };
      this.opening = opening;
      try {
        const result = record(await this.rpc.request(method, { ...params, ...(expectedId && { sessionId: expectedId }) }, { signal }));
        const id = expectedId ?? text(result.sessionId);
        if (!id || id.length > 4096 || id.includes("\0")) throw new Error("The ACP agent returned an invalid session ID");
        const session = sessionInfo(id, mcpKey, expectedId ? { ...cached, ...result } : result);
        const replay = opening.sessions.get(id);
        if (replay) restoreReplaySession(session, replay);
        return session;
      } finally {
        this.opening = undefined;
      }
    };
    const load = async () => {
      // A session this process already holds stays live between turns. Loading it again would
      // replay its history and make some adapters start a second copy of the agent.
      if (cached && cached.id === externalSessionId && cached.mcpKey === mcpKey) return { session: cached, created: false };
      if (externalSessionId && this.capabilities.loadSession === true) {
        try {
          // ACP replays history during load. Only an active prompt can emit live Runner events.
          return { session: await open("session/load", externalSessionId), created: false };
        } catch (error) {
          // Adapters report a stale or unknown session with different codes. The peer answered, so
          // the connection is fine: start a new session that gets the local history instead.
          if (!(error instanceof JsonRpcError) || error.code === AUTH_REQUIRED) throw error;
          if (error.code === -32601) {
            this.capabilities.loadSession = false;
            this.options.onPeerInfo({ capabilities: { resumeSession: false } });
          }
        }
      }
      return { session: await open("session/new"), created: true };
    };

    let result: Awaited<ReturnType<typeof load>>;
    try {
      result = await load();
    } catch (error) {
      if (!(error instanceof JsonRpcError) || error.code !== AUTH_REQUIRED) throw error;
      const method = this.authMethods.map(record).find((item) =>
        (item.type === undefined || item.type === "agent") && typeof item.id === "string" && item.id);
      if (!method || this.authAttempted) throw this.loginRequired();
      this.authAttempted = true;
      try {
        await this.rpc.request("authenticate", { methodId: method.id }, { signal, timeoutMs: 120_000 });
        result = await load();
      } catch {
        signal.throwIfAborted();
        throw this.loginRequired();
      }
    }
    this.reportSession(result.session);
    return result;
  }

  private loginRequired(): DriverError {
    this.options.onPeerInfo({ authState: "needs-auth" });
    return new DriverError({
      kind: "auth", message: sourceText("Agenten krever innlogging. Logg inn og prøv igjen."),
      retryable: false, action: "login",
    });
  }

  private reportSession(session: AcpSession): void {
    const option = configOption(session, "model");
    const models = option ? configSelections(option) : selections(session.models.availableModels, "modelId");
    const reasoningSteps = reasoningStepsFor(session.configOptions);
    this.options.onPeerInfo({
      authState: "ready",
      models: models.map(({ id, name, description }) => ({
        id, name: this.redaction.text(name), description: description === undefined ? undefined : this.redaction.text(description),
        reasoningSteps,
      })).filter(({ id }) => this.redaction.text(id) === id),
      capabilities: { multiModel: models.length > 0 },
    });
  }

  private promptBlocks(request: DriverTurnRequest, created: boolean) {
    // Runner already resolves text attachments into the prompt, including uploads and thread excerpts.
    const blocks: Array<Record<string, unknown>> = [];
    if (request.planMode) blocks.push({ type: "text", text: "Work in plan mode. Inspect and propose a plan without editing files or running commands." });
    if (created && request.history.length) {
      const history = renderTranscript([...request.history]).slice(-48_000);
      if (history) blocks.push({ type: "text", text: `Previous conversation for context:\n\n${history}` });
    }
    if (request.text || !request.images?.length) blocks.push({ type: "text", text: request.text });
    if (request.images?.length && record(this.capabilities.promptCapabilities).image !== true) {
      throw new Error("This ACP agent does not support image attachments");
    }
    for (const { image } of request.images ?? []) {
      blocks.push({ type: "image", mimeType: image.mime, data: image.base64 });
    }
    return blocks;
  }

  private update(params: Record<string, unknown>): void {
    const { sessionId, update } = params;
    const turn = this.active;
    if (turn) {
      if (!turn.signal.aborted && turn.session.id === sessionId) applySessionUpdate(turn, update);
      return;
    }
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 4096 || sessionId.includes("\0")) return;
    const opening = this.opening;
    if (opening && (opening.expectedId === undefined || opening.expectedId === sessionId)) {
      const existing = opening.sessions.get(sessionId);
      if (existing || opening.sessions.size < 16) {
        const replay = existing ?? { modes: {} };
        if (applyReplaySessionUpdate(replay, update)) opening.sessions.set(sessionId, replay);
      }
      return;
    }
    for (const session of this.sessions.values()) {
      if (session.id === sessionId) applyReplaySessionUpdate(session, update);
    }
  }

  /**
   * Step 3 of setup: a session with no tools, no prompt and no login attempt. Client callbacks are
   * refused because no turn is active. Some agents (Gemini) open their login from session/new, so
   * those are only initialized.
   */
  async verify(cwd: string, signal: AbortSignal, openSession: boolean): Promise<{ models: number; needsAuth: boolean }> {
    if (!openSession) return { models: 0, needsAuth: false };
    try {
      const result = record(await this.rpc.request("session/new", { cwd, mcpServers: [] }, { signal }));
      const id = text(result.sessionId);
      if (!id) throw new Error("The ACP agent returned an invalid session ID");
      const session = sessionInfo(id, "[]", result);
      this.reportSession(session);
      const option = configOption(session, "model");
      return { models: (option ? configSelections(option) : selections(session.models.availableModels, "modelId")).length, needsAuth: false };
    } catch (error) {
      if (error instanceof JsonRpcError && error.code === AUTH_REQUIRED) {
        this.options.onPeerInfo({ authState: "needs-auth" });
        return { models: 0, needsAuth: true };
      }
      throw error;
    }
  }

  async closeSession(threadId: string): Promise<boolean> {
    const session = this.sessions.get(threadId);
    if (!session) return false;
    this.sessions.delete(threadId);
    this.grants.clear(session.id);
    if (record(this.capabilities.sessionCapabilities).close && !this.rpc.signal.aborted) {
      await this.rpc.request("session/close", { sessionId: session.id }, { timeoutMs: 1000 });
    }
    return true;
  }

  close(): Promise<void> {
    this.grants.clearAll();
    return this.rpc.close();
  }

  async setMode(threadId: string, modeId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const session = this.sessions.get(threadId);
    if (!session) throw new DOMException("No live ACP session for this thread", "NotFoundError");
    const restriction = this.modeRestrictions.get(session);
    const allowed = restriction === "plan" ? modeIds.plan
      : restriction === "ask" ? [...modeIds.plan, ...modeIds.ask]
      : restriction === "accept-edits" ? [...modeIds.plan, ...modeIds.ask, ...modeIds["accept-edits"]]
      : undefined;
    if (allowed && !allowed.includes(modeId.toLowerCase())) {
      throw new Error("The ACP mode is incompatible with this thread’s permissions");
    }
    await setLiveMode(this.rpc, session, modeId, signal);
    this.reportSession(session);
  }
}
