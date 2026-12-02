import type { DriverFailure } from "../../../shared/acp-session.ts";
import type { Store } from "../db.ts";
import { DriverError } from "../drivers/failure.ts";
import type { Turns } from "./turns.ts";

export function driverFailureOf(error: unknown): DriverFailure | undefined {
  return error instanceof DriverError ? error.failure : undefined;
}

export interface DriverTurnChangesContext {
  turns: Turns;
  root: string;
  turnId: string;
  before?: string;
  after?: string;
}

export async function recordDriverTurnChanges(_ctx: DriverTurnChangesContext): Promise<void> {
  // Implemented in T05.
}

export function invalidateExternalSession(_store: Store, _threadId: string): boolean {
  // Implemented in T05.
  return false;
}
