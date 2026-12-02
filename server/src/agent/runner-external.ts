import { lstatSync } from "node:fs";
import path from "node:path";
import type { DriverFailure } from "../../../shared/acp-session.ts";
import type { Store } from "../db.ts";
import { blobAt, changedBetween } from "../drivers/checkpoint-changes.ts";
import { DriverError } from "../drivers/failure.ts";
import { isProtectedPath, PathError, realDeepest } from "../paths.ts";
import { repository } from "./checkpoints.ts";
import type { Turns } from "./turns.ts";

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export function driverFailureOf(error: unknown, redact: (text: string) => string): DriverFailure | undefined {
  if (!(error instanceof DriverError)) return;
  const { failure } = error;
  return { ...failure, message: redact(failure.message), ...(failure.detail && { detail: redact(failure.detail) }) };
}

export interface DriverTurnChangesContext {
  turns: Turns;
  root: string;
  turnId: string;
  before?: string;
  after?: string;
}

export async function recordDriverTurnChanges({ turns, root, turnId, before, after }: DriverTurnChangesContext): Promise<void> {
  if (!before || !after) return;
  const workspace = await repository(root);
  if (!workspace) return;
  const files = await changedBetween(workspace.folder, before, after, { regularFilesOnly: true });
  for (const { path: relative, status } of files) {
    const repoPath = workspace.scope ? `${workspace.scope}/${relative}` : relative;
    const rel = path.normalize(relative);
    if (isProtectedPath(rel) || isProtectedPath(path.normalize(repoPath))) continue;
    const absolute = path.join(workspace.folder, rel);
    try {
      if (realDeepest(absolute) !== absolute) continue;
      const stat = lstatSync(absolute, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) continue;
    } catch (error) {
      if (error instanceof PathError) continue;
      throw error;
    }
    const [beforeBytes, afterBytes] = await Promise.all([
      status === "A" ? null : blobAt(workspace.root, before, repoPath, MAX_FILE_BYTES),
      status === "D" ? null : blobAt(workspace.root, after, repoPath, MAX_FILE_BYTES),
    ]);
    // A missing or oversized preimage/postimage cannot be used for a reversible content diff.
    if (beforeBytes === "too-large" || afterBytes === "too-large" ||
      (status !== "A" && beforeBytes === null) || (status !== "D" && afterBytes === null)) continue;
    turns.capture(turnId, rel, beforeBytes);
    turns.recordAfter(turnId, rel, afterBytes);
  }
}

export function invalidateExternalSession(store: Store, threadId: string): boolean {
  const thread = store.thread(threadId);
  if (!thread?.engineId || thread.engineId === "direct" || thread.externalSessionId == null) return false;
  store.updateThread(threadId, { externalSessionId: null });
  return true;
}
