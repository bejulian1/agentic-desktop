import { randomUUID } from "node:crypto";
import type { AcpPlanEntry, AcpToolDetail, DriverUsageDelta, ThreadEvent, Usage } from "../../../shared/protocol.ts";
import type { EventLog } from "../agent/events.ts";
import type { RunRedaction } from "../agent/redact.ts";
import type { Store } from "../db.ts";
import type { Block } from "../providers/types.ts";
import type { AcpSessionPatch } from "./session-state.ts";
import type { DriverEventSink, DriverToolFinish } from "./types.ts";

const TOOL_DETAIL_INTERVAL_MS = 150;
type ToolDetailEvent = Extract<ThreadEvent, { type: "tool.updated" }>;

type CallBridges = Pick<DriverEventSink, "onRequestApproval" | "onRequestUserInput">;
interface Options {
  threadId: string;
  runId: string;
  signal: AbortSignal;
  store: Store;
  log: EventLog;
  redact: RunRedaction;
  acknowledge(): void;
  outputWriter(id: string): (text: string) => void;
  threadChanged(): void;
  usageChanged(): void;
  sessionChanged?(patch: AcpSessionPatch): void;
  /** The driver showed the user something or asked for something: a fallback may no longer start over. */
  onOutput?(): void;
  /** False for a fallback agent's turn: its session ID belongs to another agent than the thread's. */
  persistSession?: boolean;
  bridges: Pick<DriverEventSink, "onRequestSecret"> & {
    [K in keyof CallBridges]: (input: Parameters<CallBridges[K]>[0], localCallId: string) => ReturnType<CallBridges[K]>;
  };
}

export function driverTurnEvents(options: Options) {
  const { threadId, runId, signal, store, log, redact, bridges } = options;
  const tools = new Map<string, {
    id: string;
    startedAt: number;
    output: (text: string) => void;
    redaction: (text: string, end?: boolean) => string;
    detail?: ToolDetailEvent;
    detailTimer?: NodeJS.Timeout;
  }>();
  const ids = new Map<string, string>();
  const started = new Set<string>();
  const append = (event: ThreadEvent) => log.append(threadId, event);
  const localId = (id: string) => {
    if (!ids.has(id)) ids.set(id, randomUUID());
    return ids.get(id)!;
  };
  let closed = false;
  let error: string | undefined;
  let stream: { type: "text" | "thinking"; id: string; startedAt: number; redact: ReturnType<RunRedaction["stream"]>; text: string } | undefined;

  const valid = () => !closed && !signal.aborted;
  const check = () => {
    signal.throwIfAborted();
    if (closed) throw new Error("Driver turn has finished");
  };
  const push = (text: string, end = false) => {
    if (!stream) return;
    const safe = stream.redact(text, end);
    if (!safe) return;
    stream.text += safe;
    if (stream.type === "text") log.delta(threadId, { type: "text.delta", runId, messageId: stream.id, text: safe });
    else log.delta(threadId, { type: "thinking.delta", runId, blockId: stream.id, text: safe });
  };
  const flush = () => {
    if (!stream) return;
    push("", true);
    const { type, id, startedAt, text } = stream;
    stream = undefined;
    if (type === "thinking") append({ type: "thinking.done", runId, blockId: id, durationMs: Date.now() - startedAt });
    if (text) store.appendMessage(threadId, { role: "assistant", content: [{ type, text }] });
  };
  const output = () => options.onOutput?.();
  const delta = (type: "text" | "thinking", text: string) => {
    if (!valid() || !text) return;
    output();
    options.acknowledge();
    if (stream?.type !== type) {
      flush();
      stream = { type, id: randomUUID(), startedAt: Date.now(), redact: redact.stream(true), text: "" };
    }
    push(text);
  };
  // Driver metadata is JSON-shaped, as it came from a wire protocol. Mask secrets in nested values.
  const clean = <T>(value: T): T => {
    if (typeof value === "string") return redact.text(value) as T;
    if (Array.isArray(value)) return value.map(clean) as T;
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact.text(key), clean(item)])) as T;
    }
    return value;
  };
  const flushToolDetail = (tool: { detail?: ToolDetailEvent; detailTimer?: NodeJS.Timeout }) => {
    clearTimeout(tool.detailTimer);
    tool.detailTimer = undefined;
    const detail = tool.detail;
    tool.detail = undefined;
    if (detail) append(detail);
  };
  const finishTool = ({ id, status, result }: DriverToolFinish) => {
    const tool = tools.get(id);
    if (!tool) return;
    flush();
    clearTimeout(tool.detailTimer);
    tools.delete(id);
    const tail = tool.redaction("", true);
    if (tail) tool.output(tail);
    flushToolDetail(tool);
    result = typeof result === "string" ? redact.text(result) : undefined;
    append({ type: "tool.finished", runId, callId: tool.id, status, ...(result !== undefined && { result }), durationMs: Date.now() - tool.startedAt });
    const block: Block = { type: "tool_result", toolUseId: tool.id, content: result ?? "", ...(status !== "done" && { isError: true }) };
    store.appendMessage(threadId, { role: "user", content: [block] });
  };
  const session = (id: string | null) => {
    if (id !== null && (!id || id.length > 4096 || redact.text(id) !== id)) throw new Error("Invalid external session ID");
    if (options.persistSession === false) return;
    store.updateThread(threadId, { externalSessionId: id });
    options.threadChanged();
  };
  const sink: DriverEventSink = {
    onTextDelta: (text) => delta("text", text),
    onThinkingDelta: (text) => delta("thinking", text),
    onToolStart: ({ id, name, summary, input, status = "running" }) => {
      if (!valid() || started.has(id)) return;
      started.add(id);
      output();
      flush();
      options.acknowledge();
      const callId = localId(id);
      const details = clean(input ?? {});
      // Keep the existing tool names in thread events and transcript history.
      const tool = redact.text(name.startsWith("acp.") && name !== "acp.other" ? name.slice(4) : name);
      tools.set(id, { id: callId, startedAt: Date.now(), output: options.outputWriter(callId), redaction: redact.stream(true) });
      append({ type: "tool.started", runId, callId, tool, summary: redact.text(summary ?? name), input: details, status });
      store.appendMessage(threadId, { role: "assistant", content: [{ type: "tool_use", id: callId, name: tool, input: details }] });
    },
    onToolDetail: (id: string, detail: AcpToolDetail, title?: string) => {
      if (!valid()) return;
      const tool = tools.get(id);
      if (!tool) return;
      const safeTitle = title === undefined ? tool.detail?.title : clean(title);
      tool.detail = {
        type: "tool.updated",
        runId,
        callId: tool.id,
        ...(safeTitle !== undefined && { title: safeTitle }),
        detail: clean(detail),
      };
      tool.detailTimer ??= setTimeout(() => {
        if (valid()) flushToolDetail(tool);
      }, TOOL_DETAIL_INTERVAL_MS).unref();
    },
    onToolOutput: (id, text) => {
      if (!valid()) return;
      const tool = tools.get(id);
      if (!tool) return;
      const safe = tool.redaction(text);
      if (safe) tool.output(safe);
    },
    onToolFinish: (tool) => { if (valid()) finishTool(tool); },
    onNotice: (text) => {
      if (valid() && text.trim()) append({ type: "text.delta", runId, messageId: randomUUID(), text: redact.text(text).slice(0, 8000) });
    },
    onPlanUpdate: (plan) => {
      if (!valid()) return;
      output();
      store.updateThread(threadId, { plan: plan === null ? null : redact.text(plan).slice(0, 8000) });
      options.threadChanged();
    },
    onPlanEntries: (entries: AcpPlanEntry[] | null) => {
      if (!valid()) return;
      output();
      const safe = entries === null ? null : clean(entries);
      append({ type: "plan.updated", runId, entries: safe });
      const markdown = safe?.length
        ? safe.map((entry) => `- [${entry.status === "completed" ? "x" : " "}] ${entry.content}`).join("\n")
        : null;
      store.updateThread(threadId, { plan: markdown === null ? null : markdown.slice(0, 8000) });
      options.threadChanged();
    },
    onSessionState: (patch) => {
      if (!valid()) return;
      options.sessionChanged?.(clean(patch));
    },
    onStopReason: () => {},
    onUsage: (part, delta) => {
      if (!valid()) return;
      const old = store.usage(threadId);
      const usage: Usage = {
        inputTokens: old.inputTokens + part.inputTokens,
        outputTokens: old.outputTokens + part.outputTokens,
        cachedInputTokens: old.cachedInputTokens + part.cachedInputTokens,
        contextTokens: part.contextTokens,
        costUsd: old.costUsd === null && part.costUsd === null ? null : (old.costUsd ?? 0) + (part.costUsd ?? 0),
      };
      store.setUsage(threadId, usage);
      const step = delta && usageDelta(delta, redact);
      append({ type: "usage", runId, usage, ...(step && { delta: step }) });
      options.usageChanged();
    },
    onRequestApproval: async (input) => { check(); output(); return bridges.onRequestApproval(clean(input), localId(input.callId)); },
    onRequestUserInput: async (input) => { check(); output(); return bridges.onRequestUserInput(clean(input), localId(input.callId)); },
    onRequestSecret: async (input) => { check(); output(); return bridges.onRequestSecret(clean(input)); },
    onExternalSessionId: (id) => { if (valid()) session(id); },
    onError: (failure) => { if (valid()) error ??= redact.text(failure.message); },
    onSecretValues: (values) => {
      // Streams are dynamic, so output already buffered is masked with these values as well.
      for (const value of values) if (typeof value === "string" && value) redact.add(value);
    },
  };
  return {
    sink,
    finish() {
      if (closed) return;
      try {
        flush();
        for (const id of tools.keys()) finishTool({ id, status: signal.aborted ? "cancelled" : "error" });
      } finally {
        closed = true;
        for (const tool of tools.values()) clearTimeout(tool.detailTimer);
        tools.clear();
      }
      if (error !== undefined) throw new Error(error);
    },
  };
}

const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const optionalCount = (value: unknown) => value === null || value === undefined ? null : count(value);

/** Bounds a driver's usage split before it is stored. A model name that holds a secret is dropped. */
export function usageDelta(delta: DriverUsageDelta, redact: Pick<RunRedaction, "text">): DriverUsageDelta {
  const name = (value: unknown) => typeof value === "string" && value && value.length <= 200 && !value.includes("\0") &&
    redact.text(value) === value ? value : undefined;
  const cost = delta.reportedCostUsd;
  return {
    modelId: name(delta.modelId) ?? null,
    ...(name(delta.modelProvider) && { modelProvider: delta.modelProvider }),
    uncachedInputTokens: count(delta.uncachedInputTokens),
    outputTokens: count(delta.outputTokens),
    cacheReadTokens: optionalCount(delta.cacheReadTokens),
    cacheWriteTokens: optionalCount(delta.cacheWriteTokens),
    reportedCostUsd: typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null,
    ...(delta.reportedCostKind === "provider" || delta.reportedCostKind === "cli-estimate" ? { reportedCostKind: delta.reportedCostKind } : {}),
  };
}
