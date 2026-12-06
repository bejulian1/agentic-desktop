import { snoozedIndefinitely, type Thread } from "../../../shared/protocol";
import { waitingCount } from "./thread-status";
import { language, t } from "../lib/i18n";

export const snoozedAt = (thread: Thread, now: number): boolean => (thread.snoozedUntil ?? 0) > now;

// The next time a snooze runs out. An indefinite snooze never does, so it arms no timer (a timer
// that far out would also overflow setTimeout's 32-bit delay).
export function nextWake(threads: readonly Thread[], now: number): number {
  return threads.reduce((next, thread) => snoozedAt(thread, now) && !snoozedIndefinitely(thread.snoozedUntil) ? Math.min(next, thread.snoozedUntil!) : next, Infinity);
}

// «Utsatt til tir. 09:00», or «Utsatt på ubestemt tid» for a snooze without a wake time.
export function snoozeLabel(at: number): string {
  if (snoozedIndefinitely(at)) return t("Utsatt på ubestemt tid");
  return t("Utsatt til {time}", { time: new Date(at).toLocaleString(language(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) });
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

export function splitInbox(
  threads: readonly Thread[],
  now: number,
  hideWorking: boolean,
  unread: ReadonlySet<string>,
  activeIds: ReadonlySet<string> = EMPTY_IDS,
  separateSnoozed = true,
) {
  const active: Thread[] = [];
  const working: Thread[] = [];
  const snoozed: Thread[] = [];
  for (const thread of threads) {
    if (separateSnoozed && snoozedAt(thread, now)) snoozed.push(thread);
    else if (
      hideWorking &&
      thread.running &&
      !thread.pinned &&
      !activeIds.has(thread.id) &&
      !waitingCount(thread) &&
      thread.lastStatus !== "error" &&
      !unread.has(thread.id)
    ) working.push(thread);
    else active.push(thread);
  }
  snoozed.sort((a, b) => a.snoozedUntil! - b.snoozedUntil!);
  return { active, working, snoozed };
}

export function inboxOrder(unread: ReadonlySet<string>, order = (a: Thread, b: Thread) => b.updatedAt - a.updatedAt) {
  const rank = (thread: Thread) => waitingCount(thread) ? 0 : thread.lastStatus === "error" || unread.has(thread.id) ? 1 : 2;
  return (a: Thread, b: Thread) => Number(b.pinned) - Number(a.pinned) || rank(a) - rank(b) || order(a, b);
}
