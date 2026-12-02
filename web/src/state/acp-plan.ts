import { createSignal } from "solid-js";
import type { AcpPlanEntry } from "../../../shared/protocol";

const [plans, setPlans] = createSignal<Record<string, AcpPlanEntry[] | null>>({});

export const acpPlans = {
  apply(threadId: string, entries: AcpPlanEntry[] | null): void {
    setPlans((current) => ({ ...current, [threadId]: entries }));
  },
  get(threadId: string | null | undefined): AcpPlanEntry[] | null {
    return threadId ? plans()[threadId] ?? null : null;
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
