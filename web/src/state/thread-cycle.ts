import type { Thread } from "../../../shared/protocol.ts";

const isExternal = (thread: Thread): boolean => !!thread.engineId && thread.engineId !== "direct";

export function cycleThread(
  threads: readonly Thread[],
  currentId: string | null | undefined,
  dir: 1 | -1,
  now = Date.now(),
): Thread | undefined {
  const current = threads.find((thread) => thread.id === currentId);
  if (!current) return undefined;

  const external = isExternal(current);
  const candidates = threads.filter((thread) =>
    thread.projectId === current.projectId && isExternal(thread) === external &&
    !thread.archived && !thread.temporary && (thread.snoozedUntil ?? 0) <= now,
  ).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id, "en"));

  if (candidates.length < 2) return undefined;
  const index = candidates.indexOf(current);
  if (index === -1) return undefined;
  return candidates[(index + dir + candidates.length) % candidates.length];
}
