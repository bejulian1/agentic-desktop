// The v1.6 Inbox sidebar, as plain functions: which thread goes in the list, in «Arbeider» or in
// «Ferdig», and which threads the project filter keeps. No app state, so they run in unit tests.
import type { Thread } from "../../../shared/protocol.ts";

// A thread that is busy on its own: running, with nothing waiting for you and no error.
export const isWorking = (thread: Thread): boolean =>
  thread.running && thread.pendingApprovals + (thread.pendingQuestions ?? 0) === 0 && thread.lastStatus !== "error";

// The Inbox, split for its three places: the list, «Arbeider» and «Ferdig» (archived threads).
export function splitT3Inbox(threads: readonly Thread[], separateWorking: boolean) {
  const list: Thread[] = [];
  const working: Thread[] = [];
  const settled: Thread[] = [];
  for (const thread of threads) {
    if (thread.archived) settled.push(thread);
    else if (separateWorking && isWorking(thread)) working.push(thread);
    else list.push(thread);
  }
  settled.sort((a, b) => b.updatedAt - a.updatedAt);
  return { list, working, settled };
}

// «Alle prosjekter», one project, or the threads without one.
export type ProjectFilter = "all" | "none" | `project:${string}`;

export function matchesProjectFilter(thread: Thread, filter: ProjectFilter): boolean {
  if (filter === "all") return true;
  const id = thread.mode === "code" ? thread.projectId : thread.chatProjectId ?? null;
  if (filter === "none") return !id;
  return id === filter.slice("project:".length);
}
