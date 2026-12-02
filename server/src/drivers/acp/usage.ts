import type { RunRedaction } from "../../agent/redact.ts";
import type { DriverEventSink } from "../types.ts";
import { configOption, text, type AcpSession } from "./session-config.ts";

export function reportAcpUsage(
  usage: Record<string, unknown>,
  sink: DriverEventSink,
  session: AcpSession,
  costBefore: number | undefined,
  options: { inputIncludesCache?: boolean; redaction: RunRedaction },
): void {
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
  const uncached = options.inputIncludesCache ? Math.max(0, input - (cacheRead ?? 0) - (cacheWrite ?? 0)) : input;
  const model = text(configOption(session, "model")?.currentValue) ?? text(session.models.currentModelId) ?? null;
  sink.onUsage({
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: cacheRead ?? 0,
    contextTokens: tokens(usage.totalTokens),
    costUsd: cost,
  }, {
    modelId: model && options.redaction.text(model) === model ? model : null,
    uncachedInputTokens: uncached,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    reportedCostUsd: cost,
    ...(cost !== null && { reportedCostKind: "cli-estimate" as const }),
  });
}
