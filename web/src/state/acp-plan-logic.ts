import type { AcpPlanEntry, Thread } from "../../../shared/protocol.ts";

export const PLAN_AUTO_COLLAPSE_MS = 4000;

export interface PlanProgress {
  done: number;
  total: number;
  percent: number;
  current?: AcpPlanEntry;
}

export function planProgress(entries: readonly AcpPlanEntry[] | null | undefined): PlanProgress {
  const total = entries?.length ?? 0;
  const done = entries?.filter((entry) => entry.status === "completed").length ?? 0;
  const current = entries?.find((entry) => entry.status === "in_progress")
    ?? entries?.find((entry) => entry.status === "pending");
  return {
    done,
    total,
    percent: total ? Math.round(done * 100 / total) : 0,
    current,
  };
}

export function shouldAutoCollapse(
  entries: readonly AcpPlanEntry[] | null | undefined,
  completedAt: number | null,
  now: number,
): boolean {
  return completedAt !== null && now - completedAt >= PLAN_AUTO_COLLAPSE_MS
    && !!entries?.length && entries.every((entry) => entry.status === "completed");
}

export function handoffAvailable(
  thread: Pick<Thread, "planMode" | "running" | "lastStatus"> | undefined,
  entries: readonly AcpPlanEntry[] | null | undefined,
  hasAssistantAnswer: boolean,
): boolean {
  return !!thread && thread.planMode === true && !thread.running && thread.lastStatus === "done"
    && ((entries?.length ?? 0) > 0 || hasAssistantAnswer);
}

const checkmarks = { completed: "x", in_progress: "~", pending: " " } satisfies Record<AcpPlanEntry["status"], string>;

export function planAsPlainText(
  entries: readonly AcpPlanEntry[] | null | undefined,
  fallbackMarkdown?: string | null,
): string {
  if (!entries?.length) return fallbackMarkdown ?? "";
  return entries.map((entry) => {
    const content = entry.content.trim().replace(/\r\n?|\n/g, "\n  ");
    return `- [${checkmarks[entry.status]}] ${content}`;
  }).join("\n");
}
