import { isGitHubLinkedPr, parseLinkedPr, pullKey, pullUrl } from "../../../shared/linked-pr";
import type { GitHubScope, LinkedPr, PrWatch, RunStatus, RunWatchStatus, Thread } from "../../../shared/protocol";
import { ApiError, get } from "../lib/api";
import { lookupMessage, t } from "../lib/i18n";
import { prWatchMode, prWatchStatus } from "../lib/pr-watch";
import { app, toast } from "../state/app";
import { linkedPrHostName, linkedPrTitle } from "../state/git-host";
import { removePrWatch, savePrWatch } from "../state/pr-watch";

type TaskWatch = {
  threadId: string;
  title: string;
  run?: RunWatchStatus;
  timer?: ReturnType<typeof setTimeout>;
  problem?: string;
  stopped?: boolean;
};
type Status = { title: string; text?: string; rows?: Array<[string, string]>; link?: { url: string; label: string } };

let activeTask: TaskWatch | null = null;
let latestTask: TaskWatch | null = null;

const RUN_LABELS: Record<RunStatus, string> = {
  get running() { return t("Kjører"); }, get done() { return t("Ferdig"); }, get error() { return t("Feil"); }, get stopped() { return t("Stoppet"); }, get interrupted() { return t("Avbrutt"); },
};
const TASK_INTERVAL = 5000;
const title = () => t("Babysit");

function scheduleTask(watch: TaskWatch, delay = TASK_INTERVAL): void {
  watch.timer = setTimeout(() => void pollTask(watch), Math.min(delay, 2_147_483_647));
}

async function pollTask(watch: TaskWatch, first = false): Promise<void> {
  try {
    const request = watch.run ? `?run=${encodeURIComponent(watch.run.id)}` : "";
    const { run } = await get<{ run: RunWatchStatus | null }>(`/api/threads/${encodeURIComponent(watch.threadId)}/run-watch${request}`);
    if (activeTask !== watch) return;
    if (!run || (first && run.status !== "running")) {
      watch.problem = t("Tråden har ingen aktiv kjøring. Start en melding før du bruker /babysit.");
      activeTask = null;
      return;
    }
    watch.run = run;
    watch.problem = undefined;
    if (run.status !== "running") {
      activeTask = null;
      toast(`«${watch.title}» · ${RUN_LABELS[run.status]}`, run.status === "error" ? "error" : "info");
      return;
    }
  } catch (error) {
    if (activeTask !== watch) return;
    const message = error instanceof Error ? error.message : t("Kunne ikke hente status.");
    watch.problem = message;
    const retry = error instanceof ApiError && (error.status === 0 || error.status === 429 ||
      (error.status >= 500 && error.body?.code !== "bad-token"));
    if (first || !retry) {
      activeTask = null;
      if (!first) toast(t("Oppfølgingen av {target} stoppet. {message}", { target: watch.title, message }));
      return;
    }
    const retryAt = error.body?.resetAt;
    scheduleTask(watch, typeof retryAt === "number" ? Math.max(TASK_INTERVAL, retryAt - Date.now()) : TASK_INTERVAL);
    return;
  }
  scheduleTask(watch);
}

function taskStatus(): Status {
  const watch = latestTask;
  if (!watch) return { title: title(), text: t("Ingen oppfølging ennå. Bruk /babysit for en aktiv tråd eller /babysit pr med en GitHub-lenke.") };
  const stage = activeTask ? t("Følger") : watch.stopped ? t("Stoppet av deg") : watch.problem ? t("Stoppet") : t("Avsluttet");
  const rows: Array<[string, string]> = [[stage, watch.title]];
  if (watch.run) rows.push([t("Kjøring"), RUN_LABELS[watch.run.status]]);
  if (watch.problem) rows.push([t("Status kunne ikke hentes"), watch.problem]);
  return { title: title(), rows };
}

const watchLabel = (watch: PrWatch) => `${watch.repo} #${watch.number}`;

function watchStatus(watches: PrWatch[]): Status {
  const rows: Array<[string, string]> = [];
  for (const watch of watches) {
    rows.push([watchLabel(watch), `${prWatchMode(watch.mode)} · ${prWatchStatus(watch.status)}`]);
    if (watch.error) rows.push([t("Status kunne ikke hentes"), lookupMessage(watch.error)]);
  }
  const url = watches.length === 1 ? watches[0].url : undefined;
  return { title: title(), rows, link: url ? { url, label: t("Åpne på GitHub") } : undefined };
}

// Only GitHub reviews can be watched. Others get a link instead of a request to /api/github.
function otherHostStatus(pull: LinkedPr): Status {
  const customHosts = app.settings.customGitHosts ?? [];
  const url = pull.url ?? pullUrl(pull, customHosts);
  return {
    title: title(),
    text: t("{review} kan ikke overvåkes her. Overvåking virker bare for GitHub-PR-er.", { review: linkedPrTitle(pull, customHosts) }),
    link: url ? { url, label: t("Åpne på {host}", { host: linkedPrHostName(pull, customHosts) }) } : undefined,
  };
}

async function pullTarget(arg: string, thread: Thread, projectId: string | null): Promise<LinkedPr | null> {
  if (!arg) return thread.linkedPr ?? null;
  const pull = parseLinkedPr(arg, app.settings.customGitHosts ?? []);
  if (pull) return pull;
  const match = /^#?([1-9]\d{0,9})$/.exec(arg);
  if (!match) return null;
  const number = Number(match[1]);
  if (thread.linkedPr?.number === number) return thread.linkedPr;
  if (!projectId) return null;
  const scopes = await get<GitHubScope[]>("/api/github/projects");
  const repo = scopes.find(scope => scope.id === projectId)?.repo;
  return repo ? { repo, number } : null;
}

export async function babysit(arg: string, thread: Thread | undefined, projectId: string | null): Promise<Status> {
  const [command, ...rest] = arg.trim().split(/\s+/);
  const savedThread = thread && !thread.temporary ? thread : undefined;
  const watchesForThread = () => savedThread
    ? get<PrWatch[]>(`/api/github/watches?${new URLSearchParams({ threadId: savedThread.id })}`) : Promise.resolve([]);
  try {
    switch (command.toLowerCase()) {
      case "status": {
        if (rest.length) break;
        const watches = await watchesForThread();
        return watches.length ? watchStatus(watches) : taskStatus();
      }
      case "stop": {
        const watches = await watchesForThread();
        if (rest.length && savedThread) {
          const pull = await pullTarget(rest.join(" "), savedThread, projectId);
          const watch = pull && watches.find(item => pullKey(item) === pullKey(pull));
          if (watch) {
            await removePrWatch(watch);
            return { title: title(), rows: [[t("Stoppet av deg"), watchLabel(watch)]] };
          }
          return { title: title(), text: t("Fant ikke PR-overvåkingen.") };
        }
        if (activeTask && (!savedThread || activeTask.threadId === savedThread.id || !watches.length)) {
          clearTimeout(activeTask.timer);
          activeTask.stopped = true;
          activeTask.problem = undefined;
          activeTask = null;
          return taskStatus();
        }
        if (watches.length > 1) return { title: title(), text: t("Bruk /babysit stop med PR-nummer eller GitHub-lenke.") };
        if (watches.length === 1) {
          await removePrWatch(watches[0]);
          return { title: title(), rows: [[t("Stoppet av deg"), watchLabel(watches[0])]] };
        }
        return { title: title(), text: t("Ingen aktiv oppfølging å stoppe.") };
      }
      case "pr": {
        if (!savedThread) return { title: title(), text: t("Åpne eller start en tråd for å overvåke PR-en.") };
        const autoWake = rest.at(-1) === "--auto-wake";
        const reference = (autoWake ? rest.slice(0, -1) : rest).join(" ");
        const pull = await pullTarget(reference, savedThread, projectId);
        if (!pull) return { title: title(), text: t("Oppgi en GitHub-PR-lenke, eller bruk /babysit pr #14 i et Kode-prosjekt.") };
        if (!isGitHubLinkedPr(pull)) return otherHostStatus(pull);
        return watchStatus([await savePrWatch(savedThread.id, pull, autoWake ? "auto-wake" : undefined)]);
      }
      case "":
      case "task": {
        if (rest.length) break;
        if (!thread) return { title: title(), text: t("Start en kjøring i denne tråden først.") };
        if (activeTask) return { title: title(), text: t("Følger allerede {target}. Bruk /babysit status eller /babysit stop.", { target: activeTask.title }) };
        const watch = { threadId: thread.id, title: thread.title };
        latestTask = activeTask = watch;
        await pollTask(watch, true);
        return taskStatus();
      }
    }
  } catch (error) {
    return { title: title(), text: error instanceof Error ? error.message : t("Kunne ikke hente status.") };
  }
  return { title: title(), text: t("Bruk /babysit task, /babysit pr, /babysit status eller /babysit stop.") };
}
