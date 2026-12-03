// Wave 5: Agentic Desktop's own thread tools for ACP agents (Claude Code, Codex, Gemini CLI,
// Antigravity …), as an MCP server each agent starts over stdio (mcp-bridge-stdio.ts). That process
// only carries messages; every call comes back here over loopback HTTP with the thread's own token,
// and the same brakes as the thread_* tools apply: the thread's project, plan mode, the helper
// limits and the message budget between threads. Nothing is ever decided by the agent's process.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RegenerateTitleResult, Thread } from "../../../../shared/protocol.ts";
import type { Collab } from "../../agent/collab.ts";
import { MAX_THREAD_MESSAGES } from "../../agent/collab.ts";
import { RunRedaction } from "../../agent/redact.ts";
import type { ToolResult } from "../../agent/tools.ts";
import type { Store } from "../../db.ts";
import type { AcpMcpServer } from "./client.ts";
import { runMcpBridgeStdio } from "./mcp-bridge-stdio.ts";

export const ACP_MCP_BRIDGE_PATH = "/api/internal/acp-mcp";
export const ACP_MCP_BRIDGE_NAME = "agentic-desktop";
// Node's fetch gives up on a response without headers after five minutes, so a wait stays below.
const MAX_BRIDGE_WAIT_S = 240;

export interface BridgeRunContext {
  runId: string;
  chainId: string;
  signal: AbortSignal;
}

export interface AcpMcpBridgeDeps {
  store: Store;
  collab: () => Collab;
  /** The thread's running turn, when it has one: its run, its message chain and its stop signal. */
  runContext?: (threadId: string) => BridgeRunContext | undefined;
  regenerateTitle: (threadId: string, signal?: AbortSignal) => Promise<RegenerateTitleResult>;
  knownSecrets?: () => string[];
}

export interface BridgeResponse {
  status: number;
  body: unknown;
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });
const bool = (description: string) => ({ type: "boolean", description });
const schema = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });
const threadIdField = str("Thread ID from ad_thread_search, ad_thread_list or ad_thread_create, or one the user pasted");

const READ_TOOLS = new Set(["ad_thread_list", "ad_thread_search", "ad_thread_read", "ad_thread_wait"]);

export const ACP_MCP_BRIDGE_TOOLS: readonly McpTool[] = [
  {
    name: "ad_thread_list",
    description: "List the Agentic Desktop threads in this project with ID, status and title.",
    inputSchema: schema({}, []),
  },
  {
    name: "ad_thread_search",
    description: "Find Agentic Desktop threads across projects by title, project name or exact thread ID (for example a thread ID the user pasted). A thread found here can then be read with ad_thread_read.",
    inputSchema: schema({
      query: str("Search text, or a thread ID"), projectId: str("Only threads in this project"),
      includeArchived: bool("Include archived threads"), limit: int("Default 20, maximum 50"),
    }, []),
  },
  {
    name: "ad_thread_read",
    description: "Read recent conversational text of another Agentic Desktop thread. Threads in this project can be read directly by ID; for other projects, find the thread with ad_thread_search first. Tool details, attachments and credentials are left out.",
    inputSchema: schema({ threadId: threadIdField, limit: int("Number of messages, default 10, maximum 50") }, ["threadId"]),
  },
  {
    name: "ad_thread_send",
    description: "Send a message to another Agentic Desktop thread in this project. It is queued when that thread is working. Not available in plan mode.",
    inputSchema: schema({ threadId: threadIdField, text: str("The message") }, ["threadId", "text"]),
  },
  {
    name: "ad_thread_create",
    description: "Start a helper thread in this project, on a Direct API model, with its own task. Include the goal, the relevant files and what done looks like. Research and review roles run read-only. Get its answer with ad_thread_wait. Not available in plan mode.",
    inputSchema: schema({
      title: str("Short title"), task: str("What the helper should do"),
      model: str("Optional configured model ID or exact name on the same provider as the project's default model; omit for the default"),
      role: { type: "string", enum: ["research", "review", "implementation"] },
      readOnly: bool("Run the helper read-only even for implementation"),
      isolation: { type: "string", enum: ["shared", "worktree"] },
    }, ["title", "task"]),
  },
  {
    name: "ad_thread_wait",
    description: `Wait until another thread in this project has finished, and return its final answer. Waits at most ${MAX_BRIDGE_WAIT_S} seconds per call.`,
    inputSchema: schema({ threadId: threadIdField, timeoutSeconds: int(`Time limit, default 120, maximum ${MAX_BRIDGE_WAIT_S}`) }, ["threadId"]),
  },
  {
    name: "ad_thread_organize",
    description: "Archive, restore, snooze, pin or rename a thread (this one when threadId is left out). Not available in plan mode.",
    inputSchema: schema({
      threadId: threadIdField,
      action: { type: "string", enum: ["settle", "archive", "unsettle", "unarchive", "snooze", "unsnooze", "pin", "unpin", "rename"] },
      snoozedUntil: { anyOf: [{ type: "string" }, { type: "integer" }], description: "For snooze: an ISO time with time zone, or future epoch milliseconds" },
      title: str("New title for rename"),
    }, ["action"]),
  },
  {
    name: "ad_thread_regenerate_title",
    description: "Give a thread (this one when threadId is left out) a new short title made from its conversation. Not available in plan mode.",
    inputSchema: schema({ threadId: threadIdField }, []),
  },
];

const BRIDGE_TOOL_NAMES = new Set(ACP_MCP_BRIDGE_TOOLS.map((tool) => tool.name));

function result(value: ToolResult | string, redact: (text: string) => string): BridgeResponse {
  const { text, isError } = typeof value === "string" ? { text: value, isError: false } : value;
  return { status: 200, body: { content: [{ type: "text", text: redact(text) }], ...(isError ? { isError: true } : {}) } };
}

const failed = (text: string): ToolResult => ({ text, isError: true });

function record(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

/** Where the stdio side is: the file next to this one, else (bundled app) its own source text. */
function stdioCommand(): { command: string; args: string[]; env: Array<{ name: string; value: string }> } {
  const own = fileURLToPath(import.meta.url);
  const ext = path.extname(own);
  const sibling = fileURLToPath(new URL(`./mcp-bridge-stdio${ext}`, import.meta.url));
  const electron = process.versions.electron ? [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }] : [];
  if ((ext === ".ts" || ext === ".js" || ext === ".mjs") && existsSync(sibling) && path.basename(path.dirname(own)) === "acp") {
    return { command: process.execPath, args: [...(ext === ".ts" ? ["--experimental-strip-types", "--no-warnings"] : []), sibling], env: electron };
  }
  const source = `(${runMcpBridgeStdio.toString()})().catch(() => process.exit(1));`;
  return { command: process.execPath, args: ["-e", source], env: electron };
}

export class AcpMcpBridge {
  private readonly deps: AcpMcpBridgeDeps;
  private readonly tokens = new Map<string, string>(); // threadId → token
  private readonly threads = new Map<string, string>(); // token → threadId
  private readonly discovered = new Map<string, Set<string>>(); // threadId → threads found by search
  private command?: ReturnType<typeof stdioCommand>;

  constructor(deps: AcpMcpBridgeDeps) {
    this.deps = deps;
  }

  /** The thread's token: the same one every turn, so a warm ACP session keeps its MCP servers. */
  tokenFor(threadId: string): string {
    let token = this.tokens.get(threadId);
    if (!token) {
      token = randomBytes(32).toString("hex");
      this.tokens.set(threadId, token);
      this.threads.set(token, threadId);
    }
    return token;
  }

  revoke(threadId: string): void {
    const token = this.tokens.get(threadId);
    if (token) this.threads.delete(token);
    this.tokens.delete(threadId);
    this.discovered.delete(threadId);
  }

  /** Every token handed out, so logs, events and tool output always mask them. */
  allTokens(): string[] {
    return [...this.tokens.values()];
  }

  serverConfig(threadId: string, baseUrl: string): AcpMcpServer {
    this.command ??= stdioCommand();
    const { command, args, env } = this.command;
    return {
      name: ACP_MCP_BRIDGE_NAME, command, args: [...args],
      env: [
        { name: "AD_BRIDGE_URL", value: `${baseUrl.replace(/\/+$/, "")}${ACP_MCP_BRIDGE_PATH}` },
        { name: "AD_BRIDGE_TOKEN", value: this.tokenFor(threadId) },
        ...env,
      ],
    };
  }

  /** The thread a token belongs to, compared in constant time; undefined for any other value. */
  threadOf(token: unknown): string | undefined {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return undefined;
    const given = Buffer.from(token, "utf8");
    let found: string | undefined;
    for (const [issued, threadId] of this.threads) {
      const expected = Buffer.from(issued, "utf8");
      if (expected.length === given.length && timingSafeEqual(expected, given)) found = threadId;
    }
    return found;
  }

  private redactor(): (text: string) => string {
    const redaction = new RunRedaction();
    for (const value of [...(this.deps.knownSecrets?.() ?? []), ...this.allTokens()]) if (value) redaction.add(value);
    return (text) => redaction.text(text);
  }

  async handleRequest(token: unknown, body: unknown, signal?: AbortSignal): Promise<BridgeResponse> {
    const threadId = this.threadOf(token);
    const thread = threadId ? this.deps.store.thread(threadId) : undefined;
    if (!threadId || !thread) {
      if (threadId) this.revoke(threadId);
      return { status: 401, body: { error: "Unauthorized" } };
    }
    const request = record(body);
    if (request.method === "tools/list") return { status: 200, body: { tools: ACP_MCP_BRIDGE_TOOLS } };
    if (request.method !== "tools/call") return { status: 400, body: { error: "Unknown method" } };
    const params = record(request.params);
    const name = typeof params.name === "string" ? params.name : "";
    const args = record(params.arguments);
    const redact = this.redactor();
    if (!BRIDGE_TOOL_NAMES.has(name)) return result(failed(`Unknown tool: ${name}`), redact);
    // Plan mode as it is now, not as it was when the agent's session started.
    if (thread.planMode === true && !READ_TOOLS.has(name)) {
      return result(failed(`Planmodus er på, så ${name} er ikke tilgjengelig. Svar med en plan.`), redact);
    }
    try {
      return result(await this.call(thread, name, args, signal), redact);
    } catch (error) {
      if (signal?.aborted) return result(failed("Avbrutt."), redact);
      return result(failed((error as Error)?.message || "Verktøyet feilet."), redact);
    }
  }

  private discoveredFor(threadId: string): Set<string> {
    let set = this.discovered.get(threadId);
    if (!set) this.discovered.set(threadId, (set = new Set()));
    return set;
  }

  private async call(thread: Thread, name: string, args: Record<string, any>, requestSignal?: AbortSignal): Promise<ToolResult | string> {
    const { store } = this.deps;
    const collab = this.deps.collab();
    const run = this.deps.runContext?.(thread.id);
    const signals = [requestSignal, run?.signal].filter((s): s is AbortSignal => !!s);
    const signal = signals.length ? AbortSignal.any(signals) : new AbortController().signal;
    const runId = run?.runId ?? randomUUID();
    const discovered = this.discoveredFor(thread.id);
    if (!thread.projectId && ["ad_thread_list", "ad_thread_send", "ad_thread_create", "ad_thread_wait"].includes(name)) {
      return failed("Denne tråden hører ikke til et prosjekt.");
    }
    switch (name) {
      case "ad_thread_list": return collab.list(thread) || "(ingen tråder)";
      case "ad_thread_search": return collab.search(args, discovered);
      case "ad_thread_read": return collab.read(thread, { threadId: args.threadId, limit: args.limit }, discovered);
      case "ad_thread_send": {
        if (run && collab.overBudget(run.chainId)) {
          return failed(`Trådene har sendt ${MAX_THREAD_MESSAGES} meldinger til hverandre i denne runden. Be brukeren om å fortsette.`);
        }
        return collab.send(thread, runId, { threadId: args.threadId, text: args.text });
      }
      case "ad_thread_create": {
        if (run && collab.overBudget(run.chainId)) {
          return failed(`Trådene har sendt ${MAX_THREAD_MESSAGES} meldinger til hverandre i denne runden. Be brukeren om å fortsette.`);
        }
        const parentModelId = this.parentModelId(thread);
        if (!parentModelId) return failed("Ingen Direct API-modell er satt opp. Velg en standardmodell i Innstillinger.");
        const selected = collab.modelChoice(args.model, parentModelId);
        if ("text" in selected) return selected;
        if ("draft" in selected) return failed("Bruk en konfigurert modell. Se Innstillinger → Modeller.");
        const parent = store.model(parentModelId);
        if (args.model !== undefined && parent && selected.providerId !== parent.providerId) {
          return failed("Velg en modell hos samme leverandør som standardmodellen, eller la model stå tom.");
        }
        return await collab.create(thread, runId, parentModelId, {
          title: args.title, task: args.task, model: selected.id, role: args.role, readOnly: args.readOnly, isolation: args.isolation,
        }, signal);
      }
      case "ad_thread_wait": {
        const seconds = Math.min(Math.max(Number(args.timeoutSeconds ?? 120) || 120, 1), MAX_BRIDGE_WAIT_S);
        return await collab.wait(thread, { threadId: args.threadId, timeoutSeconds: seconds }, signal);
      }
      case "ad_thread_organize":
        return collab.organize(thread, { threadId: args.threadId, action: args.action, snoozedUntil: args.snoozedUntil, title: args.title });
      case "ad_thread_regenerate_title": {
        const targetId = args.threadId === undefined ? thread.id : args.threadId;
        const target = typeof targetId === "string" ? store.thread(targetId) : undefined;
        if (!target || target.temporary) return failed("Fant ikke tråden");
        const reachable = target.id === thread.id || (thread.projectId !== null && target.projectId === thread.projectId) || discovered.has(target.id);
        if (!reachable) return failed("Find the thread with ad_thread_search first.");
        const { title, source } = await this.deps.regenerateTitle(target.id, signal);
        return JSON.stringify({ threadId: target.id, title, source });
      }
      default: return failed(`Unknown tool: ${name}`);
    }
  }

  /** The Direct API model a helper inherits: the thread's own, else the project's, else the app's. */
  private parentModelId(thread: Thread): string | undefined {
    const { store } = this.deps;
    const direct = !thread.engineId || thread.engineId === "direct";
    if (direct && thread.modelId && store.model(thread.modelId)) return thread.modelId;
    const project = thread.projectId ? store.project(thread.projectId) : undefined;
    const id = project?.defaultModelId && store.model(project.defaultModelId) ? project.defaultModelId : store.settings().defaultModelId;
    return id && store.model(id) ? id : undefined;
  }
}
