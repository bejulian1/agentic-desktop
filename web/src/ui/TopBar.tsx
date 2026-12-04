import { groupByProjectId } from "../state/repo-groups";
import { language, t } from "../lib/i18n";
import {setModsOpen} from "../state/ui-mods";
import {IconPalette} from "./icons";
import {studioOpen} from "../state/studio";
// The top of the window. Left: the menu, the sidebar button, and back and forward, small and
// quiet, in the column they belong to: past the row of icons when the sidebar is that row, and with
// no sidebar button then, since the row has its own (SPEC 24.1). Middle: Chat and Kode, only when the
// sidebar is out of sight, and the focused thread's name. Right, in a fixed order so nothing jumps:
// in Kode the project's name, Stopp alt only while something runs, Playtest and the changes chip;
// then the pane buttons (Del til høyre, Del nedover, and Lukk ruten only with more than one pane
// where the panes have no head of their own); then the panel buttons in the style chosen in
// Innstillinger → Utseende (SPEC 24.2), and last an empty place for the window controls of the
// Electron version, which takes no width in a browser.
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { ReasoningEffort } from "../../../shared/protocol";
import { formatCost, formatTokens } from "../lib/format";
import { app, currentProject, mode, modelFor, modelName, panelOpen, pinnedSummary, railEnabled, renameThread, report, scope, setPanelOpen, setPinnedSummary, setSidebarOpen, settingsOpen, sidebarOpen, untitled } from "../state/app";
import { actions, focusedThread, focusedThreadId, forkThread } from "../state/actions";
import { chatProjectPageId, githubRoom, openPalette, profileOpen } from "../state/nav";
import { openThread } from "../state/navigate";
import { peekModel } from "../state/thread-model";
import { openInWindow, regenerateThreadTitle, setPinned, toggleArchived } from "../state/thread-actions";
import { forkSource, forkSourceTitle, openForkSource } from "../state/fork";
import { ContextMenu, type MenuAnchor, type MenuEntry } from "./ContextMenu";
import { IconFullView, IconWindow } from "./nav-icons";
import { Popover } from "./Popover";
import { gridFor, MAX_PANES } from "../state/grid";
import { openDetachedWindow } from "../state/windows";
import { openVscode, runningInProject, startPlaytest, stopAll, stopPlaytest } from "../state/project-actions";
import { onPanelHome, panelFull, setPanelFull, showPanel, showPanelHome, togglePanel } from "../state/panel";
import { artifactPanel } from "../state/artifact-panel";
import { room } from "../state/artifacts";
import { displayKeys, keysFor } from "../state/shortcuts";
import {
  IconArchive, IconBack, IconBranch, IconChat, IconChevron, IconChevronDown, IconClose, IconCode, IconLaptop, IconDetach, IconDots, IconDownload, IconForward, IconKeyboard, IconPanel, IconPanelAdd,
  IconPin, IconPlay, IconReload, IconSearch, IconSidebar, IconSplitDown, IconSplitRight, IconStop, IconStudio, IconTerminal, IconVsCode,
} from "./icons";
import { MainMenu } from "./MenuBar";
import { WindowControls } from "./WindowControls";
import { ProjectPicker } from "./Composer";
import { useProjectPicker } from "../state/project-picker";
import { skillsOpen } from "../state/skills-workspace";
import { ModeSwitch, toggleCodeWorkspace } from "./ModeSwitch";
import { PinnedSummary } from "./PinnedSummary";
import { ThreadDetailsButton } from "./ThreadDetails";
import { TerminalDrawerButton } from "./TerminalDrawer";
import { terminalDrawerAvailable } from "../state/terminal-drawer";
import { ProjectScriptRunner } from "./ProjectScriptRunner";
import { ProjectGlyph } from "./ProjectGlyph";
import { modelProvider, ProviderGlyph } from "./ProviderGlyph";
import { paneTools } from "./Pane";
import { PANEL_TOOLS, needsProjectTip, shownTool, toggleTool, toolBlocked, toolById, toolOpen, toolTitle } from "./panel-tools";
import { inStack, placement, setPlacement, stacking, stackTools } from "../state/stack";
import { setSidebarToolsSlot, topbarMinimal, topbarPanes } from "../state/workspace-look";
import { ChatProjectGlyph } from "./ChatProjectGlyph";
import { IconMonitor } from "./icons";
import { GitHostIcon } from "./GitHostIcon";
import { detectedGitHostFor } from "../state/git-host";
import "../styles/git-hosts.css";

const EFFORT_LABELS = (): Record<ReasoningEffort, string> => ({ none: t("Ingen"), low: t("Lav"), medium: t("Middels"), high: t("Høy"), xhigh: t("Ekstra høy"), max: t("Maks") });
const PERMISSION_LABELS = (): Record<string, string> => ({ ask: t("Spør"), "accept-edits": t("Godta redigeringer"), full: t("Full tilgang") });

// Rename directly in the title bar. The adjacent arrow keeps details and thread actions separate.
function ThreadTitle() {
  const [open, setOpen] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [editWidth, setEditWidth] = createSignal(240);
  let editRevision = 0;
  let editThreadId: string | null = null;
  const thread = createMemo(() => (room() || profileOpen() || skillsOpen() ? undefined : focusedThread()));
  const model = createMemo(() => (thread() ? peekModel(thread()!.id) : undefined));
  let input!: HTMLInputElement;
  let trigger: HTMLButtonElement | undefined;

  let more: HTMLButtonElement | undefined;
  const close = (returnFocus = false) => {
    editRevision++;
    editThreadId = null;
    setOpen(false);
    setEditing(false);
    setSaving(false);
    if (returnFocus) queueMicrotask(() => trigger?.focus({ preventScroll: true }));
  };
  createEffect(() => { thread()?.id; settingsOpen(); close(); });
  const edit = () => {
    editRevision++;
    setEditWidth(trigger?.getBoundingClientRect().width ?? 240);
    editThreadId = thread()?.id ?? null;
    setDraft(thread()?.title ?? "");
    setOpen(false);
    setEditing(true);
    const revision = editRevision;
    requestAnimationFrame(() => { if (revision === editRevision && editing()) { input?.focus({ preventScroll: true }); input?.select(); } });
  };
  const save = async (returnFocus = false) => {
    if (!editing() || saving()) return;
    const itemThread = thread(), title = draft().trim(), revision = editRevision;
    if (!itemThread || itemThread.id !== editThreadId) return close();
    const finish = () => {
      editRevision++; editThreadId = null; setEditing(false); setSaving(false);
      if (returnFocus) { setOpen(false); queueMicrotask(() => trigger?.focus({ preventScroll: true })); }
    };
    if (!title || title === itemThread.title) return finish();
    setSaving(true);
    try {
      await renameThread(itemThread.id, title);
      if (revision === editRevision && thread()?.id === itemThread.id) finish();
    } catch (err) { report(err); }
    finally { if (revision === editRevision) setSaving(false); }
  };
  const messages = () => {
    let n = 0;
    for (const chunk of model()?.chunks() ?? []) for (const row of chunk.rows()) if (row.kind === "user") n++;
    return n;
  };
  const effort = () => {
    const itemThread = thread();
    const value = itemThread?.reasoning ?? modelFor(itemThread?.modelId)?.effort;
    return value ? EFFORT_LABELS()[value] : t("Standard");
  };
  const usage = () => model()?.usage();
  const run = (fn: () => unknown) => {
    close();
    void fn();
  };

  return (
    <Show when={!untitled(thread()) && thread()}>
      {(itemThread) => (
        <Popover
          open={open()}
          onClose={() => setOpen(false)}
          below fixed portal stable gap={2}
          panelClass="title-popover"
          class="topbar-title"
          trigger={<>
            <Show when={editing()} fallback={<button type="button" ref={trigger} class="topbar-title-button" data-testid="topbar-title" title={t("{title}: klikk for å endre navn", { title: itemThread().title })} aria-label={t("Endre samtalenavn: {title}", { title: itemThread().title })} onClick={edit}>{itemThread().title}</button>}>
              <input ref={input} class="topbar-title-input" aria-label={t("Gi nytt navn")} value={draft()} style={{ width: `${editWidth()}px` }} readonly={saving()} aria-busy={saving()} onInput={e => setDraft(e.currentTarget.value)} onBlur={() => void save()} onKeyDown={e => {
                if (e.isComposing) return;
                if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void save(true); }
                else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
              }} />
            </Show>
            <button type="button" ref={more} class="icon-button topbar-title-more" aria-label={t("Samtaledetaljer")} title={t("Samtaledetaljer")} aria-haspopup="dialog" aria-expanded={open()} onClick={() => setOpen(!open())}><IconChevronDown size={13} /></button>
          </>}
        >
          <div class="title-card" role="dialog" aria-label={t("Tråden")} onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); more?.focus({ preventScroll: true }); } }}>
              <dl class="title-card-facts" data-testid="title-details">
                <dt>{t("Modell")}</dt><dd>{modelName(itemThread().modelId)} · {effort()}</dd>
                <Show when={itemThread().mode === "code" && itemThread().projectId}>
                  <dt>{t("Tillatelser")}</dt><dd>{itemThread().permissionCap ? t("{mode} (høyst {permission})", { mode: PERMISSION_LABELS()[app.projects[itemThread().projectId!]?.permissionMode ?? "ask"], permission: PERMISSION_LABELS()[itemThread().permissionCap!] }) : PERMISSION_LABELS()[app.projects[itemThread().projectId!]?.permissionMode ?? "ask"]}</dd>
                </Show>
                <dt>{t("Prosjekt")}</dt><dd>{itemThread().projectId ? app.projects[itemThread().projectId!]?.name ?? "–" : itemThread().chatProjectId ? app.chatProjects[itemThread().chatProjectId!]?.name ?? "–" : t("Ingen (Chat)")}</dd>
                <Show when={itemThread().forkedFrom}>
                  <dt>{t("Gaffel av")}</dt>
                  <dd>
                    <Show when={forkSource(itemThread())} fallback={<>{t("{title} (slettet)", { title: itemThread().forkedFrom!.title })}</>}>
                      <button type="button" class="link-button title-card-link" onClick={() => run(() => openForkSource(itemThread()))}>{forkSourceTitle(itemThread())}</button>
                    </Show>
                  </dd>
                </Show>
                <dt>{t("Opprettet")}</dt><dd>{new Date(itemThread().createdAt).toLocaleString(language(), { dateStyle: "medium", timeStyle: "short" })}</dd>
                <dt>{t("Meldinger")}</dt><dd>{model()?.hasOlder() ? t("minst {count}", { count: messages() }) : messages()}</dd>
                <dt>{t("Tokens")}</dt><dd>{usage() ? `${formatTokens(usage()!.inputTokens + usage()!.outputTokens)}${usage()!.costUsd !== null ? ` · ${formatCost(usage()!.costUsd!)}` : ""}` : "0"}</dd>
                <dt>{t("Festet sammendrag")}</dt>
                <dd><label class="title-card-switch"><input type="checkbox" class="switch" checked={pinnedSummary()} onChange={(e) => setPinnedSummary(e.currentTarget.checked)} aria-label={t("Festet sammendrag")} />{pinnedSummary() ? t("På") : t("Av")}</label></dd>
              </dl>
              <div class="title-card-actions">
                <button type="button" class="btn btn-small" onClick={() => run(() => setPinned(itemThread(), !itemThread().pinned))}><IconPin size={13} />{itemThread().pinned ? t("Løsne") : t("Fest")}</button>
                <Show when={!itemThread().temporary}>
                  <button type="button" class="btn btn-small" data-testid="topbar-regenerate-title" title={t("Lager en ny tittel ut fra samtalen så langt")} onClick={() => run(() => regenerateThreadTitle(itemThread()))}><IconReload size={13} />{t("Regenerer tittel")}</button>
                </Show>
                <button type="button" class="btn btn-small" title={t("En ny tråd med hele historikken. Tråden her er som før.")} onClick={() => run(() => forkThread(itemThread().id))}><IconBranch size={13} />{t("Lag gaffel")}</button>
                <button type="button" class="btn btn-small" onClick={() => run(() => openInWindow(itemThread()))}><IconWindow size={13} />{t("Åpne i nytt vindu")}</button>
                <button type="button" class="btn btn-small" onClick={() => run(() => toggleArchived(itemThread()))}><IconArchive size={13} />{itemThread().archived ? t("Gjenopprett") : t("Arkiver")}</button>
              </div>
          </div>
        </Popover>
      )}
    </Show>
  );
}

const narrowPanes = matchMedia("(max-width: 720px)");
const [panesAsTabs, setPanesAsTabs] = createSignal(narrowPanes.matches);
narrowPanes.addEventListener("change", () => setPanesAsTabs(narrowPanes.matches));
const narrowWindow = matchMedia("(max-width: 860px)");
const [narrow, setNarrow] = createSignal(narrowWindow.matches);
narrowWindow.addEventListener("change", () => setNarrow(narrowWindow.matches));

const away = () => !!githubRoom() || !!room() || profileOpen() || skillsOpen() || (mode() === "chat" && !!chatProjectPageId());
const grid = () => {
  const key = scope();
  return key ? gridFor(key) : null;
};

// Del til høyre, Del nedover, and Lukk ruten for the pane with focus. Always in the same place; they
// are dimmed rather than gone in the Artifacts room. Lukk ruten is here only when there is more than
// one pane and the panes have no head of their own (as tabs in a narrow window); in a wide window
// each pane's head has its own (SPEC 24.1).
function PaneButtons() {
  const count = () => grid()?.count() ?? 1;
  const full = () => count() >= MAX_PANES;
  const split = (side: "right" | "bottom") => {
    const g = grid();
    if (!g || away()) return;
    g.split(g.focused(), side); // At six it says so in a toast.
  };
  const tip = (name: string, keys?: string) => (away() ? t("{name}: gå tilbake til trådene først", { name }) : full() ? t("{name}: høyst {limit} ruter", { name, limit: MAX_PANES }) : keys ? `${name} (${keys})` : name);
  return (
    <div class="topbar-group pane-buttons" role="group" aria-label={t("Ruter")}>
      <button
        type="button"
        class="icon-button"
        classList={{ "is-disabled": away() || full() }}
        data-testid="new-pane"
        title={tip(t("Del til høyre: ny rute ved siden av"), displayKeys(keysFor("pane.new")))}
        data-action="split-right" aria-label={t("Del til høyre")}
        aria-disabled={away() ? "true" : undefined}
        onClick={() => split("right")}
      >
        <IconSplitRight />
      </button>
      <button
        type="button"
        class="icon-button"
        classList={{ "is-disabled": away() || full() }}
        title={tip(t("Del nedover: ny rute under"))}
        data-action="split-down" aria-label={t("Del nedover")}
        aria-disabled={away() ? "true" : undefined}
        onClick={() => split("bottom")}
      >
        <IconSplitDown />
      </button>
      <Show when={count() > 1 && panesAsTabs() && !away()}>
        <button type="button" class="icon-button" title={t("Lukk ruten")} aria-label={t("Lukk ruten")} onClick={() => grid()?.close(grid()!.focused())}><IconClose /></button>
      </Show>
    </div>
  );
}

// ⋯ Flere valg: what used to stand on the pane's own row, for the pane with focus, and the project's
// less used tools. Never empty: the command palette and the shortcuts are always there.
function MoreMenu() {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  createEffect(() => { if (away()) setAnchor(null); });
  const entries = (): MenuEntry[] => {
    const out: MenuEntry[] = [];
    const project = mode() === "code" && !away() ? currentProject() : undefined;
    const thread = away() ? undefined : focusedThread();
    const model = thread ? peekModel(thread.id) : undefined;
    const rows = !!model && (model.chunks().length > 0 || model.hasOlder());
    const g = grid();
    const paneId = g?.focused();
    if (rows && paneId) {
      out.push(
        { label: t("Søk i samtalen"), icon: IconSearch, hint: displayKeys("Mod+F"), run: () => paneTools.get(paneId)?.search() },
        { label: t("Eksporter til Markdown"), icon: IconDownload, title: t("Lagrer samtalen som en .md-fil"), run: () => paneTools.get(paneId)?.exportMarkdown() },
      );
    }
    if (thread?.mode === "code") out.push({ label: t("Festet sammendrag"), icon: IconPin, toggle: pinnedSummary(), keys: "view.summary", title: t("Mål, plan og resultater øverst til høyre i Kode"), run: () => setPinnedSummary(!pinnedSummary()) });
    if (g && paneId && thread && !untitled(thread)) {
      out.push({
        label: t("Løsriv ruten til eget vindu"),
        icon: IconDetach,
        run: () => {
          const entry = g.detach(paneId);
          if (entry) openDetachedWindow(entry);
        },
      });
    }
    if (project) {
      if (out.length) out.push("sep");
      out.push({ label: t("Åpne i VS Code"), icon: IconVsCode, title: t("Åpne prosjektmappen i VS Code"), run: () => openVscode(project.id) });
    }
    if (narrow()) {
      if (out.length) out.push("sep");
      if (g && paneId && !away()) {
        out.push(
          { label: t("Del til høyre"), icon: IconSplitRight, disabled: g.count() >= MAX_PANES, run: () => g.split(paneId, "right") },
          { label: t("Del nedover"), icon: IconSplitDown, disabled: g.count() >= MAX_PANES, run: () => g.split(paneId, "bottom") },
        );
        if (g.count() > 1) out.push({ label: t("Lukk ruten"), icon: IconClose, run: () => g.close(paneId) });
      }
      if (terminalDrawerAvailable()) out.push({ label: t("Vis eller skjul terminalfeltet"), keys: "view.terminalDrawer", run: actions.toggleTerminalDrawer });
      out.push({ label: t("Tema og mods"), icon: IconPalette, run: () => setModsOpen(true) });
    }
    if (out.length) out.push("sep");
    out.push(
      { label: t("Kommandopalett"), icon: IconTerminal, keys: "palette.open", run: () => openPalette() },
      { label: t("Hurtigtaster"), icon: IconKeyboard, keys: "help.shortcuts", run: actions.shortcuts },
    );
    return out;
  };
  return (
    <>
      <button
        type="button"
        class="icon-button"
        aria-label={t("Flere valg")}
        title={t("Flere valg")}
        aria-haspopup="menu"
        aria-expanded={!!anchor()}
        data-testid="more-options"
        onClick={(e) => setAnchor(anchor() ? null : { x: 0, y: 0, rect: e.currentTarget.getBoundingClientRect() })}
      >
        <IconDots />
      </button>
      <Show when={anchor()}>{(a) => <ContextMenu anchor={a()} label={t("Flere valg")} entries={entries()} onClose={() => setAnchor(null)} class="more-options-menu" />}</Show>
    </>
  );
}

// + Legg til sidepanel: every panel there is, and where it stands. One place to steer the panels from.
function AddPanelMenu() {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  const place = (full: boolean, where?: "right" | "below") => {
    setPanelFull(full);
    if (where) setPlacement(where);
    if (!panelOpen()) setPanelOpen(true);
  };
  // Round 12 (SPEC 26.3): stacked, a tool joins the panels that are open, where Plassering says:
  // in a new column to the right, or under the panel used last. Under is there once a panel is open.
  const stacked = () => stacking();
  const anyOpen = () => stacked() && panelOpen() && stackTools().length > 0;
  const entries = (): MenuEntry[] => [
    { heading: <span class="menu-heading">{t("Sidepanel")}</span> },
    { label: t("Startside"), icon: IconPanel, chosen: panelOpen() && onPanelHome(), title: t("Åpne verktøyvelgeren"), run: showPanelHome },
    ...PANEL_TOOLS.map((tool) => ({
      label: tool.label,
      icon: tool.icon,
      keys: tool.keys,
      chosen: stacked() ? panelOpen() && inStack(tool.id) : shownTool() === tool.id,
      disabled: toolBlocked(tool),
      title: toolBlocked(tool) ? needsProjectTip() : tool.tip,
      run: () => showPanel(tool.id),
    })),
    "sep",
    { heading: <span class="menu-heading">{t("Plassering")}</span> },
    {
      label: t("Til høyre"),
      icon: IconPanel,
      chosen: panelOpen() && !panelFull() && (!anyOpen() || placement() === "right"),
      title: anyOpen() ? t("Neste panel får en egen kolonne til høyre") : t("Ved siden av samtalen. Under 860 px legger panelet seg over samtalen."),
      run: () => place(false, stacked() ? "right" : undefined),
    },
    ...(anyOpen()
      ? [{ label: t("Under"), icon: IconSplitDown, chosen: !panelFull() && placement() === "below", title: t("Neste panel legger seg under det du brukte sist"), run: () => place(false, "below") } as MenuEntry]
      : []),
    { label: t("Fullvisning"), icon: IconFullView, chosen: panelOpen() && panelFull(), title: t("Over hele bredden ved siden av sidefanen"), run: () => place(true) },
  ];
  return (
    <>
      <button
        type="button"
        class="icon-button"
        aria-label={t("Legg til sidepanel")}
        title={t("Legg til sidepanel")}
        aria-haspopup="menu"
        aria-expanded={!!anchor()}
        data-testid="add-panel"
        onClick={(e) => setAnchor(anchor() ? null : { x: 0, y: 0, rect: e.currentTarget.getBoundingClientRect() })}
      >
        <IconPanelAdd />
      </button>
      <Show when={anchor()}>{(a) => <ContextMenu anchor={a()} label={t("Legg til sidepanel")} entries={entries()} onClose={() => setAnchor(null)} class="add-panel-menu" />}</Show>
    </>
  );
}

// The separate buttons (Hver for seg): Økt (round 12, SPEC 26.2), then Terminal, Endringer, Nettleser
// and Filer, each on and off. Oversikt is on the start page and in +. Stacked (SPEC 26.3), each
// button opens and closes its own panel beside the others.
const SEPARATE = (): Array<{ id: "session" | "terminal" | "changes" | "browser" | "files"; on: string; off: string }> => [
  { id: "session", on: t("Skjul øktpanel"), off: t("Vis øktpanel") },
  { id: "terminal", on: t("Skjul Terminal"), off: t("Terminal") },
  { id: "changes", on: t("Skjul Endringer"), off: t("Endringer") },
  { id: "browser", on: t("Skjul Nettleser"), off: t("Nettleser") },
  { id: "files", on: t("Skjul Filer"), off: t("Filer") },
];

// The side panel on and off. In Samlet, and on its own at the right of the minimal top bar.
function PanelToggle() {
  return (
    <button
      type="button"
      class="icon-button panel-toggle"
      classList={{ "is-disabled": away() }}
      title={t("Vis eller skjul panelet ({keys})", { keys: displayKeys(keysFor("view.panel")) })}
      aria-label={t("Vis eller skjul panelet")}
      aria-pressed={panelOpen() && !away() && !artifactPanel()}
      aria-disabled={away() ? "true" : undefined}
      onClick={() => !away() && togglePanel()}
    >
      <IconPanel />
    </button>
  );
}

// Round 11 (SPEC 24.2): Samlet is ⋯, the panel on and off, a thin line and +. Hver for seg is ⋯ and one
// button per panel, then the line and +. Chat has no panels (SPEC 24.5), so only ⋯ is left there. In
// a narrow window Hver for seg takes too much room, so it is Samlet there.
function PanelButtons() {
  const separate = () => app.settings.panelButtons === "separate" && !narrow();
  const code = () => mode() === "code" && !studioOpen();
  return (
    <div class="topbar-group panel-buttons" role="group" aria-label={t("Panelknapper")} data-style={separate() ? "separate" : "together"}>
      <MoreMenu />
      <Show when={code()}>
        <Show
          when={separate()}
          fallback={<PanelToggle />}
        >
          <For each={SEPARATE()}>
            {(item) => {
              const tool = toolById(item.id);
              const on = () => toolOpen(item.id) && !away();
              const blocked = () => toolBlocked(tool);
              return (
                <button
                  type="button"
                  class="icon-button panel-toggle"
                  classList={{ "is-disabled": away() || blocked() }}
                  data-tool={item.id}
                  title={blocked() ? `${tool.label}: ${needsProjectTip()}` : toolTitle(tool, on() ? item.on : item.off)}
                  aria-label={item.id === "session" ? t("Øktpanel") : tool.label}
                  aria-pressed={on()}
                  aria-disabled={away() || blocked() ? "true" : undefined}
                  onClick={() => !away() && !blocked() && toggleTool(item.id)}
                >
                  <tool.icon />
                </button>
              );
            }}
          </For>
        </Show>
        <Show when={!narrow()}>
          <span class="topbar-divider" aria-hidden="true" />
          <AddPanelMenu />
        </Show>
      </Show>
    </div>
  );
}

function CodeWorkspaceToggle() {
  return <Show when={mode() === "code" && !away()}>
    <button type="button" class="icon-button" data-testid="code-workspace-toggle" title={t("Filer og editor")}
      aria-label={t("Filer og editor")} aria-pressed={studioOpen()} onClick={toggleCodeWorkspace}>
      <IconStudio />
    </button>
  </Show>;
}

export function TopBar(props: { sidebarToggleRef: (button: HTMLButtonElement) => void }) {
  const project = currentProject;
  const running = createMemo(() => {
    const p = project();
    return p && mode() === "code" ? runningInProject(p.id) : 0;
  });
  const playtest = createMemo(() => {
    const p = project();
    return p ? app.playtest[p.id] : undefined;
  });
  const playing = () => playtest()?.status === "running" || playtest()?.status === "starting";
  // The row of icons has its own Vis sidefanen (SPEC 24.1), so it is not here as well. Below 860 px
  // there is no row, and the button is back.
  const railShown = () => !sidebarOpen() && railEnabled() && !narrow();

  return (
    <header class="topbar" data-layout={topbarMinimal() ? "minimal" : "full"}>
      <div class="topbar-left">
        <div class="topbar-nav">
          <MainMenu />
          <Show when={!railShown()}>
            <button ref={props.sidebarToggleRef} type="button" class="icon-button" title={t("Sidefane ({keys})", { keys: displayKeys(keysFor("view.sidebar")) })} aria-label={t("Vis eller skjul sidefanen")} aria-pressed={sidebarOpen()} onClick={() => setSidebarOpen(!sidebarOpen())}><IconSidebar /></button>
          </Show>
          <button type="button" class="icon-button thread-history" title={t("Tilbake ({keys})", { keys: displayKeys(keysFor("thread.back")) })} aria-label={t("Forrige tråd")} disabled={!actions.canGoBack()} onClick={actions.back}><IconBack /></button>
          <button type="button" class="icon-button thread-history" title={t("Frem ({keys})", { keys: displayKeys(keysFor("thread.forward")) })} data-action="thread-forward" aria-label={t("Neste tråd")} disabled={!actions.canGoForward()} onClick={actions.forward}><IconForward /></button>
        </div>
        {/* v1.4.0: while the sidebar is open in a wide window, its search, notifications and ⋯ stand
            here, at the right of this column, above the sidebar (Sidebar.tsx renders them in). */}
        <div class="topbar-sidebar-tools" ref={setSidebarToolsSlot} />
        <Show when={!sidebarOpen() && !narrow()}><StartCrumb /></Show>
      </div>
      <div class="topbar-mid">
        {/* With the sidebar open the left column is only as wide as the sidebar, so the crumb stands
            where the main area starts instead, with room for the project's whole name. */}
        <Show when={sidebarOpen() || narrow()}><StartCrumb /></Show>
        <ModeSwitch class="topbar-mode" />
        <Show when={skillsOpen()}><span class="topbar-title-button" data-testid="topbar-workspace-title">{t("Skills")}</span></Show>
        <ThreadCrumb />
        <ThreadTitle />
        <Show when={!topbarMinimal()}><OriginTag /></Show>
      </div>
      <Show when={!topbarMinimal()} fallback={<MinimalRight />}>
      <div class="topbar-right">
        <div class="topbar-wide-tools">
          <button type="button" class="icon-button" title={t("Tema og mods")} aria-label={t("Tema og mods")} data-testid="ui-mods-button" onClick={()=>setModsOpen(true)}><IconPalette size={16}/></button>
          {/* v1.4.1: the project is named once, at the left (StartCrumb or ThreadCrumb), not here too. */}
          <Show when={mode() === "code" && project()}>
            <Show when={!away() && project()?.id} keyed>{(id) => <ProjectScriptRunner projectId={id} />}</Show>
            <Show when={running() > 0}>
              <button type="button" class="top-chip danger" data-testid="stop-all" title={t("Stopper alle tråder i prosjektet")} aria-label={t("Stopp alt ({count})", { count: running() })} onClick={() => stopAll(project()!.id).catch(report)}>
                <IconStop size={12} /><span class="hide-small">{t("Stopp alt")}</span><span class="count">{running()}</span>
              </button>
            </Show>
            <Show
              when={!playing()}
              fallback={
                <button
                  type="button"
                  class="top-chip playtest-chip"
                  data-state={playtest()?.status}
                  title={playtest()?.status === "starting" ? t("Playtest starter. Trykk for å stoppe.") : playtest()?.url ? t("Playtest kjører på {url}. Trykk for å stoppe.", { url: playtest()!.url! }) : t("Playtest kjører. Trykk for å stoppe.")}
                  aria-label={t("Stopp playtest")}
                  onClick={() => stopPlaytest(project()!.id)}
                >
                  <span class="playtest-dot" aria-hidden="true" /><span class="playtest-label">{t("Playtest")}</span><span class="playtest-stop" aria-hidden="true"><IconStop size={11} />{t("Stopp")}</span>
                </button>
              }
            >
              <button type="button" class="icon-button" title={t("Playtest: start prosjektet og åpne det i Nettleser-panelet")} aria-label={t("Playtest")} onClick={() => startPlaytest(project()!.id)}><IconPlay /></button>
            </Show>
          </Show>
          <Show when={mode() === "code" && !away() && pinnedSummary()}><PinnedSummary thread={focusedThread()} /></Show>
          <PaneButtons />
          <span class="topbar-divider" aria-hidden="true" />
          {/* v1.2.0: Tråddetaljer, a small card under its button (Kode). It does not open the panel. */}
          <ThreadDetailsButton />
          <TerminalDrawerButton />
        </div>
        <CodeWorkspaceToggle />
        <PanelButtons />
        {/* The window controls of the Electron version (minimise, maximise, close), right of the panel
            buttons. Empty and without width in a browser (WindowControls.tsx). */}
        <WindowControls />
      </div>
      </Show>
    </header>
  );
}

// v1.4.0, Enkel topplinje (T3-stil): only what you use all the time. The split-pane buttons if
// chosen, Tråddetaljer, the bottom terminal drawer, the side panel, and the window controls.
function MinimalRight() {
  const code = () => mode() === "code" && !studioOpen();
  return (
    <div class="topbar-right topbar-right-minimal" data-testid="topbar-minimal">
      <Show when={!narrow() && code() && !away() && currentProject()?.id} keyed>{(id) => <ProjectScriptRunner projectId={id} />}</Show>
      <Show when={!narrow() && topbarPanes()}>
        <PaneButtons />
        <span class="topbar-divider" aria-hidden="true" />
      </Show>
      <Show when={!narrow()}><ThreadDetailsButton /><TerminalDrawerButton /></Show>
      <CodeWorkspaceToggle />
      <Show when={narrow()}><MoreMenu /></Show>
      <Show when={code()}><PanelToggle /></Show>
      <WindowControls />
    </div>
  );
}

// v1.4.0: before a named thread's title, where it is: the project's icon and name, Denne
// datamaskinen, or Chat (with its Chat project), then a slash. As in T3 Code: Prosjekt / Tråd.
function ThreadCrumb() {
  const thread = createMemo(() => (away() ? undefined : focusedThread()));
  const named = () => !!thread() && !untitled(thread());
  const project = () => (thread()?.projectId ? app.projects[thread()!.projectId!] : undefined);
  const chatProject = () => (thread()?.chatProjectId ? app.chatProjects[thread()!.chatProjectId!] : undefined);
  const code = () => thread()?.mode === "code";
  const info = createMemo(() => modelProvider(thread()?.modelId));
  return (
    <Show when={named()}>
      <span class="topbar-thread-crumb" data-testid="topbar-thread-crumb" title={project()?.path}>
        <Show
          when={code()}
          fallback={<Show when={chatProject()} fallback={<><IconChat size={14} /><span class="crumb-name">{t("Chat")}</span></>}>{(p) => <><ChatProjectGlyph project={p()} size={14} /><span class="crumb-name">{p().name}</span></>}</Show>}
        >
          <Show when={project()} fallback={<><IconMonitor size={14} /><span class="crumb-name">{t("Denne datamaskinen")}</span></>}>
            {(p) => <><ProjectGlyph project={p()} fallbackProjectId={groupByProjectId().get(p().id)?.mainProjectId ?? undefined} size={14} /><span class="crumb-name">{p().name}</span>
              <Show when={detectedGitHostFor(p().id)}>{(host) =>
                <span class="topbar-git-host" data-testid="topbar-git-host" title={`${host().hostName} · ${host().repo}`}>
                  <GitHostIcon host={host().icon} size={13} label={host().hostName} />
                </span>
              }</Show>
            </>}
          </Show>
        </Show>
        <span class="crumb-slash" aria-hidden="true">/</span>
        <span class="topbar-api-provider" title={`${info().label} · ${modelName(thread()?.modelId)}`}>
          <ProviderGlyph family={info().family} size={14} />
        </span>
      </span>
    </Show>
  );
}

// On a start page, where the thread has no name yet, the left of the top bar says where you are:
// Kode › the project (or Denne datamaskinen), and a click on the project opens the project picker
// beside this trigger, for the focused pane. In Chat it is just Chat. With a named thread the name
// in the middle says it.
function StartCrumb() {
  const show = () => !away() && untitled(focusedThread());
  const paneKey = () => focusedThreadId() ?? grid()?.focused() ?? null;
  const project = () => (mode() === "code" ? currentProject() : undefined);
  const picker = useProjectPicker(paneKey, "topbar");
  let trigger: HTMLButtonElement | undefined;
  createEffect(() => { if (!show()) picker.close(); });
  return (
    <Show when={show()}>
      <nav class="topbar-crumb" aria-label={t("Hvor du er")} data-testid="topbar-crumb">
        <span class="crumb-mode">
          <Show when={mode() === "code"} fallback={<><IconChat size={14} />{t("Chat")}</>}>
            <IconCode size={14} />{t("Kode")}
          </Show>
        </span>
        <Show when={mode() === "code"}>
          <span class="crumb-sep" aria-hidden="true"><IconChevron size={11} /></span>
          <Popover
            class="crumb-project-anchor"
            fixed portal below returnFocus
            open={picker.open()}
            onClose={picker.close}
            trigger={<button
            type="button"
            class="crumb-project"
            data-testid="topbar-project-picker"
            ref={trigger}
            aria-haspopup="dialog"
            aria-expanded={picker.open()}
            title={project() ? t("{path}: bytt prosjekt", { path: project()!.path }) : t("Velg prosjekt")}
            onPointerDown={(event) => { if (picker.open()) event.preventDefault(); }}
            onClick={(event) => { const closing = picker.open(); picker.toggle(); if (closing) event.currentTarget.focus({ preventScroll: true }); }}
            onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); picker.show(); } }}
          >
            <Show when={project()} fallback={<><IconLaptop size={13} /><span>{t("Denne datamaskinen")}</span></>}>
              {(p) => <><ProjectGlyph project={p()} fallbackProjectId={groupByProjectId().get(p().id)?.mainProjectId ?? undefined} size={13} /><span>{p().name}</span></>}
            </Show>
            <IconChevronDown size={11} />
          </button>}
          >
            <ProjectPicker current={project()?.id ?? null} paneKey={paneKey()!} onDone={picker.close} onCancel={() => { picker.close(); trigger?.focus({ preventScroll: true }); }} />
          </Popover>
        </Show>
      </nav>
    </Show>
  );
}

// With one pane its head is gone (SPEC 24.1), so «Laget av …» stands beside the name up here.
// Round 14 (SPEC 30.3): a fork shows where it came from the same way.
function OriginTag() {
  const solo = () => {
    const g = grid();
    return !!g && g.count() <= 1 && !away();
  };
  const parent = createMemo(() => {
    if (!solo()) return undefined;
    const id = focusedThread()?.parentThreadId;
    return id ? app.threads[id] : undefined;
  });
  const fork = createMemo(() => (solo() && !parent() && forkSource(focusedThread()) ? focusedThread() : undefined));
  return (
    <>
      <Show when={parent()}>
        {(p) => (
          <button type="button" class="origin-tag topbar-origin" title={t("Laget av {title}", { title: p().title })} onClick={() => void openThread(p())}>
            <IconBranch size={12} /><span>{p().title}</span>
          </button>
        )}
      </Show>
      <Show when={fork()}>
        {(itemThread) => (
          <button type="button" class="origin-tag topbar-origin" data-testid="fork-origin" title={t("Gaffel av {title}. Trykk for å åpne den.", { title: forkSourceTitle(itemThread()) })} onClick={() => void openForkSource(itemThread())}>
            <IconBranch size={12} /><span>{forkSourceTitle(itemThread())}</span>
          </button>
        )}
      </Show>
    </>
  );
}
