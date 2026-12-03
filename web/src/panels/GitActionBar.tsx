import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { GitCommitResult, GitCommitStatus, GitFileStatus, GitPrDraft, GitPrResult } from "../../../shared/git-commit-flow";
import { get, post } from "../lib/api";
import { t } from "../lib/i18n";
import { openExternalUrl } from "../lib/links";
import { confirmDialog } from "../ui/dialogs";
import { IconBranch, IconChevronDown, IconGitHub, IconSpark, IconTrash } from "../ui/icons";
import { buildBranchUrl, buildCompareUrl, type DetectedGitHost } from "../../../shared/git-hosts";
import { detectedGitHostFor } from "../state/git-host";
import { GitHostIcon } from "../ui/GitHostIcon";
import "../styles/git-action-bar.css";
import "../styles/git-hosts.css";

export function createGitActions(context: {
  projectId: () => string | null;
  threadId: () => string | null;
  workspaceKey: () => string;
  enabled: () => boolean;
  revision: () => number;
  refresh: () => void;
}) {
  const [status, setStatus] = createSignal<GitCommitStatus>();
  const [statusError, setStatusError] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  const [pending, setPending] = createSignal("");
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [message, setMessage] = createSignal("");
  const [pull, setPull] = createSignal<GitPrResult>();
  const [retryPush, setRetryPush] = createSignal(false);
  const fileMap = createMemo(() => new Map(status()?.files.map(file => [file.path, file])));
  const staged = createMemo(() => status()?.files.filter(file => file.staged).length ?? 0);
  const url = (action: string, query = false) => {
    const threadId = context.threadId();
    const base = `/api/projects/${encodeURIComponent(context.projectId()!)}/git/${action}`;
    return query && threadId ? `${base}?${new URLSearchParams({ threadId })}` : base;
  };
  let active = true;
  onCleanup(() => { active = false; });
  let previous = "";
  createEffect(() => {
    const key = context.workspaceKey();
    if (previous !== key) {
      previous = key;
      setStatus(undefined);
      setMessage("");
      setPending("");
      setError("");
      setNotice("");
      setPull(undefined);
      setRetryPush(false);
    }
    const enabled = context.enabled() && !!context.projectId();
    context.revision();
    setStatusError("");
    setLoading(enabled);
    if (!enabled) return;
    let current = true;
    onCleanup(() => { current = false; });
    void get<GitCommitStatus>(url("status", true)).then((response) => {
      if (current) setStatus(response);
    }).catch((error: Error) => {
      if (current) setStatusError(error.message);
    }).finally(() => {
      if (current) setLoading(false);
    });
  });

  const run = async <T,>(action: string, request: () => Promise<T>, refresh = false): Promise<T | undefined> => {
    if (pending() || !context.projectId()) return;
    const key = context.workspaceKey();
    const revision = context.revision();
    const current = () => active && context.workspaceKey() === key;
    setPending(action);
    setError("");
    setNotice("");
    try {
      const result = await request();
      if (current()) return result;
    } catch (err) {
      if (current()) setError((err as Error).message);
    } finally {
      if (current()) {
        if (refresh && revision === context.revision()) context.refresh();
        setPending("");
      }
    }
  };
  const send = <T,>(action: string, body: Record<string, unknown>, refresh = true) =>
    run(action, () => post<T>(url(action), { ...body, threadId: context.threadId() ?? undefined }), refresh);
  const discard = async (file: GitFileStatus) => {
    const key = context.workspaceKey();
    const confirmed = await confirmDialog({
      title: t("Forkast endringer i {path}?", { path: file.path }),
      text: file.untracked ? t("Den usporede filen slettes fra disken.") : t("Endringer i arbeidsmappen forkastes. Klargjorte endringer beholdes."),
      confirm: t("Forkast"), danger: true,
    });
    if (confirmed && active && key === context.workspaceKey()) await send("discard", { path: file.path });
  };
  const generate = async () => {
    const previous = message();
    const result = await send<{ message: string }>("commit-message", {}, false);
    if (result && message() === previous) setMessage(result.message);
  };
  const commit = async (push: boolean) => {
    const result = await send<GitCommitResult>("commit", { message: message(), push, head: status()?.branch });
    if (!result) return;
    setMessage("");
    setRetryPush(!!result.pushError);
    const sha = result.sha.slice(0, 7);
    if (result.pushError) {
      setNotice(t("Commit {sha} ble laget lokalt. Push mislyktes.", { sha }));
      setError(result.pushError);
    } else setNotice(result.pushed ? t("Commit {sha} ble pushet.", { sha }) : t("Commit {sha} ble laget.", { sha }));
  };
  const push = async () => {
    if (await send("push", { head: status()?.branch })) {
      setRetryPush(false);
      setNotice(t("Grenen ble pushet."));
    }
  };
  const openPr = async (draft: GitPrDraft, isDraft: boolean) => {
    const result = await send<GitPrResult>(isDraft ? "pr-draft" : "open-pr", { ...draft, draft: isDraft });
    if (result) setPull(result);
    return result;
  };
  return {
    status, statusError, pending, error, notice, message, setMessage, staged, pull, retryPush,
    projectId: context.projectId,
    disabled: () => loading() || !!statusError() || !!pending(),
    file: (name: string) => fileMap().get(name),
    stage: (value: boolean, file?: string) => send(value ? "stage" : "unstage", file === undefined ? { all: true } : { paths: [file] }),
    discard, generate, commit, push, openPr,
    branch: async (action: "switch" | "create", name: string) => {
      const result = await send("branch", { action, name });
      if (result) { setPull(undefined); setRetryPush(false); }
      return result;
    },
    draft: () => run("pr-form", () => get<GitPrDraft>(url("pr-draft", true))),
  };
}

type Actions = ReturnType<typeof createGitActions>;

export function GitBranchPill(props: { git: Actions }) {
  const [open, setOpen] = createSignal(false);
  const [name, setName] = createSignal("");
  let anchor!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  const status = () => props.git.status();
  const branch = () => status()?.branch;
  const close = (focus = false) => {
    setOpen(false);
    setName("");
    if (focus) trigger.focus();
  };
  const change = async (action: "switch" | "create", next: string) => {
    if (await props.git.branch(action, next)) close(true);
  };
  onMount(() => {
    const outside = (event: PointerEvent) => {
      if (open() && event.target instanceof Node && !anchor.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside);
    onCleanup(() => document.removeEventListener("pointerdown", outside));
  });

  return <div class="git-branch-wrap" ref={anchor} onKeyDown={event => {
    if (event.key === "Escape" && open()) { event.stopPropagation(); close(true); }
  }}>
    <button ref={trigger} type="button" class="btn btn-small git-branch-pill" aria-expanded={open()}
      aria-label={t("Bytt gren ({branch})", { branch: branch() ?? t("Frakoblet HEAD") })}
      title={status()?.upstream ? t("{ahead} foran, {behind} bak {upstream}", { ahead: status()!.ahead, behind: status()!.behind, upstream: status()!.upstream! }) : undefined}
      onClick={() => open() ? close() : setOpen(true)}>
      <IconBranch size={14} />
      <span class="git-branch-name">{branch() ?? t("Frakoblet HEAD")}</span>
      <Show when={status()?.upstream}>
        <span class="git-sync-count" aria-hidden="true">↑{status()?.ahead} ↓{status()?.behind}</span>
      </Show>
      <IconChevronDown size={12} />
    </button>
    <Show when={open()}>
      <div class="git-branch-popover" role="group" aria-label={t("Bytt eller opprett gren")}>
        <div class="git-branch-list">
          <For each={status()?.branches}>{candidate =>
            <button type="button" class="git-branch-choice" title={candidate} aria-current={candidate === branch() ? "true" : undefined}
              disabled={props.git.disabled() || candidate === branch()} onClick={() => void change("switch", candidate)}>
              <IconBranch size={13} /><span>{candidate}</span>
            </button>
          }</For>
        </div>
        <form class="git-branch-create" onSubmit={event => { event.preventDefault(); void change("create", name().trim()); }}>
          <input class="input" aria-label={t("Nytt grennavn")} placeholder={t("Nytt grennavn")} value={name()} maxLength={120}
            onInput={event => setName(event.currentTarget.value)} />
          <button type="submit" class="btn btn-small" disabled={!name().trim() || props.git.disabled() || !status()?.hasCommits}>{t("Opprett gren")}</button>
        </form>
      </div>
    </Show>
  </div>;
}

export function GitFileActions(props: { git: Actions; path: string }) {
  return <Show when={props.git.file(props.path)}>{file =>
    <div class="git-file-actions">
      <label class="git-stage-toggle" title={file().conflicted ? t("Løs konflikten før commit") : file().staged && file().unstaged ? t("Klargjort med flere lokale endringer") : undefined}>
        <input type="checkbox" checked={file().staged && !file().conflicted} disabled={props.git.disabled()}
          aria-label={file().staged && !file().conflicted ? t("Avklargjør {path}", { path: props.path }) : t("Klargjør {path}", { path: props.path })}
          onChange={async event => {
            const checkbox = event.currentTarget;
            if (!await props.git.stage(checkbox.checked, props.path)) {
              checkbox.checked = file().staged && !file().conflicted;
            }
          }} />
        <span>{file().conflicted ? t("Konflikt") : file().staged ? t("Klar til commit") : t("Endret")}</span>
      </label>
      <Show when={file().unstaged && !file().conflicted}>
        <button type="button" class="icon-button git-discard" disabled={props.git.disabled()} title={t("Forkast")}
          aria-label={t("Forkast endringer i {path}", { path: props.path })} onClick={() => void props.git.discard(file())}>
          <IconTrash size={14} />
        </button>
      </Show>
    </div>
  }</Show>;
}

export function GitStatusFiles(props: { git: Actions; diffPaths: ReadonlySet<string> }) {
  const extra = createMemo(() => props.git.status()?.files.filter(file => !props.diffPaths.has(file.path)) ?? []);
  return <Show when={extra().length}>
    <div class="git-extra-files" aria-label={t("Endringer i arbeidsmappen")} role="group">
      <div class="git-extra-title">{t("Endringer i arbeidsmappen")}</div>
      <For each={extra()}>{file =>
        <div class="git-extra-file">
          <span title={file.path}>{file.path}</span>
          <GitFileActions git={props.git} path={file.path} />
        </div>
      }</For>
    </div>
  </Show>;
}

function PullDialog(props: { git: Actions; initial: GitPrDraft; close: () => void }) {
  const [base, setBase] = createSignal(props.initial.base);
  const [title, setTitle] = createSignal(props.initial.title);
  const [body, setBody] = createSignal(props.initial.body);
  const [draft, setDraft] = createSignal(false);
  let dialog!: HTMLDialogElement;
  onMount(() => { dialog.showModal(); onCleanup(() => dialog.close()); });
  const saving = () => !!props.git.pending();
  const sameBranch = () => base().trim() === props.initial.head;
  return <Portal>
    <dialog class="dialog git-pr-dialog" aria-label={t("Lag PR")} ref={dialog}
      onCancel={event => { event.preventDefault(); if (!saving()) props.close(); }}>
      <form onSubmit={async event => {
        event.preventDefault();
        const result = await props.git.openPr({ head: props.initial.head, base: base().trim(), title: title().trim(), body: body() }, draft());
        if (result) props.close();
      }}>
        <h2><IconGitHub size={18} />{t("Lag PR")}</h2>
        <div class="git-pr-refs">
          <label>{t("Kildegren")}<input class="input" readOnly value={props.initial.head} /></label>
          <span aria-hidden="true">→</span>
          <label>{t("Basisgren")}<input class="input" required value={base()} maxLength={120} onInput={event => setBase(event.currentTarget.value)} /></label>
        </div>
        <label>{t("Tittel")}<input class="input" required maxlength={256} value={title()} onInput={event => setTitle(event.currentTarget.value)} /></label>
        <label>{t("Beskrivelse")}<textarea class="input" rows="5" maxlength={65_536} value={body()} onInput={event => setBody(event.currentTarget.value)} /></label>
        <label class="git-pr-draft"><input type="checkbox" checked={draft()} onChange={event => setDraft(event.currentTarget.checked)} />{t("Opprett som utkast")}</label>
        <Show when={sameBranch()}><p class="git-flow-notice">{t("Velg en annen basisgren for PR-en.")}</p></Show>
        <Show when={props.git.error()}><p class="git-flow-error" role="alert">{props.git.error()}</p></Show>
        <div class="dialog-actions">
          <button type="button" class="btn" disabled={saving()} onClick={props.close}>{t("Avbryt")}</button>
          <button type="submit" class="btn btn-primary" disabled={saving() || !title().trim() || !base().trim() || sameBranch()}>
            <Show when={saving()}><span class="git-flow-spinner" aria-hidden="true" /></Show>{t("Lag PR")}
          </button>
        </div>
      </form>
    </dialog>
  </Portal>;
}

const BASE_BRANCHES = ["main", "master", "trunk", "develop"];

// Where a branch on another host than GitHub can be looked at: a comparison with the usual base
// branch, or the branch itself, or the repository. Null when the host has no web view for it.
export function hostCompareTarget(host: DetectedGitHost, branch: string, branches: readonly string[]): { url: string; compare: boolean } | null {
  const base = BASE_BRANCHES.find(name => name !== branch && branches.includes(name));
  const compare = host.compareUrl ?? (base ? buildCompareUrl(host, base, branch) : null);
  if (compare) return { url: compare, compare: true };
  const page = buildBranchUrl(host, branch) ?? host.remoteWebUrl;
  return page ? { url: page, compare: false } : null;
}

export function GitActionBar(props: { git: Actions }) {
  const [collapsed, setCollapsed] = createSignal(false);
  const [draft, setDraft] = createSignal<GitPrDraft>();
  const status = () => props.git.status();
  const files = () => status()?.files ?? [];
  const canCommit = () => !props.git.disabled() && props.git.staged() > 0 && !files().some(file => file.conflicted) && !!props.git.message().trim();
  const canPush = () => !!status()?.branch && status()?.hasOrigin;
  const showPush = () => canPush() && status()?.hasCommits &&
    (props.git.retryPush() || (!files().length && (!status()?.upstream || !!status()?.ahead)));
  const showPr = () => !!status()?.branch && status()?.hasGitHub && status()?.hasCommits;
  // Another host than GitHub: no in-app PR, but a link to compare the branch there.
  const otherHost = () => {
    const host = detectedGitHostFor(props.git.projectId());
    return host && host.hostId !== "github" && !status()?.hasGitHub ? host : null;
  };
  const compareTarget = createMemo(() => {
    const host = otherHost(), branch = status()?.branch;
    return host && branch && status()?.hasCommits && status()?.hasOrigin ? hostCompareTarget(host, branch, status()?.branches ?? []) : null;
  });
  const showCompare = () => !!compareTarget();
  const drafting = () => props.git.pending() === "pr-form";
  const openDraft = async () => {
    const result = await props.git.draft();
    if (result) setDraft(result);
  };

  return <Show when={files().length || showPush() || showPr() || showCompare() || props.git.error() || props.git.notice() || props.git.pull()}>
    <footer class="git-action-bar">
      <Show when={props.git.error() && !draft()}><div class="git-flow-error" role="alert">{props.git.error()}</div></Show>
      <Show when={props.git.notice()}><div class="git-flow-notice" role="status">{props.git.notice()}</div></Show>
      <Show when={files().length}>
        <div class="git-action-tools">
          <button class="btn btn-small git-collapse" type="button" aria-expanded={!collapsed()} onClick={() => setCollapsed(!collapsed())}>
            <IconChevronDown size={13} />{t("{staged} av {total} klargjort", { staged: props.git.staged(), total: files().length })}
          </button>
          <Show when={!collapsed()}>
            <div class="git-action-quick">
              <Show when={files().some(file => file.unstaged && !file.conflicted)}>
                <button class="btn btn-small" type="button" disabled={props.git.disabled()} onClick={() => void props.git.stage(true)}>{t("Klargjør alle")}</button>
              </Show>
              <Show when={props.git.staged()}>
                <button class="btn btn-small" type="button" disabled={props.git.disabled()} onClick={() => void props.git.stage(false)}>{t("Avklargjør alle")}</button>
              </Show>
            </div>
          </Show>
        </div>
        <Show when={!collapsed()}>
          <textarea class="input git-commit-message" rows="2" aria-label={t("Commitmelding")} placeholder={t("Commitmelding")}
            maxlength={10_000} value={props.git.message()} onInput={event => props.git.setMessage(event.currentTarget.value)} />
        </Show>
      </Show>
      <Show when={(files().length && !collapsed()) || showPush() || showPr() || showCompare() || props.git.pull()}>
        <div class="git-action-buttons">
          <Show when={files().length && !collapsed()}>
            <button type="button" class="btn btn-small git-ai" disabled={props.git.disabled()} onClick={() => void props.git.generate()}>
              <Show when={props.git.pending() === "commit-message"} fallback={<IconSpark size={14} />}><span class="git-flow-spinner" aria-hidden="true" /></Show>
              {t("Lag melding")}
            </button>
            <div class="git-commit-split">
              <button type="button" class="btn btn-small btn-primary" disabled={!canCommit()} onClick={() => void props.git.commit(false)}>{t("Commit")}</button>
              <button type="button" class="btn btn-small" disabled={!canCommit() || !canPush()} onClick={() => void props.git.commit(true)}>{t("Commit og push")}</button>
            </div>
          </Show>
          <Show when={showPush()}>
            <button type="button" class="btn btn-small" disabled={props.git.disabled()} onClick={() => void props.git.push()}>{t("Push")}</button>
          </Show>
          <Show when={props.git.pull()} keyed fallback={
            <Show when={showPr()}>
              <button type="button" class="btn btn-small" disabled={props.git.disabled()} onClick={() => void openDraft()}>
                <Show when={drafting()} fallback={<IconGitHub size={14} />}><span class="git-flow-spinner" aria-hidden="true" /></Show>
                {t("Lag PR…")}
              </button>
            </Show>
          }>{pull =>
            <button type="button" class="btn btn-small" onClick={() => openExternalUrl(pull.url)}><IconGitHub size={14} />{t("Åpne PR #{number}", { number: pull.number })}</button>
          }</Show>
          <Show when={showCompare() && compareTarget()}>{target =>
            <button type="button" class="btn btn-small" data-testid="git-host-compare" title={target().url}
              onClick={() => window.open(target().url, "_blank", "noopener,noreferrer")}>
              <GitHostIcon host={otherHost()?.icon} size={14} />
              {target().compare ? t("Åpne sammenligning") : t("Åpne på {host}", { host: otherHost()?.hostName ?? "" })}
            </button>
          }</Show>
        </div>
      </Show>
      <Show when={draft()} keyed>{initial => <PullDialog git={props.git} initial={initial} close={() => setDraft(undefined)} />}</Show>
    </footer>
  </Show>;
}
