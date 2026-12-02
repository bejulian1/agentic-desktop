import type { DriverEventSink, DriverPrompt } from "../types.ts";
import { PiRpcClient, record, type PiRecord } from "./client.ts";
import { PiExtensionUi } from "./extension-ui.ts";

const ABORT_TIMEOUT_MS = 2000;

function resultText(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  const content = record(result)?.content;
  if (!Array.isArray(content)) return;
  const text = content.flatMap((block: unknown) => {
    const item = record(block);
    return item?.type === "text" && typeof item.text === "string" ? [item.text] : [];
  });
  return text.length ? text.join("\n") : undefined;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export class PiTurn {
  private readonly sink: DriverEventSink;
  private readonly client: PiRpcClient;
  private readonly ui: PiExtensionUi;
  private readonly ended = new AbortController();
  private readonly toolOutput = new Map<string, string>();
  private failure?: Error;
  private cancellation?: Promise<void>;
  private prompted = false;
  private compacting = false;
  private context?: number;

  constructor(client: PiRpcClient, sink: DriverEventSink) {
    this.client = client;
    this.sink = sink;
    this.ui = new PiExtensionUi(sink, (id, response) => client.respondToExtension(id, response),
      (waiting) => client.setExtensionWaiting(waiting));
  }

  async run(prompt: DriverPrompt, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.prompted = true;
    const response = record(await this.client.prompt(prompt, signal));
    if (response?.disposition !== "handled") {
      const end = AbortSignal.any([signal, this.client.signal, this.ended.signal]);
      if (!end.aborted) await new Promise<void>((resolve) => end.addEventListener("abort", () => resolve(), { once: true }));
    }
    signal.throwIfAborted();
    if (this.client.signal.aborted) throw this.explain(this.client.signal.reason);
    if (this.failure) {
      this.sink.onError(this.failure);
      throw this.failure;
    }
  }

  async compact(instructions: string | undefined, signal: AbortSignal): Promise<void> {
    this.compacting = true;
    try {
      await this.client.compact(instructions, AbortSignal.any([signal, this.ended.signal]));
      signal.throwIfAborted();
      if (this.failure) throw this.failure;
    } catch (error) {
      signal.throwIfAborted();
      throw this.failure ?? error;
    } finally {
      this.compacting = false;
    }
  }

  async steer(prompt: DriverPrompt, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (!this.prompted || this.ended.signal.aborted || this.cancellation) throw new Error("Pi has no active prompt");
    // Not bound to signal: Runner aborts it as soon as the turn settles, and Pi may already hold the
    // message by then. Resolve or reject from what Pi did with it instead.
    await this.client.steer(prompt);
    if (this.ended.signal.aborted) await this.reclaimLateSteer();
  }

  /**
   * Pi delivers messages queued before it settles, but one that arrives after stays queued until the
   * next prompt. Take it back and reject, so Runner keeps it as a queued message instead of losing it
   * or sending it twice.
   */
  private async reclaimLateSteer(): Promise<void> {
    const timeout = AbortSignal.timeout(ABORT_TIMEOUT_MS);
    const state = await this.client.getState(timeout);
    if (state.isStreaming !== false || !finite(state.pendingMessageCount)) return;
    await this.client.clearQueue(timeout);
    throw new Error("Pi finished before it received the steering message");
  }

  /** When Pi exited on its own, report its exit and stderr instead of the bare transport error. */
  explain(error: unknown): unknown {
    if (!this.client.signal.aborted || this.cancellation) return error;
    const reason = this.client.signal.reason instanceof Error ? this.client.signal.reason.message : "Pi stopped";
    const detail = this.client.stderrTail().trim().split("\n").slice(-12).join("\n").slice(-1200);
    return new Error(`Pi stopped unexpectedly (${reason})${detail ? `:\n${detail}` : ""}`);
  }

  cancel(): Promise<void> {
    this.ui.cancelAll();
    this.cancellation ??= (async () => {
      // Enqueue dialog cancellations first. Pi may be waiting on one before abort can finish.
      if (this.prompted && !this.ended.signal.aborted && !this.client.signal.aborted) {
        await this.client.abort(AbortSignal.timeout(ABORT_TIMEOUT_MS)).catch(() => undefined);
      }
      await this.client.close();
    })();
    return this.cancellation;
  }

  closeDialogs(): void {
    this.ui.cancelAll();
  }

  fail(error: unknown): void {
    this.failure = error instanceof Error ? error : new Error("Pi reported an RPC error");
    this.ended.abort();
  }

  syncContext(value: unknown): void {
    const tokens = finite(record(value)?.tokens);
    if (tokens === undefined || tokens === this.context) return;
    this.context = tokens;
    this.sink.onUsage({ contextTokens: tokens, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: null });
  }

  handle(event: PiRecord): void {
    if (event.type === "extension_ui_request") {
      this.ui.handle(event);
      return;
    }
    if (this.compacting) {
      if (event.type === "error") {
        this.fail(new Error(String(event.error ?? event.message ?? "Pi reported an RPC error")));
      } else if (event.type === "compaction_end" || event.type === "auto_compaction_end") {
        if (typeof event.errorMessage === "string" || event.aborted === true) {
          this.fail(new Error(typeof event.errorMessage === "string" ? event.errorMessage : "Pi aborted compaction"));
        }
      }
      return;
    }
    if (!this.prompted || this.ended.signal.aborted || this.cancellation) return;
    switch (event.type) {
      case "message_update":
        this.delta(record(event.assistantMessageEvent));
        break;
      case "text_delta":
      case "thinking_delta":
        this.delta(event);
        break;
      case "tool_execution_start":
      case "tool_execution_update":
      case "tool_execution_end":
        this.tool(event);
        break;
      case "turn_end":
        this.assistantEnd(record(event.message));
        break;
      case "agent_end": {
        const messages = Array.isArray(event.messages) ? event.messages : [];
        const lastAssistant = messages.map(record).findLast((message) => message?.role === "assistant");
        if (lastAssistant) this.readFailure(lastAssistant);
        // Current Pi includes willRetry and follows with agent_settled. Older Pi emits agent_end only.
        if (typeof event.willRetry !== "boolean") this.ended.abort();
        break;
      }
      case "agent_settled":
        if (event.aborted === true) this.failure ??= new Error("Pi aborted the turn");
        this.ended.abort();
        break;
      case "auto_compaction_start":
      case "compaction_start":
        this.sink.onNotice?.("Pi is compacting the conversation.");
        break;
      case "auto_compaction_end":
      case "compaction_end":
        if (typeof event.errorMessage === "string") this.sink.onNotice?.(event.errorMessage);
        else if (event.aborted !== true) this.sink.onNotice?.("Pi compacted the conversation.");
        break;
      case "error":
        throw new Error(typeof event.error === "string" ? event.error : typeof event.message === "string" ? event.message : "Pi reported an RPC error");
    }
  }

  private delta(event: PiRecord | undefined): void {
    if (typeof event?.delta !== "string") return;
    if (event.type === "text_delta") this.sink.onTextDelta(event.delta);
    if (event.type === "thinking_delta") this.sink.onThinkingDelta(event.delta);
  }

  private readFailure(message: PiRecord): void {
    this.failure = undefined;
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      const detail = typeof message.errorMessage === "string" && message.errorMessage;
      this.failure = new Error(detail || (message.stopReason === "error" ? "Pi could not complete the turn" : "Pi aborted the turn"));
    }
  }

  private assistantEnd(message: PiRecord | undefined): void {
    if (message?.role !== "assistant") return;
    this.readFailure(message);
    const usage = record(message.usage);
    if (!usage) return;
    const cachedInputTokens = finite(usage.cacheRead) ?? 0;
    const inputTokens = (finite(usage.input) ?? 0) + cachedInputTokens + (finite(usage.cacheWrite) ?? 0);
    const outputTokens = finite(usage.output) ?? 0;
    const total = finite(usage.totalTokens) ?? inputTokens + outputTokens;
    if (total > 0) this.context = total;
    const cost = finite(record(usage.cost)?.total) ?? null;
    const name = (value: unknown) => typeof value === "string" && value ? value : undefined;
    const provider = name(message.provider);
    const model = name(message.model);
    this.sink.onUsage({ inputTokens, outputTokens, cachedInputTokens, contextTokens: this.context ?? 0, costUsd: cost }, {
      modelId: model ? (provider ? `${provider}/${model}` : model) : null,
      ...(provider && { modelProvider: provider }),
      uncachedInputTokens: finite(usage.input) ?? 0, outputTokens,
      cacheReadTokens: finite(usage.cacheRead) ?? null, cacheWriteTokens: finite(usage.cacheWrite) ?? null,
      // Pi prices the tokens from its own model catalog; the provider did not bill this amount.
      reportedCostUsd: cost, ...(cost !== null && { reportedCostKind: "cli-estimate" as const }),
    });
  }

  private tool(event: PiRecord): void {
    const id = event.toolCallId;
    if (typeof id !== "string" || !id) return;
    if (event.type === "tool_execution_start") {
      if (typeof event.toolName !== "string" || !event.toolName || this.toolOutput.has(id)) return;
      this.toolOutput.set(id, "");
      this.sink.onToolStart({ id, name: event.toolName, input: event.args });
      return;
    }
    const previous = this.toolOutput.get(id);
    if (previous === undefined) return;
    if (event.type === "tool_execution_end") {
      this.toolOutput.delete(id);
      this.sink.onToolFinish({ id, status: event.isError === true ? "error" : "done", result: resultText(event.result) });
      return;
    }
    const text = resultText(event.partialResult);
    if (text === undefined) return;
    this.toolOutput.set(id, text);
    const delta = text.startsWith(previous) ? text.slice(previous.length) : text;
    if (delta) this.sink.onToolOutput(id, delta);
  }
}
