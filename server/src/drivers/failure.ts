import type { DriverFailure } from "../../../shared/acp-session.ts";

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
  aborted: boolean;
  startedOutput: boolean;
}

export function classifyDriverFailure(error: unknown, _ctx: ClassifyDriverFailureContext): DriverFailure {
  if (error instanceof DriverError) return error.failure;
  const message = error instanceof Error && error.message ? error.message : "Ukjent feil";
  return { kind: "unknown", message, retryable: false, action: "retry" };
}
