import type { LinkedPr, Thread } from "../../../shared/protocol";
import { isGitHubLinkedPr, parseLinkedPr, pullUrl, validPullReference } from "../../../shared/linked-pr";
import type { CustomGitHostConfig } from "../../../shared/git-hosts";
import { patch } from "../lib/api";
import { t } from "../lib/i18n";
import { app, report } from "../state/app";
import { detectedGitHostFor, linkedPrHostName, linkedPrShortLabel } from "../state/git-host";
import { promptDialog } from "./dialogs";

export function updateThreadPull(threadId: string, linkedPr: LinkedPr | null) {
  return patch(`/api/threads/${threadId}`, { linkedPr }).catch(report);
}

/** A review link from any known host, or GitHub's owner/repo#123 shorthand. */
export function parseThreadPull(value: string, customHosts: readonly CustomGitHostConfig[] = []): LinkedPr | null {
  const parsed = parseLinkedPr(value, customHosts);
  if (parsed) return parsed;
  const short = /^([^\s/#]+\/[^\s/#]+)#([1-9]\d{0,9})$/.exec(value.trim());
  return short && validPullReference(short[1], Number(short[2])) ? { repo: short[1], number: Number(short[2]) } : null;
}

/** True when the thread or its project points at a host other than GitHub. */
export function threadUsesOtherHost(thread: Thread): boolean {
  if (thread.linkedPr) return !isGitHubLinkedPr(thread.linkedPr);
  const host = detectedGitHostFor(thread.projectId);
  return !!host && host.hostId !== "github";
}

/** "Endre GitHub-PR…", "Endre GitLab-MR…", or "Knytt til GitHub-PR…" / "Knytt til PR/MR…". */
export function threadPullLabel(thread: Thread): string {
  const linked = thread.linkedPr;
  if (linked) {
    if (isGitHubLinkedPr(linked)) return t("Endre GitHub-PR…");
    return t("Endre {host}-{review}…", { host: linkedPrHostName(linked, app.settings.customGitHosts), review: linkedPrShortLabel(linked) });
  }
  return threadUsesOtherHost(thread) ? t("Knytt til PR/MR…") : t("Knytt til GitHub-PR…");
}

export async function editThreadPull(thread: Thread): Promise<void> {
  const linked = thread.linkedPr;
  const customHosts = app.settings.customGitHosts ?? [];
  const github = !threadUsesOtherHost(thread);
  const value = await promptDialog({
    title: github ? t("Lenke til GitHub-PR") : t("Lenke til kodegjennomgang"),
    value: linked ? linked.url ?? pullUrl(linked, customHosts) : "",
    confirm: t("Lagre"),
    validate: (value) => parseThreadPull(value, customHosts) ? undefined
      : github ? t("Lim inn en gyldig lenke til en GitHub-PR.") : t("Lim inn en gyldig lenke til en PR, MR eller Gerrit-endring."),
  });
  const pull = value && parseThreadPull(value, customHosts);
  if (pull) await updateThreadPull(thread.id, pull);
}
