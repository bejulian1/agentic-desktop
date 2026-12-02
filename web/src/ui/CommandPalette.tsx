import { chooseWorkspace, isAcpWorkspace, openWorkspaceStart } from "../state/workspace-kind";
import { IconPullRequest } from "./GitHubShared";
import { openGitHubRoom } from "../state/github";
// The command palette (Ctrl+K): one field for actions, chats, files in the project and the text of
// messages. Tabs narrow it down, and Tab moves between them. The arrows pick, Enter runs and Esc
// closes. Chats and text use the thread search, files the same list as @ in the message field.
import { language, t } from "../lib/i18n";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { MentionItem, Project, ProjectScriptsSnapshot, Thread } from "../../../shared/protocol";
import { get, post } from "../lib/api";
import { rememberFocus } from "../lib/focus";
import { relativeTime } from "../lib/format";
import { app, currentProject, listed, mode, report, saveSettings, setMode, setProjectId, setSettingsOpen, sortedProjects } from "../state/app";
import { on } from "../lib/socket";
import { gitInfo } from "../state/home";
import { threadState, STATE_LABEL } from "../state/thread-status";
import { threadSlashActions } from "./slash-thread";
import { acpPaletteItems } from "./command-palette-acp";
import { confirmDialog } from "./dialogs";
import { ScriptIcon } from "./project-script-icons";
import { actions, focusedThread } from "../state/actions";
import { openArtifacts, closeArtifacts } from "../state/artifacts";
import { closePalette, openProfile, palette, recentFiles, requestFile, type PaletteTab } from "../state/nav";
import { openThread } from "../state/navigate";
import { requestBrowserTab, showPanel } from "../state/panel";
import { studioOpen } from "../state/studio";
import { enterMode, enterStudio } from "./ModeSwitch";
import { openChromeImport, openCookieImport } from "./dialog-state";
import { displayKeys, keysFor } from "../state/shortcuts";
import { IconArchive, IconArtifact, IconChat, IconCode, IconCompose, IconFile, IconFolder, IconHelp, IconInfo, IconIssue, IconKeyboard, IconPanel, IconSearch, IconSettings, IconSidebar, IconSpark, IconSplitRight, IconStudio, IconSun, IconUser, IconClock, IconPin, IconBranch, IconGlobe, IconBookmark } from "./icons";
import { IconCookie, IconPencil } from "./nav-icons";
import { ProjectGlyph } from "./ProjectGlyph";
import { terminalDrawerAvailable } from "../state/terminal-drawer";
import { IconTerminalDrawer } from "./TerminalDrawer";

const TABS: Array<{ id: PaletteTab; label: string }> = [
  { id: "all", get label() { return t("Alle"); } },
  { id: "actions", get label() { return t("Handlinger"); } },
  { id: "chats", get label() { return t("Tråder"); } },
  { id: "files", get label() { return t("Filer"); } },
  { id: "text", get label() { return t("Tekst"); } },
];

interface Item {
  key: string;
  state?: ReturnType<typeof threadState>;
  icon: () => JSX.Element;
  label: string;
  detail?: string;
  keys?: string;
  run: () => unknown;
}

interface Section {
  title: string;
  items: Item[];
  note?: string;
}

type Icon = (p: { size?: number }) => JSX.Element;
const icon = (I: Icon) => () => <I size={15} />;

export interface ActionDef {
  id: string;
  workspace?: boolean;
  label: string;
  words?: string;
  icon: Icon;
  keys?: string;
  quick?: boolean;
  when?: () => boolean;
  run: () => unknown;
}

const hasListedThread = () => listed(focusedThread());

const ACTIONS = (): ActionDef[] => [
  { id: "thread.new", label: t("Ny tråd"), icon: IconCompose, keys: "thread.new", quick: true, run: actions.newThread },
  ...acpPaletteItems({ thread: focusedThread(), project: currentProject() }),
  { id: "workspace.start", workspace: true, label: t("Åpne startskjerm"), icon: IconCode, run: () => openWorkspaceStart() },
  { id: "workspace.acp", workspace: true, label: t("Bytt til ACP & Pi"), icon: IconCode, when: () => !isAcpWorkspace(), run: () => chooseWorkspace("acp") },
  { id: "workspace.api", workspace: true, label: t("Bytt til Direkte API"), icon: IconChat, when: isAcpWorkspace, run: () => chooseWorkspace("api") },
  { id: "thread.settle", workspace: true, label: t("Merk tråd ferdig"), words: "settle", icon: IconArchive, when: hasListedThread, run: () => threadSlashActions.settle({ thread: focusedThread(), arg: "" }) },
  { id: "thread.snooze", workspace: true, label: t("Slumre tråd"), words: "snooze", icon: IconClock, keys: "thread.snooze", when: hasListedThread, run: () => threadSlashActions.snooze({ thread: focusedThread(), arg: "" }) },
  { id: "thread.handoff", workspace: true, label: t("Flytt tråd til nytt Git-arbeidstre…"), words: "worktree handoff", icon: IconBranch,
    when: () => !!focusedThread()?.projectId && !focusedThread()?.worktreePath && !focusedThread()?.running,
    run: () => { const thread = focusedThread(); if (thread) return import("./WorktreeHandoffDialog").then(m => m.openWorktreeHandoff(thread)); } },
  { id: "chat.new", label: t("Ny tråd i Chat"), when: () => !isAcpWorkspace(), words: t("chat uten prosjekt"), icon: IconChat, run: actions.newChat },
  { id: "folder.open", label: t("Åpne mappe"), words: "prosjekt", icon: IconFolder, keys: "folder.open", quick: true, run: actions.openFolder },
  { id: "settings.open", label: t("Innstillinger"), icon: IconSettings, keys: "settings.open", quick: true, run: () => actions.settings() },
  { id: "view.mode", label: mode() === "chat" ? t("Bytt til Kode") : studioOpen() ? t("Bytt til Chat") : t("Bytt til Kode Studio"), words: t("modus chat kode studio"), icon: mode() === "chat" ? IconCode : studioOpen() ? IconChat : IconStudio, keys: "view.mode", quick: true, when: () => !isAcpWorkspace(), run: actions.toggleMode },
  { id: "studio.open", label: t("Åpne Kode Studio"), words: t("studio editor arbeidsflate filer"), icon: IconStudio, when: () => !isAcpWorkspace() && !(mode() === "code" && studioOpen()), run: enterStudio },
  { id: "code.open", label: t("Bytt til vanlig Kode"), words: t("kode samtale panel"), icon: IconCode, when: () => mode() === "code" && studioOpen(), run: () => enterMode("code") },
  { id: "pane.new", label: t("Ny rute"), icon: IconSplitRight, keys: "pane.new", run: actions.newPane },
  { id: "thread.search", label: t("Søk i tråder"), icon: IconSearch, keys: "thread.search", run: actions.searchThreads },
  { id: "view.sidebar", label: t("Vis eller skjul sidefanen"), icon: IconSidebar, keys: "view.sidebar", run: actions.toggleSidebar },
  { id: "view.panel", label: t("Vis eller skjul panelet"), icon: IconPanel, keys: "view.panel", run: actions.togglePanel },
  { id: "view.terminalDrawer", workspace: true, words: "terminal Ctrl+J", label: t("Vis eller skjul terminalfeltet"), icon: IconTerminalDrawer, keys: "view.terminalDrawer", when: terminalDrawerAvailable, run: actions.toggleTerminalDrawer },
  { id: "view.summary", label: t("Festet sammendrag"), icon: IconPin, keys: "view.summary", run: actions.toggleSummary },
  { id: "browser.newTab", label: t("Ny fane i nettleseren"), words: t("nettleser fane browser"), icon: IconGlobe, keys: "browser.newTab", run: () => { actions.showTab("browser"); requestBrowserTab(false); } },
  { id: "import.bookmarks", label: t("Importer bokmerker fra Chrome"), words: t("nettleser chrome chromium bokmerker historikk import"), icon: IconBookmark, run: openChromeImport },
  { id: "import.cookies", label: t("Importer informasjonskapsler"), words: t("nettleser cookies innlogget logg inn chrome chromium firefox import"), icon: IconCookie, run: openCookieImport }, // round 12
  { id: "thread.rename", label: t("Gi tråden nytt navn"), icon: IconPencil, keys: "thread.rename", when: () => !!focusedThread(), run: actions.rename },
  { id: "thread.fork", label: t("Lag gaffel av tråden"), words: t("gaffel forgrening forgren fork kopier"), icon: IconBranch, when: () => !!focusedThread(), run: actions.fork },
  { id: "profile.open", label: t("Profil"), when: () => !isAcpWorkspace(), words: t("statistikk tokens"), icon: IconUser, run: () => { closeArtifacts(); openProfile(); } },
  { id: "github.pulls", label: t("Pull requests"), icon: IconPullRequest, run: () => openGitHubRoom("pull") },
  { id: "github.issues", label: t("Issues"), icon: IconIssue, run: () => openGitHubRoom("issues") },
  { id: "artifacts.open", label: t("Artifacts"), when: () => !isAcpWorkspace(), icon: IconArtifact, run: () => openArtifacts() },
  { id: "skills.open", label: t("Skills"), when: () => !isAcpWorkspace(), icon: IconSpark, run: actions.skills },
  { id: "schedules.open", label: t("Planlagte oppgaver"), when: () => !isAcpWorkspace(), words: "planlagt", icon: IconClock, run: actions.scheduled },
  { id: "archive.open", label: t("Arkiverte tråder"), when: () => !isAcpWorkspace(), icon: IconArchive, run: () => setSettingsOpen("archived") },
  { id: "theme.light", label: t("Lyst tema"), words: "tema", icon: IconSun, run: () => actions.theme("light") },
  { id: "theme.dark", label: t("Mørkt tema"), words: "tema", icon: IconSun, run: () => actions.theme("dark") },
  { id: "theme.system", label: t("Følg systemets tema"), words: "tema", icon: IconSun, run: () => actions.theme("system") },
  {
    id: "sidebar.layout", label: app.settings.sidebarLayout === "smart" ? t("Bruk vanlig sidefane") : t("Bruk smart sidefane"),
    words: t("sidefane layout"),
    icon: IconSidebar,
    run: () => saveSettings({ sidebarLayout: app.settings.sidebarLayout === "smart" ? "standard" : "smart" }).catch(report),
  },
  { id: "help.shortcuts", label: t("Hurtigtaster"), icon: IconKeyboard, keys: "help.shortcuts", run: actions.shortcuts },
  { id: "help.commands", label: t("Kommandoer"), icon: IconHelp, run: actions.commands },
  { id: "help.about", label: t("Om Agentic Desktop"), icon: IconInfo, run: actions.about },
];

const norm = (s: string) => s.toLocaleLowerCase(language());
// Prefer a contiguous match. Otherwise use the ordered letters of each search word.
function positions(text: string, word: string): number[] | undefined {
  const hay = norm(text);
  const start = hay.indexOf(word);
  if (start >= 0) return Array.from({ length: word.length }, (_, i) => start + i);
  const hits: number[] = [];
  let at = -1;
  for (const char of word) {
    at = hay.indexOf(char, at + 1);
    if (at < 0) return;
    hits.push(at);
  }
  return hits;
}

function matches(text: string, query: string): boolean {
  return norm(query).split(/\s+/).every(word => positions(text, word) !== undefined);
}

function highlighted(text: string, query: string): JSX.Element {
  const words = norm(query.trim().replace(/^@/, "")).split(/\s+/).filter(Boolean);
  if (!words.length) return text;
  const hits = new Set(words.flatMap(word => positions(text, word) ?? []));
  const chunks: JSX.Element[] = [];
  for (let i = 0; i < text.length;) {
    const start = i++;
    while (i < text.length && hits.has(i) === hits.has(start)) i++;
    const part = text.slice(start, i);
    chunks.push(hits.has(start) ? <strong style={{ "text-decoration": "underline" }}>{part}</strong> : part);
  }
  return chunks;
}

const HISTORY = "ad-palette-command-ids";
function readHistory(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(HISTORY) ?? "[]");
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string").slice(0, 5) : [];
  } catch { return []; }
}

const basename = (p: string) => p.split("/").pop() || p;

function projectName(thread: Thread): string {
  return thread.projectId ? app.projects[thread.projectId]?.name ?? "" : t("Chat");
}

function threadItem(thread: Thread, detail?: string): Item {
  return {
    key: `t:${thread.id}`,
    icon: () => (thread.projectId && app.projects[thread.projectId] ? <ProjectGlyph project={app.projects[thread.projectId]} size={15} /> : <IconChat size={15} />),
    label: thread.title,
    detail: detail ?? [projectName(thread), thread.worktreeBranch || (thread.projectId && gitInfo(thread.projectId)?.branch) || app.hostname].filter(Boolean).join(" · "),
    state: threadState(thread),
    run: () => openThread(app.threads[thread.id] ?? thread),
  };
}

function projectItem(project: Project): Item {
  return {
    key: `p:${project.id}`,
    icon: () => <ProjectGlyph project={project} size={15} />,
    label: project.name,
    detail: project.path,
    run: () => {
      setProjectId(project.id);
      setMode("code");
    },
  };
}

function openFile(project: Project, path: string): void {
  setProjectId(project.id);
  enterMode("code");
  showPanel("files");
  requestFile(project.id, path);
}

function fileItem(project: Project, path: string): Item {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return { key: `f:${project.id}:${path}`, icon: icon(IconFile), label: basename(path), detail: dir ? `${project.name}/${dir}` : project.name, run: () => openFile(project, path) };
}

function Palette(props: { initial: PaletteTab; initialQuery: string }) {
  let dialog!: HTMLDialogElement;
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;
  const [tab, setTab] = createSignal<PaletteTab>(props.initial);
  const [query, setQuery] = createSignal(props.initialQuery);
  const [selectedKey, setSelectedKey] = createSignal("");
  const history = readHistory();
  const [found, setFound] = createSignal<{ query: string; threads: Thread[] } | null>(null);
  const [files, setFiles] = createSignal<{ query: string; projectId: string; items: MentionItem[] } | null>(null);

  // Files are searched in the project in view, or the last one used.
  const fileProject = createMemo(() => (mode() === "code" ? currentProject() : undefined) ?? (tab() === "files" ? sortedProjects()[0] : undefined));

  const searchTab = () => tab() === "all" && query().trimStart().startsWith("@") ? "files" : tab();
  const searchQuery = () => (searchTab() === "files" ? query().trim().replace(/^@/, "") : query()).trim();
  const [scripts, setScripts] = createSignal<ProjectScriptsSnapshot>();
  createEffect(() => {
    const project = mode() === "code" && currentProject();
    setScripts(undefined);
    if (!project) return;
    let revision = 0;
    const load = () => {
      const request = ++revision;
      void get<ProjectScriptsSnapshot>(`/api/projects/${project.id}/scripts`).then(snapshot => {
        if (request === revision) setScripts(snapshot);
      }).catch(() => {});
    };
    load();
    onCleanup(on("script.state", ({ state }) => { if (state.projectId === project.id) load(); }));
    onCleanup(on("project.changed", event => { if (event.project.id === project.id) load(); }));
    onCleanup(() => { revision++; });
  });

  const scriptItems = createMemo<Item[]>(() => {
    const project = currentProject();
    const snapshot = scripts();
    if (!project || !snapshot) return [];
    return snapshot.scripts.map(script => {
      const stop = snapshot.runs.some(run => run.scriptId === script.id && run.status === "running");
      const repo = script.source === "repo" && snapshot.repo && "hash" in snapshot.repo ? snapshot.repo : null;
      return {
        key: `s:${project.id}:${script.id}`, icon: () => <ScriptIcon icon={script.icon} />,
        label: stop ? t("Stopp {name}", { name: script.name }) : t("Kjør {name}", { name: script.name }),
        detail: script.command,
        run: async () => {
          if (!stop && repo && !repo.trusted && !await confirmDialog({
            title: t("Kjøre et skript som ikke er godkjent?"),
            text: t("«{name}» kommer fra .agentic/scripts.json i repoet og er ikke godkjent i prosjektinnstillingene. Kjør det bare hvis du stoler på kommandoen.", { name: script.name }),
            code: script.command, confirm: t("Kjør"), danger: true,
          })) return;
          await post(`/api/projects/${project.id}/scripts/${encodeURIComponent(script.id)}/${stop ? "stop" : "run"}`, repo ? { repoHash: repo.hash } : undefined);
        },
      };
    });
  });

  // Esc, or an action that leaves focus nowhere, gives it back to where it was.
  onCleanup(rememberFocus());
  onMount(() => {
    dialog.showModal();
    input.focus();
  });

  // The thread search and the file list, a moment after typing stops. The last answer wins.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  onCleanup(() => clearTimeout(timer));
  createEffect(() => {
    const q = searchQuery();
    const t = searchTab();
    const project = fileProject();
    clearTimeout(timer);
    const id = ++seq;
    const wantThreads = q && (t === "all" || t === "chats" || t === "text");
    const wantFiles = project && (t === "files" || (t === "all" && q));
    if (!wantThreads && !wantFiles) return;
    timer = setTimeout(() => {
      if (wantThreads) {
        get<Thread[]>(`/api/threads/search?q=${encodeURIComponent(q)}`)
          .then((threads) => id === seq && setFound({ query: q, threads: threads.filter((th) => listed(th) && !th.archived) }))
          .catch(() => undefined);
      }
      if (wantFiles) {
        get<MentionItem[]>(`/api/projects/${project!.id}/mentions?kind=file&q=${encodeURIComponent(q)}`)
          .then((items) => id === seq && setFiles({ query: q, projectId: project!.id, items: items.filter((i) => i.kind === "file") }))
          .catch(() => undefined);
      }
    }, 45);
  });

  const recentThreads = createMemo(() =>
    Object.values(app.threads)
      .filter((t): t is Thread => listed(t) && !t.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt),
  );

  const actionItems = (defs: ActionDef[]): Item[] =>
    defs.map((a) => ({ key: `a:${a.id}`, icon: icon(a.icon), label: a.label, keys: a.keys, run: a.run }));

  const sections = createMemo<Section[]>(() => {
    const q = searchQuery();
    const selectedTab = searchTab();
    const defs = ACTIONS().filter((a) => !a.when || a.when());
    const matchedActions = q ? defs.filter(a => matches(`${a.label} ${a.words ?? ""}`, q))
      .sort((a, b) => Number(norm(b.label).includes(norm(q))) - Number(norm(a.label).includes(norm(q)))) : defs;
    const project = fileProject();
    const recent = recentFiles()
      .filter((f) => app.projects[f.projectId])
      .slice(0, 5)
      .map((f) => fileItem(app.projects[f.projectId], f.path));
    const serverThreads = found()?.query === q ? found()!.threads : [];
    const fileHits = project && files()?.projectId === project.id && files()?.query === q ? files()!.items.map((i) => fileItem(project, i.path!)) : [];

    const localThreads = q ? recentThreads().filter(th => matches(th.title, q))
      .sort((a, b) => Number(norm(b.title).includes(norm(q))) - Number(norm(a.title).includes(norm(q)))) : [];
    const localIds = new Set(localThreads.map(th => th.id));
    const threads = [...localThreads, ...serverThreads.filter(th => !localIds.has(th.id))];
    const matchedScripts = scriptItems().filter(script => matches(script.label, q));
    if (selectedTab === "actions") return [{ title: t("Handlinger"), items: actionItems(matchedActions), note: matchedActions.length ? undefined : t("Ingen handlinger passer") }];
    if (selectedTab === "chats") {
      if (!q) return [{ title: t("Nylige tråder"), items: recentThreads().slice(0, 30).map((th) => threadItem(th)) }];
      return [{ title: t("Tråder"), items: threads.slice(0, 40).map((th) => threadItem(th)), note: found()?.query === q && !threads.length ? t("Ingen tråder funnet") : undefined }];
    }
    if (selectedTab === "files") {
      if (!project) return [{ title: t("Filer"), items: [], note: t("Åpne et prosjekt for å søke i filene") }];
      const shown = q ? fileHits : [...recent.filter((r) => r.key.startsWith(`f:${project.id}:`)), ...fileHits.filter((f) => !recent.some((r) => r.key === f.key))];
      return [{ title: t("Filer i {name}", { name: project.name }), items: shown.slice(0, 40), note: files() && !shown.length ? t("Ingen filer funnet") : undefined }];
    }
    if (selectedTab === "text") {
      if (!q) return [{ title: t("Tekst"), items: [], note: t("Skriv for å søke i teksten i alle tråder") }];
      // The search matches titles and messages. Here only those found by their text count.
      const byText = serverThreads.filter((th) => !matches(th.title, q));
      const list = (byText.length ? byText : serverThreads).map((th) => threadItem(th, t("Treff i meldingene · {time}", { time: relativeTime(th.updatedAt) })));
      return [{ title: t("Treff i meldingene"), items: list, note: found()?.query === q && !list.length ? t("Ingen treff") : undefined }];
    }
    const projects = sortedProjects();
    const matchedProjects = q ? projects.filter((p) => matches(`${p.name} ${p.path}`, q)) : projects;
    // Alle
    if (!q) {
      const available = new Map([...actionItems(defs), ...scriptItems()].map(item => [item.key, item]));
      const remembered = history.flatMap(key => available.get(key) ?? []);
      const fresh = (items: Item[]) => items.filter(item => !history.includes(item.key));
      return [
        { title: t("Nylige handlinger"), items: remembered },
        { title: t("Hurtighandlinger"), items: fresh(actionItems(defs.filter((a) => a.quick))) },
        { title: t("Prosjekter"), items: matchedProjects.slice(0, 8).map(projectItem) },
        { title: t("Nylige tråder"), items: recentThreads().slice(0, 5).map((th) => threadItem(th)) },
        { title: t("Nylig åpnet"), items: recent },
        { title: t("Prosjektskript"), items: fresh(matchedScripts) },
        { title: t("Arbeidsflate og verktøy"), items: fresh(actionItems(defs.filter(a => a.workspace))) },
      ].filter((s) => s.items.length);
    }
    const out = [
      { title: t("Arbeidsflate og verktøy"), items: actionItems(matchedActions.filter(a => a.workspace)) },
      { title: t("Handlinger"), items: actionItems(matchedActions.filter(a => !a.workspace).slice(0, 8)) },
      { title: t("Tråder og prosjekter"), items: [...threads.slice(0, 10).map(th => threadItem(th)), ...matchedProjects.slice(0, 8).map(projectItem)] },
      { title: t("Prosjektskript"), items: matchedScripts },
      { title: t("Filer"), items: fileHits.slice(0, 10) },
    ].filter((s) => s.items.length);
    return out.length ? out : [{ title: t("Ingen treff"), items: [], note: t("Prøv en annen fane, eller et annet ord") }];
  });

  const flat = createMemo(() => sections().flatMap((s) => s.items));
  const selected = createMemo(() => Math.max(0, flat().findIndex(item => item.key === selectedKey())));
  const setSelected = (index: number) => setSelectedKey(flat()[index]?.key ?? "");
  createEffect(() => { query(); tab(); setSelectedKey(""); });
  createEffect(() => {
    const index = selected();
    list?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  });

  const run = (item: Item | undefined) => {
    if (!item) return;
    closePalette();
    if (item.key.startsWith("a:") || item.key.startsWith("s:")) {
      const ids = [item.key, ...readHistory().filter(key => key !== item.key)].slice(0, 5);
      try { localStorage.setItem(HISTORY, JSON.stringify(ids)); } catch { /* Storage is optional. */ }
    }
    void Promise.resolve(item.run()).catch(report);
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const at = TABS.findIndex((x) => x.id === tab());
      setTab(TABS[(at + (event.shiftKey ? -1 : 1) + TABS.length) % TABS.length].id);
      input.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const n = flat().length;
      if (n) setSelected((selected() + (event.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      run(flat()[selected()]);
    }
  };

  return (
    <dialog ref={dialog} class="dialog palette" aria-label={t("Kommandopalett")} onCancel={closePalette} onKeyDown={onKey} onClick={(e) => e.target === dialog && closePalette()}>
      <div class="palette-tabs" role="tablist" aria-label={t("Hva du søker i")}>
        <For each={TABS}>
          {(x) => (
            <button type="button" role="tab" class="palette-tab" aria-selected={tab() === x.id} tabindex="-1" onClick={() => { setTab(x.id); input.focus(); }}>{x.label}</button>
          )}
        </For>
        <kbd class="palette-tab-hint" title={t("Tab bytter fane")}>Tab</kbd>
      </div>
      <input
        ref={input}
        class="palette-input"
        placeholder={tab() === "files" ? t("Søk etter filer") : tab() === "actions" ? t("Søk etter en handling") : tab() === "text" ? t("Søk i meldingene") : t("Søk i tråder eller kjør en kommando")}
        aria-label={t("Søk i paletten")}
        aria-controls="palette-list"
        aria-activedescendant={flat().length ? `palette-item-${selected()}` : undefined}
        spellcheck={false}
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
      />
      <div ref={list} class="palette-list" id="palette-list" role="listbox" aria-label={t("Treff")}>
        <For each={sections()}>
          {(section) => (
            <div class="palette-section" role="group" aria-label={section.title}>
              <div class="palette-heading">{section.title}</div>
              <For each={section.items}>
                {(item) => {
                  const i = flat().indexOf(item);
                  return (
                    <div
                      id={`palette-item-${i}`}
                      class="palette-item"
                      role="option"
                      aria-label={[item.label, item.detail, item.state && STATE_LABEL[item.state]].filter(Boolean).join(" ")}
                      data-index={i}
                      aria-selected={selected() === i}
                      onPointerMove={() => selected() !== i && setSelected(i)}
                      onClick={() => run(item)}
                    >
                      <span class="palette-icon">{item.icon()}</span>
                      <Show when={item.state}>{state => <span class="smart-state" data-state={state()} aria-hidden="true">{["waiting", "stopped"].includes(state()) ? "●" : ""}</span>}</Show>
                      <span class="palette-label">{highlighted(item.label, query())}</span>
                      <Show when={item.detail}><span class="palette-detail">{highlighted(item.detail!, query())}</span></Show>
                      <Show when={item.keys && keysFor(item.keys)}><kbd class="menu-keys">{displayKeys(keysFor(item.keys!))}</kbd></Show>
                    </div>
                  );
                }}
              </For>
              <Show when={section.note}><div class="palette-note">{section.note}</div></Show>
            </div>
          )}
        </For>
      </div>
    </dialog>
  );
}

export function CommandPaletteHost() {
  return (
    <Show when={palette()} keyed>
      {(initial) => <Palette initial={initial.tab} initialQuery={initial.query} />}
    </Show>
  );
}
