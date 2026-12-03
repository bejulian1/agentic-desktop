import { createEffect, createMemo, on, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { LinkedPr, Project, Thread } from "../../../shared/protocol";
import { isGitHubLinkedPr } from "../../../shared/linked-pr";
import { t } from "../lib/i18n";
import { formatShortElapsed, rowMeta } from "../state/acp-row-meta";
import { lastFailure } from "../state/acp-session";
import { app } from "../state/app";
import { useClock } from "../state/clock";
import { groupByProjectId } from "../state/repo-groups";
import { driverFor } from "../state/workspace-kind";
import { GitHostIcon } from "./GitHostIcon";
import { linkedPrHostIcon, linkedPrHostName, linkedPrShortLabel, linkedPrTitle } from "../state/git-host";
import { IconBranch, IconMonitor } from "./icons";
import { AgentIcon } from "./ModelMenu";
import { ProjectGlyph } from "./ProjectGlyph";
import "../styles/acp-sidebar.css";

interface RunningThread {
  since: number;
  now: () => number;
  rows: number;
}

const [runningThreads, setRunningThreads] = createStore<Record<string, RunningThread | undefined>>({});

// The linked review on a sidebar row: the host's mark and #number. GitHub keeps its old title.
export function LinkedPrChip(props: { pr: LinkedPr }) {
  const customHosts = () => app.settings.customGitHosts ?? [];
  const github = () => isGitHubLinkedPr(props.pr);
  const title = () => github()
    ? t("Pull request {repo}#{number}", { repo: props.pr.repo, number: props.pr.number })
    : `${linkedPrTitle(props.pr, customHosts())} · ${props.pr.repo}`;
  return <span class="thread-pr" data-testid="thread-pr" data-host={linkedPrHostIcon(props.pr, customHosts()) ?? undefined} title={title()}>
    <GitHostIcon host={linkedPrHostIcon(props.pr, customHosts())} size={11} label={`${linkedPrHostName(props.pr, customHosts())} ${linkedPrShortLabel(props.pr)}`} />
    <span>#{props.pr.number}</span>
  </span>;
}

export function AcpRowMeta(props: {
  thread: Thread;
  project?: Project;
  branch: string | null;
  listContext: boolean;
  whereTitle: string;
}) {
  const runningId = createMemo(() => props.thread.running ? props.thread.id : undefined);
  createEffect(on(runningId, (id) => {
    if (!id) return;
    const now = useClock();
    const existing = runningThreads[id];
    // A thread can appear in several lists at once. They share its start time.
    setRunningThreads(id, { since: existing?.since ?? Date.now(), now, rows: (existing?.rows ?? 0) + 1 });
    onCleanup(() => {
      const current = runningThreads[id];
      if (!current) return;
      const remaining = current.rows - 1;
      setRunningThreads(id, "rows", remaining);
      if (remaining === 0) {
        // A row moving between groups can unmount before its replacement mounts.
        queueMicrotask(() => {
          if (runningThreads[id]?.rows === 0) setRunningThreads(id, undefined);
        });
      }
    });
  }));

  const driver = createMemo(() => driverFor(props.thread.engineId));
  const run = () => {
    const id = runningId();
    return id ? runningThreads[id] : undefined;
  };
  const meta = createMemo(() => {
    const active = run();
    return rowMeta(props.thread, driver(), props.branch, active?.since, active?.now() ?? 0, lastFailure(props.thread.id));
  });
  const statusText = () => {
    switch (meta().status.kind) {
      case "waiting": return t("Venter på deg");
      case "running": {
        const active = run();
        return active ? t("Jobber · {time}", { time: formatShortElapsed(active.now() - active.since) }) : t("Jobber…");
      }
      case "error": return t("Feilet");
      case "stopped": return t("Stoppet");
      default: return "";
    }
  };
  const agentTitle = () => {
    const name = driver() || props.thread.engineId ? meta().agentName : t("Agent");
    return props.thread.modelId ? `${name} · ${props.thread.modelId}` : name;
  };

  return <>
    <Show when={props.listContext}>
      <span class="thread-where" title={props.whereTitle}>
        <Show when={props.project} fallback={<IconMonitor size={12} />}>
          {(project) => <ProjectGlyph project={project()} fallbackProjectId={groupByProjectId().get(project().id)?.mainProjectId ?? undefined} size={12} />}
        </Show>
        <span class="thread-where-name">{props.project?.name ?? t("Denne datamaskinen")}</span>
      </span>
    </Show>
    <Show when={meta().branch} fallback={<Show when={!props.listContext}>
      <span class="thread-where-name" title={app.hostname || undefined}>{app.hostname || t("Lokal")}</span>
    </Show>}>
      {(name) => <span class="thread-branch" title={t("Gren: {name}", { name: name() })}><IconBranch size={10} /><span>{name()}</span></span>}
    </Show>
    <Show when={props.thread.linkedPr}>
      {(pr) => <LinkedPrChip pr={pr()} />}
    </Show>
    <Show when={meta().status.text}>
      <span class="acp-row-status" data-kind={meta().status.kind} title={meta().status.title}>{statusText()}</span>
    </Show>
    <span class="thread-provider" role="img" aria-label={agentTitle()} title={agentTitle()}><AgentIcon driver={driver()} engineId={props.thread.engineId} size={12} /></span>
  </>;
}
