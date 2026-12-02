import type { DriverFailure, DriverListing, Thread } from "../../../shared/protocol.ts";

export interface AcpRowStatus {
  kind: "running" | "waiting" | "error" | "stopped" | "done" | "idle";
  text: string;
  title?: string;
}

export interface AcpRowMetaView {
  agentName: string;
  agentId: string;
  branch: string | null;
  status: AcpRowStatus;
}

export function formatShortElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

type RowThread = Pick<Thread, "engineId" | "modelId" | "running" | "lastStatus" | "worktreeBranch" | "pendingApprovals" | "pendingQuestions">;

function rowStatus(thread: RowThread, runningSince: number | undefined, now: number, lastFailure?: DriverFailure): AcpRowStatus {
  if ((thread.pendingApprovals ?? 0) + (thread.pendingQuestions ?? 0) > 0) {
    return { kind: "waiting", text: "Venter på deg" };
  }
  if (thread.running) {
    return { kind: "running", text: runningSince === undefined ? "Jobber…" : `Jobber · ${formatShortElapsed(now - runningSince)}` };
  }
  switch (thread.lastStatus) {
    case "error": return { kind: "error", text: "Feilet", title: lastFailure?.message };
    case "stopped": return { kind: "stopped", text: "Stoppet" };
    case "done": return { kind: "done", text: "" };
    default: return { kind: "idle", text: "" };
  }
}

export function rowMeta(
  thread: RowThread,
  listing: Pick<DriverListing, "id" | "name"> | undefined,
  projectBranch: string | null,
  runningSince: number | undefined,
  now: number,
  lastFailure?: DriverFailure,
): AcpRowMetaView {
  return {
    agentId: thread.engineId ?? "acp",
    agentName: listing?.name ?? thread.engineId ?? "Agent",
    branch: thread.worktreeBranch || projectBranch || null,
    status: rowStatus(thread, runningSince, now, lastFailure),
  };
}
