import type { DriverEventSink } from "../types.ts";
import { list, record } from "./callbacks.ts";
import { text, type AcpSession } from "./session-config.ts";

export interface AcpToolTrack {
  output: string;
  done: boolean;
}

export interface AcpUpdateTarget {
  session: AcpSession;
  sink: DriverEventSink;
  tools: Map<string, AcpToolTrack>;
  cwd: string;
  linkTerminal(terminalId: string, toolCallId: string): void;
  markOutput(): void;
}

export function contentText(value: unknown): string | undefined {
  const { type, text: content } = record(value);
  return type === "text" ? text(content) : undefined;
}

export function applySessionUpdate(target: AcpUpdateTarget, change: Record<string, unknown>): void {
  const { sink, session } = target;
  switch (change.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const content = contentText(change.content);
      if (content && change.sessionUpdate === "agent_message_chunk") {
        target.markOutput();
        sink.onTextDelta(content);
      } else if (content) {
        sink.onThinkingDelta(content);
      }
      break;
    }
    case "tool_call":
    case "tool_call_update":
      applyToolUpdate(target, change);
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

function applyToolUpdate(target: AcpUpdateTarget, change: Record<string, unknown>): void {
  const id = text(change.toolCallId);
  if (!id || id.length > 4096) return;
  const { sink, tools } = target;
  let tool = tools.get(id);
  if (!tool) {
    const name = text(change.name) ?? text(change.kind) ?? text(change.title) ?? "ACP tool";
    tool = { output: "", done: false };
    tools.set(id, tool);
    target.markOutput();
    sink.onToolStart({
      id,
      name,
      summary: text(change.title),
      input: change.rawInput,
      status: change.status === "pending" ? "pending" : "running",
    });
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
