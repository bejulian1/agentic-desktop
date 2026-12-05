import { createResource, createSignal, Show } from "solid-js";
import type { GitHubDetail, GitHubStatus, LinkedPr, Thread } from "../../../shared/protocol";
import { isGitHubLinkedPr, pullKey, pullUrl } from "../../../shared/linked-pr";
import { get } from "../lib/api";
import { lookupMessage, t } from "../lib/i18n";
import { openExternalUrl } from "../lib/links";
import { app } from "../state/app";
import { githubReferenceUrl, githubStateTitle, IconPullRequest } from "./GitHubShared";
import GitHubPrReviewGuide from "./GitHubPrReviewGuide";
import GitHubPrWatch from "./GitHubPrWatch";
import { IconGlobe, IconReload } from "./icons";
import { editThreadPull, threadPullLabel, updateThreadPull } from "./thread-pull";
import { GitHostIcon } from "./GitHostIcon";
import { linkedPrHostIcon, linkedPrHostName, linkedPrShortLabel } from "../state/git-host";
import "../styles/git-hosts.css";
import "../styles/thread-panels.css";

function PullCard(props: { pull: LinkedPr; thread: Thread }) {
  const [request, setRequest] = createSignal(0);
  const [saving, setSaving] = createSignal(false);
  const [showGuide, setShowGuide] = createSignal(false);
  const [detail] = createResource(
    () => request(),
    async (revision) => {
      const url = githubReferenceUrl("detail", { ...props.pull, kind: "pull" });
      try {
        const status = await get<GitHubStatus>("/api/github");
        if (!status.connected) return { item: undefined, error: t("Koble til GitHub i Innstillinger for å se pull requests og issues.") };
        return { item: await get<GitHubDetail>(`${url}&refresh=${revision ? 1 : 0}`), error: "" };
      } catch (error) {
        return { item: undefined, error: lookupMessage((error as Error).message) };
      }
    },
  );
  const item = () => detail.latest?.item;
  const save = async (edit: boolean) => {
    const thread = props.thread;
    setSaving(true);
    try {
      if (edit) await editThreadPull(thread);
      else await updateThreadPull(thread.id, null);
    } finally {
      setSaving(false);
    }
  };

  return <article class="thread-panel-card linked-pr-card">
    <div class="thread-panel-content">
      <div class="thread-panel-meta"><IconPullRequest size={15} /> {props.pull.repo} #{props.pull.number}</div>
      <Show when={item()}>{(pull) => <>
        <strong class="thread-panel-title">{pull().title}</strong>
        <div class="thread-panel-meta">
          <span class="thread-panel-status" data-state={pull().state}>{githubStateTitle(pull().state)}</span>
          <Show when={pull().pull?.head ?? pull().head}>{(branch) => <code>{branch()}</code>}</Show>
        </div>
      </>}</Show>
      <Show when={detail.loading && !item()}><span class="thread-panel-meta" role="status">{t("Henter fra GitHub")}</span></Show>
      <Show when={detail.latest?.error}>{(error) => <span class="thread-panel-meta" role="status">{error()}</span>}</Show>
      <GitHubPrWatch threadId={props.thread.id} pull={props.pull} />
      <div class="thread-panel-actions">
        <button type="button" class="btn btn-small" aria-expanded={showGuide()} onClick={() => setShowGuide(!showGuide())}>{t("Gjennomgangsguide")}</button>
        <button type="button" class="btn btn-small" onClick={() => openExternalUrl(props.pull.url ?? pullUrl(props.pull))}><IconGlobe size={14} />{t("Åpne på GitHub")}</button>
        <button type="button" class="btn btn-small" disabled={detail.loading} onClick={() => setRequest((value) => value + 1)}><IconReload size={14} />{t("Hent på nytt")}</button>
        <button type="button" class="btn btn-small btn-ghost" disabled={saving()} onClick={() => void save(true)}>{t("Endre GitHub-PR…")}</button>
        <button type="button" class="btn btn-small btn-ghost" disabled={saving()} onClick={() => void save(false)}>{t("Fjern PR-tilknytning")}</button>
      </div>
      <Show when={showGuide()}>
        <GitHubPrReviewGuide pull={props.pull} />
      </Show>
    </div>
  </article>;
}

// A review on GitLab, Bitbucket, Codeberg, Azure DevOps, Gitea/Forgejo or Gerrit. The app has no
// account there, so it never asks /api/github/*: the card shows where the review is and opens it.
function HostPullCard(props: { pull: LinkedPr; thread: Thread }) {
  const [saving, setSaving] = createSignal(false);
  const customHosts = () => app.settings.customGitHosts ?? [];
  const host = () => linkedPrHostName(props.pull, customHosts());
  const url = () => props.pull.url ?? pullUrl(props.pull, customHosts());
  const save = async (edit: boolean) => {
    setSaving(true);
    try {
      if (edit) await editThreadPull(props.thread);
      else await updateThreadPull(props.thread.id, null);
    } finally {
      setSaving(false);
    }
  };

  return <article class="thread-panel-card linked-pr-card" data-host={linkedPrHostIcon(props.pull, customHosts()) ?? undefined}>
    <div class="thread-panel-content">
      <div class="thread-panel-meta linked-pr-host">
        <GitHostIcon host={linkedPrHostIcon(props.pull, customHosts())} size={15} label={`${host()} ${linkedPrShortLabel(props.pull)}`} />
        <span>{props.pull.repo} #{props.pull.number}</span>
      </div>
      <span class="thread-panel-meta">{t("Status hentes bare for GitHub. Åpne gjennomgangen hos {host} for å se den.", { host: host() })}</span>
      <div class="thread-panel-actions">
        <Show when={url()}>
          <button type="button" class="btn btn-small" onClick={() => openExternalUrl(url())}><IconGlobe size={14} />{t("Åpne på {host}", { host: host() })}</button>
        </Show>
        <button type="button" class="btn btn-small btn-ghost" disabled={saving()} onClick={() => void save(true)}>{threadPullLabel(props.thread)}</button>
        <button type="button" class="btn btn-small btn-ghost" disabled={saving()} onClick={() => void save(false)}>{t("Fjern PR-tilknytning")}</button>
      </div>
    </div>
  </article>;
}

export default function LinkedPullRequestsPanel(props: { threadId: () => string | null }) {
  const thread = () => app.threads[props.threadId() ?? ""];
  const key = () => {
    const current = thread();
    return current?.linkedPr ? `${current.id}:${pullKey(current.linkedPr)}` : null;
  };

  return <div class="thread-panel" data-testid="linked-pull-requests-panel">
    <Show when={thread() && !thread()!.temporary} fallback={<div class="panel-empty">{t("Ingen tråd er valgt.")}</div>}>
      <Show when={key()} keyed fallback={<div class="panel-empty linked-pr-empty">
        <p>{t("Ingen pull request er knyttet til denne tråden.")}</p>
        <button type="button" class="btn btn-small" onClick={() => void editThreadPull(thread()!)}>{threadPullLabel(thread()!)}</button>
      </div>}>
        <Show when={isGitHubLinkedPr(thread()!.linkedPr)} fallback={<HostPullCard thread={thread()!} pull={thread()!.linkedPr!} />}>
          <PullCard thread={thread()!} pull={thread()!.linkedPr!} />
        </Show>
      </Show>
    </Show>
  </div>;
}
