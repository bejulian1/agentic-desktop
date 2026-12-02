// Going to a thread. The model loads first, so the old content stays up until the new content can
// be shown in one go: no spinner and no blank frame for local data.
import { batch, createEffect, createRoot, createSignal } from "solid-js";
import type { GitWorkspaceState, Project, Thread } from "../../../shared/protocol";
import { get, post } from "../lib/api";
import { app, codeScope, projectOfScope, refreshProject, report, scope, scopeOf, setApp, setMode, setProjectId } from "./app";
import { gridFor, peekGrid } from "./grid";
import { openGitWorkspace } from "../ui/dialog-state";
import { loadModel, peekModel } from "./thread-model";
import { markSeen } from "./home";
import { beginNavigation, currentNavigationGeneration, showChatProjectPage } from "./nav";
import { focusDetachedWindow } from "./windows";
import { chooseWorkspace, isAcpWorkspace, preferredExternal, threadInWorkspace, threadWorkspaceKind } from "./workspace-kind";
import { t } from "../lib/i18n";
import { clearDraftEnvironment, draftEnvironment, prepareDraftWorktree } from "./acp-draft";

export function preloadThread(id: string): void {
  if (!peekModel(id)) void loadModel(id).catch(() => undefined);
}

// Each open is numbered. Loading takes a moment, so two quick clicks can come back in the wrong
// order: only the newest may change the view, or a pane jumps back to the thread clicked first.
export function cancelPendingThreadOpen(): void { beginNavigation(); }

export async function openThread(thread: Thread): Promise<void> {
  if (!threadInWorkspace(thread)) {
    try {
      if (!(await chooseWorkspace(threadWorkspaceKind(thread)))) return;
    } catch (error) {
      report(error);
      return;
    }
  }
  const seq = beginNavigation();
  try {
    await loadModel(thread.id);
  } catch (err) {
    if (seq === currentNavigationGeneration()) report(err);
    return;
  }
  const target = scopeOf(thread);
  const grid = gridFor(target);
  await grid.loaded;
  if (seq !== currentNavigationGeneration()) return;
  markSeen(thread.id, true);
  if (focusDetachedWindow(grid, thread.id)) return;
  batch(() => {
    showScope(target);
    grid.open(thread.id);
  });
  // Was the folder moved or deleted since the app started? The bar above the field says so.
  if (thread.projectId) void refreshProject(thread.projectId);
}

// Opening a project is navigation, without selecting an empty pane or making a blank thread.
export function openChatProject(id: string): void {
  if (isAcpWorkspace() || !app.chatProjects[id]) return;
  cancelPendingThreadOpen();
  batch(() => {
    setMode("chat");
    showChatProjectPage(id);
  });
}

export function switchProject(id: string): void {
  cancelPendingThreadOpen();
  batch(() => showScope(id));
  void refreshProject(id);
}

// Chat, Kode in a project, or Kode on Denne datamaskinen.
function showScope(key: string): void {
  if (key === "chat") return setMode("chat");
  setProjectId(projectOfScope(key));
  setMode("code");
}

// projectId null is Chat, or Kode without a project (Denne datamaskinen) with code.
export async function newThreadIn(projectId: string | null, code = false, chatProjectId: string | null = null): Promise<void> {
  // v1.3.0: a project set to start new threads in a new worktree asks for the branch first; the
  // worktree opens as its own project, where the new thread then starts.
  if (projectId && app.projects[projectId]?.defaultWorkspaceMode === "worktree" && !app.projects[projectId]?.folderMissing) {
    openGitWorkspace(projectId, true);
    return;
  }
  const seq = beginNavigation(); // A thread still loading must not take the pane back afterwards.
  const key = projectId || code || isAcpWorkspace() ? codeScope(projectId) : "chat";
  const grid = gridFor(key);
  await grid.loaded;
  if (seq !== currentNavigationGeneration()) return;
  // An empty pane is a thread waiting for its first message. It is created when that is sent.
  batch(() => {
    const empty = grid.panes().find((p) => !p.threadId());
    if (empty) grid.focus(empty.id);
    else grid.setThread(grid.focused(), null);
    if (key === "chat") bindChatProject(grid.focused(), chatProjectId);
    showScope(key);
  });
}

export async function createThreadFor(projectId: string | null, modelId: string | null, options: { code?: boolean; engineId?: string; planMode?: boolean; chatProjectId?: string | null; sideOf?: string; chatTools?: Thread["chatTools"]; title?: string } = {}): Promise<Thread> {
  const acp = options.engineId ? options.engineId !== "direct" : isAcpWorkspace();
  const selected = acp && !options.engineId ? preferredExternal() : undefined;
  const engineId = options.engineId ?? selected?.engineId;
  if (acp && !projectId) throw new Error(t("Velg et prosjekt for å starte en agenttråd."));
  if (acp && !engineId) throw new Error(t("Sett opp agenter i Innstillinger"));

  const sourceScope = codeScope(projectId, "acp");
  // The first send supplies an engine explicitly and runs from the focused draft pane.
  const sourceGrid = acp && options.engineId && !options.sideOf && scope() === sourceScope ? peekGrid(sourceScope) : undefined;
  const sourcePane = sourceGrid?.panes().find((pane) => pane.id === sourceGrid.focused() && !pane.threadId());
  const environment = sourcePane ? draftEnvironment(sourcePane.id) : "local";
  const navigation = currentNavigationGeneration();
  let targetProjectId = projectId;
  if (projectId && environment !== "local") {
    const apiPath = `/api/projects/${projectId}/git/workspace`;
    // Let the composer report the server error and restore the first message if Git rejects it.
    targetProjectId = await prepareDraftWorktree(environment, async () => {
      const { branch: base } = await get<GitWorkspaceState>(apiPath);
      const { project } = await post<{ project: Project }>(`/api/projects/${projectId}/git/worktrees`, {
        branch: environment.worktree.trim(), base: base ?? "HEAD", existing: false,
      });
      if (!app.projects[project.id]) setApp("projects", project.id, project);
      return project.id;
    });
  }

  const thread = await post<Thread>("/api/threads", {
    projectId: targetProjectId,
    mode: projectId || options.code || acp ? "code" : "chat",
    engineId,
    modelId: modelId ?? selected?.modelId ?? undefined,
    title: options.title,
    ...(options.planMode ? { planMode: true } : {}),
    sideOf: options.sideOf,
    chatTools: options.chatTools,
    ...(options.chatProjectId ? { chatProjectId: options.chatProjectId } : {}),
  });
  if (environment === "local" || !sourceGrid || !sourcePane) {
    await loadModel(thread.id, thread.mode === "code");
    return thread;
  }

  if (draftEnvironment(sourcePane.id) === environment) clearDraftEnvironment(sourcePane.id);
  if (!app.threads[thread.id]) setApp("threads", thread.id, thread);
  await loadModel(thread.id, true).catch(report);

  // The composer transfers edits entered during creation before it binds the new thread.
  // Once it has done that, place the thread in the grid for the worktree project.
  createRoot((dispose) => {
    createEffect(() => {
      const current = sourceGrid.panes().find((pane) => pane.id === sourcePane.id)?.threadId();
      if (current === null && scope() === sourceScope) return;
      dispose();
      if (current !== thread.id) return;
      queueMicrotask(() => {
        sourceGrid.clearThread(thread.id);
        if (sourceGrid.focused() === sourcePane.id && navigation === currentNavigationGeneration()) {
          void openThread(thread).catch(report);
        }
      });
    });
  });
  return thread;
}

// Round 9: a new chat in a Chat project. The empty pane remembers the project until its first
// message makes the thread there.
const [paneChatProjects, setPaneChatProjects] = createSignal<Record<string, string>>({});
export const chatProjectFor = (paneId: string): string | null => {
  const id = paneChatProjects()[paneId];
  return id && app.chatProjects[id] ? id : null;
};

export async function newChatIn(chatProjectId: string | null): Promise<void> {
  if (!chatProjectId) return newThreadIn(null);
  openChatProject(chatProjectId);
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="chat-project-page"] textarea')?.focus({ preventScroll: true }));
}

function bindChatProject(paneId: string, chatProjectId: string | null): void {
  const current = paneChatProjects();
  if ((current[paneId] ?? null) === chatProjectId) return;
  const next = { ...current };
  if (chatProjectId) next[paneId] = chatProjectId;
  else delete next[paneId];
  setPaneChatProjects(next);
}
