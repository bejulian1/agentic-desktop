import type { DriverFailure } from "../../../shared/acp-session.ts";
import { sourceText } from "../../../shared/i18n.ts";
import { JsonRpcError } from "../rpc/jsonrpc-stdio.ts";

export class DriverError extends Error {
  readonly failure: DriverFailure;

  constructor(failure: DriverFailure, options?: ErrorOptions) {
    super(failure.message, options);
    this.name = "DriverError";
    this.failure = failure;
  }
}

export interface ClassifyDriverFailureContext {
  stderrTail?: string;
  redact?: (text: string) => string;
  aborted: boolean;
  startedOutput: boolean;
}

export function classifyDriverFailure(error: unknown, ctx: ClassifyDriverFailureContext): DriverFailure {
  if (error instanceof DriverError && error.failure.detail) return error.failure;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const detailSource = ctx.stderrTail?.trim() || (error instanceof DriverError ? "" : message);
  const detail = (ctx.redact?.(detailSource) ?? detailSource)
    .replace(/\b((?:authorization\s*:\s*)?bearer)\s+[^\s",;]+/gi, "$1 [skjult]")
    .trim().slice(-2000).trimStart();
  const failure = error instanceof DriverError ? error.failure : classify(error, message, ctx);
  return detail ? { ...failure, detail } : failure;
}

function classify(error: unknown, message: string, ctx: ClassifyDriverFailureContext): DriverFailure {
  const code = error instanceof JsonRpcError ? error.code : undefined;
  const errno = (error as NodeJS.ErrnoException | undefined)?.code;
  const name = error instanceof Error ? error.name : undefined;
  if (code === -32000 ||
    /\b(?:unauthorized|unauthenticated|not authenticated|invalid credentials|auth(?:entication)? (?:required|failed)|requires? auth(?:entication)?)\b/i.test(message) ||
    /\b(?:(?:log|sign)[ -]?in (?:is )?required|requires? (?:a )?log[ -]?in|(?:please|must) (?:authenticate|(?:log|sign)[ -]?in))\b/i.test(message)) {
    return { kind: "auth", message: sourceText("Agenten krever innlogging. Logg inn og prøv igjen."), retryable: false, action: "login" };
  }
  if (errno === "ENOENT" || /\bENOENT\b|missing executable|executable is unavailable|executable (?:was )?not found/i.test(message)) {
    return { kind: "not-installed", message: sourceText("Fant ikke agentens program. Fullfør oppsettet."), retryable: false, action: "setup" };
  }
  if (/\bbusy\b|\b(?:pending|active|running) turn\b|\bturn (?:is )?already (?:pending|active|running)\b/i.test(message)) {
    return { kind: "busy", message: sourceText("Tråden har allerede en aktiv kjøring hos agenten."), retryable: false };
  }
  // Whole-word 429: stderr tails carry timings, ports and line numbers that merely contain it.
  const usageLimit = /rate.?limit|\bquota\b|usage limit|too many requests|\b429\b/i;
  if (code === -32029 || usageLimit.test(message) || usageLimit.test(ctx.stderrTail ?? "")) {
    return { kind: "usage-limit", message: sourceText("Bruksgrensen er nådd. Prøv igjen senere eller bytt agent."), retryable: false };
  }
  if (name === "TimeoutError" || name === "AbortError" || /\b(?:timed out|timeout)\b/i.test(message)) {
    return { kind: "timeout", message: sourceText("Agenten svarte ikke i tide."), retryable: false, action: "retry" };
  }
  if (!ctx.aborted && code === -32800) {
    return { kind: "agent-cancelled", message: sourceText("Agenten avbrøt turen."), retryable: false, action: "retry" };
  }
  if (!ctx.aborted && (errno === "EPIPE" || errno === "ERR_STREAM_DESTROYED" ||
    /transport (?:is )?closed|child (?:process )?(?:exited|is not running)/i.test(message))) {
    return { kind: "crashed", message: sourceText("Agentprosessen stoppet uventet."), retryable: !ctx.startedOutput, action: "restart" };
  }
  if (code === -32700 || code === -32600 || code === -32601 || code === -32602 ||
    /invalid session id|protocol version mismatch|(?:unsupported|does not support) (?:ACP )?protocol version|JSON line exceeds the size limit/i.test(message)) {
    return { kind: "protocol", message: sourceText("Agenten sendte et ugyldig svar."), retryable: !ctx.startedOutput, action: "restart" };
  }
  return { kind: "unknown", message: sourceText("Agenten feilet uventet."), retryable: false, action: "retry" };
}
