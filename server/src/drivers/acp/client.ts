import { renderTranscript } from "../../agent/context.ts";
import { lowerMode } from "../../agent/permissions.ts";
import { RunRedaction } from "../../agent/redact.ts";
import { JsonRpcError, JsonRpcStdioTransport, type JsonRpcStdioOptions } from "../../rpc/jsonrpc-stdio.ts";
import type { DriverAuthState, DriverCapabilities, DriverModelInfo, PermissionMode } from "../../../../shared/protocol.ts";
import type { DriverEventSink, DriverTurnRequest } from "../types.ts";
import { AcpCallbacks, list, record, registerCallbacks } from "./callbacks.ts";
import { AcpTerminals } from "./terminal.ts";

const PROTOCOL_VERSION = 1;
const CANCEL_GRACE_MS = 1500;
const PROMPT_TIMEOUT_MS = 60 * 60 * 1000;
const AUTH_REQUIRED = -32000;
const modeIds: Record<PermissionMode | "plan", string[]> = {
  plan: ["plan", "plan-mode", "readonly", "read-only"],
  ask: ["default", "ask", "approve", "manual", "approval-required", "suggest", "code"],
  "accept-edits": ["accept-edits", "acceptedits", "auto-edit", "autoedit", "workspace-write"],
  full: ["full", "full-access", "danger-full-access", "bypass-permissions", "bypasspermissions", "yolo"],
};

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

interface Session {
  id: string;
  mcpKey: string;
  modes: Record<string, unknown>;
  models: Record<string, unknown>;
  configOptions: unknown[];
  /** The session's running cost from usage_update, in USD. */
  costUsd?: number;
}

interface PromptTurn {
  session: Session;
  signal: AbortSignal;
  sink: DriverEventSink;
  callbacks: AcpCallbacks;
  tools: Map<string, { output: string; done: boolean }>;
}

function text(value: unknown): string | undefined { return typeof value === "string" ? value : undefined; }

function contentText(value: unknown): string | undefined {
  const { type, text: content } = record(value);
  return type === "text" ? text(content) : undefined;
}

function selections(values: unknown, idKey: string): DriverModelInfo[] {
  return list(values).slice(0, 256).flatMap((value) => {
    const entry = record(value);
    const id = text(entry[idKey]);
    if (!id || id.length > 500 || id.includes("\0")) return [];
    return [{ id, name: text(entry.name)?.slice(0, 500) || id, description: text(entry.description)?.slice(0, 1000) }];
  });
}

function configOption(session: Session, category: string) {
  return session.configOptions.map(record).find((option) =>
    option.category === category && (option.type === "select" || option.type === undefined) && typeof option.id === "string");
}

function configSelections(option: Record<string, unknown>): DriverModelInfo[] {
  return selections(list(option.options).flatMap((value) => record(value).options ?? value), "value");
}

function sessionInfo(id: string, mcpKey: string, value: unknown): Session {
  const result = record(value);
  return { id, mcpKey, modes: record(result.modes), models: record(result.models), configOptions: list(result.configOptions) };
}

export class AcpClient {
  private readonly rpc: JsonRpcStdioTransport;
  private readonly redaction = new RunRedaction();
  private readonly sessions = new Map<string, Session>();
  private readonly options: Options;
  private capabilities: Record<string, unknown> = {};
  private authMethods: unknown[] = [];
  private authAttempted = false;
  private active?: PromptTurn;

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
    this.sessions.set(request.threadId, session);
    if (request.externalSessionId !== session.id) sink.onExternalSessionId(session.id);
    await this.configure(session, request, permissionCap, signal);

    const prompt = this.promptBlocks(request, created);
    const finished = new AbortController();
    const callbackSignal = AbortSignal.any([signal, this.rpc.signal, finished.signal]);
    const terminals = new AcpTerminals(this.options.commandTimeoutMs);
    const callbacks = new AcpCallbacks({
      request, sink, signal: callbackSignal, permissionCap, dataDir: this.options.dataDir,
      scrub: this.options.scrub ?? { names: [], values: [] }, terminals,
    });
    signal.throwIfAborted();
    this.active = { session, sink, signal: callbackSignal, callbacks, tools: new Map() };
    const costBefore = session.costUsd;
    let cancelTimer: NodeJS.Timeout | undefined;
    const cancel = () => {
      terminals.stopAll();
      void this.rpc.notify("session/cancel", { sessionId: session.id }).catch(() => undefined);
      cancelTimer = setTimeout(() => void this.close(), CANCEL_GRACE_MS).unref();
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = record(await this.rpc.request("session/prompt", { sessionId: session.id, prompt }, { timeoutMs: PROMPT_TIMEOUT_MS }));
      if (result.stopReason === "cancelled" && !signal.aborted) throw new Error("The ACP agent cancelled the turn");
      if (!signal.aborted) {
        this.reportUsage(record(result.usage), sink, session, costBefore);
        this.reportSession(session);
      }
    } catch (error) {
      if (signal.aborted && error instanceof JsonRpcError && error.code === -32800) return;
      if (error instanceof JsonRpcError && error.code === AUTH_REQUIRED) throw this.loginRequired();
      throw error;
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
    const load = async () => {
      // A session this process already holds stays live between turns. Loading it again would
      // replay its history and make some adapters start a second copy of the agent.
      if (cached && cached.id === externalSessionId && cached.mcpKey === mcpKey) return { session: cached, created: false };
      if (externalSessionId && this.capabilities.loadSession === true) {
        try {
          // ACP replays history during load. Only an active prompt can emit live Runner events.
          const result = record(await this.rpc.request("session/load", { ...params, sessionId: externalSessionId }, { signal }));
          return { session: sessionInfo(externalSessionId, mcpKey, { ...cached, ...result }), created: false };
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
      const result = record(await this.rpc.request("session/new", params, { signal }));
      const id = text(result.sessionId);
      if (!id || id.length > 4096 || id.includes("\0")) throw new Error("The ACP agent returned an invalid session ID");
      return { session: sessionInfo(id, mcpKey, result), created: true };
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

  private loginRequired(): Error {
    this.options.onPeerInfo({ authState: "needs-auth" });
    return new Error("The ACP agent requires authentication. Sign in with its CLI and retry.");
  }

  private reportSession(session: Session): void {
    const option = configOption(session, "model");
    const models = option ? configSelections(option) : selections(session.models.availableModels, "modelId");
    this.options.onPeerInfo({
      authState: "ready",
      models: models.map(({ id, name, description }) => ({
        id, name: this.redaction.text(name), description: description === undefined ? undefined : this.redaction.text(description),
      })).filter(({ id }) => this.redaction.text(id) === id),
      capabilities: { multiModel: models.length > 0 },
    });
  }

  private async configure(session: Session, request: DriverTurnRequest, cap: PermissionMode | null, signal: AbortSignal): Promise<void> {
    const { id: sessionId } = session;
    const setConfig = async (option: Record<string, unknown>, value: string) => {
      const result = record(await this.rpc.request("session/set_config_option", { sessionId, configId: option.id, value }, { signal }));
      if (Array.isArray(result.configOptions)) session.configOptions = result.configOptions;
    };
    const mode = configOption(session, "mode");
    const modes = mode ? configSelections(mode) : selections(session.modes.availableModes, "id");
    const currentMode = text(mode?.currentValue ?? session.modes.currentModeId);
    const effective = cap ? lowerMode(request.permissionMode, cap) : request.permissionMode;
    const desired = request.planMode ? "plan" : effective;
    const pick = (pref: string[]) => pref.map((id) => modes.find((choice) => choice.id.toLowerCase() === id)).find(Boolean)?.id;
    const safeFallback = desired === "full" || desired === "accept-edits" ? modeIds.ask
      : desired === "ask" ? modeIds.plan : [];
    const nextMode = pick(modeIds[desired]) ?? pick(safeFallback);
    if (nextMode && nextMode !== currentMode) {
      if (mode) await setConfig(mode, nextMode);
      else {
        await this.rpc.request("session/set_mode", { sessionId, modeId: nextMode }, { signal });
        session.modes.currentModeId = nextMode;
      }
    } else if (!nextMode && currentMode) {
      const unsafeModes = desired === "full" ? [] : desired === "accept-edits" ? modeIds.full
        : [...modeIds["accept-edits"], ...modeIds.full];
      if (unsafeModes.includes(currentMode.toLowerCase())) throw new Error("The ACP agent has no mode compatible with this thread’s permissions");
    }

    if (!request.modelId) return;
    const model = configOption(session, "model");
    if (model) {
      if (model.currentValue !== request.modelId && configSelections(model).some(({ id }) => id === request.modelId)) {
        await setConfig(model, request.modelId);
      }
    } else if (session.models.currentModelId !== request.modelId &&
      selections(session.models.availableModels, "modelId").some(({ id }) => id === request.modelId)) {
      try {
        await this.rpc.request("session/set_model", { sessionId, modelId: request.modelId }, { signal });
      } catch (error) {
        // Older ACP adapters use the experimental wire name for the same method.
        if (!(error instanceof JsonRpcError) || error.code !== -32601) throw error;
        await this.rpc.request("unstable_set_session_model", { sessionId, modelId: request.modelId }, { signal });
      }
      session.models.currentModelId = request.modelId;
    }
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
    const turn = this.active;
    if (!turn || turn.signal.aborted || turn.session.id !== params.sessionId) return;
    const change = record(params.update);
    const { sink, session } = turn;
    switch (change.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = contentText(change.content);
        if (content && change.sessionUpdate === "agent_message_chunk") sink.onTextDelta(content);
        else if (content) sink.onThinkingDelta(content);
        break;
      }
      case "tool_call":
      case "tool_call_update":
        this.tool(turn, change);
        break;
      case "plan": {
        const steps = list(change.entries).slice(0, 100).flatMap((value) => {
          const step = record(value);
          if (typeof step.content !== "string") return [];
          return [`- [${step.status === "completed" ? "x" : " "}] ${step.content.slice(0, 1000)}`];
        });
        sink.onPlanUpdate(steps.length ? steps.join("\n") : null);
        break;
      }
      case "plan_removed":
        sink.onPlanUpdate(null);
        break;
      case "current_mode_update":
        session.modes.currentModeId = change.currentModeId;
        break;
      case "config_option_update":
        if (Array.isArray(change.configOptions)) session.configOptions = change.configOptions;
        break;
      case "usage_update": {
        // OpenCode reports the session's running cost; a turn's cost is the difference.
        const { amount, currency } = record(change.cost);
        if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0 && (currency === undefined || currency === "USD")) {
          session.costUsd = amount;
        }
        break;
      }
    }
  }

  private tool(turn: PromptTurn, change: Record<string, unknown>): void {
    const id = text(change.toolCallId);
    if (!id || id.length > 4096) return;
    const { sink, tools } = turn;
    let tool = tools.get(id);
    if (!tool) {
      const name = text(change.name) ?? text(change.kind) ?? text(change.title) ?? "ACP tool";
      tool = { output: "", done: false };
      tools.set(id, tool);
      sink.onToolStart({ id, name, summary: text(change.title), input: change.rawInput,
        status: change.status === "pending" ? "pending" : "running" });
    }
    if (tool.done) return;
    const output = list(change.content).map((value) => {
      const block = record(value);
      if (block.type === "content") return contentText(block.content);
      if (block.type === "diff") return text(block.path);
      return undefined;
    }).filter(Boolean).join("\n") || (change.rawOutput == null ? "" : text(change.rawOutput) ?? JSON.stringify(change.rawOutput));
    if (output && output !== tool.output) {
      sink.onToolOutput(id, output.startsWith(tool.output) ? output.slice(tool.output.length) : output);
      tool.output = output;
    }
    if (change.status === "completed" || change.status === "failed") {
      tool.done = true;
      sink.onToolFinish({ id, status: change.status === "completed" ? "done" : "error", result: tool.output || undefined });
    }
  }

  private reportUsage(usage: Record<string, unknown>, sink: DriverEventSink, session: Session, costBefore: number | undefined): void {
    const tokens = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
    const optional = (n: unknown) => n === undefined || n === null ? null : tokens(n);
    const reported = "inputTokens" in usage || "outputTokens" in usage;
    const cost = session.costUsd !== undefined && session.costUsd !== costBefore
      ? Math.max(0, session.costUsd - (costBefore ?? 0)) : null;
    if (!reported && cost === null) return;
    const input = tokens(usage.inputTokens);
    const cacheRead = optional(usage.cachedReadTokens);
    const cacheWrite = optional(usage.cachedWriteTokens);
    // Reasoning tokens are reported apart from the answer and billed as output.
    const output = tokens(usage.outputTokens) + tokens(usage.thoughtTokens);
    const uncached = this.options.inputIncludesCache ? Math.max(0, input - (cacheRead ?? 0) - (cacheWrite ?? 0)) : input;
    const model = text(configOption(session, "model")?.currentValue) ?? text(session.models.currentModelId) ?? null;
    sink.onUsage({
      inputTokens: input, outputTokens: output,
      cachedInputTokens: cacheRead ?? 0, contextTokens: tokens(usage.totalTokens), costUsd: cost,
    }, {
      modelId: model && this.redaction.text(model) === model ? model : null,
      uncachedInputTokens: uncached, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite,
      reportedCostUsd: cost, ...(cost !== null && { reportedCostKind: "cli-estimate" as const }),
    });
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
    if (record(this.capabilities.sessionCapabilities).close && !this.rpc.signal.aborted) {
      await this.rpc.request("session/close", { sessionId: session.id }, { timeoutMs: 1000 });
    }
    return true;
  }

  close(): Promise<void> { return this.rpc.close(); }
}
