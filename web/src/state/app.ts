import {setUiMods} from "./ui-mods";
import { setMcpState } from "./mcp";
// Global state that only changes on real events: never per token, so nothing here re-renders
// because a model is streaming.
import { batch, createMemo, createSignal } from "solid-js";
import { closeSkills } from "./skills-workspace";
import { createStore, reconcile } from "solid-js/store";
import { applyAppIcon } from "../lib/app-icon";
import { t, lookupMessage, language } from "../lib/i18n";
import { prWatchMessage } from "../lib/pr-watch";
import type {
  Bootstrap,
  BuildInfo,
  ChatProject,
  ModelConfig,
  Mode,
  PlaytestState,
  PrWatch,
  Project,
  ProjectOrder,
  ProviderConfig,
  SecretRequest,
  Settings,
  SidebarSection,
  Thread,
  Usage,
  KeyringStatus,
} from "../../../shared/protocol";
import { setStudioOpen } from "./studio";
import { isDirectThread } from "./workspace-kind";
import { ApiError, del, get, offlineMessage, patch, post } from "../lib/api";
import { connection, on, startSocket } from "../lib/socket";
import { setTheme } from "../lib/theme";
import { closeArtifacts, setArtifacts, wireArtifactEvents } from "./artifacts";
import { beginNavigation, closeChatProjectPage, closeGitHubRoom, closeProfile } from "./nav";
import { applyLook, applyStartMode } from "./look";

interface AppState {
  hostname: string;
  build: BuildInfo | null;
  settings: Settings;
  projects: Record<string, Project>;
  chatProjects: Record<string, ChatProject>; // round 9: Chat projects, no folder
  sections: Record<string, SidebarSection>; // round 11: named sections in the sidebar
  threads: Record<string, Thread>;
  providers: ProviderConfig[];
  models: ModelConfig[];
  projectUsage: Record<string, Usage>;
  playtest: Record<string, PlaytestState>;
  keyring: KeyringStatus | null; // round 14 (SPEC 30.1): where API keys are kept
  secretRequests: SecretRequest[];
  prWatches: PrWatch[];
}

export const [app, setApp] = createStore<AppState>({
  build: null,
  hostname: "",
  settings: { theme: "system", defaultModelId: null, defaultPermissionMode: "ask", autoOpenAgentThreads: true },
  projects: {},
  chatProjects: {},
  sections: {},
  threads: {},
  providers: [],
  models: [],
  projectUsage: {},
  playtest: {},
  keyring: null,
  secretRequests: [],
  prWatches: [],
});

interface UiPrefs {
  mode: Mode;
  projectId: string | null;
  sidebarOpen: boolean;
  sidebarWidth: number;
  panelOpen: boolean;
  panelWidth: number;
  collapsed: string[];
  pinnedSummary: boolean;
  projectSort: ProjectSort; // round 9: the Prosjekter menu in the sidebar
  projectGroup: ProjectGroup;
  // Round 11 (SPEC 24.6): ⋯ → Vis in the sidebar.
  showPinned: boolean;
  showProjects: boolean; // Chat: the Prosjekter section
}

export type ProjectSort = "recent" | "name" | "created";
export type ProjectGroup = "project" | "list";

const PREFS_KEY = "ad-ui";

function loadPrefs(): UiPrefs {
  const defaults: UiPrefs = { mode: "chat", projectId: null, sidebarOpen: true, sidebarWidth: 280, panelOpen: matchMedia("(min-width: 1181px)").matches, panelWidth: 420, collapsed: [], pinnedSummary: true, projectSort: "recent", projectGroup: "project", showPinned: true, showProjects: true };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") };
  } catch {
    return defaults;
  }
}

const initial = loadPrefs();
const [mode, setModeSignal] = createSignal<Mode>(initial.mode);
export { mode };
export const [projectId, setProjectIdSignal] = createSignal<string | null>(initial.projectId);
// Below 860 px the sidebar is an overlay and the panel docks above the conversation, so both
// start closed there and close when the window gets that narrow. The choices for wide windows are
// kept, and come back when the window is wide again (snapped to half a screen and back).
const narrow = matchMedia("(max-width: 860px)");
export const [sidebarOpen, setSidebarOpenSignal] = createSignal(initial.sidebarOpen && !narrow.matches);
let wideSidebar = initial.sidebarOpen;
let widePanel = initial.panelOpen;
narrow.addEventListener("change", () => {
  setSidebarOpenSignal(narrow.matches ? false : wideSidebar);
  setPanelOpenSignal(narrow.matches ? false : widePanel);
});
export const [sidebarWidth, setSidebarWidthSignal] = createSignal(initial.sidebarWidth);
export const [panelOpen, setPanelOpenSignal] = createSignal(initial.panelOpen && !narrow.matches);
export const [panelWidth, setPanelWidthSignal] = createSignal(initial.panelWidth);
export const [collapsed, setCollapsedSignal] = createSignal<string[]>(initial.collapsed);
export const [pinnedSummary, setPinnedSummarySignal] = createSignal(initial.pinnedSummary);
export const [pinnedSummaryExplicit, setPinnedSummaryExplicit] = createSignal(false);
export const [projectSort, setProjectSortSignal] = createSignal<ProjectSort>(initial.projectSort);
export const [projectGroup, setProjectGroupSignal] = createSignal<ProjectGroup>(initial.projectGroup);
export const [showPinned, setShowPinnedSignal] = createSignal(initial.showPinned);
export const [showProjects, setShowProjectsSignal] = createSignal(initial.showProjects);
export const [settingsOpen, setSettingsOpen] = createSignal<string | null>(null);
export const [folderPickerOpen, setFolderPickerOpen] = createSignal(false);

function savePrefs(): void {
  const prefs: UiPrefs = {
    mode: mode(),
    projectId: projectId(),
    sidebarOpen: narrow.matches ? wideSidebar : sidebarOpen(),
    sidebarWidth: sidebarWidth(),
    panelOpen: narrow.matches ? widePanel : panelOpen(),
    panelWidth: panelWidth(),
    collapsed: collapsed(),
    pinnedSummary: pinnedSummary(),
    projectSort: projectSort(),
    projectGroup: projectGroup(),
    showPinned: showPinned(),
    showProjects: showProjects(),
  };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Not stored this time.
  }
}

// Going to Chat or Kode, a thread or a project leaves the Artifacts room.
export function setMode(next: Mode): void {
  beginNavigation();
  batch(() => {
    closeChatProjectPage();
    closeGitHubRoom();
    closeSkills();
    closeArtifacts();
    closeProfile();
    if (next === "chat") setStudioOpen(false);
    setModeSignal(next);
  });
  savePrefs();
}

export function setProjectId(next: string | null): void {
  setProjectIdSignal(next);
  savePrefs();
}

// Round 10 (SPEC 23.9): in a wide window a hidden sidebar becomes a thin row of icons (unless
// Innstillinger → Utseende says gone). Closing, the text fades out first (styles/motion.css reads
// data-sidebar-closing), then the column narrows and the row fades in. Opening needs no wait.
let closingTimer: ReturnType<typeof setTimeout> | undefined;
export const railEnabled = () => (app.settings.sidebarCollapsed ?? "rail") === "rail";
export function setSidebarOpen(next: boolean): void {
  clearTimeout(closingTimer);
  const root = document.documentElement;
  // Whether this is a wide window's choice is read now, not after the fade: the window may be
  // narrowed meanwhile.
  const wide = !narrow.matches;
  const fadeFirst = !next && sidebarOpen() && wide && railEnabled() && !motionReduced();
  const apply = () => {
    root.removeAttribute("data-sidebar-closing");
    if (wide) wideSidebar = next;
    setSidebarOpenSignal(next);
    savePrefs();
  };
  if (!fadeFirst) return apply();
  root.setAttribute("data-sidebar-closing", "");
  closingTimer = setTimeout(apply, 110);
}
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const motionReduced = () => reducedMotion.matches || document.documentElement.dataset.motion === "reduce";

export function setSidebarWidth(next: number): void {
  setSidebarWidthSignal(next);
  savePrefs();
}

export function setPanelOpen(next: boolean): void {
  setPanelOpenSignal(next);
  if (!narrow.matches) widePanel = next;
  savePrefs();
}

export function setPanelWidth(next: number): void {
  setPanelWidthSignal(next);
  savePrefs();
}

export function setPinnedSummary(next: boolean): void {
  setPinnedSummaryExplicit(next);
  setPinnedSummarySignal(next);
  savePrefs();
}

export function toggleCollapsed(id: string): void {
  setCollapsedSignal(collapsed().includes(id) ? collapsed().filter((c) => c !== id) : [...collapsed(), id]);
  savePrefs();
}

// Fold sammen alle / Fold ut alle in the sidebar: the given ids all folded, or none of them.
export function setAllCollapsed(ids: string[], fold: boolean): void {
  const rest = collapsed().filter((c) => !ids.includes(c));
  setCollapsedSignal(fold ? [...rest, ...ids] : rest);
  savePrefs();
}

export const effectiveProjectOrder = createMemo<ProjectOrder>(() => app.settings.projectOrder ?? projectSort() ?? "recent");

export function setProjectSort(next: ProjectSort): void {
  setProjectSortSignal(next);
  savePrefs();
  if (app.settings.projectOrder !== next) void saveSettings({ projectOrder: next }).catch(report);
}

export function setProjectGroup(next: ProjectGroup): void {
  setProjectGroupSignal(next);
  savePrefs();
}

export function setShowPinned(next: boolean): void {
  setShowPinnedSignal(next);
  savePrefs();
}

export function setShowProjects(next: boolean): void {
  setShowProjectsSignal(next);
  savePrefs();
}

// Kode without a project: Denne datamaskinen (round 9). Its threads have no folder and no tools.
export const LOCAL_SCOPE = "local";

export function codeScope(project: string | null): string {
  return project ?? LOCAL_SCOPE;
}

export function scopeOf(thread: Pick<Thread, "projectId" | "mode">): string {
  return thread.mode === "code" ? codeScope(thread.projectId) : "chat";
}

export function projectOfScope(key: string): string | null {
  return key === "chat" || key === LOCAL_SCOPE ? null : key;
}

export const scope = createMemo(() => mode() === "code" ? codeScope(projectId()) : "chat");
export const currentProject = createMemo(() => {
  const id = projectId();
  return id ? app.projects[id] : undefined;
});

// Threads for lists: the sidebars, the palette and the notifications. A temporary chat is not in
// the history, so it is never listed; it is only seen in the pane that shows it.
// Round 10 (SPEC 23.8): a thread without its first message has no title anywhere: it is not listed,
// and the top bar and the pane show none. The server's placeholder title is UNTITLED; screen
// readers get «Tom tråd» where a name is needed.
export const UNTITLED = "Ny tråd";
export const emptyThreadName = () => t("Tom tråd");
export const untitled = (t: Thread | undefined | null): boolean => !t || t.title === UNTITLED;
export const listed = (t: Thread | undefined): t is Thread => !!t && !t.temporary && !untitled(t);

function sortByProjectOrder<T extends { name: string; createdAt: number; lastUsedAt: number }>(items: T[], order: ProjectOrder): T[] {
  const list = [...items];
  if (order === "name") return list.sort((a, b) => a.name.localeCompare(b.name, language(), { sensitivity: "base" }) || b.lastUsedAt - a.lastUsedAt);
  if (order === "created") return list.sort((a, b) => b.createdAt - a.createdAt || b.lastUsedAt - a.lastUsedAt);
  return list.sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.createdAt - a.createdAt);
}

// v1.3.0: archived projects are left out of the sidebar and the pickers; Innstillinger → Prosjekter
// lists them all (allProjects), so they can be restored.
export const sortedProjects = createMemo(() => sortByProjectOrder(Object.values(app.projects).filter((p): p is Project => !!p && !p.archived), effectiveProjectOrder()));
export const allProjects = createMemo(() => sortByProjectOrder(Object.values(app.projects).filter((p): p is Project => !!p), effectiveProjectOrder()));
// Sections of the mode shown, in their order (round 11).
export const sectionsFor = (m: Mode) => Object.values(app.sections).filter((s): s is SidebarSection => !!s && s.mode === m).sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
export const sortedChatProjects = createMemo(() => sortByProjectOrder(Object.values(app.chatProjects).filter(Boolean), effectiveProjectOrder()));

export function modelDisplayName(model: ModelConfig): string {
  return model.id === "mock-demo" ? t("Demo-modell (uten API)") : model.name;
}

export function modelName(id: string | null | undefined): string {
  const model = modelFor(id);
  return model ? modelDisplayName(model) : t("Ingen modell");
}

export function modelFor(id: string | null | undefined): ModelConfig | undefined {
  return app.models.find((m) => m.id === (id ?? app.settings.defaultModelId));
}

// Toasts

export interface Toast {
  id: number;
  text: string;
  kind: "error" | "info";
  action?: { label: string; run: () => void }; // a button in the toast, e.g. Åpne
}

const [toasts, setToasts] = createSignal<Toast[]>([]);
export { toasts };
let nextToast = 1;

// Each toast goes by itself after a while. The time stands still while the pointer or the focus is
// on it, so a toast being read or used is not pulled away; a toast with a button stays longer.
const toastTimers = new Map<number, { left: number; started: number; handle: ReturnType<typeof setTimeout> | null }>();

export function dismissToast(id: number): void {
  const timer = toastTimers.get(id);
  if (timer?.handle) clearTimeout(timer.handle);
  toastTimers.delete(id);
  setToasts(toasts().filter((t) => t.id !== id));
}

export function pauseToast(id: number): void {
  const timer = toastTimers.get(id);
  if (!timer?.handle) return;
  clearTimeout(timer.handle);
  timer.handle = null;
  timer.left -= Date.now() - timer.started;
}

export function resumeToast(id: number): void {
  const timer = toastTimers.get(id);
  if (!timer || timer.handle) return;
  timer.started = Date.now();
  // Some time to finish reading after the pointer leaves.
  timer.handle = setTimeout(() => dismissToast(id), Math.max(2000, timer.left));
}

export function toast(text: string, kind: Toast["kind"] = "error", action?: Toast["action"]): void {
  // Some callers toast the error text themselves; while the banner shows, it says this already.
  if (text === offlineMessage() && connection() === "offline") return;
  const id = nextToast++;
  const next = [...toasts().slice(-3), { id, text, kind, action }];
  for (const old of toasts()) if (!next.includes(old)) dismissToast(old.id);
  setToasts(next);
  const left = action ? 20_000 : kind === "error" ? 8000 : 4000;
  toastTimers.set(id, { left, started: Date.now(), handle: setTimeout(() => dismissToast(id), left) });
}

// No contact with the server: the banner at the top already says so while the connection is down,
// so no toast repeats it (it would also cover the panel's tabs). A request that fails while the
// socket still looks fine waits a moment: if the socket goes down too, the banner says it.
export function report(err: unknown): void {
  const message = (err as Error)?.message || t("Noe gikk galt");
  if (err instanceof ApiError && err.status === 0) {
    if (connection() !== "online") return;
    setTimeout(() => {
      if (connection() === "online" && !toasts().some((t) => t.text === message)) toast(message);
    }, 1500);
    return;
  }
  toast(message);
}

// Boot

let receivedSecretRequests = false;

let prWatchRevision = 0;

export function updatePrWatchFromResponse(revision: number, id: string, watch?: PrWatch): void {
  if (prWatchRevision !== revision) return;
  setApp("prWatches", reconcile([...app.prWatches.filter(item => item.id !== id), ...(watch ? [watch] : [])]));
}
export const currentPrWatchRevision = () => prWatchRevision;

export function applyBootstrap(boot: Bootstrap): void {
  if(boot.uiMods)setUiMods(boot.uiMods);
  if (boot.mcp) setMcpState(boot.mcp);
  // Each socket starts with a current snapshot. An HTTP response can arrive after a newer update.
  if (!receivedSecretRequests) setApp("secretRequests", reconcile(boot.secretRequests ?? []));
  if (!prWatchRevision) setApp("prWatches", reconcile(boot.prWatches ?? []));
  setApp({
    build: boot.build,
    hostname: boot.hostname?.trim() ?? "",
    settings: boot.settings,
    projects: Object.fromEntries(boot.projects.map((p) => [p.id, p])),
    chatProjects: Object.fromEntries((boot.chatProjects ?? []).map((p) => [p.id, p])),
    sections: Object.fromEntries((boot.sections ?? []).map((s) => [s.id, s])),
    providers: boot.providers,
    models: boot.models,
    keyring: boot.keyring ?? null,
  });
  setApp("threads", reconcile(Object.fromEntries(boot.threads.filter(isDirectThread).map((t) => [t.id, t]))));
  setArtifacts(boot.artifacts ?? []);
  setTheme(boot.settings.theme);
  applyLook(boot.settings);
  applyAppIcon(boot.settings.appIcon);
  applyStartMode(boot.settings);
  if (projectId() && !app.projects[projectId()!]) setProjectId(boot.projects[0]?.id ?? null);
}

export function wireServerEvents(): void {
  on("pr-watch.changed", ({ watches, activity }) => {
    prWatchRevision++;
    setApp("prWatches", reconcile(watches));
    if (activity) toast(prWatchMessage(activity), "info");
  });
  on("secret.requests", ({ requests }) => {
    receivedSecretRequests = true;
    setApp("secretRequests", reconcile(requests));
  });
  on("thread.changed", ({ thread }) => {
    if (!isDirectThread(thread)) return;
    if (app.threads[thread.id]) setApp("threads", thread.id, reconcile(thread));
    else setApp("threads", thread.id, thread);
  });
  on("thread.deleted", ({ threadId }) => setApp("threads", threadId, undefined!));
  // reconcile, so folderMissing that goes away is gone here too.
  on("project.changed", ({ project }) => setApp("projects", project.id, reconcile(project)));
  on("chat-project.changed", ({ project }) => setApp("chatProjects", project.id, project));
  on("chat-project.deleted", ({ projectId: id }) => setApp("chatProjects", id, undefined!));
  on("section.changed", ({ section }) => setApp("sections", section.id, section));
  on("section.deleted", ({ sectionId }) => setApp("sections", sectionId, undefined!));
  on("project.deleted", ({ projectId: id }) => {
    setApp("projects", id, undefined!);
    if (projectId() === id) setProjectId(Object.keys(app.projects)[0] ?? null);
  });
  on("project.usage", ({ projectId: id, usage }) => setApp("projectUsage", id, usage));
  on("playtest.state", ({ state }) => setApp("playtest", state.projectId, state));
  on("settings.changed", ({ settings, providers, models }) => {
    setApp("settings", reconcile(settings));
    setApp("providers", reconcile(providers, { key: "id" }));
    setApp("models", reconcile(models, { key: "id" }));
    setTheme(settings.theme);
    applyLook(settings);
    applyAppIcon(settings.appIcon);
  });
  on("keyring.changed", ({ keyring }) => setApp("keyring", keyring));
  on("error", ({ message }) => toast(lookupMessage(message)));
  wireArtifactEvents();
  startSocket();
}

// Actions shared by several components.

export async function createProject(folder: string, name?: string): Promise<Project> {
  const project = await post<Project>("/api/projects", { name: name ?? "", path: folder });
  setApp("projects", project.id, project);
  return project;
}

// Round 9: a project read again, so a folder that was moved or deleted since is seen now.
export async function refreshProject(id: string): Promise<void> {
  try {
    const fresh = await get<Project>(`/api/projects/${id}`);
    if (app.projects[id]) setApp("projects", id, reconcile(fresh));
  } catch {
    // Gone or offline: the events say what happened.
  }
}

export async function relinkProject(id: string, folder: string): Promise<Project> {
  const project = await post<Project>(`/api/projects/${id}/relink`, { path: folder });
  setApp("projects", project.id, reconcile(project));
  return project;
}

export async function createChatProject(name: string): Promise<ChatProject> {
  const project = await post<ChatProject>("/api/chat-projects", { name });
  setApp("chatProjects", project.id, project);
  return project;
}

// Sections in the sidebar (round 11). Deleting one leaves its threads where they were before.
export async function createSection(name: string, m: Mode): Promise<SidebarSection> {
  const section = await post<SidebarSection>("/api/sections", { name, mode: m });
  setApp("sections", section.id, section);
  return section;
}

export async function moveToSection(threadId: string, sectionId: string | null): Promise<void> {
  await patch(`/api/threads/${threadId}`, { sectionId });
}

export async function renameThread(id: string, title: string): Promise<void> {
  await patch(`/api/threads/${id}`, { title });
}

export async function archiveThread(id: string, archived: boolean): Promise<void> {
  await patch(`/api/threads/${id}`, { archived });
}

export async function deleteThread(id: string): Promise<void> {
  await del(`/api/threads/${id}`);
}

export async function loadProjectUsage(id: string): Promise<void> {
  if (app.projectUsage[id]) return;
  setApp("projectUsage", id, await get<Usage>(`/api/projects/${id}/usage`));
}

export async function loadPlaytest(id: string): Promise<void> {
  if (app.playtest[id]) return;
  setApp("playtest", id, await get<PlaytestState>(`/api/projects/${id}/playtest`));
}

export async function saveSettings(patchValue: Partial<Settings>): Promise<void> {
  setApp("settings", patchValue);
  if (patchValue.theme) setTheme(patchValue.theme);
  applyLook({ ...app.settings });
  await patch("/api/settings", patchValue);
}
