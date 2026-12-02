import { createSignal } from "solid-js";
import type { AcpPlanEntry } from "../../../shared/protocol";

interface AcpPlan {
  entries: AcpPlanEntry[] | null;
  completedAt: number | null;
}

const [plans, setPlans] = createSignal<Record<string, AcpPlan>>({});

export const acpPlans = {
  apply(threadId: string, entries: AcpPlanEntry[] | null): void {
    setPlans((current) => {
      const completed = !!entries?.length && entries.every((entry) => entry.status === "completed");
      const completedAt = completed ? current[threadId]?.completedAt ?? Date.now() : null;
      return { ...current, [threadId]: { entries, completedAt } };
    });
  },
  get(threadId: string | null | undefined): AcpPlanEntry[] | null {
    return threadId ? plans()[threadId]?.entries ?? null : null;
  },
  clear(threadId: string): void {
    setPlans((current) => {
      if (!(threadId in current)) return current;
      const next = { ...current };
      delete next[threadId];
      return next;
    });
  },
};

export function planFor(threadId: string | null | undefined): AcpPlanEntry[] | null {
  return acpPlans.get(threadId);
}

export function planCompletedAt(threadId: string | null | undefined): number | null {
  return threadId ? plans()[threadId]?.completedAt ?? null : null;
}
