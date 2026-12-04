import type { Thread } from "../../../shared/protocol.ts";
import { isDirectThread } from "./workspace-kind.ts";

export function cycleThread(
  threads: readonly Thread[],
  currentId: string | null | undefined,
  dir: 1 | -1,
  now = Date.now(),
): Thread | undefined {
  const current = threads.find((thread) => thread.id === currentId);
  if (!current) return undefined;

  const direct = isDirectThread(current);
  const candidates = threads.filter((thread) =>
    thread.projectId === current.projectId && isDirectThread(thread) === direct &&
    !thread.archived && !thread.temporary && (thread.snoozedUntil ?? 0) <= now,
  ).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id, "en"));

  if (candidates.length < 2) return undefined;
  const index = candidates.indexOf(current);
  if (index === -1) return undefined;
  return candidates[(index + dir + candidates.length) % candidates.length];
}
