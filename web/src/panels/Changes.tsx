import { localizedFormat, plural, t } from "../lib/i18n";
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show, type JSX } from "solid-js";
import { get, post } from "../lib/api";
import { diffLines, hunks, lineChangeCounts } from "../lib/diff";
import type { ChangedFile, DiffLayout, DiffScope, GitDiffResponse, InlineDiffComment, SummaryTurnChanges, TurnCheckpoint, TurnDiff } from "../../../shared/protocol";
import { app, report, saveSettings, scope as appScope, toast } from "../state/app";
import { deliverToComposer } from "../state/composer-delivery";
import { diffScopeLabel, formatDiffReview, openReviewEditor, reviewDraft, sendingReviews, setSendingReviews, shortDiffSnippet, updateReviewDraft, type InlineDiffEditor } from "../state/diff-review";
import { gridFor } from "../state/grid";
import { setStudioAgentOpen, setStudioMobileView, studioOpen } from "../state/studio";
import { openMiniEditor, preloadMiniEditor } from "../ui/MiniEditorHooks";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconChevronDown, IconPencil, IconReload } from "../ui/icons";
import { selectedTurn, setSelectedTurn } from "../state/panel";
import { revertTurn } from "../state/project-actions";
import { connection, on as onMessage, onOpen } from "../lib/socket";
import { FileChangeCounts } from "../ui/FileChangeCounts";
import { DiffBlock } from "../ui/DiffBlock";
import { confirmDialog } from "../ui/dialogs";
import { createGitActions, GitActionBar, GitBranchPill, GitFileActions, GitStatusFiles } from "./GitActionBar";

const LINE_LIMIT = 1500;
const SCOPES: DiffScope[] = ["turn", "working", "branch"];

function sameGitDiff(previous: GitDiffResponse | undefined, next: GitDiffResponse): boolean {
  if (!previous || previous.scope !== next.scope || previous.isGitRepo !== next.isGitRepo ||
    previous.baseRef !== next.baseRef || previous.headRef !== next.headRef || previous.truncated !== next.truncated ||
    previous.files.length !== next.files.length) return false;
  return next.files.every((file, index) => {
    const prior = previous.files[index];
    return Object.keys(file).length === Object.keys(prior).length &&
      (Object.keys(file) as Array<keyof typeof file>).every(key => file[key] === prior[key]);
  });
}
type DisplayFile = Omit<TurnDiff["files"][number], "change"> & {
  change: ChangedFile["change"] | "renamed";
  oldPath?: string;
  tooLarge?: boolean;
};

function FileDiff(props: {
  file: DisplayFile;
  scope: DiffScope;
  turnId?: string;
  threadId: string | null;
  projectId: string | null;
  reviewContext: string;
  draftKey: string;
  gitActions?: JSX.Element;
}) {
  const [limit, setLimit] = createSignal(LINE_LIMIT);
  const [expanded, setExpanded] = createSignal((app.settings.diffFileState ?? "expanded") !== "collapsed");
  createEffect(() => {
    // When a new diff opens or the default file state changes, follow the setting.
    props.turnId;
    props.file.path;
    setExpanded((app.settings.diffFileState ?? "expanded") !== "collapsed");
  });
  const noText = () => props.file.binary || props.file.tooLarge;
  const ignoreWhitespace = () => app.settings.diffIgnoreWhitespace === true;
  const lines = createMemo(() => noText() ? [] : hunks(diffLines(props.file.before, props.file.after, { ignoreWhitespace: ignoreWhitespace() })));
  const counts = createMemo(() => {
    if (noText() || !ignoreWhitespace()) return props.file;
    const { additions, deletions, countsExact } = lineChangeCounts(props.file.before, props.file.after, { ignoreWhitespace: true });
    return { ...props.file, additions, deletions, countsExact };
  });
  const whitespaceOnly = createMemo(() => !noText() && ignoreWhitespace() && counts().additions === 0 && counts().deletions === 0 && props.file.before !== props.file.after);
  const oldLines = createMemo(() => props.file.before?.split("\n") ?? []);
  const newLines = createMemo(() => props.file.after?.split("\n") ?? []);
  const snippet = (side: InlineDiffComment["side"], first: number, last: number) => shortDiffSnippet(side === "old" ? oldLines() : newLines(), first, last);
  const matches = (comment: Omit<InlineDiffComment, "id">) => comment.path === props.file.path
    && comment.snippet === snippet(comment.side, comment.startLine, comment.endLine);
  const draft = createMemo(() => reviewDraft(props.draftKey));
  const savedComments = createMemo(() => draft().comments);
  const comments = createMemo(() => savedComments().filter((entry) => entry.context === props.reviewContext && matches(entry)));
  const editor = createMemo(() => {
    const entry = draft().editor;
    return entry?.context === props.reviewContext && matches(entry.value) ? entry.value : undefined;
  });
  const reviewPath = (side: InlineDiffComment["side"]) => side === "old" ? props.file.oldPath ?? props.file.path : props.file.path;
  const changeEditor = (value?: InlineDiffEditor) => {
    updateReviewDraft(props.draftKey, (draft) => value
      ? openReviewEditor(draft, { context: props.reviewContext, scope: props.scope, reviewPath: reviewPath(value.side), value })
      : { ...draft, editor: undefined });
  };
  const addComment = (comment: Omit<InlineDiffComment, "id">) => {
    const id = crypto.randomUUID();
    updateReviewDraft(props.draftKey, (draft) => ({
      ...draft,
      comments: [...draft.comments, { ...comment, id, context: props.reviewContext, scope: props.scope, reviewPath: reviewPath(comment.side) }],
    }));
  };
  const updateComment = (id: string, body: string) => {
    updateReviewDraft(props.draftKey, (draft) => ({ ...draft, comments: draft.comments.map((entry) => entry.id === id ? { ...entry, body } : entry) }));
  };
  const deleteComment = (id: string) => {
    updateReviewDraft(props.draftKey, (draft) => ({ ...draft, comments: draft.comments.filter((entry) => entry.id !== id) }));
  };
  return (
    <div class="diff-file" classList={{ collapsed: !expanded() }} data-testid="diff-file" data-path={props.file.path} data-expanded={expanded() ? "true" : "false"}>
      <div class="diff-file-head">
        <button
          type="button"
          class="diff-file-toggle"
          aria-expanded={expanded()}
          aria-label={expanded() ? t("Slå sammen {path}", { path: props.file.path }) : t("Utvid {path}", { path: props.file.path })}
          onClick={() => setExpanded(!expanded())}
        >
          <span class="diff-chevron" classList={{ open: expanded() }} aria-hidden="true"><IconChevronDown size={13} /></span>
          <FileTypeIcon name={props.file.path} size={14} />
          <span class="diff-path" title={props.file.oldPath ? `${props.file.oldPath} → ${props.file.path}` : undefined}>
            {props.file.oldPath ? `${props.file.oldPath} → ${props.file.path}` : props.file.path}
          </span>
        </button>
        <span class="diff-kind">{props.file.change === "added" ? t("ny") : props.file.change === "deleted" ? t("slettet") : props.file.change === "renamed" ? t("omdøpt") : t("endret")}</span>
        <Show when={!props.file.tooLarge}><FileChangeCounts file={counts()} /></Show>
        {props.gitActions}
        <Show when={props.file.change !== "deleted" && props.projectId}>
          <button type="button" class="icon-button diff-open" title={props.turnId ? t("Åpne filen i mini-editoren, med endringene") : t("Åpne {path} i mini-editoren", { path: props.file.path })} aria-label={t("Åpne {path} i mini-editoren", { path: props.file.path })} onPointerEnter={preloadMiniEditor} onClick={(e) => {
            openMiniEditor({ kind: "file", projectId: props.projectId!, path: props.file.path, threadId: props.threadId, turnId: props.turnId, source: e.currentTarget });
          }}><IconPencil size={13} /></button>
        </Show>
      </div>
      <Show when={expanded()}>
        <Show when={props.file.tooLarge}><div class="file-note">{t("Endringen er for stor til å vise.")}</div></Show>
        <Show when={props.file.binary && !props.file.tooLarge}><div class="file-note">{t("Binærfilen er registrert. Innhold og linjetall vises ikke.")}</div></Show>
        <Show when={props.file.overlapping}><div class="file-note">{t("Denne turen overlapper annet arbeid i filen. Angre krever bekreftelse før noe overskrives.")}</div></Show>
        <Show when={!noText() && counts().countsExact !== true}><div class="file-note">{t("Linjetallene er anslått. Store endringsområder kan vises som erstattet.")}</div></Show>
        <Show when={whitespaceOnly()}>
          <div class="file-note">{t("Bare mellomromsendringer (skjult).")}</div>
        </Show>
        <Show when={!noText() && !whitespaceOnly()}>
          <DiffBlock items={lines().slice(0, limit())} ignoreWhitespace={ignoreWhitespace()}
            filePath={props.file.path} comments={comments()} getSnippet={snippet}
            onAddComment={addComment} onUpdateComment={updateComment} onDeleteComment={deleteComment}
            editor={editor()} onEditorChange={changeEditor}
          />
        </Show>
        <Show when={lines().length > limit()}>
          <button type="button" class="btn btn-small" onClick={() => setLimit(limit() + LINE_LIMIT)}>{t("Vis flere linjer")}</button>
        </Show>
      </Show>
    </div>
  );
}

function fileSummary(files: ChangedFile[]): string {
  return files.length === 1 ? files[0].path : t("{count} filer", { count: files.length });
}

const checkpointDate = localizedFormat((locale) => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }));

function Checkpoints(props: { threadId: string; onRewind: () => void }) {
  const [checkpoints, setCheckpoints] = createSignal<TurnCheckpoint[]>([]);
  const [error, setError] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const running = () => app.threads[props.threadId]?.running === true;
  const url = `/api/threads/${props.threadId}/checkpoints`;
  const listId = createUniqueId();
  let active = true;
  let sequence = 0;

  const load = async () => {
    const request = ++sequence;
    try {
      const found = await get<TurnCheckpoint[]>(url);
      if (!active || request !== sequence) return;
      setCheckpoints(found);
      setError(false);
    } catch {
      if (active && request === sequence) setError(true);
    }
  };
  if (connection() !== "online") void load();
  onCleanup(onOpen(() => void load()));
  onCleanup(onMessage("checkpoint.created", ({ checkpoint }) => {
    if (checkpoint.threadId === props.threadId) void load();
  }));
  onCleanup(() => { active = false; });

  const rewind = async (checkpoint: TurnCheckpoint) => {
    if (running() || pending()) return;
    setPending(true);
    try {
      const confirmed = await confirmDialog({
        title: t("Spole tilbake til sjekkpunktet?"),
        text: t("Prosjektfilene tilbakestilles til slik de var før turen. Senere endringer kan overskrives, og nye filer kan bli fjernet."),
        confirm: t("Spol tilbake"),
        danger: true,
      });
      if (!confirmed || !active || running()) return;
      const result = await post<{ restoredFiles: string[]; removedFiles: string[] }>(`${url}/${encodeURIComponent(checkpoint.turnId)}/rewind`);
      toast(t("Sjekkpunkt gjenopprettet. {restored} filer gjenopprettet, {removed} fjernet.", {
        restored: result.restoredFiles.length,
        removed: result.removedFiles.length,
      }), "info");
      if (active) props.onRewind();
    } catch (err) {
      report(err);
      // A checkpoint that is gone, or a run that started meanwhile: show what is there now.
      if (active) void load();
    } finally {
      setPending(false);
    }
  };

  return <Show when={checkpoints().length || error()}>
    <details class="turn-checkpoints" open>
      <summary>{t("Sjekkpunkter")}</summary>
      <Show when={error()}>
        <div class="file-note" role="status">{t("Kunne ikke hente sjekkpunktene.")}{" "}
          <button type="button" class="btn btn-small" onClick={() => void load()}>{t("Prøv igjen")}</button>
        </div>
      </Show>
      <ul>
        <For each={checkpoints()}>{(checkpoint) => (
          <li data-testid="turn-checkpoint">
            <div id={`${listId}-${checkpoint.turnId}`}>
              <time datetime={new Date(checkpoint.createdAt).toISOString()}>{checkpointDate.format(checkpoint.createdAt)}</time>
              <span class="muted">{checkpoint.summary ?? plural(checkpoint.fileCount, "{count} fil", "{count} filer")}</span>
            </div>
            <button type="button" class="btn btn-small" aria-describedby={`${listId}-${checkpoint.turnId}`} disabled={pending() || running()} title={running() ? t("Tråden kjører") : undefined}
              onClick={() => void rewind(checkpoint)}>{t("Spol tilbake")}</button>
          </li>
        )}</For>
      </ul>
    </details>
  </Show>;
}

export default function ChangesPanel(props: { threadId: () => string | null; projectId?: string }) {
  const projectId = () => props.projectId ?? app.threads[props.threadId() ?? ""]?.projectId ?? null;
  const [scope, setScope] = createSignal<DiffScope>("turn");
  createEffect(on(selectedTurn, (turn) => { if (turn) setScope("turn"); }, { defer: true }));
  const activeScope = () => projectId() ? scope() : "turn";
  const draftKey = () => `ad.diff-review:${projectId() ?? ""}:${props.threadId() ?? ""}`;
  const comments = createMemo(() => reviewDraft(draftKey()).comments);
  const commentFiles = createMemo(() => new Set(comments().map((entry) => entry.path)).size);
  const sending = () => sendingReviews().has(draftKey());
  const deliverReview = async (compose: boolean) => {
    const key = draftKey();
    const sent = comments();
    if (!sent.length || sending()) return;
    const threadId = props.threadId();
    const text = formatDiffReview(sent);
    setSendingReviews((keys) => new Set(keys).add(key));
    try {
      if (threadId && !compose) {
        await post(`/api/threads/${threadId}/messages`, { text });
      } else {
        if (studioOpen()) { setStudioAgentOpen(true); setStudioMobileView("agent"); }
        deliverToComposer(threadId ?? gridFor(appScope()).focused(), { text, images: [] });
      }
      const accepted = new Map(sent.map((comment) => [comment.id, comment.body]));
      updateReviewDraft(key, (draft) => {
        const remaining = draft.comments.filter((comment) => accepted.get(comment.id) !== comment.body);
        const editor = draft.editor;
        const editingId = editor?.value.id;
        if (!editor || !editingId || remaining.some((comment) => comment.id === editingId)) return { comments: remaining, editor };
        return {
          comments: remaining,
          editor: editor.value.body === accepted.get(editingId) ? undefined : { ...editor, value: { ...editor.value, id: undefined } },
        };
      });
    } catch (err) {
      report(err);
    } finally {
      setSendingReviews((keys) => new Set([...keys].filter((value) => value !== key)));
    }
  };

  const [gitRevision, setGitRevision] = createSignal(0);
  const refreshGit = () => setGitRevision((revision) => revision + 1);
  const worktreePath = () => app.threads[props.threadId() ?? ""]?.worktreePath ?? "";
  const workspaceKey = () => JSON.stringify([projectId(), props.threadId(), worktreePath()]);
  const git = createGitActions({
    projectId, threadId: props.threadId, workspaceKey, enabled: () => activeScope() !== "turn",
    revision: gitRevision, refresh: refreshGit,
  });
  const [gitDiff, setGitDiff] = createSignal<GitDiffResponse>();
  const [gitError, setGitError] = createSignal("");
  const [gitLoading, setGitLoading] = createSignal(false);
  let diffContext = "";
  createEffect(() => {
    const id = projectId(), view = activeScope();
    gitRevision();
    const key = JSON.stringify([workspaceKey(), view]);
    if (key !== diffContext) { diffContext = key; setGitDiff(undefined); }
    setGitError("");
    setGitLoading(Boolean(id && view !== "turn"));
    if (!id || view === "turn") return;
    let active = true;
    onCleanup(() => { active = false; });
    const query = new URLSearchParams({ scope: view });
    const threadId = props.threadId();
    if (threadId && worktreePath()) query.set("threadId", threadId);
    void get<GitDiffResponse>(`/api/projects/${id}/git/diff?${query}`).then((response) => {
      if (active) setGitDiff(previous => sameGitDiff(previous, response) ? previous : response);
    }).catch((error: Error) => {
      if (active) setGitError(error.message);
    }).finally(() => {
      if (active) setGitLoading(false);
    });
  });
  createEffect(() => {
    const id = projectId();
    if (!id) return;
    onCleanup(onMessage("git.changed", (event) => { if (event.projectId === id && activeScope() !== "turn") refreshGit(); }));
  });
  const [turns, setTurns] = createSignal<SummaryTurnChanges[]>([]);
  const [turnState, setTurnState] = createSignal<"loading" | "ready" | "error">("loading");
  let reloadTurns: (() => void) | undefined;
  // Metadata covers the complete thread, including turns outside the loaded conversation page.
  // Only the selected turn's diff is fetched below.
  createEffect(() => {
    const id = props.threadId();
    setTurns([]);
    setTurnState(id ? "loading" : "ready");
    if (!id) return;
    let current = true;
    let sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      try {
        const value = await get<SummaryTurnChanges[]>(`/api/threads/${id}/summary-changes`);
        if (!current || sequence !== request) return;
        setTurns(value.reverse());
        setTurnState("ready");
      } catch {
        if (current && sequence === request) setTurnState("error");
      }
    };
    reloadTurns = () => void refresh();
    void refresh();
    const off = onMessage("thread.event", ({ envelope }) => {
      if (envelope.threadId === id && ["turn.changes", "turn.reverted"].includes(envelope.event.type)) void refresh();
    });
    onCleanup(() => { current = false; off(); reloadTurns = undefined; });
  });
  const current = createMemo(() => {
    const wanted = selectedTurn();
    return turns().find((t) => t.turnId === wanted) ?? turns()[0];
  });
  const [diff, setDiff] = createSignal<TurnDiff | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [diffError, setDiffError] = createSignal("");
  let requestId = 0;
  onCleanup(() => { requestId++; });

  createEffect(() => {
    const turn = current();
    const mine = ++requestId;
    setDiff(null);
    setDiffError("");
    if (!turn) return setDiff(null);
    const { turnId } = turn;
    get<TurnDiff>(`/api/turns/${turnId}/diff`).then((loaded) => {
      if (mine === requestId) setDiff(loaded);
    }).catch((err) => { if (mine === requestId) { setDiffError((err as Error).message); report(err); } });
  });

  const [reviewing, setReviewing] = createSignal(false);
  const review = async () => {
    const id = props.threadId();
    if (!id) return;
    setReviewing(true);
    try {
      await post(`/api/threads/${id}/messages`, { text: "", review: true });
    } catch (err) {
      report(err);
    } finally {
      setReviewing(false);
    }
  };

  const revert = async () => {
    const turn = current();
    if (!turn) return;
    setBusy(true);
    await revertTurn(turn.turnId);
    setBusy(false);
  };

  const diffLayout = () => app.settings.diffLayout ?? "stacked";
  const hideWhitespace = () => app.settings.diffIgnoreWhitespace === true;
  const toggleLayout = () => {
    const next: DiffLayout = diffLayout() === "split" ? "stacked" : "split";
    void saveSettings({ diffLayout: next }).catch(report);
  };
  const toggleWhitespace = () => {
    void saveSettings({ diffIgnoreWhitespace: !hideWhitespace() }).catch(report);
  };
  const toolbar = () => (
    <div class="diff-toolbar" role="toolbar" aria-label={t("Visning av diff")}>
      <button
        type="button"
        class="btn btn-small diff-toolbar-btn"
        data-testid="diff-layout-toggle"
        aria-pressed={diffLayout() === "split"}
        title={diffLayout() === "split" ? t("Bytt til stablet diff") : t("Bytt til side ved side")}
        onClick={toggleLayout}
      >{diffLayout() === "split" ? t("Side ved side") : t("Stablet")}</button>
      <button
        type="button"
        class="btn btn-small diff-toolbar-btn"
        data-testid="diff-whitespace-toggle"
        aria-pressed={hideWhitespace()}
        title={t("Skjul endringer som bare gjelder mellomrom og innrykk")}
        onClick={toggleWhitespace}
      >{t("Skjul mellomrom")}</button>
    </div>
  );

  return (
    <div class="changes-panel" data-testid="changes-panel">
      <Show when={projectId() && props.threadId()} keyed>
        {(id) => <Checkpoints threadId={id} onRewind={() => { refreshGit(); reloadTurns?.(); }} />}
      </Show>
      <Show when={projectId()}>
        <div class="diff-scope-bar">
          <div class="diff-scopes" role="group" aria-label={t("Sammenlign endringer")}>
            <For each={SCOPES}>{(view) => (
              <button type="button" aria-pressed={activeScope() === view} onClick={() => setScope(view)}>{diffScopeLabel(view)}</button>
            )}</For>
          </div>
          <Show when={activeScope() !== "turn"}>
            <button type="button" class="icon-button" title={t("Oppfrisk endringene")} aria-label={t("Oppfrisk endringene")} disabled={gitLoading()} onClick={refreshGit}>
              <IconReload size={15} />
            </button>
          </Show>
        </div>
      </Show>
      <Show when={activeScope() === "turn"} fallback={
        <>
          <Show when={gitDiff()?.isGitRepo || git.status()?.isGitRepo}>
            <div class="turn-actions">
              {toolbar()}
              <Show when={gitDiff()?.baseRef} keyed>{(base) =>
                <span class="diff-base" title={base}>{t("Basisgren: {branch}", { branch: base })}</span>
              }</Show>
              <Show when={git.status()?.isGitRepo}><GitBranchPill git={git} /></Show>
            </div>
          </Show>
          <Show when={git.statusError() && !gitError()}><div class="file-note" role="status">{git.statusError()}</div></Show>
          <div class="diff-view" aria-busy={gitLoading()}>
            <Show when={gitLoading() && !gitDiff()}><div class="panel-empty" role="status">{t("Henter endringene…")}</div></Show>
            <Show when={gitError()}><div class="panel-empty" role="status">{gitError()}</div></Show>
            <Show when={gitDiff()} keyed>{(response) => (
              <>
                <Show when={response.truncated}>
                  <div class="file-note" role="status">{t("Viser bare en del av diffen fordi den er for stor.")}</div>
                </Show>
                <Show when={!response.files.length && (response.scope === "branch" || !git.status()?.files.length)}>
                  <div class="panel-empty" role="status">{
                    !response.isGitRepo ? t("Prosjektmappen er ikke et Git-repo.")
                      : response.scope === "branch" && !response.baseRef ? t("Fant ingen basisgren å sammenligne med.")
                        : t("Ingen endringer")
                  }</div>
                </Show>
                <GitStatusFiles git={git} diffPaths={new Set(response.files.map(file => file.path))} />
                <For each={response.files}>{(file) => {
                  const display: DisplayFile = { ...file, change: file.status ?? "modified", additions: file.added, deletions: file.removed, countsExact: true };
                  return <FileDiff file={display} scope={response.scope} threadId={props.threadId()} projectId={projectId()}
                    reviewContext={response.scope === "working" ? "working" : `branch:${response.baseRef}`} draftKey={draftKey()}
                    gitActions={<GitFileActions git={git} path={file.path} />} />;
                }}</For>
              </>
            )}</Show>
          </div>
          <Show when={git.status()?.isGitRepo}><GitActionBar git={git} /></Show>
        </>
      }>
        <p class="changes-note">{t("Endringer fra kommandoer fanges ikke. Her vises bare det filverktøyene gjorde.")}</p>
        <Show when={turns().length} fallback={<div class="panel-empty" role="status">
          {turnState() === "loading" ? t("Henter turene…") : turnState() === "error" ? t("Kunne ikke hente filendringene.") : t("Ingen filendringer i denne tråden ennå.")}
          <Show when={turnState() === "error"}><button type="button" class="btn btn-small" onClick={() => reloadTurns?.()}>{t("Prøv igjen")}</button></Show>
        </div>}>
          <div class="turn-list">
            <For each={turns()}>
              {(turn, i) => (
                <button type="button" class="turn-item" classList={{ selected: current() === turn }} onClick={() => setSelectedTurn(turn.turnId)}>
                  <span>{t("Tur {number}", { number: turns().length - i() })}</span>
                  <span class="turn-files">{fileSummary(turn.files)}</span>
                  <Show when={turn.reverted}><span class="changes-reverted">{t("Angret")}</span></Show>
                </button>
              )}
            </For>
          </div>
          <div class="turn-actions">
            {toolbar()}
            <button type="button" class="btn btn-small" title={t("Be modellen om en kodegjennomgang av alle endringene i tråden")} disabled={reviewing()} onClick={review}>{t("Gjennomgå")}</button>
            <button type="button" class="btn btn-small" disabled={busy() || current()?.reverted} onClick={revert}>{t("Angre tur")}</button>
          </div>
          <div class="diff-view">
            <Show when={!diff() && !diffError()}><div class="panel-empty" role="status">{t("Henter endringene…")}</div></Show>
            <Show when={diffError()}><div class="panel-empty" role="status">{diffError()}</div></Show>
            <Show when={current()?.reverted}><div class="file-note">{t("Turen er angret. Diffen viser de opprinnelige endringene.")}</div></Show>
            <Show when={diff()} keyed>{(turnDiff) => (
              <For each={turnDiff.files}>{(file) => (
                <FileDiff file={file} scope="turn" turnId={turnDiff.turnId} threadId={props.threadId()} projectId={projectId()}
                  reviewContext={`turn:${turnDiff.turnId}`} draftKey={draftKey()} />
              )}</For>
            )}</Show>
          </div>
        </Show>
      </Show>
      <Show when={comments().length}>
        <footer class="diff-review-bar">
          <span role="status">{t("{comments} i {files}", {
            comments: plural(comments().length, "{count} kommentar", "{count} kommentarer"),
            files: plural(commentFiles(), "{count} fil", "{count} filer"),
          })}</span>
          <div>
            <button type="button" class="btn btn-small btn-primary" disabled={sending()} onClick={() => void deliverReview(false)}>{props.threadId() ? t("Send til agenten") : t("Legg i meldingsfelt")}</button>
            <Show when={props.threadId()}>
              <button type="button" class="btn btn-small" disabled={sending()} onClick={() => void deliverReview(true)}>{t("Legg i meldingsfelt")}</button>
            </Show>
            <button type="button" class="btn btn-small" disabled={sending()} onClick={() => updateReviewDraft(draftKey(), () => ({ comments: [] }))}>{t("Tøm")}</button>
          </div>
        </footer>
      </Show>
    </div>
  );
}
