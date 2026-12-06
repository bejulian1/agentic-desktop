import { language, t } from "../lib/i18n.ts";
// What the thread menu does, shared by the sidebar, the smart sidebar and the shortcuts: pin,
// side chat, branches, copy, snooze, a new window and archive.
import { SNOOZE_INDEFINITE, snoozedIndefinitely, type GitInfo, type RegenerateTitleResult, type Thread, type ThreadEventEnvelope } from "../../../shared/protocol";
import { get, patch, post } from "../lib/api";
import { app, archiveThread, report, scopeOf, setApp, toast } from "./app";
import { forkThread } from "./actions";
import { gridFor } from "./grid";
import { openThread } from "./navigate";
import { openDetachedWindow } from "./windows";
import { promptDialog } from "../ui/dialogs";

export async function setPinned(thread: Thread, pinned: boolean): Promise<void> {
  try {
    await patch(`/api/threads/${thread.id}`, { pinned });
    toast(pinned ? t("Festet tråden.") : t("Løsnet tråden."), "info");
  } catch (err) {
    report(err);
  }
}

// A new title from the conversation so far. The title is set here too, in case the update over the
// socket comes later; the server falls back to a local summary when no model can be reached.
export async function regenerateThreadTitle(thread: Thread): Promise<string | null> {
  try {
    const result = await post<RegenerateTitleResult>(`/api/threads/${thread.id}/regenerate-title`, {});
    if (app.threads[thread.id]) setApp("threads", thread.id, "title", result.title);
    toast(t("Oppdaterte tittelen."), "info");
    return result.title;
  } catch (err) {
    report(err);
    return null;
  }
}

export async function setSnoozed(thread: Thread, until: number | null): Promise<void> {
  try {
    await patch(`/api/threads/${thread.id}`, { snoozedUntil: until });
    toast(!until ? t("Hentet tilbake.")
      : snoozedIndefinitely(until) ? t("Utsatt på ubestemt tid. Tråden kommer tilbake når du henter den eller det skjer noe nytt.")
      : t("Utsatt til {time}.", { time: new Date(until).toLocaleString(language(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) }), "info");
  } catch (err) {
    report(err);
  }
}

export type SnoozeId = "1h" | "3h" | "tonight" | "tomorrow" | "week" | "indefinite";

// The snooze choices, T3-style, each with the local wall-clock time it wakes in parentheses.
// I kveld is offered only before 18:00. Tomorrow and next Monday use local wall time, including
// across daylight-saving changes. Indefinite never wakes by itself (SNOOZE_INDEFINITE).
export function snoozeTimes(now = new Date()): Array<{ id: SnoozeId; label: string; at: number }> {
  const at = (days: number, hour: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const clock = (time: number) => new Date(time).toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit" });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  const oneHour = now.getTime() + 3_600_000;
  const threeHours = now.getTime() + 10_800_000;
  const tonight = at(0, 18);
  const tomorrow = at(1, 9);
  const week = at(toMonday, 9);
  return [
    { id: "1h", label: t("Om 1 time ({time})", { time: clock(oneHour) }), at: oneHour },
    { id: "3h", label: t("Om 3 timer ({time})", { time: clock(threeHours) }), at: threeHours },
    ...(tonight > now.getTime() ? [{ id: "tonight" as const, label: t("I kveld ({time})", { time: clock(tonight) }), at: tonight }] : []),
    { id: "tomorrow", label: t("I morgen ({time})", { time: clock(tomorrow) }), at: tomorrow },
    { id: "week", label: t("Neste uke ({time})", { time: new Date(week).toLocaleString(language(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) }), at: week },
    { id: "indefinite", label: t("På ubestemt tid"), at: SNOOZE_INDEFINITE },
  ];
}

const localDateTime = (at: Date): string =>
  new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export async function chooseSnoozeTime(thread: Thread): Promise<void> {
  if (thread.temporary) return;
  const value = await promptDialog({
    title: t("Velg tidspunkt for å vekke tråden"),
    value: localDateTime(new Date(Date.now() + 3_600_000)),
    min: localDateTime(new Date(Date.now() + 60_000)),
    confirm: t("Utsett"),
    type: "datetime-local",
    validate: (value) => {
      const date = new Date(value);
      if (date.getTime() > Date.now() && localDateTime(date) === value) return;
      return t("Velg et gyldig tidspunkt i fremtiden.");
    },
  });
  if (value) await setSnoozed(thread, new Date(value).getTime());
}

// The copy or the side chat opens beside the original, so both stay in view.
async function openBeside(originalId: string, thread: Thread): Promise<void> {
  const grid = gridFor(scopeOf(thread));
  await grid.loaded;
  const pane = grid.paneWith(originalId);
  if (!pane || !grid.split(pane.id, "right", thread.id)) await openThread(thread);
}

export async function sideChat(thread: Thread, onCreated?: (side: Thread) => void): Promise<void> {
  try {
    const side = await post<Thread>("/api/threads", { projectId: thread.projectId, mode: thread.mode, sideOf: thread.id });
    onCreated?.(side);
    await openBeside(thread.id, side);
  } catch (err) {
    report(err);
  }
}

export async function forkFromLast(thread: Thread): Promise<void> {
  try {
    const branch = await post<Thread>(`/api/threads/${thread.id}/fork`, { from: "last" });
    await openBeside(thread.id, branch);
    toast(t("Laget «{title}» fra siste melding.", { title: branch.title }), "info");
  } catch (err) {
    report(err);
  }
}

export const forkWhole = (thread: Thread) => forkThread(thread.id);

// Event pages are ordered oldest first. Each request starts after the last event already read.
export async function* threadEventPages(threadId: string): AsyncGenerator<ThreadEventEnvelope[]> {
  const size = 5000;
  let after = 0;
  for (;;) {
    const page = await get<ThreadEventEnvelope[]>(`/api/threads/${encodeURIComponent(threadId)}/events?after=${after}&limit=${size}`);
    if (page.length) yield page;
    if (page.length < size) return;
    after = page[page.length - 1].seq;
  }
}

// The conversation as plain text or Markdown: what was said, without tool details.
async function transcript(thread: Thread, format: "text" | "markdown" | "last"): Promise<string> {
  const parts: Array<{ who: "user" | "model"; text: string }> = [];
  const answers = new Map<string, { text: string }>();
  for await (const page of threadEventPages(thread.id)) {
    for (const { event } of page) {
      if (event.type === "user.message") parts.push({ who: "user", text: event.text });
      else if (event.type === "text.delta" || event.type === "history.answer") {
        const answer = answers.get(event.messageId);
        if (answer) answer.text += event.text;
        else {
          const part = { who: "model" as const, text: event.text };
          answers.set(event.messageId, part);
          parts.push(part);
        }
      }
    }
  }
  const shown = parts.filter((p) => p.text.trim());
  if (format === "last") return shown.findLast((p) => p.who === "model")?.text.trim() ?? "";
  if (format === "markdown") return [`# ${thread.title}`, ...shown.map((p) => `## ${p.who === "user" ? t("Du") : t("Assistent")}\n\n${p.text.trim()}`)].join("\n\n") + "\n";
  return shown.map((p) => `${p.who === "user" ? t("Du") : t("Assistent")}: ${p.text.trim()}`).join("\n\n") + "\n";
}

async function copy(text: string, success: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(success, "info");
  } catch {
    toast(t("Nettleseren slapp ikke til utklippstavlen."));
  }
}

// Kopier › Sti and Gren. A thread in its own Git worktree has its own folder and branch; other
// Kode threads use the project's folder and the branch checked out there.
export function threadPath(thread: Thread): string | null {
  return thread.worktreePath || (thread.projectId ? app.projects[thread.projectId]?.path : undefined) || null;
}

export async function threadBranch(thread: Thread, cached?: GitInfo): Promise<string | null> {
  if (thread.worktreeBranch) return thread.worktreeBranch;
  if (!thread.projectId || !app.projects[thread.projectId]) return null;
  const info = cached ?? await get<GitInfo>(`/api/projects/${thread.projectId}/git`).catch(() => undefined);
  return info && !info.detached ? info.branch : null;
}

export async function copyThreadPath(thread: Thread): Promise<void> {
  const where = threadPath(thread);
  if (!where) return toast(t("Tråden har ingen mappe å kopiere."), "info");
  await copy(where, t("Kopierte stien."));
}

export async function copyThreadBranch(thread: Thread, cached?: GitInfo): Promise<void> {
  const branch = await threadBranch(thread, cached);
  if (!branch) return toast(t("Mappen er ikke et Git-arbeidstre, så det er ingen gren å kopiere."), "info");
  await copy(branch, t("Kopierte grenen {branch}.", { branch }));
}

export async function copyThread(thread: Thread, as: "text" | "markdown" | "last" | "id"): Promise<void> {
  try {
    if (as === "id") return await copy(thread.id, t("Kopierte tråd-ID-en."));
    const text = await transcript(thread, as);
    if (as === "last" && !text) return toast(t("Tråden har ingen svar å kopiere ennå."), "info");
    const labels = { text: t("Kopierte tråden som tekst."), markdown: t("Kopierte tråden som Markdown."), last: t("Kopierte siste svar.") };
    await copy(text, labels[as]);
  } catch (err) {
    report(err);
  }
}

// The same detaching as Løsriv on a pane. A thread that is in no pane gets one first.
export async function openInWindow(thread: Thread): Promise<void> {
  const grid = gridFor(scopeOf(thread));
  await grid.loaded;
  let paneId = grid.paneWith(thread.id)?.id ?? null;
  if (!paneId) paneId = grid.addPane(thread.id, false);
  const entry = paneId ? grid.detach(paneId) : null;
  openDetachedWindow(entry ?? { id: `solo-${thread.id}`, threadId: thread.id });
}

export async function openInPane(thread: Thread): Promise<void> {
  const grid = gridFor(scopeOf(thread));
  await grid.loaded;
  if (!grid.paneWith(thread.id)) grid.addPane(thread.id);
  await openThread(thread);
}

// Round 14 (SPEC 30.4): the toast says what happened and can undo it.
export async function toggleArchived(thread: Thread): Promise<void> {
  const archived = !thread.archived;
  try {
    await archiveThread(thread.id, archived);
    toast(archived ? t("Arkiverte «{title}».", { title: thread.title }) : t("Gjenopprettet «{title}».", { title: thread.title }), "info", {
      label: t("Angre"),
      run: () => void archiveThread(thread.id, !archived).catch(report),
    });
  } catch (err) {
    report(err);
  }
}

export function threadById(id: string | null | undefined): Thread | undefined {
  return id ? app.threads[id] : undefined;
}
