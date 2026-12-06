import { isDirectThread } from "../state/workspace-kind";
import { InboxRows, InboxTriage, SidebarNav, partitionInboxAttention } from "./SidebarNav";
import { LinkedPrChip } from "./LinkedPrChip";
import { NewThreadProjectButton, SidebarProjectsButton } from "./SidebarProjectPicker";
import { GitHubNavigation } from "./GitHubNavigation";
import { language, plural, t } from "../lib/i18n.ts";
// The sidebar, from the top: the app name, search, notifications and ⋯ in one calm row; Chat and
// Kode; the navigation (new thread, Artifacts, Skills); Festet, shown only when something is pinned;
// the sections made with ⋯ → Ny seksjon; then the mode's own lists. Kode (round 11, SPEC 24.4):
// Chatter, with the projects and their threads (grouped by project or by date, sorted and folded as
// chosen in ⋯), and Denne datamaskinen for Kode threads without a folder. Chat: Prosjekter
// (Chat projects, a name and no folder), then the chats. The profile and the gear
// are at the bottom; the version is only in Innstillinger (SPEC 21.6). Threads
// have a menu on right-click and ⋯, and threads and projects show a card on hover. Settings can
// switch the middle part to the smart sidebar.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack, type JSX } from "solid-js";
import { del, get, patch } from "../lib/api";
import { relativeTime } from "../lib/format";
import { connection } from "../lib/socket";
import type { ChatProject, Mode, Project, RepoGroup, RepoGroupMember, Thread } from "../../../shared/protocol";
import {
  app, collapsed, listed, saveSettings, setApp, mode, projectId, renameThread, report, scope, setFolderPickerOpen, setSettingsOpen, setSidebarWidth, sidebarWidth,
  setSidebarOpen, setMode, setProjectId, settingsOpen, sortedProjects, toast, toggleCollapsed,
} from "../state/app";
import { applyDrop, beginDrag, sectionTarget } from "../state/drag";
import { gridFor } from "../state/grid";
import { newChatIn, newThreadIn, openChatProject, openThread, preloadThread } from "../state/navigate";
import { onNextFrame } from "../lib/frame";
import { confirmDialog } from "./dialogs";
import { editChatProject, newChatProject, removeChatProject } from "./chat-projects";
import {
  IconArtifact, IconBell, IconBranch, IconChevron, IconClose, IconDots, IconHelp, IconPlus, IconSearch,
  IconSettings, IconSpark, IconWarn, IconCheck,
} from "./icons";
import { artifactCount, closeArtifacts, openArtifacts, room } from "../state/artifacts";
import { actions } from "../state/actions";
import { skillsOpen } from "../state/skills-workspace";
import { displayKeys, keysFor } from "../state/shortcuts";
import { clearFinished, finished, gitInfo, loadGitInfo, markSeen, searchOpen, setSearchOpen } from "../state/home";
import { modelProvider, ProviderGlyph } from "./ProviderGlyph";
import { STATE_LABEL, threadState, waitingCount } from "../state/thread-status";
import { inboxOrder, nextWake, snoozedAt, splitInbox } from "../state/thread-inbox";
import { Popover } from "./Popover";
import { ProjectGlyph } from "./ProjectGlyph";
import { ChatProjectGlyph } from "./ChatProjectGlyph";
import { startBackground } from "../state/actions";
import { ContextMenu, type MenuAnchor, type MenuEntry } from "./ContextMenu";
import { threadMenuEntries } from "./ThreadMenu";
import { hideHoverCard, hoverIn, hoverOut, suppressHoverCards } from "./HoverCard";
import { openEditProject, openGitWorkspace } from "./dialog-state";
import { preloadSettings } from "./lazy-views";
import { githubRoom, chatProjectPageId, closeProfile, openProfile, profileOpen } from "../state/nav";
import { IconInfo, IconKeyboard, IconSun, IconTerminal, IconUser, IconPencil as IconEdit, IconPlusCircle as IconAddRun, IconPin as IconPinned, IconTrash as IconRemove } from "./icons";
import { homeStats, loadHomeStats, runsFinished } from "../state/home";
import { formatTokens } from "../lib/format";
import { effectiveProjectOrder, LOCAL_SCOPE, modelName, projectGroup, scopeOf, setAllCollapsed, setProjectGroup, setProjectSort, sortedChatProjects, type ProjectSort } from "../state/app";
import { moveToSection, sectionsFor, setShowPinned, setShowProjects, showPinned, showProjects } from "../state/app";
import type { SidebarSection } from "../../../shared/protocol";
import { deleteSection, newSection, renameSection } from "./sidebar-sections";
import { IconFolderPlus } from "./nav-icons";
import { IconSidebar, IconSort } from "./icons";
import { setInfoDialog } from "./dialogs";
import { SmartSidebar } from "./SmartSidebar";
import { IconSnooze } from "./nav-icons";
import { IconFoldAll, IconMonitor, IconUnfoldAll, IconWorktree } from "./icons";
import { setSnoozed } from "../state/thread-actions";
import { forkSourceTitle } from "../state/fork";
import { archiveMany, openArchive } from "../state/archive";
import { IconArchive, IconCopy, IconFolder } from "./icons";
import { showPanel } from "../state/panel";
import { Portal } from "solid-js/web";
import { sidebarSimple, sidebarToolsSlot } from "../state/workspace-look";
import { groupByProjectId } from "../state/repo-groups";
import { matchesProjectFilter, saveSidebarLayout, shortDuration, sidebarGroupByProject, sidebarSeparateWorking, splitT3Inbox, workingSince, type ProjectFilter } from "../state/sidebar-layout";
import { IconChevronDown, IconGauge, IconSliders } from "./icons";
import "../styles/worktree-groups.css";
import { resizeKeys } from "./resize-keys";

// Round 14 (SPEC 30.4): a project's threads, live and archived, for its menu.
const liveIn = (key: { projectId?: string; chatProjectId?: string }) =>
  Object.values(app.threads).filter((t) => t && !t.archived && !t.temporary && (key.projectId ? t.projectId === key.projectId : t.chatProjectId === key.chatProjectId && !t.projectId)).length;
const archivedIn = (key: { projectId?: string; chatProjectId?: string }) =>
  Object.values(app.threads).filter((t) => t?.archived && (key.projectId ? t.projectId === key.projectId : t.chatProjectId === key.chatProjectId && !t.projectId)).length;

const narrowSidebar = matchMedia("(max-width: 860px)");
export const DEFAULT_SIDEBAR_WIDTH = 280;
const PROJECTS_SHOWN = 6;
const THREADS_SHOWN = 10;

// The clock for snoozed threads. It moves only when a snooze runs out (one timer, see Sidebar), so
// a snoozed row wakes up by itself and nothing ticks while nothing is snoozed.
const [snoozeNow, setSnoozeNow] = createSignal(Date.now());
export const isSnoozed = (thread: Thread, now = snoozeNow()) => snoozedAt(thread, now);
const snoozeLabel = (at: number) =>
  t("Utsatt til {time}", { time: new Date(at).toLocaleString(language(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) });

export function afterPick(): void {
  if (narrowSidebar.matches) setSidebarOpen(false);
}

export function initials(name: string | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return t("Du");
  return words.map((w) => w[0]).join("").slice(0, 2).toUpperCase();
}

// The live clock for «Jobber 12s». It ticks once a second only while a thread is running.
const [clock, setClock] = createSignal(Date.now());

function ThreadItem(props: { thread: Thread; active: boolean; depth?: number; showProject?: boolean; inbox?: boolean; variant?: "t3" | "settled" }) {
  const { thread } = props;
  const [menu, setMenu] = createSignal<MenuAnchor | null>(null);
  const [renaming, setRenaming] = createSignal(false);
  const [pinBusy, setPinBusy] = createSignal(false);
  const parent = createMemo(() => (thread.parentThreadId ? app.threads[thread.parentThreadId] : undefined));
  let row!: HTMLDivElement;
  // v1.2.0: under the title of a Kode thread, the branch of its project and the kind of model.
  // The branch is read once for the project (home.ts throttles it), never per row.
  const inProject = () => thread.mode === "code" && !!thread.projectId && !!app.projects[thread.projectId];
  createEffect(() => { if (inProject()) loadGitInfo(thread.projectId!); });
  const branch = () => (inProject() ? gitInfo(thread.projectId!)?.branch ?? null : null);
  const project = () => thread.projectId ? app.projects[thread.projectId] : undefined;
  const fallbackProjectId = () => thread.projectId ? groupByProjectId().get(thread.projectId)?.mainProjectId ?? undefined : undefined;
  const chatProject = () => thread.chatProjectId ? app.chatProjects[thread.chatProjectId] : undefined;
  const provider = createMemo(() => (thread.mode === "code" ? modelProvider(thread.modelId) : null));
  // Chat rows carry the same coloured mark, small and before the title, without a second line.
  const chatProvider = createMemo(() => (thread.mode === "code" ? null : modelProvider(thread.modelId)));
  // Done and not looked at yet.
  const done = () => threadState(thread, false) === "new";
  // v1.4.1: a finished thread (unseen, or its last run ended well and nothing waits) has a green
  // check next to its age, instead of the word «Ferdig» in its place.
  const finished = () => {
    const state = threadState(thread, false);
    return state === "new" || (state === "idle" && thread.lastStatus === "done");
  };
  const when = () => <>
    <Show when={finished()}>
      <span class="thread-done" role="img" data-unseen={done() ? "" : undefined} aria-label={done() ? t("Ferdig, og du har ikke sett svaret") : t("Ferdig")}><IconCheck size={13} /></span>
    </Show>
    <span class="thread-time">{relativeTime(thread.updatedAt)}</span>
  </>;
  // v1.4.0: Kode rows have two lines. In a list across projects (by date, the inbox, Festet, search
  // hits) the second line names the project; under a project's own head it names the branch.
  const code = () => thread.mode === "code";
  const triage = () => props.inbox && !thread.archived;
  const listContext = () => !!(props.showProject || props.inbox);
  const whereTitle = () => (project() ? `${project()!.name} · ${project()!.path}` : t("Denne datamaskinen"));
  // v1.6: the Inbox rows. Three lines: where it lives and how it is doing, the title, and the
  // branch or worktree with a linked pull request and the model's mark. «Ferdig» rows are one line.
  const variantMark = () => {
    const info = modelProvider(thread.modelId);
    return <span class="thread-provider" title={`${info.label} · ${modelName(thread.modelId)}`}>
      <ProviderGlyph family={info.family} provider={info.provider} size={15} />
    </span>;
  };
  const whereName = () => project()?.name ?? chatProject()?.name ?? (code() ? t("Denne datamaskinen") : t("Ingen prosjekt"));
  const whereGlyph = () => (
    <Show when={project()} fallback={<Show when={chatProject()} fallback={code() ? <IconMonitor size={14} /> : <span class="t3-no-project" aria-hidden="true" />}>{(p) => <ChatProjectGlyph project={p()} size={14} />}</Show>}>
      {(p) => <ProjectGlyph project={p()} fallbackProjectId={fallbackProjectId()} size={14} />}
    </Show>
  );
  const rowBranch = () => thread.worktreeBranch ?? branch();
  const metaLine = () => !!rowBranch() || !!thread.linkedPr;
  const working = () => threadState(thread, false) === "running";
  const status = () => (
    <Show when={working()} fallback={<Show when={waitingCount(thread) > 0} fallback={<span class="inbox-age">{when()}</span>}>
      <span class="badge" title={STATE_LABEL.waiting}><IconWarn size={11} />{waitingCount(thread)}</span>
    </Show>}>
      <span class="thread-working" data-testid="thread-working" title={STATE_LABEL.running || undefined}>
        <span class="thread-working-ring" aria-hidden="true" />{t("Jobber {time}", { time: shortDuration(clock() - workingSince(thread, clock())) })}
      </span>
    </Show>
  );
  const variantBody = () => (
    <Show when={props.variant === "t3"} fallback={
      <span class="thread-line">
        <span class="thread-where" title={whereName()}>{whereGlyph()}</span>
        <span class="thread-title">{thread.title}</span>
        <Show when={thread.linkedPr}>{(pr) => <LinkedPrChip pr={pr()} />}</Show>
        <span class="thread-time">{relativeTime(thread.updatedAt)}</span>
      </span>
    }>
      <span class="thread-line t3-top">
        <span class="thread-where" title={project() ? whereTitle() : whereName()}>{whereGlyph()}<span class="thread-where-name">{whereName()}</span></span>
        <Show when={!isSnoozed(thread)}>{status()}</Show>
      </span>
      <span class="thread-line t3-title">
        <Show when={thread.forkedFrom}>
          <span class="thread-fork" title={t("Gaffel av {title}", { title: forkSourceTitle(thread) })} aria-label={t("Gaffel av {title}.", { title: forkSourceTitle(thread) })}><IconBranch size={12} /></span>
        </Show>
        <span class="thread-title">{thread.title}</span>
        {/* Without a branch or pull request, the model's mark ends the title line and the row is two lines. */}
        <Show when={!metaLine()}>{variantMark()}</Show>
      </span>
      <Show when={metaLine()}>
      <span class="thread-meta" data-testid="thread-meta">
        <Show when={rowBranch()}>
          {(name) => <span class="thread-branch" title={thread.worktreePath ? t("Arbeidstre: {name}", { name: name() }) : t("Gren: {name}", { name: name() })}>
            {thread.worktreePath ? <IconWorktree size={13} /> : <IconBranch size={13} />}<span>{name()}</span>
          </span>}
        </Show>
        <Show when={thread.linkedPr}>{(pr) => <LinkedPrChip pr={pr()} />}</Show>
        {variantMark()}
      </span>
      </Show>
    </Show>
  );

  const open = () => {
    closeProfile();
    markSeen(thread.id);
    void openThread(thread);
    afterPick();
  };

  const startDrag = (event: PointerEvent) => {
    hideHoverCard();
    if ((event.target as HTMLElement).closest("button.thread-menu, button.thread-pin, button.thread-snooze, button.thread-triage-done, button.thread-triage-snooze, input, .popover")) return;
    if (event.button !== 0) return;
    beginDrag(event, {
      source: { kind: "thread", threadId: thread.id, label: thread.title },
      onClick: open,
      onDrop: (source, target) => {
        const key = scope();
        if (!key) return;
        const grid = gridFor(key);
        if (scopeOf(thread) === key) applyDrop(grid, source, target);
        else open(); // A thread only lives in its own project's grid.
      },
      // Round 11: onto a section of its own mode.
      onSection: (id) => {
        const section = app.sections[id];
        if (section && section.mode === thread.mode && thread.sectionId !== id) moveToSection(thread.id, id).catch(report);
      },
    });
  };

  const commit = (input: HTMLInputElement) => {
    setRenaming(false);
    const title = input.value.trim();
    if (title && title !== thread.title) renameThread(thread.id, title).catch(report);
  };

  const showMenu = (anchor: MenuAnchor) => {
    suppressHoverCards(true);
    setMenu(anchor);
  };
  const closeMenu = () => {
    setMenu(null);
    suppressHoverCards(false);
  };
  createEffect(() => { if (settingsOpen()) closeMenu(); });

  const togglePin = async () => {
    if (pinBusy()) return;
    const focus = row.contains(document.activeElement) && document.activeElement?.classList.contains("thread-pin");
    setPinBusy(true);
    try {
      const saved = await patch<Thread>(`/api/threads/${thread.id}`, { pinned: !thread.pinned });
      if (app.threads[thread.id]) setApp("threads", thread.id, "pinned", saved.pinned);
      if (saved.pinned) setShowPinned(true);
      if (focus) requestAnimationFrame(() => {
        const item = document.querySelector<HTMLElement>(`[data-thread-item="${CSS.escape(thread.id)}"]`);
        item?.querySelector<HTMLButtonElement>(".thread-text")?.focus({ preventScroll: true });
        item?.querySelector<HTMLButtonElement>(".thread-pin")?.focus({ preventScroll: true });
      });
    } catch (error) {
      report(error);
    } finally {
      setPinBusy(false);
    }
  };

  return (
    <div
      ref={row}
      class="thread-item"
      data-inbox-triage={triage() ? "" : undefined}
      data-variant={props.variant}
      data-unread={props.variant && done() ? "" : undefined}
      classList={{ "code-row": code() && !props.variant, "t3-row": props.variant === "t3", "settled-row": props.variant === "settled", working: props.variant === "t3" && threadState(thread, false) === "running", active: props.active, archived: thread.archived, pinned: thread.pinned, child: (props.depth ?? 0) > 0, "menu-open": !!menu(), snoozed: isSnoozed(thread) }}
      style={props.depth ? `--depth:${props.depth}` : undefined}
      data-thread-item={thread.id}
      onPointerDown={startDrag}
      onPointerEnter={() => {
        preloadThread(thread.id);
        hoverIn("thread", thread.id, row);
      }}
      onPointerLeave={hoverOut}
      onContextMenu={(e) => {
        e.preventDefault();
        showMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <StatusDot thread={thread} />
      <Show
        when={!renaming()}
        fallback={
          <input
            class="input rename"
            aria-label={t("Nytt navn")}
            value={thread.title}
            ref={(el) => setTimeout(() => el.select())}
            onBlur={(e) => commit(e.currentTarget)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") commit(e.currentTarget);
              if (e.key === "Escape") setRenaming(false);
            }}
          />
        }
      >
        {/* The pointer goes through the drag handler above. detail is 0 for Enter and Space. */}
        <button
          type="button"
          class="thread-text"
          aria-current={props.active ? "true" : undefined}
          onClick={(e) => {
            if (e.detail === 0) open();
          }}
        >
          <Show when={!props.variant} fallback={variantBody()}>
          <Show
            when={code()}
            fallback={<>
              <Show when={props.showProject && project()}>
                {(p) => <span class="thread-project" title={p().name}><ProjectGlyph project={p()} size={12} /></span>}
              </Show>
              {/* Round 14 (SPEC 30.3): a fork has a small fork mark; the hover card links back. */}
              <Show when={thread.forkedFrom}>
                <span class="thread-fork" title={t("Gaffel av {title}", { title: forkSourceTitle(thread) })} aria-label={t("Gaffel av {title}.", { title: forkSourceTitle(thread) })}><IconBranch size={12} /></span>
              </Show>
              <Show when={triage()} fallback={<span class="thread-title">{thread.title}</span>}>
                <span class="thread-line">
                  <span class="thread-title">{thread.title}</span>
                  <Show when={!isSnoozed(thread)}><span class="inbox-age">{when()}</span></Show>
                </span>
              </Show>
              <Show when={props.inbox && (project() || chatProject())}>
                <span class="thread-inbox-project" title={project()?.name ?? chatProject()?.name}>
                  <Show when={project()} fallback={<ChatProjectGlyph project={chatProject()!} size={12} />}>
                    {(p) => <ProjectGlyph project={p()} size={12} />}
                  </Show>
                  <span>{project()?.name ?? chatProject()?.name}</span>
                </span>
              </Show>
              <Show when={chatProvider()}>
                {(info) => <span class="thread-provider thread-provider-chat" title={`${info().label} · ${modelName(thread.modelId)}`}><ProviderGlyph family={info().family} provider={info().provider} size={12} /></span>}
              </Show>
              <Show when={thread.origin === "agent"}>
                <span class="thread-origin"><IconBranch size={11} />{parent() ? t("Laget av {title}", { title: parent()!.title }) : t("Laget av en agent")}</span>
              </Show>
            </>}
          >
            {/* v1.4.0: a Kode row is two lines. Top: the title, and the age (with a green check when finished) at the right.
                Below: where it runs (the project's icon and name, or its branch), a linked pull
                request, and the model's coloured mark at the right, under the age. */}
            <span class="thread-line">
              <Show when={thread.forkedFrom}>
                <span class="thread-fork" title={t("Gaffel av {title}", { title: forkSourceTitle(thread) })} aria-label={t("Gaffel av {title}.", { title: forkSourceTitle(thread) })}><IconBranch size={12} /></span>
              </Show>
              <span class="thread-title">{thread.title}</span>
              <Show when={waitingCount(thread) > 0}>
                <span class="badge" title={STATE_LABEL.waiting}><IconWarn size={11} />{waitingCount(thread)}</span>
              </Show>
              <Show when={!isSnoozed(thread)}>
                <Show when={triage()} fallback={when()}><span class="inbox-age">{when()}</span></Show>
              </Show>
            </span>
            <span class="thread-meta" data-testid="thread-meta">
              <span class="thread-where" title={whereTitle()}>
                <Show when={project()} fallback={<IconMonitor size={12} />}>{(p) => <ProjectGlyph project={p()} fallbackProjectId={fallbackProjectId()} size={12} />}</Show>
                <Show when={listContext()}><span class="thread-where-name">{project()?.name ?? t("Denne datamaskinen")}</span></Show>
              </span>
              <Show when={branch()} fallback={<Show when={!listContext()}><span class="thread-where-name" title={app.hostname || undefined}>{app.hostname || t("Lokal")}</span></Show>}>
                {(name) => <span class="thread-branch" title={t("Gren: {name}", { name: name() })}><IconBranch size={10} /><span>{name()}</span></span>}
              </Show>
              <Show when={thread.linkedPr}>
                {(pr) => <LinkedPrChip pr={pr()} />}
              </Show>
              <Show when={provider()}>
                {(info) => <span class="thread-provider" title={`${info().label} · ${modelName(thread.modelId)}`}><ProviderGlyph family={info().family} provider={info().provider} size={12} /></span>}
              </Show>
            </span>
            <Show when={thread.origin === "agent"}>
              <span class="thread-origin"><IconBranch size={11} />{parent() ? t("Laget av {title}", { title: parent()!.title }) : t("Laget av en agent")}</span>
            </Show>
          </Show>
          </Show>
        </button>
      </Show>
      <Show when={!code() && !props.variant && waitingCount(thread) > 0}>
        <span class="badge" title={STATE_LABEL.waiting}><IconWarn size={11} />{waitingCount(thread)}</span>
      </Show>
      {/* The row's buttons. In a Kode row they stand over the top right corner, where the age is, so
          nothing moves when they show; in a Chat row the wrapper takes no box of its own. */}
      <span class="thread-actions">
      <Show
        when={isSnoozed(thread)}
        fallback={<Show when={!code() && !triage() && !props.variant}>{when()}</Show>}
      >
        <button type="button" class="thread-snooze" title={t("{snooze}. Trykk for å hente den tilbake.", { snooze: snoozeLabel(thread.snoozedUntil!) })} aria-label={t("{snooze}. Hent tilbake", { snooze: snoozeLabel(thread.snoozedUntil!) })} onClick={() => setSnoozed(thread, null)}>
          <IconSnooze size={13} />
        </button>
      </Show>
      <Show when={triage()}><InboxTriage thread={thread} /></Show>
      <button type="button" class="icon-button thread-pin" aria-label={thread.pinned ? t("Løsne tråden") : t("Fest tråden")} aria-pressed={thread.pinned} title={thread.pinned ? t("Løsne fra Festet") : t("Fest øverst i sidefanen")} disabled={pinBusy()} onClick={() => void togglePin()}>
        <IconPinned size={14} />
      </button>
      <button
        type="button"
        class="icon-button thread-menu"
        aria-label={t("Valg for tråden")}
        title={t("Valg for tråden: gi nytt navn, fest, sidechat, kopier og mer")}
        aria-haspopup="menu"
        aria-expanded={!!menu()}
        onClick={(e) => (menu() ? closeMenu() : showMenu({ x: 0, y: 0, rect: e.currentTarget.getBoundingClientRect() }))}
      >
        <IconDots size={14} />
      </button>
      </span>
      <Show when={menu()}>
        {(anchor) => <ContextMenu anchor={anchor()} label={t("Valg for {title}", { title: thread.title })} entries={threadMenuEntries(thread, () => setRenaming(true))} onClose={closeMenu} class="thread-context-menu" />}
      </Show>
    </div>
  );
}

// Running, waiting for an answer, failed or stopped: the dot says which, so background
// instances can be followed from here.
function StatusDot(props: { thread: Thread }) {
  const state = () => threadState(props.thread, false);
  return <span class="thread-dot" classList={{ running: state() === "running" }} data-state={state()} title={STATE_LABEL[state()] || undefined} />;
}

// Instances made by another instance hang under it, so the link to the main one shows. Long
// lists stop at a few threads, but never hide one that is open, running or waiting, or its
// ancestors in this list. Parents placed in Festet or another section keep their own place.
function ThreadTree(props: { threads: Thread[]; activeIds: ReadonlySet<string>; limit?: number }) {
  const [all, setAll] = createSignal(false);
  const tree = createMemo(() => {
    const ids = new Set(props.threads.map((t) => t.id));
    const children = new Map<string, Thread[]>();
    const roots: Thread[] = [];
    for (const thread of props.threads) {
      if (thread.parentThreadId && ids.has(thread.parentThreadId)) {
        const list = children.get(thread.parentThreadId) ?? [];
        list.push(thread);
        children.set(thread.parentThreadId, list);
      } else roots.push(thread);
    }
    const out: Array<{ thread: Thread; depth: number }> = [];
    const walk = (thread: Thread, depth: number) => {
      out.push({ thread, depth: Math.min(depth, 3) });
      for (const child of children.get(thread.id) ?? []) walk(child, depth + 1);
    };
    for (const root of roots) walk(root, 0);
    return out;
  });
  const shown = createMemo(() => {
    const limit = props.limit;
    if (!limit || all() || tree().length <= limit + 2) return tree();
    const entries = tree();
    const byId = new Map(entries.map(({ thread }) => [thread.id, thread]));
    const retained = new Set<string>();
    for (const [i, { thread }] of entries.entries()) {
      if (i >= limit && !props.activeIds.has(thread.id) && !thread.running && thread.pendingApprovals <= 0) continue;
      let ancestor: Thread | undefined = thread;
      while (ancestor && !retained.has(ancestor.id)) {
        retained.add(ancestor.id);
        ancestor = ancestor.parentThreadId ? byId.get(ancestor.parentThreadId) : undefined;
      }
    }
    return entries.filter(({ thread }) => retained.has(thread.id));
  });
  return (
    <>
      <For each={shown()}>{(entry) => <ThreadItem thread={entry.thread} depth={entry.depth} active={props.activeIds.has(entry.thread.id)} />}</For>
      <Show when={shown().length < tree().length || all()}>
        <button type="button" class="show-more" onClick={() => setAll(!all())}>{all() ? t("Vis færre") : t("Vis flere ({count})", { count: tree().length - shown().length })}</button>
      </Show>
    </>
  );
}

// Direct API already stores project folds by project ID, including folds created before grouping.

// In Chat a project is one row: its threads belong to Kode, and the row takes you there.
function ProjectGroup(props: {
  project: Project;
  threads: Thread[];
  activeIds: ReadonlySet<string>;
  headOnly?: boolean;
  repo?: RepoGroup;
  worktree?: RepoGroupMember;
  children?: JSX.Element;
}) {
  const [menu, setMenu] = createSignal<MenuAnchor | null>(null);
  const closeMenu = () => { setMenu(null); suppressHoverCards(false); };
  const showMenu = (anchor: MenuAnchor) => { suppressHoverCards(true); setMenu(anchor); };
  onCleanup(() => { if (menu()) suppressHoverCards(false); });
  createEffect(() => { if (settingsOpen()) closeMenu(); });
  const mainProjectId = () => props.repo?.mainProjectId;
  const branch = () => props.worktree?.branch ?? t("Ingen gren");
  const entries = (): MenuEntry[] => [
    { label: props.project.pinned ? t("Løsne prosjektet") : t("Fest prosjektet"), icon: IconPinned, run: () => patch<Project>(`/api/projects/${props.project.id}`, { pinned: !props.project.pinned }).then((project) => { setApp("projects", project.id, project); if (project.pinned) setShowPinned(true); }).catch(report) },
    { label: t("Rediger prosjekt…"), icon: IconEdit, run: () => openEditProject(props.project.id) },
    ...(mainProjectId() ? [{ label: t("Nytt arbeidstre…"), icon: IconBranch, run: () => {
      const id = mainProjectId();
      if (id) openGitWorkspace(id, true);
    } }] : []),
    { label: t("Ny bakgrunnstråd…"), icon: IconAddRun, disabled: !!props.project.folderMissing, run: () => void startBackground(props.project.id) },
    "sep",
    { label: t("Vis prosjektfiler"), icon: IconFolder, disabled: !!props.project.folderMissing, title: t("Åpne prosjektets filer i appens sidepanel"), run: () => { setProjectId(props.project.id); setMode("code"); showPanel("files"); afterPick(); } },
    { label: t("Kopier prosjektsti"), icon: IconCopy, run: () => navigator.clipboard.writeText(props.project.path).then(() => toast(t("Kopierte prosjektstien."), "info")).catch(() => toast(t("Kunne ikke kopiere prosjektstien."), "error")) },
    "sep",
    { label: t("Arkiver alle trådene"), icon: IconArchive, disabled: !liveIn({ projectId: props.project.id }), title: t("Trådene forsvinner fra sidefanen, men ingenting slettes. Du kan angre etterpå."), run: () => void archiveMany({ projectId: props.project.id }, `«${props.project.name}»`) },
    ...(archivedIn({ projectId: props.project.id }) ? [{ label: t("Vis arkiverte ({count})", { count: archivedIn({ projectId: props.project.id }) }), icon: IconArchive, run: () => openArchive({ kind: "project", id: props.project.id }) } as MenuEntry] : []),
    "sep",
    { label: t("Fjern prosjektet…"), icon: IconRemove, danger: true, run: async () => {
      const ok = await confirmDialog({ title: t("Fjerne prosjektet?"), text: t("«{name}» og trådene fjernes fra appen. Mappen på disken røres aldri.", { name: props.project.name }), confirm: t("Fjern"), danger: true });
      if (ok) del(`/api/projects/${props.project.id}`).catch(report);
    } },
  ];
  const foldId = () => props.project.id;
  const isCollapsed = () => props.headOnly || collapsed().includes(foldId());
  const pending = () => props.threads.reduce((sum, t) => sum + waitingCount(t), 0);
  const selected = () => mode() === "code" && projectId() === props.project.id && !room() && !skillsOpen() && !githubRoom() && !profileOpen();
  const fallbackProjectId = () => groupByProjectId().get(props.project.id)?.mainProjectId ?? undefined;
  let head!: HTMLDivElement;
  return (
    <div class="group" classList={{ "worktree": !!props.worktree }} data-project={props.project.name}>
      <div
        class="group-head"
        classList={{ active: selected() }}
        ref={(el) => (head = el)}
        onPointerEnter={() => hoverIn("project", props.project.id, head)}
        onPointerLeave={hoverOut}
        onPointerDown={hideHoverCard}
        onContextMenu={(event) => { event.preventDefault(); showMenu({ x: event.clientX, y: event.clientY }); }}
      >
        <Show
          when={!props.headOnly}
          fallback={<span class="group-toggle group-glyph" aria-hidden="true"><ProjectGlyph project={props.project} fallbackProjectId={fallbackProjectId()} size={16} /></span>}
        >
          <button type="button" class="group-toggle" aria-expanded={!isCollapsed()} aria-label={isCollapsed() ? t("Vis tråder") : t("Skjul tråder")} title={isCollapsed() ? t("Vis trådene i prosjektet") : t("Skjul trådene i prosjektet")} onClick={() => toggleCollapsed(foldId())}>
            <Show when={props.worktree} fallback={<ProjectGlyph project={props.project} fallbackProjectId={fallbackProjectId()} size={16} open={!isCollapsed()} />}>
              <span class="worktree-glyph" aria-hidden="true">
                <ProjectGlyph project={props.project} fallbackProjectId={mainProjectId() ?? undefined} size={14} />
                <IconWorktree size={10} />
              </span>
            </Show>
            <span class="fold-chevron" classList={{ open: !isCollapsed() }}><IconChevron size={12} /></span>
          </button>
        </Show>
        <button
          type="button"
          class="group-title"
          title={props.worktree ? branch() : undefined}
          onClick={() => {
            setProjectId(props.project.id);
            setMode("code");
            afterPick();
          }}
        >
          <span>{props.worktree ? branch() : props.project.name}</span>
        </button>
        <Show when={props.project.folderMissing}>
          <span class="folder-badge" data-testid="folder-badge" title={t("Fant ikke mappen {path}. Åpne en tråd i prosjektet for å velge mappen på nytt.", { path: props.project.path })} aria-label={t("Fant ikke mappen")}><IconWarn size={12} /></span>
        </Show>
        <Show when={isCollapsed() && pending() > 0}><span class="badge" title={t("Venter på godkjenning")}>{pending()}</span></Show>
        <span class="group-actions" classList={{ open: !!menu() }}>
          <button type="button" class="icon-button" aria-label={t("Valg for prosjektet")} title={t("Valg for prosjektet")} aria-haspopup="menu" aria-expanded={!!menu()} onClick={(event) => menu() ? closeMenu() : showMenu({ x: 0, y: 0, rect: event.currentTarget.getBoundingClientRect() })}><IconDots size={14} /></button>
          <Show when={menu()}>{(anchor) => <ContextMenu anchor={anchor()} label={t("Valg for {name}", { name: props.project.name })} entries={entries()} onClose={closeMenu} class="project-context-menu" />}</Show>
          {/* Round 12 (SPEC 26.1): no new threads while the folder is gone; the tip says what to do. */}
          <button
            type="button"
            class="icon-button"
            classList={{ "is-disabled": !!props.project.folderMissing }}
            title={props.project.folderMissing ? t("Mappen mangler. Åpne en tråd i prosjektet og velg mappen på nytt for å lage nye tråder.") : t("Ny tråd i prosjektmappen")}
            aria-label={t("Ny tråd i {name}", { name: props.project.name })}
            aria-disabled={props.project.folderMissing ? "true" : undefined}
            data-testid="project-new-thread"
            onClick={() => {
              if (props.project.folderMissing) return;
              closeProfile();
              void newThreadIn(props.project.id);
              afterPick();
            }}
          >
            <IconPlus size={14} />
          </button>
        </span>
      </div>
      <Show when={!isCollapsed()}>
        <div class="group-body">
          <Show
            when={props.threads.length}
            fallback={
              <Show when={selected()}>
                <div class="sidebar-empty">
                  <span>{t("Ingen tråder")}</span>
                  {/* Round 14 (SPEC 30.4): the archived ones are a click away. */}
                  <Show when={archivedIn({ projectId: props.project.id })}>
                    <button type="button" class="sidebar-empty-link" onClick={() => openArchive({ kind: "project", id: props.project.id })}>{plural(archivedIn({ projectId: props.project.id }), "{count} arkivert", "{count} arkiverte")}</button>
                  </Show>
                </div>
              </Show>
            }
          >
            <ThreadTree threads={props.threads} activeIds={props.activeIds} limit={THREADS_SHOWN} />
          </Show>
          {props.children}
        </div>
      </Show>
    </div>
  );
}

// Approvals that wait, and threads that finished while you looked elsewhere.
export function Notifications(props: { rail?: boolean }) {
  const [open, setOpen] = createSignal(false);
  const waiting = createMemo(() => Object.values(app.threads).filter((t): t is Thread => listed(t) && waitingCount(t) > 0 && !t.archived));
  const done = createMemo(() => finished().map((id) => app.threads[id]).filter(listed));
  const count = () => waiting().length + done().length;
  const go = (thread: Thread) => {
    setOpen(false);
    markSeen(thread.id);
    void openThread(thread);
    afterPick();
  };
  return (
    <Popover
      open={open()}
      onClose={() => setOpen(false)}
      fixed
      below
      class="notifications"
      trigger={
        <button type="button" class="icon-button" classList={{ "rail-button": props.rail }} aria-label={count() ? t("Varsler ({count})", { count: count() }) : t("Varsler")} title={t("Varsler")} aria-haspopup="dialog" aria-expanded={open()} onClick={() => setOpen(!open())}>
          <IconBell size={16} />
          <Show when={count()}><span class="notify-dot" data-testid="notify-count">{count()}</span></Show>
        </button>
      }
    >
      <div class="menu-list notify-list" role="list" aria-label={t("Varsler")}>
        <Show when={count()} fallback={<div class="menu-empty">{t("Ingen varsler. Spørsmål, godkjenninger og tråder som blir ferdige, havner her.")}</div>}>
          <Show when={waiting().length}>
            <div class="menu-heading">{t("Venter på deg")}</div>
            <For each={waiting()}>
              {(thread) => (
                <button type="button" class="menu-item notify-item" onClick={() => go(thread)}>
                  <span class="notify-icon waiting"><IconWarn size={13} /></span>
                  <span class="menu-name">{thread.title}</span>
                  <span class="menu-tag">{thread.pendingQuestions
                    ? thread.pendingApprovals
                      ? t("{questions} spørsmål · {approvals} godkjenninger", { questions: thread.pendingQuestions, approvals: thread.pendingApprovals })
                      : t("{count} spørsmål", { count: thread.pendingQuestions })
                    : plural(thread.pendingApprovals, "{count} godkjenning", "{count} godkjenninger")}</span>
                </button>
              )}
            </For>
          </Show>
          <Show when={done().length}>
            <div class="menu-heading">{t("Uleste")}</div>
            <For each={done()}>
              {(thread) => (
                <button type="button" class="menu-item notify-item" onClick={() => go(thread)}>
                  <span class="notify-icon"><IconCheck size={13} /></span>
                  <span class="menu-name">{thread.title}</span>
                  <span class="menu-tag">{relativeTime(thread.updatedAt)}</span>
                </button>
              )}
            </For>
            <button type="button" class="menu-item menu-quiet" onClick={() => { clearFinished(); setOpen(false); }}>{t("Merk alle som sett")}</button>
          </Show>
        </Show>
      </div>
    </Popover>
  );
}

const CONNECTION: Record<string, string> = {
  get connecting() { return t("Kobler til…"); },
  get online() { return t("Tilkoblet"); },
  get offline() { return t("Frakoblet, prøver igjen"); },
  get expired() { return t("Økten er utløpt"); },
};


function ConnectionDot() {
  return <span class="connection-dot" data-testid="connection" data-state={connection()} title={CONNECTION[connection()]} />;
}

// The profile at the bottom of the sidebar opens this menu: the profile page, Settings, the
// shortcuts and help.
const THEMES: Array<{ id: "light" | "dark" | "system"; label: string }> = [
  { id: "light", get label() { return t("Lys"); } },
  { id: "dark", get label() { return t("Mørk"); } },
  { id: "system", get label() { return t("System"); } },
];

// rail: only the avatar, in the thin row of icons (SPEC 23.9).
export function ProfileMenu(props: { rail?: boolean }) {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  const profileName = () => app.settings.profileName?.trim() || t("Profil");
  // Under the name: the default model and the last seven days, from the statistics. Fetched again
  // each time the menu opens after a run has ended. A week with runs but no counted tokens (a
  // provider that does not report usage) says how many threads were used, not «0 tokens».
  const subline = () => {
    const week = homeStats("7d");
    const model = modelName(null);
    if (week?.totalTokens) return t("{model} · {tokens} tokens siste 7 dager", { model, tokens: formatTokens(week.totalTokens) });
    if (week?.sessions) return plural(week.sessions, "{model} · {count} tråd siste 7 dager", "{model} · {count} tråder siste 7 dager", { model });
    return week ? t("{model} · ingen bruk siste 7 dager", { model }) : model;
  };
  // While the menu is open, a run that ends updates the line under the name.
  createEffect(on(runsFinished, () => {
    if (untrack(anchor)) loadHomeStats("7d", true);
  }, { defer: true }));
  const entries = (): MenuEntry[] => [
    {
      heading: (
        <div class="profile-menu-head">
          <span class="avatar" aria-hidden="true">{initials(app.settings.profileName)}</span>
          <span class="profile-text"><span class="profile-name">{profileName()}</span><span class="profile-version" data-testid="profile-menu-sub">{subline()}</span></span>
        </div>
      ),
    },
    "sep",
    { label: t("Profil"), icon: IconUser, run: () => { closeArtifacts(); openProfile(); afterPick(); } },
    { label: t("Innstillinger"), icon: IconSettings, keys: "settings.open", run: () => setSettingsOpen("general") },
    { label: t("Versjonslogg"), icon: IconSpark, run: () => setInfoDialog("releases") },
    { label: t("Hurtigtaster"), icon: IconKeyboard, keys: "help.shortcuts", run: actions.shortcuts, title: t("Se hurtigtastene. De endres i Innstillinger → Hurtigtaster.") },
    "sep",
    {
      custom: () => (
        <div class="profile-theme-row" role="group" aria-label={t("Tema")}>
          <IconSun size={15} />
          <span class="menu-name">{t("Tema")}</span>
          <span class="profile-theme-switch">
            <For each={THEMES}>
              {(theme) => (
                <button type="button" class="menu-item profile-theme-option" role="menuitemradio" aria-checked={app.settings.theme === theme.id} onClick={() => actions.theme(theme.id)}>
                  {theme.label}
                </button>
              )}
            </For>
          </span>
        </div>
      ),
    },
    "sep",
    {
      label: t("Hjelp"),
      icon: IconHelp,
      children: [
        { label: t("Kommandoer"), icon: IconTerminal, run: actions.commands },
        { label: t("Hva er nytt"), icon: IconSpark, run: () => setInfoDialog("whatsnew") },
        { label: t("Om Agentic Desktop"), icon: IconInfo, run: actions.about },
      ],
    },
  ];
  return (
    <>
      <button
        type="button"
        class="profile-button"
        classList={{ "rail-button": props.rail, "rail-avatar": props.rail }}
        title={t("Profil, innstillinger og hjelp")}
        aria-label={t("Profil")}
        aria-haspopup="menu"
        aria-expanded={!!anchor()}
        aria-pressed={profileOpen()}
        onClick={(e) => {
          if (anchor()) return setAnchor(null);
          // Always fresh: a run that ended a moment ago may not have been counted yet when the
          // statistics were last fetched, and the menu showed «0 tokens» until the cache ran out.
          loadHomeStats("7d", true);
          // Round 10 (SPEC 23.6): the menu stays inside the sidebar, as wide as it less a margin on
          // each side, so it ends at the edge instead of reaching over the conversation. Hjelp ›
          // still opens to the side.
          const button = e.currentTarget.getBoundingClientRect();
          const side = e.currentTarget.closest(".sidebar")?.getBoundingClientRect();
          const margin = 8;
          const rect = side ? new DOMRect(side.left + margin, button.top, side.width - margin * 2, button.height) : button;
          setAnchor({ x: 0, y: 0, rect, alignLeft: true, above: true, width: side ? side.width - margin * 2 : undefined });
        }}
      >
        <span class="avatar avatar-small" aria-hidden="true">
          {initials(app.settings.profileName)}
          <ConnectionDot />
        </span>
        <Show when={!props.rail}>
          <span class="profile-text">
            <span class="profile-name">{profileName()}</span>
          </span>
        </Show>
      </button>
      <Show when={anchor()}>{(a) => <ContextMenu anchor={a()} label={t("Profilmeny")} entries={entries()} onClose={() => setAnchor(null)} class="profile-menu" />}</Show>
    </>
  );
}

// A Chat project (round 9): a name that gathers chats, with no folder. Folds like a Kode project,
// + starts a chat in it, and ⋯ renames, pins or removes it (the chats stay).
function ChatProjectGroup(props: { project: ChatProject; threads: Thread[]; activeIds: ReadonlySet<string> }) {
  const [menu, setMenu] = createSignal<MenuAnchor | null>(null);
  let head!: HTMLDivElement;
  const closeMenu = () => { setMenu(null); suppressHoverCards(false); };
  const showMenu = (anchor: MenuAnchor) => { suppressHoverCards(true); setMenu(anchor); };
  onCleanup(() => { if (menu()) suppressHoverCards(false); });
  createEffect(() => { if (settingsOpen()) closeMenu(); });
  const key = () => `chat:${props.project.id}`;
  const isCollapsed = () => collapsed().includes(key());
  const selected = () => mode() === "chat" && chatProjectPageId() === props.project.id && !room() && !skillsOpen() && !githubRoom() && !profileOpen();
  const open = () => {
    if (isCollapsed()) toggleCollapsed(key());
    openChatProject(props.project.id);
    afterPick();
  };
  const entries = (): MenuEntry[] => [
    { label: t("Åpne prosjektet"), icon: IconFolder, run: open },
    { label: t("Rediger prosjekt…"), icon: IconEdit, run: () => void editChatProject(props.project) },
    { label: props.project.pinned ? t("Løsne prosjektet") : t("Fest prosjektet"), icon: IconPinned, run: () => patch(`/api/chat-projects/${props.project.id}`, { pinned: !props.project.pinned }).catch(report) },
    "sep",
    // Round 14 (SPEC 30.4)
    {
      label: t("Arkiver alle chattene"),
      icon: IconArchive,
      disabled: !liveIn({ chatProjectId: props.project.id }),
      title: t("Chattene forsvinner fra sidefanen, men ingenting slettes. Angre i meldingen som kommer."),
      run: () => void archiveMany({ chatProjectId: props.project.id }, `«${props.project.name}»`, { one: "chat", many: "chatter" }),
    },
    ...(archivedIn({ chatProjectId: props.project.id })
      ? [{ label: t("Vis arkiverte ({count})", { count: archivedIn({ chatProjectId: props.project.id }) }), run: () => openArchive({ kind: "chat-project", id: props.project.id }) } as MenuEntry]
      : []),
    "sep",
    {
      label: t("Fjern prosjektet…"),
      icon: IconRemove,
      danger: true,
      run: () => void removeChatProject(props.project),
    },
  ];
  return (
    <div class="group chat-project" data-chat-project={props.project.name}>
      <div class="group-head" classList={{ active: selected() }} ref={head} onPointerEnter={() => hoverIn("chat-project", props.project.id, head)} onPointerLeave={hoverOut} onPointerDown={hideHoverCard} onContextMenu={(event) => { event.preventDefault(); showMenu({ x: event.clientX, y: event.clientY }); }}>
        <button type="button" class="group-toggle" aria-expanded={!isCollapsed()} aria-label={isCollapsed() ? t("Vis chatter") : t("Skjul chatter")} title={isCollapsed() ? t("Vis chattene i prosjektet") : t("Skjul chattene i prosjektet")} onClick={() => toggleCollapsed(key())}>
          <ChatProjectGlyph project={props.project} size={16} open={!isCollapsed()} />
          <span class="fold-chevron" classList={{ open: !isCollapsed() }}><IconChevron size={12} /></span>
        </button>
        <button type="button" class="group-title" aria-current={selected() ? "page" : undefined} title={t("Åpne {name}", { name: props.project.name })} onClick={open}><span>{props.project.name}</span></button>
        <Show when={isCollapsed() && props.threads.length}><span class="group-count">{props.threads.length}</span></Show>
        <span class="group-actions" classList={{ open: !!menu() }}>
          <button type="button" class="icon-button" aria-label={t("Valg for prosjektet")} title={t("Valg for prosjektet")} aria-haspopup="menu" aria-expanded={!!menu()} onClick={(e) => menu() ? closeMenu() : showMenu({ x: 0, y: 0, rect: e.currentTarget.getBoundingClientRect() })}><IconDots size={14} /></button>
          <button type="button" class="icon-button" title={t("Ny chat i prosjektet")} aria-label={t("Ny chat i {name}", { name: props.project.name })} onClick={() => { void newChatIn(props.project.id); afterPick(); }}><IconPlus size={14} /></button>
        </span>
        <Show when={menu()}>{(anchor) => <ContextMenu anchor={anchor()} label={t("Valg for {name}", { name: props.project.name })} entries={entries()} onClose={closeMenu} class="project-context-menu" />}</Show>
      </div>
      <Show when={!isCollapsed()}>
        <div class="group-body">
          <Show when={props.threads.length} fallback={<div class="sidebar-empty">{t("Ingen chatter ennå")}</div>}>
            <ThreadTree threads={props.threads} activeIds={props.activeIds} limit={THREADS_SHOWN} />
          </Show>
        </div>
      </Show>
    </div>
  );
}


// Denne datamaskinen (round 9): Kode threads that have no project folder, at the bottom in Kode.
function LocalGroup(props: { threads: Thread[]; activeIds: ReadonlySet<string> }) {
  const isCollapsed = () => collapsed().includes(LOCAL_SCOPE);
  const selected = () => mode() === "code" && projectId() === null && !room() && !skillsOpen() && !githubRoom();
  return (
    <div class="group local-group" data-testid="local-group">
      <div class="group-head" classList={{ active: selected() }}>
        <button type="button" class="group-toggle" aria-expanded={!isCollapsed()} aria-label={isCollapsed() ? t("Vis tråder") : t("Skjul tråder")} title={isCollapsed() ? t("Vis trådene") : t("Skjul trådene")} onClick={() => toggleCollapsed(LOCAL_SCOPE)}>
          <span class="project-glyph local-glyph"><IconMonitor size={16} /></span>
          <span class="fold-chevron" classList={{ open: !isCollapsed() }}><IconChevron size={12} /></span>
        </button>
        <button type="button" class="group-title" title={t("Kode uten prosjektmappe. Trådene her har ingen filer eller kommandoer.")} onClick={() => { setProjectId(null); setMode("code"); afterPick(); }}>
          <span>{t("Denne datamaskinen")}</span>
        </button>
        <span class="group-actions">
          <button type="button" class="icon-button" title={t("Ny tråd uten prosjektmappe")} aria-label={t("Ny tråd på Denne datamaskinen")} onClick={() => { void newThreadIn(null, true); afterPick(); }}><IconPlus size={14} /></button>
        </span>
      </div>
      <Show when={!isCollapsed()}>
        <div class="group-body">
          <ThreadTree threads={props.threads} activeIds={props.activeIds} limit={THREADS_SHOWN} />
        </div>
      </Show>
    </div>
  );
}

const SORTS: Array<{ id: ProjectSort; label: string }> = [
  { id: "recent", get label() { return t("Sist oppdatert"); } },
  { id: "created", get label() { return t("Opprettet"); } },
  { id: "name", get label() { return t("Navn"); } },
];

// Round 11 (SPEC 24.6): one ⋯ at the top of the sidebar for what used to be spread out: how the
// sidebar is organised and folded, how the threads are sorted, what is shown, a new project and a
// new section. It stays inside the sidebar like the profile menu; the submenus open to the side.
function SidebarMenu(props: { foldIds: () => string[]; inbox: boolean; t3?: boolean; onFoldAll?: (folded: boolean) => void; anyInboxOpen?: () => boolean; anyInboxFolded?: () => boolean }) {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  const inChat = () => mode() === "chat";
  const anyOpen = () => props.foldIds().some((id) => !collapsed().includes(id)) || (props.anyInboxOpen?.() ?? false);
  const anyFolded = () => props.foldIds().some((id) => collapsed().includes(id)) || (props.anyInboxFolded?.() ?? false);
  const setGrouping = (next: "project" | "list" | "inbox") => {
    if (next === "inbox") {
      if (!props.inbox) void saveSettings({ sidebarGroupBy: "inbox" }).catch(report);
      return;
    }
    if (props.inbox) void saveSettings({ sidebarGroupBy: "project" }).catch(report);
    setProjectGroup(next);
  };
  const foldAll = (folded: boolean) => {
    setAllCollapsed(props.foldIds(), folded);
    props.onFoldAll?.(folded);
  };
  const organiseT3 = (): MenuEntry[] => [
    { heading: <span class="menu-heading">{t("Grupper")}</span> },
    { label: t("Samlet innboks"), chosen: true, title: t("Alle tråder i én rolig liste på tvers av prosjekter"), run: () => undefined },
    { label: t("Etter prosjekt"), chosen: false, title: inChat() ? t("Chattene i prosjektene sine, og resten under Chatter") : t("Hvert prosjekt med trådene sine"), run: () => saveSidebarLayout({ sidebarGroupByProject: true }) },
    "sep",
    { label: t("Flytt aktive tråder til «Arbeider»"), toggle: sidebarSeparateWorking(), title: t("Tråder som jobber, samles nederst i sidefanen til de er ferdige"), run: () => saveSidebarLayout({ sidebarSeparateWorking: !sidebarSeparateWorking() }) },
  ];
  const entries = (): MenuEntry[] => [
    props.t3 ? { label: t("Organiser sidepanelet"), icon: IconSidebar, children: organiseT3() } : {
      label: t("Organiser sidepanelet"),
      icon: IconSidebar,
      children: [
        { heading: <span class="menu-heading">{t("Grupper")}</span> },
        { label: t("Samlet innboks"), chosen: false, title: t("Alle tråder i én rolig liste på tvers av prosjekter"), run: () => saveSidebarLayout({ sidebarGroupByProject: false }) },
        { label: t("Etter prosjekt"), chosen: !props.inbox && projectGroup() === "project", title: inChat() ? t("Chattene i prosjektene sine, og resten under Chatter") : t("Hvert prosjekt med trådene sine"), run: () => setGrouping("project") },
        { label: t("Etter dato"), chosen: !props.inbox && projectGroup() === "list", title: t("Én liste med I dag, I går og eldre"), run: () => setGrouping("list") },
        { label: t("Innboks-liste"), chosen: props.inbox, title: t("Én prioritert liste på tvers av prosjekter"), run: () => setGrouping("inbox") },
        "sep",
        { label: t("Fold sammen alle"), icon: IconFoldAll, disabled: !anyOpen(), run: () => foldAll(true) },
        { label: t("Fold ut alle"), icon: IconUnfoldAll, disabled: !anyFolded(), run: () => foldAll(false) },
      ],
    },
    {
      label: t("Sorter samtaler etter"),
      icon: IconSort,
      children: SORTS.map((sort) => ({ label: sort.label, chosen: effectiveProjectOrder() === sort.id, run: () => setProjectSort(sort.id) })),
    },
    ...(props.t3 ? [] : ["sep", { heading: <span class="menu-heading">{t("Vis")}</span> }] as MenuEntry[]),
    ...(props.t3 ? [] : [{ label: t("Festet"), toggle: showPinned(), title: t("Festede tråder og prosjekter øverst. Av: de står der de ellers hører til."), run: () => setShowPinned(!showPinned()) } as MenuEntry]),
    ...(inChat() && !props.t3 ? [{ label: t("Prosjekter"), toggle: showProjects(), title: t("Prosjektene i Chat. Av: chattene deres står under Chatter."), run: () => setShowProjects(!showProjects()) } as MenuEntry] : []),
    "sep",
    inChat()
      ? { label: t("Nytt prosjekt…"), icon: IconFolderPlus, title: t("Et navn som samler chatter"), run: () => void newChatProject() }
      : { label: t("Legg til prosjekt…"), icon: IconFolderPlus, title: t("Velg en mappe på PC-en. Prosjektet kommer under Tråder."), run: () => setFolderPickerOpen(true) },
    { label: t("Ny seksjon"), icon: IconPlus, title: t("En egen seksjon du kan dra tråder inn i"), run: () => void newSection(mode()) },
    "sep",
    { label: t("Arkiverte tråder"), icon: IconArchive, title: t("Tråder du har arkivert. Ingenting er slettet."), run: () => openArchive() },
  ];
  return (
    <>
      <button
        type="button"
        class="icon-button"
        aria-label={t("Valg for sidefanen")}
        title={t("Organiser, sorter og vis")}
        aria-haspopup="menu"
        aria-expanded={!!anchor()}
        data-testid="sidebar-menu"
        onClick={(e) => {
          if (anchor()) return setAnchor(null);
          // Inside the sidebar, as wide as it less a margin, like the profile menu (SPEC 23.6).
          const button = e.currentTarget.getBoundingClientRect();
          // v1.4.0: the button may stand in the top bar above the sidebar; the menu still fits the sidebar.
          const side = (e.currentTarget.closest(".sidebar") ?? document.querySelector("aside.sidebar"))?.getBoundingClientRect();
          const margin = 8;
          const rect = side ? new DOMRect(side.left + margin, button.top, side.width - margin * 2, button.height) : button;
          setAnchor({ x: 0, y: 0, rect, alignLeft: true, width: side ? Math.min(side.width - margin * 2, 280) : undefined });
        }}
      >
        <IconDots size={16} />
      </button>
      <Show when={anchor()}>{(a) => <ContextMenu anchor={a()} label={t("Valg for sidefanen")} entries={entries()} onClose={() => setAnchor(null)} class="sidebar-menu" />}</Show>
    </>
  );
}

// A section made with Ny seksjon: folds like a project, takes threads dragged onto it, and its ⋯
// renames or deletes it (the threads stay, back where they were).
function SectionGroup(props: { section: SidebarSection; threads: Thread[]; activeIds: ReadonlySet<string> }) {
  const [menu, setMenu] = createSignal<MenuAnchor | null>(null);
  const key = () => `sec:${props.section.id}`;
  const isCollapsed = () => collapsed().includes(key());
  const entries = (): MenuEntry[] => [
    { label: t("Gi nytt navn…"), icon: IconEdit, run: () => void renameSection(props.section) },
    "sep",
    { label: t("Slett seksjonen…"), icon: IconRemove, danger: true, run: () => void deleteSection(props.section) },
  ];
  return (
    <div class="group user-section" classList={{ "drop-over": sectionTarget() === props.section.id }} data-section-id={props.section.id} data-drop-section={props.section.id}>
      <div class="section-head section-head-user">
        <button type="button" class="section-fold" aria-expanded={!isCollapsed()} title={isCollapsed() ? t("Vis trådene i seksjonen") : t("Skjul trådene i seksjonen")} onClick={() => toggleCollapsed(key())}>
          <span class="section-label">{props.section.name}</span>
          <Show when={isCollapsed() && props.threads.length}><span class="section-count">{props.threads.length}</span></Show>
          <span class="fold-chevron" classList={{ open: !isCollapsed() }}><IconChevron size={12} /></span>
        </button>
        <span class="section-tools" classList={{ open: !!menu() }}>
          <button type="button" class="icon-button" aria-label={t("Valg for {name}", { name: props.section.name })} title={t("Valg for seksjonen")} aria-haspopup="menu" aria-expanded={!!menu()} onClick={(e) => setMenu(menu() ? null : { x: 0, y: 0, rect: e.currentTarget.getBoundingClientRect() })}><IconDots size={14} /></button>
        </span>
        <Show when={menu()}>{(anchor) => <ContextMenu anchor={anchor()} label={t("Valg for {name}", { name: props.section.name })} entries={entries()} onClose={() => setMenu(null)} />}</Show>
      </div>
      <Show when={!isCollapsed()}>
        <Show when={props.threads.length} fallback={<div class="sidebar-empty section-empty">{t("Dra tråder hit, eller bruk trådmenyen")}</div>}>
          <ThreadTree threads={props.threads} activeIds={props.activeIds} limit={THREADS_SHOWN} />
        </Show>
      </Show>
    </div>
  );
}

// Etter dato: one list with I dag, I går, Siste 7 dager, Siste 30 dager and Eldre.
const DAY = 86_400_000;
const dateBuckets = [() => t("I dag"), () => t("I går"), () => t("Siste 7 dager"), () => t("Siste 30 dager"), () => t("Eldre")];

function dateBucket(at: number, now: number): number {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  if (at >= today) return 0;
  if (at >= today - DAY) return 1;
  if (at >= today - 6 * DAY) return 2;
  if (at >= today - 29 * DAY) return 3;
  return 4;
}

function DateList(props: { threads: Thread[]; activeIds: ReadonlySet<string>; showProject?: boolean }) {
  const [all, setAll] = createSignal(false);
  const LIST_SHOWN = THREADS_SHOWN * 2;
  const shown = () => (all() || props.threads.length <= LIST_SHOWN + 2 ? props.threads : props.threads.filter((t, i) => i < LIST_SHOWN || props.activeIds.has(t.id) || t.running || t.pendingApprovals > 0));
  const groups = createMemo(() => {
    const now = Date.now();
    const at = (t: Thread) => (effectiveProjectOrder() === "created" ? t.createdAt : t.updatedAt);
    const out: Array<{ bucket: number; threads: Thread[] }> = [];
    for (const thread of shown()) {
      const bucket = dateBucket(at(thread), now);
      const group = out.find((g) => g.bucket === bucket);
      if (group) group.threads.push(thread);
      else out.push({ bucket, threads: [thread] });
    }
    return out.sort((a, b) => a.bucket - b.bucket);
  });
  return (
    <>
      <For each={groups()}>
        {(group) => (
          <>
            <div class="date-head" role="presentation">{dateBuckets[group.bucket]()}</div>
            <For each={group.threads}>{(thread) => <ThreadItem thread={thread} active={props.activeIds.has(thread.id)} showProject={props.showProject} />}</For>
          </>
        )}
      </For>
      <Show when={shown().length < props.threads.length || all()}>
        <button type="button" class="show-more" onClick={() => setAll(!all())}>{all() ? t("Vis færre") : t("Vis flere ({count})", { count: props.threads.length - shown().length })}</button>
      </Show>
    </>
  );
}

const INBOX_FOLDS_KEY = "ad-sidebar-inbox-folds";
type InboxFoldState = { working: boolean; snoozed: boolean };
function readInboxFolds(): InboxFoldState {
  try {
    const parsed = JSON.parse(localStorage.getItem(INBOX_FOLDS_KEY) ?? "null") as Partial<InboxFoldState> | null;
    return { working: parsed?.working === true, snoozed: parsed?.snoozed === true };
  } catch {
    return { working: false, snoozed: false };
  }
}

function InboxFold(props: { kind: "working" | "snoozed"; threads: Thread[]; activeIds: ReadonlySet<string>; open: boolean; onToggle: () => void }) {
  return (
    <Show when={props.threads.length}>
      <div class="group inbox-fold" data-inbox-fold={props.kind}>
        <button type="button" class="smart-group-head" aria-expanded={props.open} onClick={props.onToggle}>
          <Show when={props.kind === "working"}><span class="smart-state" data-state="running" aria-hidden="true" /></Show>
          <span>{props.kind === "working" ? t("Jobber") : t("Utsatt")}</span>
          <span class="sidebar-spacer" />
          <span class="smart-count">{props.threads.length}</span>
          <span class="fold-chevron" classList={{ open: props.open }}><IconChevron size={12} /></span>
        </button>
        <Show when={props.open}>
          <For each={props.threads}>{(thread) => <ThreadItem thread={thread} active={props.activeIds.has(thread.id)} inbox />}</For>
        </Show>
      </div>
    </Show>
  );
}

function InboxList(props: { threads: Thread[]; activeIds: ReadonlySet<string>; unread: ReadonlySet<string> }) {
  const [all, setAll] = createSignal(false);
  const LIMIT = THREADS_SHOWN * 2;
  const shown = () => (all() || props.threads.length <= LIMIT + 2 ? props.threads : props.threads.filter((t, i) => i < LIMIT || props.activeIds.has(t.id) || t.running || t.pendingApprovals > 0));
  const renderThread = (thread: Thread) => <ThreadItem thread={thread} active={props.activeIds.has(thread.id)} inbox />;
  return (
    <div class="group" data-testid="sidebar-inbox">
      <InboxRows threads={shown()} unread={props.unread} renderThread={renderThread} />
      <Show when={shown().length < props.threads.length || all()}>
        <button type="button" class="show-more" onClick={() => setAll(!all())}>{all() ? t("Vis færre") : t("Vis flere ({count})", { count: props.threads.length - shown().length })}</button>
      </Show>
    </div>
  );
}

// One filter follows the flat inbox when opening a thread switches the underlying mode.
const FILTER_KEY = "ad-sidebar-project-filter";
type InboxFilter = { mode: Mode; project: Exclude<ProjectFilter, "all"> };
function readInboxFilter(): InboxFilter | null {
  try {
    const stored = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "null");
    if (!stored || typeof stored !== "object") return null;
    // Older versions kept a separate filter for each mode.
    const legacy = !("inbox" in stored);
    const filter = legacy ? { mode: mode(), project: stored[mode()] } : stored.inbox;
    const validMode = filter?.mode === "chat" || filter?.mode === "code";
    const validProject = filter?.project === "none" || (typeof filter?.project === "string" && filter.project.startsWith("project:"));
    const selected = validMode && validProject ? filter : null;
    if (legacy) localStorage.setItem(FILTER_KEY, JSON.stringify({ inbox: selected }));
    return selected;
  } catch {
    return null;
  }
}
const [storedFilter, setStoredFilter] = createSignal(readInboxFilter());
function projectFilter() {
  const filter = storedFilter();
  if (!filter || filter.project === "none") return filter;
  const projects = filter.mode === "code" ? app.projects : app.chatProjects;
  return projects[filter.project.slice("project:".length)] ? filter : null;
}
function setProjectFilter(filter: InboxFilter | null): void {
  setStoredFilter(filter);
  try { localStorage.setItem(FILTER_KEY, JSON.stringify({ inbox: filter })); } catch { /* ignore */ }
}
function inFilteredInbox(thread: Thread) {
  const filter = projectFilter();
  return isDirectThread(thread) && (!filter || (thread.mode === filter.mode && matchesProjectFilter(thread, filter.project)));
}

function ProjectFilterButton() {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  const label = () => {
    const filter = projectFilter();
    if (!filter) return t("Alle prosjekter");
    if (filter.project === "none") return filter.mode === "chat" ? t("Uten prosjekt") : t("Denne datamaskinen");
    const projects = filter.mode === "code" ? app.projects : app.chatProjects;
    return projects[filter.project.slice("project:".length)].name;
  };
  const entry = (mode: Mode, project: InboxFilter["project"], label: string): MenuEntry => ({
    label, chosen: projectFilter()?.mode === mode && projectFilter()?.project === project,
    run: () => setProjectFilter({ mode, project }),
  });
  const entries = (): MenuEntry[] => [
    { label: t("Alle prosjekter"), chosen: !projectFilter(), run: () => setProjectFilter(null) },
    { heading: t("Kode") },
    ...sortedProjects().map((p) => entry("code", `project:${p.id}`, p.name)),
    entry("code", "none", t("Denne datamaskinen")),
    { heading: t("Chat") },
    ...sortedChatProjects().map((p) => entry("chat", `project:${p.id}`, p.name)),
    entry("chat", "none", t("Uten prosjekt")),
  ];
  return (
    <>
      <button
        type="button"
        class="t3-project-filter"
        data-testid="sidebar-project-filter"
        aria-haspopup="menu"
        aria-expanded={!!anchor()}
        title={t("Vis tråder fra")}
        onClick={(e) => {
          if (anchor()) return setAnchor(null);
          const rect = e.currentTarget.getBoundingClientRect();
          setAnchor({ x: 0, y: 0, rect, alignLeft: true, width: Math.max(rect.width, 200) });
        }}
      >
        <IconFolder size={14} />
        <span class="t3-project-filter-label">{label()}</span>
        <IconChevronDown size={12} />
      </button>
      <Show when={anchor()}>{(a) => <ContextMenu anchor={a()} label={t("Vis tråder fra")} entries={entries()} onClose={() => setAnchor(null)} class="sidebar-filter-menu" />}</Show>
    </>
  );
}

// «Arbeider» and «Ferdig», docked at the bottom of the Inbox. Each folds; the choice is kept.
const DOCK_KEY = "ad-sidebar-dock";
type DockState = { working: boolean; settled: boolean };
function readDock(): DockState {
  try {
    const parsed = JSON.parse(localStorage.getItem(DOCK_KEY) ?? "null") as Partial<DockState> | null;
    return { working: parsed?.working !== false, settled: parsed?.settled === true };
  } catch {
    return { working: true, settled: false };
  }
}
const SETTLED_SHOWN = 40;

function DockSection(props: { kind: "working" | "settled"; threads: Thread[]; activeIds: ReadonlySet<string>; open: boolean; onToggle: () => void }) {
  const label = () => (props.kind === "working" ? t("Arbeider") : t("Ferdig"));
  const shown = () => (props.kind === "settled" ? props.threads.slice(0, SETTLED_SHOWN) : props.threads);
  return (
    <div class="t3-dock-section" data-dock={props.kind} data-testid={`sidebar-dock-${props.kind}`}>
      <button type="button" class="t3-dock-head" aria-expanded={props.open} onClick={props.onToggle}
        title={props.kind === "working" ? t("Tråder som jobber nå") : t("Arkiverte tråder. Ingenting er slettet.")}>
        <span class="t3-dock-label">{label()}</span>
        <span class="t3-dock-count">{props.threads.length}</span>
        <span class="fold-chevron" classList={{ open: props.open }}><IconChevron size={12} /></span>
      </button>
      <Show when={props.open}>
        <div class="t3-dock-body">
          <For each={shown()}>{(thread) => <ThreadItem thread={thread} active={props.activeIds.has(thread.id)} variant={props.kind === "working" ? "t3" : "settled"} />}</For>
          <Show when={props.kind === "settled" && props.threads.length > SETTLED_SHOWN}>
            <button type="button" class="show-more" onClick={() => openArchive()}>{t("Vis alle i arkivet ({count})", { count: props.threads.length })}</button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

// The quiet foot of the Inbox: icons only, with their names as tips.
function T3Foot(props: { inChat: boolean }) {
  return (
    <div class="sidebar-foot t3-foot" data-testid="sidebar-foot">
      <button
        type="button"
        class="icon-button settings-gear"
        data-testid="settings-gear"
        title={t("Innstillinger for {mode} ({keys})", { mode: props.inChat ? t("Chat") : t("Kode"), keys: displayKeys(keysFor("settings.open")) })}
        onClick={() => setSettingsOpen(props.inChat ? "chat" : "code")}
        onPointerEnter={preloadSettings}
        onFocus={preloadSettings}
      >
        <IconSettings size={16} /><span class="sr-only">{t("Innstillinger for {mode}", { mode: props.inChat ? t("Chat") : t("Kode") })}</span>
      </button>
      <button type="button" class="icon-button" data-testid="api-nav-usage" title={t("Bruk")} aria-label={t("Bruk")}
        aria-current={profileOpen() && !room() ? "page" : undefined}
        onClick={() => { closeArtifacts(); openProfile(); afterPick(); }}>
        <IconGauge size={16} />
      </button>
      <button type="button" class="icon-button" data-testid="api-nav-providers" title={t("Leverandører")} aria-label={t("Leverandører")}
        onClick={() => { setSettingsOpen("providers"); afterPick(); }}>
        <IconSliders size={16} />
      </button>
      <GitHubNavigation afterPick={afterPick} />
      <span class="sidebar-spacer" />
      <ProfileMenu />
    </div>
  );
}

export function Sidebar() {
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<Thread[]>([]);
  const [allProjects, setAllProjects] = createSignal(false);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchId = 0;
  onCleanup(() => clearTimeout(searchTimer));

  const onSearch = (value: string) => {
    setQuery(value);
    clearTimeout(searchTimer);
    const id = ++searchId;
    if (!value.trim()) return setResults([]);
    searchTimer = setTimeout(() => {
      get<Thread[]>(`/api/threads/search?q=${encodeURIComponent(value.trim())}`)
        .then((found) => {
          if (id === searchId) setResults(found);
        })
        .catch(report);
    }, 120);
  };
  const closeSearch = () => {
    onSearch("");
    setSearchOpen(false);
  };

  const inChat = () => mode() === "chat";
  const inbox = () => (app.settings.sidebarGroupBy ?? "project") === "inbox";
  // Smart cards remain available for triage. The grouped views use the project and date lists.
  const smart = () => app.settings.sidebarLayout === "smart";
  const afterProjectPick = () => { closeProfile(); afterPick(); };
  const hideWorking = () => app.settings.hideWorkingThreads === true;
  const separateInbox = () => inbox() || hideWorking();
  const [inboxFolds, setInboxFolds] = createSignal<InboxFoldState>(readInboxFolds());
  const setFoldState = (next: InboxFoldState) => {
    setInboxFolds(next);
    try { localStorage.setItem(INBOX_FOLDS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };
  const toggleInboxFold = (kind: "working" | "snoozed") => setFoldState({ ...inboxFolds(), [kind]: !inboxFolds()[kind] });
  const activeIds = createMemo<ReadonlySet<string>>(() => {
    const key = scope();
    if (!key || (mode() === "chat" && chatProjectPageId())) return new Set();
    return new Set(gridFor(key).panes().flatMap((p) => p.threadId() ?? []));
  });
  // Sorted as chosen in ⋯ → Sorter samtaler etter. In default project mode, snoozed threads stay last in their list.
  const order = (a: Thread, b: Thread) =>
    (effectiveProjectOrder() === "name" ? a.title.localeCompare(b.title, language(), { sensitivity: "base" }) : effectiveProjectOrder() === "created" ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt);
  const listOrder = (a: Thread, b: Thread) => {
    const now = snoozeNow();
    return (!separateInbox() ? Number(snoozedAt(a, now)) - Number(snoozedAt(b, now)) : 0) || order(a, b);
  };
  const threads = createMemo(() => Object.values(app.threads).filter(listed));
  const unread = createMemo(() => new Set(finished()));
  const groups = createMemo(() => splitInbox(threads().filter((t) => !t.archived).sort(listOrder), snoozeNow(), hideWorking(), unread(), activeIds(), separateInbox()));
  const live = () => groups().active;
  const inboxThreads = createMemo(() => live().sort(inboxOrder(unread(), order)));
  const attentionCount = createMemo(() => partitionInboxAttention(inboxThreads().filter((thread) => !isSnoozed(thread)), unread()).attention.length);
  const workingFoldThreads = createMemo(() => (separateInbox() ? groups().working : []));
  const snoozedFoldThreads = createMemo(() => (separateInbox() ? groups().snoozed : []));
  // ⋯ → Vis → Festet. Pinned threads get their own place under Festet and are not shown twice; with
  // Festet off they stand where they otherwise belong.
  const festet = () => showPinned();
  const pinnedThreads = createMemo(() => (festet() ? live().filter((t) => t.pinned) : []));
  // A thread in a section is shown there only (round 11); Festet comes first.
  const sectionOf = (t: Thread) => (t.sectionId && app.sections[t.sectionId]?.mode === t.mode && !(festet() && t.pinned) ? t.sectionId : null);
  const sections = createMemo(() => sectionsFor(mode()));
  const inSection = (id: string) => live().filter((t) => sectionOf(t) === id);
  const unpinned = createMemo(() => live().filter((t) => !(festet() && t.pinned) && !sectionOf(t)));
  // Chat: ⋯ → Vis → Prosjekter. Off, the chats of the Chat projects are under Chatter.
  const chatProjectsShown = () => showProjects();
  const inChatProject = (t: Thread) => chatProjectsShown() && !!t.chatProjectId && !!app.chatProjects[t.chatProjectId];
  // Chats outside any Chat project, and Kode threads without a folder (Denne datamaskinen).
  const chats = createMemo(() => unpinned().filter((t) => !t.projectId && t.mode !== "code" && !inChatProject(t)));
  const localThreads = createMemo(() => unpinned().filter((t) => !t.projectId && t.mode === "code"));
  const forProject = (id: string) => unpinned().filter((t) => t.projectId === id);
  const forChatProject = (id: string) => unpinned().filter((t) => t.chatProjectId === id && !t.projectId);
  const archivedCount = createMemo(() => threads().filter((t) => t.archived).length);
  // Projects in the order chosen in Innstillinger → Utseende → Sidefane or ⋯.
  const ordered = createMemo(() => sortedProjects());
  // Pinned projects get their own place under Festet and are not shown twice.
  const pinnedProjects = createMemo(() => (festet() ? ordered().filter((p) => p.pinned) : []));
  const otherProjects = createMemo(() => ordered().filter((p) => !(festet() && p.pinned)));
  const pinnedChatProjects = createMemo(() => (festet() && chatProjectsShown() ? sortedChatProjects().filter((p) => p.pinned) : []));
  const chatProjects = createMemo(() => sortedChatProjects().filter((p) => !(festet() && p.pinned)));
  // Etter dato: every Kode thread in a project in one list, with its project's mark.
  const projectThreads = createMemo(() => unpinned().filter((t) => !!t.projectId && !!app.projects[t.projectId]));
  const shownProjects = createMemo(() => {
    const list = otherProjects();
    if (allProjects() || list.length <= PROJECTS_SHOWN + 1) return list;
    return list.filter((p, i) => i < PROJECTS_SHOWN || p.id === projectId() || forProject(p.id).some((t) => t.running || t.pendingApprovals > 0));
  });
  const visibleRepoMainIds = createMemo(() => {
    if (inbox() || projectGroup() !== "project") return;
    return new Set([...pinnedProjects(), ...shownProjects()].filter((p) => !p.folderMissing).map((p) => p.id));
  });
  const eligibleRepoProject = (id: string) => {
    const project = app.projects[id];
    if (project && !project.archived && !project.folderMissing) return project;
  };
  const sidebarRepoGroup = (id: string) => {
    const visible = visibleRepoMainIds();
    if (!visible?.size || !eligibleRepoProject(id)) return;
    const repo = groupByProjectId().get(id);
    if (!repo?.mainProjectId || !visible.has(repo.mainProjectId)) return;
    if (festet() && !!app.projects[id]?.pinned !== !!app.projects[repo.mainProjectId]?.pinned) return;
    return repo;
  };
  const isTopLevelProject = (project: Project) => {
    const repo = sidebarRepoGroup(project.id);
    return !repo || repo.mainProjectId === project.id;
  };
  const pinnedProjectRows = createMemo(() => pinnedProjects().filter(isTopLevelProject));
  const shownProjectRows = createMemo(() => shownProjects().filter(isTopLevelProject));
  const moreProjectRows = () => shownProjectRows().length < otherProjects().filter(isTopLevelProject).length;
  const projectRow = (project: Project, pinned = false) => {
    const repo = () => sidebarRepoGroup(project.id);
    const worktrees = createMemo(() => repo()?.members.flatMap((worktree) => {
      const member = worktree.isMain ? undefined : eligibleRepoProject(worktree.projectId);
      return member && sidebarRepoGroup(member.id) === repo() ? [member] : [];
    }) ?? []);
    return (
      <ProjectGroup project={project} threads={forProject(project.id)} activeIds={activeIds()} headOnly={pinned && inChat()} repo={repo()}>
        <Show when={worktrees().length}>
          <div class="repo-worktrees">
            <For each={worktrees()}>
              {(member) => <ProjectGroup project={member} threads={forProject(member.id)} activeIds={activeIds()} repo={repo()} worktree={repo()?.members.find(({ projectId }) => projectId === member.id)} />}
            </For>
          </div>
        </Show>
      </ProjectGroup>
    );
  };
  // What Fold sammen alle and Fold ut alle work on.
  const foldIds = () => (inbox() ? [] : [
    ...sections().map((section) => `sec:${section.id}`),
    ...(inChat()
      ? (chatProjectsShown() ? sortedChatProjects().map((p) => `chat:${p.id}`) : [])
      : [
        ...(projectGroup() === "project" ? otherProjects().map((p) => p.id) : []),
        ...pinnedProjects().map((p) => p.id),
        ...(localThreads().length ? [LOCAL_SCOPE] : []),
      ]),
  ]);
  const anyInboxOpen = () => (workingFoldThreads().length > 0 && inboxFolds().working) || (snoozedFoldThreads().length > 0 && inboxFolds().snoozed);
  const anyInboxFolded = () => (workingFoldThreads().length > 0 && !inboxFolds().working) || (snoozedFoldThreads().length > 0 && !inboxFolds().snoozed);
  const foldAllInbox = (folded: boolean) => setFoldState({ working: !folded, snoozed: !folded });

  // One timer, for the next snooze that runs out.
  createEffect(() => {
    const next = nextWake(threads(), snoozeNow());
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setSnoozeNow(Date.now()), Math.min(next - Date.now() + 50, 2 ** 31 - 1));
    onCleanup(() => clearTimeout(timer));
  });
  const anyPinned = () => pinnedThreads().length > 0 || pinnedProjectRows().length > 0 || (inChat() && pinnedChatProjects().length > 0);

  // v1.6: the Inbox across projects (the default), with «Arbeider» and «Ferdig» at the bottom.
  // Innstillinger → Utseende → «Grupper tråder etter prosjekt» brings back the grouped sidebar.
  const t3 = () => !smart() && !sidebarGroupByProject();
  const t3Split = createMemo(() => splitT3Inbox(
    threads().filter(inFilteredInbox),
    sidebarSeparateWorking(),
  ));
  const t3List = createMemo(() => t3Split().list.filter((thread) => !isSnoozed(thread)).sort(inboxOrder(unread(), order)));
  const t3Snoozed = createMemo(() => t3Split().list.filter((thread) => isSnoozed(thread)));
  const [dock, setDock] = createSignal<DockState>(readDock());
  const toggleDock = (kind: keyof DockState) => {
    const next = { ...dock(), [kind]: !dock()[kind] };
    setDock(next);
    try { localStorage.setItem(DOCK_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };
  // «Jobber 12s» moves once a second, only while something runs.
  createEffect(() => {
    if (!threads().some((thread) => thread.running && !thread.archived)) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });

  // v1.4.0: Enkel sidefane (Innstillinger → Utseende → Arbeidsflate), and where the head's buttons go.
  const simple = sidebarSimple;
  const [wide, setWide] = createSignal(!narrowSidebar.matches);
  const onWidth = () => setWide(!narrowSidebar.matches);
  narrowSidebar.addEventListener("change", onWidth);
  onCleanup(() => narrowSidebar.removeEventListener("change", onWidth));
  const inTopbar = () => wide() && !!sidebarToolsSlot();
  // Search, notifications and ⋯. With the Enkel sidebar the search field is always there, so the
  // search button is not.
  const tools = () => (
    <>
      <Show when={!smart() && !simple() && !t3()}>
        <button
          type="button"
          class="icon-button"
          aria-label={t("Søk")}
          title={t("Søk i tråder ({keys})", { keys: displayKeys(keysFor("thread.search")) })}
          aria-pressed={searchOpen()}
          onClick={() => (searchOpen() ? closeSearch() : actions.searchThreads())}
        >
          <IconSearch size={16} />
        </button>
      </Show>
      <Notifications />
      <Show when={!smart()}><SidebarMenu foldIds={foldIds} inbox={inbox()} t3={t3()} onFoldAll={foldAllInbox} anyInboxOpen={anyInboxOpen} anyInboxFolded={anyInboxFolded} /></Show>
    </>
  );

  let resizeTarget = 0;
  const applyWidth = () => setSidebarWidth(resizeTarget);
  const startResize = (event: PointerEvent) => {
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    // v1.4.1: no thread card pops up while the edge is dragged over the rows.
    suppressHoverCards(true);
    const move = (e: PointerEvent) => {
      resizeTarget = Math.min(Math.max(e.clientX, 220), 460);
      onNextFrame(applyWidth);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      suppressHoverCards(false);
    };
    handle.addEventListener("pointermove", move, { passive: true });
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  return (
    <aside class="sidebar" classList={{ "sidebar-smart": smart(), "sidebar-simple": simple() && !t3(), "sidebar-t3": t3() }} aria-label={t("Prosjekter og tråder")}>
      {/* v1.4.0: in a wide window search, notifications and ⋯ stand in the top bar above the sidebar,
          so the sidebar starts with its content. In a narrow window, where the sidebar lies over the
          rest, they stay in this row with the app's name. */}
      <Show when={inTopbar() ? sidebarToolsSlot() : null} keyed fallback={<div class="sidebar-head"><span class="app-name">Agentic Desktop</span><span class="sidebar-spacer" />{tools()}</div>}>
        {(slot) => <Portal mount={slot}>
          {tools()}
        </Portal>}
      </Show>
      <Show when={t3()}>
        <div class="t3-inbox-head" data-testid="sidebar-inbox-head">
          <label class="sidebar-search t3-search">
            <IconSearch size={14} />
            <input
              class="search-input"
              type="search"
              placeholder={t("Søk")}
              aria-label={t("Søk i tråder")}
              value={query()}
              onInput={(e) => onSearch(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") closeSearch();
              }}
            />
          </label>
          <NewThreadProjectButton class="icon-button" size={15} onPick={afterProjectPick} />
        </div>
        <div class="t3-filter-row">
          <ProjectFilterButton />
          <span class="sidebar-spacer" />
          <SidebarProjectsButton class="icon-button" size={15} onPick={afterProjectPick} />
          <button type="button" class="icon-button" title={inChat() ? t("Nytt prosjekt i Chat: et navn som samler chatter") : t("Legg til prosjekt…")} aria-label={inChat() ? t("Nytt prosjekt i Chat") : t("Legg til prosjekt…")} onClick={() => (inChat() ? void newChatProject() : setFolderPickerOpen(true))}>
            <IconFolderPlus size={15} />
          </button>
        </div>
        <div class="sidebar-scroll t3-scroll" onScroll={hideHoverCard}>
          <Show
            when={!query().trim()}
            fallback={
              <div class="group">
                <div class="section-head"><span class="section-label">{t("Treff")}</span></div>
                <For each={results().filter(inFilteredInbox)} fallback={<div class="sidebar-empty">{t("Ingen tråder funnet")}</div>}>
                  {(thread) => <ThreadItem thread={app.threads[thread.id] ?? thread} active={activeIds().has(thread.id)} variant={(app.threads[thread.id] ?? thread).archived ? "settled" : "t3"} />}
                </For>
              </div>
            }
          >
            <div class="group t3-list" data-testid="sidebar-inbox-list">
              <For each={t3List()} fallback={<div class="sidebar-empty">{projectFilter() ? t("Ingen tråder her") : t("Ingen tråder")}</div>}>
                {(thread) => <ThreadItem thread={thread} active={activeIds().has(thread.id)} variant="t3" />}
              </For>
            </div>
            <InboxFold kind="snoozed" threads={t3Snoozed()} activeIds={activeIds()} open={inboxFolds().snoozed} onToggle={() => toggleInboxFold("snoozed")} />
          </Show>
        </div>
        <Show when={!query().trim() && (t3Split().working.length || t3Split().settled.length)}>
          <div class="t3-dock" data-testid="sidebar-dock">
            <Show when={t3Split().working.length}>
              <DockSection kind="working" threads={t3Split().working} activeIds={activeIds()} open={dock().working} onToggle={() => toggleDock("working")} />
            </Show>
            <Show when={t3Split().settled.length}>
              <DockSection kind="settled" threads={t3Split().settled} activeIds={activeIds()} open={dock().settled} onToggle={() => toggleDock("settled")} />
            </Show>
          </div>
        </Show>
        <T3Foot inChat={inChat()} />
      </Show>
      <Show when={!t3()}>
      <Show when={simple() && !smart()}>
        {/* Enkel sidefane: one calm row with the search field, a new project and a new thread. */}
        <div class="sidebar-search sidebar-quick" data-testid="sidebar-quick">
          <IconSearch size={14} />
          <input
            class="search-input"
            type="search"
            placeholder={t("Søk")}
            aria-label={t("Søk i tråder")}
            value={query()}
            onInput={(e) => onSearch(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeSearch();
            }}
          />
          <NewThreadProjectButton class="icon-button" size={15} onPick={afterPick} />
          <SidebarProjectsButton class="icon-button" size={15} onPick={afterPick} />
        </div>
      </Show>
      <Show when={searchOpen() && !smart() && !simple()}>
        <div class="sidebar-search">
          <IconSearch size={14} />
          <input
            class="search-input"
            type="search"
            placeholder={t("Søk i tråder")}
            aria-label={t("Søk i tråder")}
            value={query()}
            onInput={(e) => onSearch(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeSearch();
            }}
          />
          <button type="button" class="icon-button" aria-label={t("Lukk søket")} onClick={closeSearch}><IconClose size={13} /></button>
        </div>
      </Show>
      <Show when={!smart() && !simple()}>
        <nav class="sidebar-nav" aria-label={t("Navigasjon")}>
          <div class="nav-row">
            <NewThreadProjectButton class="nav-item" showLabel onPick={afterProjectPick} />
            <SidebarProjectsButton class="icon-button nav-row-extra" onPick={afterProjectPick} />
          </div>
          <SidebarNav inbox={inbox()} attentionCount={attentionCount()} afterPick={afterPick} />
          <button
            type="button"
            class="nav-item artifacts-row"
            aria-current={room() ? "page" : undefined}
            title={t("Små programmer i én HTML-fil, med forhåndsvisning")}
            onClick={() => { closeProfile(); openArtifacts(); afterPick(); }}
          >
            <IconArtifact size={16} /><span>{t("Artifacts")}</span><span class="nav-count" aria-label={t("{count} artifacts", { count: artifactCount() })}>{artifactCount()}</span>
          </button>
          <button type="button" class="nav-item" aria-current={skillsOpen() ? "page" : undefined} title={t("Skills som finnes for prosjektet og for deg")} onClick={() => { actions.skills(); afterPick(); }}>
            <IconSpark size={16} /><span>{t("Skills")}</span>
          </button>
        </nav>
      </Show>
      <Show when={!smart()} fallback={<SmartSidebar activeIds={activeIds()} />}>
        <div class="sidebar-scroll" onScroll={hideHoverCard}>
          <Show
            when={!query().trim()}
            fallback={
              <div class="group">
                <div class="section-head"><span class="section-label">{t("Treff")}</span></div>
                <For each={results().filter(isDirectThread)} fallback={<div class="sidebar-empty">{t("Ingen tråder funnet")}</div>}>
                  {(thread) => <ThreadItem thread={app.threads[thread.id] ?? thread} active={activeIds().has(thread.id)} showProject />}
                </For>
              </div>
            }
          >
            <Show when={inbox()} fallback={<>
            {/* Festet (SPEC 21.2): only when something is pinned, in both modes, and ⋯ → Vis → Festet is on. */}
            <Show when={anyPinned()}>
              <div class="section-head" data-section="pinned">
                <span class="section-label">{t("Festet")}</span>
              </div>
              <div class="pinned-projects">
                <For each={pinnedThreads()}>
                  {(thread) => <ThreadItem thread={thread} active={activeIds().has(thread.id)} showProject />}
                </For>
                <For each={pinnedProjectRows()}>
                  {(project) => projectRow(project, true)}
                </For>
                <Show when={inChat()}>
                  <For each={pinnedChatProjects()}>
                    {(project) => <ChatProjectGroup project={project} threads={forChatProject(project.id)} activeIds={activeIds()} />}
                  </For>
                </Show>
              </div>
            </Show>
            {/* Round 11 (SPEC 24.6): the sections made with Ny seksjon, for this mode. */}
            <For each={sections()}>
              {(section) => <SectionGroup section={section} threads={inSection(section.id)} activeIds={activeIds()} />}
            </For>
            <Show
              when={!inChat()}
              fallback={
                <>
                  <Show when={shownProjectRows().length || localThreads().length || projectThreads().length}>
                    <div class="section-head" data-section="code-projects">
                      <span class="section-label">{t("Kode")}</span>
                    </div>
                    <Show
                      when={projectGroup() === "project"}
                      fallback={
                        <div class="group-body project-list" data-testid="project-list">
                          <Show when={projectThreads().length}>
                            <DateList threads={projectThreads()} activeIds={activeIds()} showProject />
                          </Show>
                        </div>
                      }
                    >
                      <For each={shownProjectRows()}>
                        {(project) => projectRow(project)}
                      </For>
                      <Show when={moreProjectRows() || allProjects()}>
                        <button type="button" class="show-more" onClick={() => setAllProjects(!allProjects())}>{allProjects() ? t("Vis færre") : t("Vis flere")}</button>
                      </Show>
                    </Show>
                    <Show when={localThreads().length}>
                      <LocalGroup threads={localThreads()} activeIds={activeIds()} />
                    </Show>
                  </Show>
                  <Show when={chatProjectsShown()}>
                    <div class="section-head" data-section="projects">
                      <span class="section-label">{t("Prosjekter")}</span>
                      <button type="button" class="icon-button" title={t("Nytt prosjekt i Chat: et navn som samler chatter")} aria-label={t("Nytt prosjekt i Chat")} onClick={() => void newChatProject()}><IconPlus size={14} /></button>
                    </div>
                    <For each={chatProjects()} fallback={<Show when={!pinnedChatProjects().length}><div class="sidebar-empty">{t("Samle chatter i et prosjekt med +")}</div></Show>}>
                      {(project) => <ChatProjectGroup project={project} threads={forChatProject(project.id)} activeIds={activeIds()} />}
                    </For>
                  </Show>
                  <div class="section-head" data-section="chats">
                    <span class="section-label">{t("Chatter")}</span>
                    <button type="button" class="icon-button" title={t("Ny tråd i Chat")} aria-label={t("Ny tråd i Chat")} onClick={() => { void newThreadIn(null); afterPick(); }}><IconPlus size={14} /></button>
                  </div>
                  <Show when={chats().length} fallback={<div class="sidebar-empty">{t("Ingen chatter ennå")}</div>}>
                    <Show when={projectGroup() === "list"} fallback={<ThreadTree threads={chats()} activeIds={activeIds()} limit={THREADS_SHOWN} />}>
                      <DateList threads={chats()} activeIds={activeIds()} />
                    </Show>
                  </Show>
                </>
              }
            >
              {/* Round 11 (SPEC 24.4): Kode has Tråder, with no + by it. A project comes into the list
                  by itself when its folder is chosen in the message field or on the start page, and
                  ⋯ → Legg til prosjekt adds one without a thread. */}
              <div class="section-head" data-section="chats">
                <span class="section-label">{t("Tråder")}</span>
              </div>
              <Show
                when={projectGroup() === "project"}
                fallback={
                  <div class="group-body project-list" data-testid="project-list">
                    <Show when={projectThreads().length}>
                      <DateList threads={projectThreads()} activeIds={activeIds()} showProject />
                    </Show>
                  </div>
                }
              >
                <For each={shownProjectRows()}>
                  {(project) => projectRow(project)}
                </For>
                <Show when={moreProjectRows() || allProjects()}>
                  <button type="button" class="show-more" onClick={() => setAllProjects(!allProjects())}>{allProjects() ? t("Vis færre") : t("Vis flere")}</button>
                </Show>
              </Show>
              {/* Only once there is a thread without a project (SPEC 23.2). */}
              <Show when={localThreads().length}>
                <LocalGroup threads={localThreads()} activeIds={activeIds()} />
              </Show>
              <Show when={(chatProjectsShown() && chatProjects().length) || chats().length}>
                <div class="section-head" data-section="chat-threads">
                  <span class="section-label">{t("Chatter")}</span>
                  <button type="button" class="icon-button" title={t("Ny tråd i Chat")} aria-label={t("Ny tråd i Chat")} onClick={() => { void newChatIn(null); afterPick(); }}><IconPlus size={14} /></button>
                </div>
                <Show when={chatProjectsShown()}>
                  <For each={chatProjects()}>
                    {(project) => <ChatProjectGroup project={project} threads={forChatProject(project.id)} activeIds={activeIds()} />}
                  </For>
                </Show>
                <Show when={chats().length}>
                  <Show when={projectGroup() === "list"} fallback={<ThreadTree threads={chats()} activeIds={activeIds()} limit={THREADS_SHOWN} />}>
                    <DateList threads={chats()} activeIds={activeIds()} />
                  </Show>
                </Show>
              </Show>
            </Show>
            </>}>
              <InboxList threads={inboxThreads()} activeIds={activeIds()} unread={unread()} />
            </Show>
            <InboxFold kind="working" threads={workingFoldThreads()} activeIds={activeIds()} open={inboxFolds().working} onToggle={() => toggleInboxFold("working")} />
            <InboxFold kind="snoozed" threads={snoozedFoldThreads()} activeIds={activeIds()} open={inboxFolds().snoozed} onToggle={() => toggleInboxFold("snoozed")} />
            <Show when={archivedCount()}>
              <button type="button" class="show-more archived-link" aria-label={t("Arkiverte ({count})", { count: archivedCount() })} title={t("Arkiverte tråder: ingenting er slettet, og de kan hentes tilbake")} onClick={() => openArchive()}><IconArchive size={14} /><span>{t("Arkiverte")}</span><span class="archived-count">{archivedCount()}</span></button>
            </Show>
          </Show>
        </div>
      </Show>
      <div class="sidebar-foot">
        <ProfileMenu />
        {/* Named by text, not aria-label, so it does not match a search for the label "Sti". The tip
            and the page it opens follow the mode (SPEC 21.2). */}
        <button
          type="button"
          class="icon-button settings-gear"
          data-testid="settings-gear"
          title={t("Innstillinger for {mode} ({keys})", { mode: inChat() ? t("Chat") : t("Kode"), keys: displayKeys(keysFor("settings.open")) })}
          onClick={() => setSettingsOpen(inChat() ? "chat" : "code")}
          onPointerEnter={preloadSettings}
          onFocus={preloadSettings}
        >
          <IconSettings size={16} /><span class="sr-only">{t("Innstillinger for {mode}", { mode: inChat() ? t("Chat") : t("Kode") })}</span>
        </button>
        <GitHubNavigation afterPick={afterPick} />
      </div>
      </Show>
      <div class="sidebar-resize" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("Bredden på sidefanen")}
        aria-description={t("Dra eller bruk piltastene. Dobbeltklikk eller Enter gir standardbredden.")}
        aria-valuenow={sidebarWidth()} aria-valuemin={220} aria-valuemax={460}
        onPointerDown={startResize} onDblClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
        onKeyDown={(e) => resizeKeys(e, { value: sidebarWidth(), min: 220, max: 460, reset: DEFAULT_SIDEBAR_WIDTH, grow: "ArrowRight", set: setSidebarWidth })} />
    </aside>
  );
}
