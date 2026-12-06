import { lookupMessage, plural, t } from "../lib/i18n";
import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { createMutable } from "solid-js/store";
import type { ChangedFile, EditableFile, FileEntry, MentionItem, ProjectSearchMatch } from "../../../shared/protocol";
import { ApiError, get, post, put } from "../lib/api";
import { lineDiff } from "../lib/diff";
import { on, onOpen, send as socketSend } from "../lib/socket";
import { app, refreshProject, scope as appScope, toast } from "../state/app";
import { deliverToComposer, formatCodeCitation } from "../state/composer-delivery";
import { gridFor } from "../state/grid";
import { fileRequest, noteRecentFile, registerOpenedFile } from "../state/nav";
import { setStudioAgentOpen, setStudioMobileView, setStudioTool } from "../state/studio";
import { currentFileActivity, loadModel, peekModel, retainModel, type ThreadModel } from "../state/thread-model";
import { FileTreeEntry } from "../panels/FileTree";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { FolderMissingBar } from "../ui/FolderMissingBar";
import { confirmDialog } from "../ui/dialogs";
import { IconClose, IconDiff, IconFile, IconFolder, IconHelp, IconPlus, IconQuote, IconSearch } from "../ui/icons";
import type { StudioCodeSelection, StudioEditor, StudioEditorSession, StudioFindResult } from "./editor";
import { ProjectSearch } from "./ProjectSearch";
import { QuickOpen } from "./QuickOpen";
import "../styles/response-selection.css";
import "./files.css";

interface BufferFile {
  file: EditableFile;
  text: string;
  session?: StudioEditorSession;
  conflict?: EditableFile | "missing";
  conflictKept?: boolean;
  saving: boolean;
  refreshAfterSave?: boolean;
  request: number;
  error?: string;
}

interface ProjectBuffers {
  projectId: string;
  root: string;
  buffers: Map<string, BufferFile>;
  selected: string | null;
  expanded: Set<string>;
  recent: string[];
  used: number;
}

// The lines the agent's last write changed in one file, for the marks and «Agenten endret N linjer».
interface AgentDiff { path: string; lines: number[]; count: number; first: number }

const projects = new Map<string, ProjectBuffers>();
const MAX_PROJECTS = 8;
const MAX_TABS = 24;
const MAX_BUFFERS = 48;
const MAX_RECENT = 20;
// Siter takes at most this much code; the editor module says the same, but is loaded on demand.
const MAX_CITE = 64_000;
const FILE_TOOLS = ["write_file", "edit_file"];
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const normalizeText = (text: string | null) => (text ?? "").replace(/\r\n/g, "\n");
const dirty = (file: BufferFile) => file.text !== normalizeText(file.file.text);
const totalBuffers = () => [...projects.values()].reduce((n, project) => n + project.buffers.size, 0);
const anyDirty = () => [...projects.values()].some((project) => [...project.buffers.values()].some(dirty));

window.addEventListener("beforeunload", (event) => {
  if (anyDirty()) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function projectBuffers(id: string, root: string): ProjectBuffers {
  const key = JSON.stringify([id, root]);
  let cached = projects.get(key);
  if (!cached) {
    if (projects.size >= MAX_PROJECTS) {
      const old = [...projects].filter(([, p]) => ![...p.buffers.values()].some(dirty)).sort((a, b) => a[1].used - b[1].used)[0];
      if (old) projects.delete(old[0]);
    }
    cached = { projectId: id, root, buffers: new Map(), selected: null, expanded: new Set(), recent: [], used: Date.now() };
    // An empty excess project is not retained; the global buffer cap still applies before opening.
    projects.set(key, cached);
  }
  cached.used = Date.now();
  return cached;
}

interface StudioFilesProps { projectId: string; threadId: () => string | null; active?: () => boolean }

export default function StudioFiles(props: StudioFilesProps) {
  const identity = () => JSON.stringify([props.projectId, app.projects[props.projectId]?.path ?? ""]);
  return (
    <Show when={identity()} keyed>
      {(key) => {
        const [projectId, rootPath] = JSON.parse(key) as [string, string];
        return <StudioFilesRoot projectId={projectId} rootPath={rootPath} threadId={props.threadId} active={props.active} />;
      }}
    </Show>
  );
}

function StudioFilesRoot(props: StudioFilesProps & { rootPath: string }) {
  const cache = projectBuffers(props.projectId, props.rootPath);
  const project = () => app.projects[props.projectId];
  const folderMissing = () => !!project()?.folderMissing;

  const [revision, setRevision] = createSignal(0);
  const [expanded, setExpanded] = createSignal(new Set(cache.expanded));
  const [treeVersion, setTreeVersion] = createSignal(0);
  const [selected, setSelected] = createSignal(cache.selected);
  const [treeOpen, setTreeOpen] = createSignal(matchMedia("(min-width: 900px)").matches);
  const [filter, setFilter] = createSignal("");
  const [found, setFound] = createSignal<MentionItem[]>([]);
  const [error, setError] = createSignal("");
  const [loading, setLoading] = createSignal<string | null>(null);
  const [creating, setCreating] = createSignal(false);
  const [newPath, setNewPath] = createSignal("");
  const [newBusy, setNewBusy] = createSignal(false);
  const [follow, setFollow] = createSignal(true);
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [searchResult, setSearchResult] = createSignal<StudioFindResult | null>(null);
  const [cursor, setCursor] = createSignal({ line: 1, column: 1 });
  const [compare, setCompare] = createSignal(false);
  const [savedNote, setSavedNote] = createSignal("");
  const [sideMode, setSideMode] = createSignal<"files" | "search">("files");
  const [quickOpen, setQuickOpen] = createSignal(false);
  const [codeSel, setCodeSel] = createSignal<StudioCodeSelection | null>(null);
  const [agentDiffs, setAgentDiffs] = createSignal<Record<string, AgentDiff>>({});
  const agentDiff = () => {
    const path = selected();
    return path ? agentDiffs()[path] ?? null : null;
  };

  const dirs = new Map<string, FileEntry[]>();
  const dirRequests = new Map<string, number>();
  let alive = true;
  let request = 0;
  let searchRequest = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  let host!: HTMLDivElement;
  let tabsEl!: HTMLDivElement;
  let searchInput!: HTMLInputElement;
  let projectSearchInput: HTMLInputElement | undefined;
  let codeBar: HTMLDivElement | undefined;
  // Applied when the editor for that file is mounted: a search hit's line, or the agent's first change.
  let pendingJump: { path: string; line: number; column: number } | null = null;
  let scrollToAgentChange: string | null = null;
  let pendingFocus: string | null = null;
  let suppressAutoFocus = false;
  let newInput!: HTMLInputElement;
  let newFileButton: HTMLButtonElement | undefined;
  let editor: StudioEditor | undefined;
  let editorPath: string | null = null;
  let editorGeneration = 0;

  const active = () => props.active?.() !== false;
  const touch = () => { if (alive) setRevision((v) => v + 1); };
  const buffers = () => { revision(); return [...cache.buffers.keys()]; };
  const current = createMemo(() => { revision(); return cache.buffers.get(selected() ?? "") ?? null; });

  const [model, setModel] = createSignal<ThreadModel | undefined>();
  createEffect(() => {
    const id = props.threadId();
    const thread = id ? app.threads[id] : undefined;
    let retained: (() => void) | undefined;
    let valid = true;
    setModel(undefined);
    if (active() && id && thread?.mode === "code" && thread.projectId === props.projectId) {
      const accept = (value: ThreadModel) => { if (valid) { retained = retainModel(value); setModel(value); } };
      const ready = peekModel(id);
      if (ready) accept(ready);
      else void loadModel(id, true).then(accept).catch(() => undefined);
    }
    onCleanup(() => { valid = false; retained?.(); });
  });

  const working = createMemo(() => currentFileActivity(model()?.activity() ?? null));
  const workingPath = createMemo(() => {
    const raw = working()?.path;
    if (!raw) return null;
    const root = project()?.path.replace(/\/$/, "");
    if (raw.startsWith("/")) return root && raw.startsWith(root + "/") ? raw.slice(root.length + 1) : null;
    const parts: string[] = [];
    for (const part of raw.split("/")) {
      if (part === "..") { if (!parts.length) return null; parts.pop(); }
      else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/") || null;
  });

  // The file the agent is writing right now (write_file / edit_file), for «Agenten redigerer…».
  const editing = createMemo(() => {
    const task = working();
    const path = workingPath();
    // Waiting for approval counts too: Studio shows the file before the user allows the write.
    return task && path && FILE_TOOLS.includes(task.tool ?? "") && ["pending", "awaiting-approval", "running"].includes(task.status) ? path : null;
  });
  // Credit at most one disk change per agent file task, and only while the task is active or just finished.
  const creditedTasks = new Set<string>();
  const followedTasks = new Set<string>();
  let lastFinishedTask: { id: string; path: string; at: number } | null = null;
  const AGENT_CREDIT_WINDOW_MS = 10_000;
  const taskEligibleForPath = (task: ReturnType<typeof working>, path: string, seen: Set<string>) => {
    if (!task || !FILE_TOOLS.includes(task.tool ?? "") || workingPath() !== path) return false;
    if (seen.has(task.id) || ["error", "denied", "cancelled"].includes(task.status)) return false;
    if (["pending", "awaiting-approval", "running"].includes(task.status)) return true;
    return task.status === "done" && lastFinishedTask?.id === task.id && Date.now() - lastFinishedTask.at < AGENT_CREDIT_WINDOW_MS;
  };
  const claimAgentWrite = (path: string) => {
    const task = working();
    if (!taskEligibleForPath(task, path, creditedTasks)) return false;
    creditedTasks.add(task!.id);
    return true;
  };

  // Show the same non-reverted thread diff counts (+N -M) as the Files panel.
  const changes = createMemo(() => {
    const files = new Map<string, ChangedFile>();
    for (const row of model()?.changes() ?? []) {
      row.rev();
      if (!row.reverted) for (const file of row.files) files.set(file.path, file);
    }
    return files;
  });

  const listing = (path: string) => { treeVersion(); return dirs.get(path); };
  async function loadDir(path: string) {
    if (folderMissing()) return;
    const generation = (dirRequests.get(path) ?? 0) + 1;
    dirRequests.set(path, generation);
    try {
      const entries = await get<FileEntry[]>(`/api/projects/${props.projectId}/tree?path=${encodeURIComponent(path)}`);
      if (!alive || dirRequests.get(path) !== generation) return;
      dirs.set(path, entries);
      setTreeVersion((v) => v + 1);
    } catch (err) {
      if (!alive || dirRequests.get(path) !== generation) return;
      if (path === ".") {
        setError((err as Error).message);
        void refreshProject(props.projectId);
      }
      dirs.delete(path);
      setTreeVersion((v) => v + 1);
    }
  }

  function select(path: string) {
    cache.recent = [path, ...cache.recent.filter((p) => p !== path)].slice(0, MAX_RECENT);
    cache.selected = path;
    setSelected(path);
    setCompare(false);
    setSearchOpen(false);
    setSearchResult(null);
  }

  function expandTo(path: string) {
    const next = new Set(expanded());
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      next.add(dir);
      void loadDir(dir);
    }
    cache.expanded = next;
    setExpanded(next);
  }

  async function openFile(path: string, focus = true, options: { quiet?: boolean; agentWrite?: boolean; preserveFocus?: boolean } = {}): Promise<boolean> {
    if (cache.buffers.has(path)) {
      if (focus) {
        if (options.preserveFocus) suppressAutoFocus = true;
        select(path);
      }
      return true;
    }
    if (folderMissing()) return false;
    if (cache.buffers.size >= MAX_TABS || totalBuffers() >= MAX_BUFFERS) {
      setError(t("Lagre og lukk noen faner før du åpner flere filer."));
      return false;
    }
    const generation = focus ? ++request : request;
    if (focus) setLoading(path);
    setError("");
    try {
      const file = await get<EditableFile>(`/api/projects/${props.projectId}/file/edit?path=${encodeURIComponent(path)}`);
      if (!alive || (focus && request !== generation)) return false;
      if (!cache.buffers.has(path)) {
        cache.buffers.set(path, createMutable({ file, text: normalizeText(file.text), saving: false, request: 0 }));
        // Mark all lines only when write_file created a new file; if it rewrote an existing file
        // that was never open in Studio, we have no prior buffer to diff accurately.
        const changed = changes().get(path);
        if (options.agentWrite && typeof file.text === "string" && (!changed || changed.change === "added")) {
          noteAgentChange(path, "", normalizeText(file.text));
        }
      }
      noteRecentFile(props.projectId, path);
      expandTo(path);
      touch();
      if (focus) {
        if (options.preserveFocus) suppressAutoFocus = true;
        select(path);
      }
      return true;
    } catch (err) {
      if (alive && !options.quiet && (!focus || request === generation)) setError((err as Error).message);
      return false;
    } finally {
      if (alive && focus && request === generation) setLoading(null);
    }
  }

  // Marks the lines the agent changed, and (when following) scrolls to the first one. Pure
  // deletions mark nothing but still say how many lines went, and scroll to where they were.
  function noteAgentChange(path: string, before: string, after: string) {
    const { lines } = lineDiff(before, after);
    const added = lines.flatMap((line) => (line.kind === "add" && line.newLine ? [line.newLine] : []));
    const removed = lines.filter((line) => line.kind === "del").length;
    if (!added.length && !removed) return;
    const deletedAt = lines.findIndex((line) => line.kind === "del");
    const first = added[0] ?? lines.slice(deletedAt).find((line) => line.newLine)?.newLine ?? Math.max(1, after.split("\n").length);
    const diff = { path, lines: added, count: added.length || removed, first };
    setAgentDiffs((prev) => ({ ...prev, [path]: diff }));
    if (editor && editorPath === path) {
      editor.highlightAgentLines(diff.lines);
      if (follow()) editor.goToLine(diff.first);
    } else {
      scrollToAgentChange = follow() ? path : null;
    }
  }

  function clearAgentDiff(path = selected()) {
    if (!path) return;
    if (editorPath === path) editor?.highlightAgentLines([]);
    if (scrollToAgentChange === path) scrollToAgentChange = null;
    setAgentDiffs((prev) => {
      if (!(path in prev)) return prev;
      const next = { ...prev };
      delete next[path];
      return next;
    });
  }

  // Search hits open the file at the line; the editor may still be on its way.
  async function openAt(match: ProjectSearchMatch) {
    pendingJump = { path: match.path, line: match.line, column: match.column };
    const opened = await openFile(match.path);
    if (!opened) {
      if (pendingJump?.path === match.path) pendingJump = null;
      return;
    }
    if (alive && editor && editorPath === match.path && pendingJump?.path === match.path) {
      editor.goToLine(match.line, match.column, true);
      pendingJump = null;
    }
  }

  function toggleDir(path: string) {
    const next = new Set(expanded());
    if (next.has(path)) next.delete(path);
    else { next.add(path); void loadDir(path); }
    cache.expanded = next;
    setExpanded(next);
  }

  async function refreshBuffer(path: string) {
    if (folderMissing()) return;
    const file = cache.buffers.get(path);
    if (!file) return;
    if (file.saving) { file.refreshAfterSave = true; return; }
    const generation = ++file.request;
    try {
      const disk = await get<EditableFile>(`/api/projects/${props.projectId}/file/edit?path=${encodeURIComponent(path)}`);
      if (!alive || cache.buffers.get(path) !== file || file.request !== generation) return;
      if (file.file.hash === disk.hash) {
        file.conflict = undefined;
        file.conflictKept = false;
        file.error = undefined;
        touch();
        return;
      }
      if (dirty(file)) {
        file.conflict = disk;
        file.conflictKept = false;
      } else {
        const before = file.text;
        batch(() => {
          file.text = normalizeText(disk.text);
          file.conflict = undefined;
          file.error = undefined;
          file.session = undefined;
          if (editorPath === path) editor?.replace(file.text);
          file.file = disk;
        });
        if (before !== file.text) {
          if (claimAgentWrite(path)) noteAgentChange(path, before, file.text);
          else clearAgentDiff(path);
        }
      }
      touch();
    } catch (err) {
      if (!alive || cache.buffers.get(path) !== file || file.request !== generation) return;
      if (err instanceof ApiError && err.status === 404) {
        file.conflict = "missing";
        file.error = t("Filen finnes ikke lenger på disken. Utkastet ditt er beholdt.");
      } else {
        file.error = (err as Error).message;
      }
      touch();
    }
  }

  function flashSaved(message = t("Lagret")) {
    clearTimeout(savedTimer);
    setSavedNote(message);
    savedTimer = setTimeout(() => { if (alive) setSavedNote(""); }, 1800);
  }

  async function save(path = selected()) {
    const file = path ? cache.buffers.get(path) : undefined;
    if (!path || !file || file.saving || !file.file.editable || !dirty(file)) return;
    if (file.conflict) { file.conflictKept = false; touch(); return; }
    const text = file.text;
    file.request++;
    file.saving = true;
    file.error = undefined;
    touch();
    try {
      const saved = await put<EditableFile>(`/api/projects/${props.projectId}/file`, {
        path,
        projectPath: props.rootPath,
        hash: file.file.hash,
        text: file.file.eol === "crlf" ? text.replace(/\n/g, "\r\n") : text,
      });
      if (normalizeText(saved.text) !== text) {
        file.conflict = saved;
        file.conflictKept = false;
        file.error = t("Filen ble endret på disken mens lagringen ble fullført. Utkastet er beholdt.");
      } else {
        file.file = saved;
        file.conflict = undefined;
        flashSaved();
      }
    } catch (err) {
      file.error = (err as Error).message;
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        file.saving = false;
        await refreshBuffer(path);
      }
    } finally {
      file.saving = false;
      const refresh = file.refreshAfterSave;
      file.refreshAfterSave = false;
      touch();
      if (refresh && alive) void refreshBuffer(path);
    }
  }

  // Recreate a file that was deleted on disk while the user kept edits in the buffer.
  async function recreateDeleted() {
    const path = selected();
    const file = current();
    if (!path || !file || file.saving || file.conflict !== "missing") return;
    const text = file.text;
    file.request++;
    file.saving = true;
    file.error = undefined;
    touch();
    try {
      const created = await post<EditableFile>(`/api/projects/${props.projectId}/file`, {
        path,
        projectPath: props.rootPath,
        text: file.file.eol === "crlf" ? text.replace(/\n/g, "\r\n") : text,
      });
      if (!alive || cache.buffers.get(path) !== file) return;
      file.file = created;
      file.conflict = undefined;
      file.conflictKept = false;
      file.error = undefined;
      flashSaved(t("Lagret på nytt"));
      void loadDir(".");
    } catch (err) {
      if (alive && cache.buffers.get(path) === file) file.error = (err as Error).message;
    } finally {
      file.saving = false;
      touch();
    }
  }

  async function close(path: string, focusNextTab = false) {
    const file = cache.buffers.get(path);
    if (!file || file.saving) return;
    if (dirty(file) && !await confirmDialog({
      title: t("Forkaste endringene i {path}?", { path }),
      text: t("Endringene finnes bare i utkastet. Filen på disken blir ikke endret."),
      confirm: t("Forkast"),
      danger: true,
    })) return;
    if (!alive || cache.buffers.get(path) !== file) return;
    const paths = [...cache.buffers.keys()];
    const at = paths.indexOf(path);
    cache.buffers.delete(path);
    clearAgentDiff(path);
    touch();
    if (selected() === path) {
      const next = paths[at + 1] ?? paths[at - 1] ?? null;
      cache.selected = next;
      setSelected(next);
      if (focusNextTab && next) queueMicrotask(() => focusTab(next));
    }
  }

  function focusTab(path: string) {
    const button = [...tabsEl.querySelectorAll<HTMLButtonElement>("[data-studio-tab]")].find((el) => el.dataset.studioTab === path);
    button?.focus({ preventScroll: true });
  }

  function onTabKeyDown(event: KeyboardEvent, path: string) {
    const list = buffers();
    const at = list.indexOf(path);
    if (at < 0) return;
    let next: string | undefined;
    if (event.key === "ArrowRight") next = list[(at + 1) % list.length];
    else if (event.key === "ArrowLeft") next = list[(at - 1 + list.length) % list.length];
    else if (event.key === "Home") next = list[0];
    else if (event.key === "End") next = list.at(-1);
    else if (event.key === "Delete") {
      event.preventDefault();
      void close(path, true);
      return;
    }
    if (!next) return;
    event.preventDefault();
    select(next);
    focusTab(next);
  }

  async function reloadDisk() {
    const path = selected();
    const file = current();
    if (!path || !file) return;
    if (dirty(file) && !await confirmDialog({
      title: t("Erstatte utkastet med diskversjonen?"),
      text: t("Dine ulagrede endringer i denne fanen blir forkastet."),
      confirm: t("Last inn fra disk"),
      danger: true,
    })) return;
    if (!alive || cache.buffers.get(path) !== file) return;
    const draftAtStart = file.text;
    const generation = ++file.request;
    try {
      const disk = await get<EditableFile>(`/api/projects/${props.projectId}/file/edit?path=${encodeURIComponent(path)}`);
      if (!alive || cache.buffers.get(path) !== file || file.request !== generation) return;
      if (file.text !== draftAtStart) {
        file.error = t("Utkastet ble redigert mens diskversjonen ble lastet. Prøv igjen når du er klar.");
        touch();
        return;
      }
      batch(() => {
        file.text = normalizeText(disk.text);
        file.session = undefined;
        file.conflict = undefined;
        file.error = undefined;
        if (editorPath === path) editor?.replace(file.text);
        file.file = disk;
      });
      touch();
    } catch (err) {
      if (!alive || cache.buffers.get(path) !== file || file.request !== generation) return;
      file.error = (err as Error).message;
      touch();
    }
  }

  async function acceptMerged() {
    const file = current();
    if (!file?.conflict || file.conflict === "missing") return;
    const disk = file.conflict;
    if (!await confirmDialog({
      title: t("Bruke det redigerte utkastet som neste versjon?"),
      text: t("Kontroller at du har tatt med diskendringene du vil beholde. Neste lagring erstatter denne diskversjonen med utkastet; nyere diskendringer blir fortsatt avvist."),
      confirm: t("Bruk utkastet"),
    })) return;
    if (!alive || current() !== file || file.conflict !== disk) return;
    file.file = disk;
    file.conflict = undefined;
    file.conflictKept = false;
    file.error = undefined;
    setCompare(false);
    touch();
  }

  async function createFile(event: Event) {
    event.preventDefault();
    const path = newPath().trim();
    if (!path || newBusy()) return;
    setNewBusy(true);
    setError("");
    try {
      await post<EditableFile>(`/api/projects/${props.projectId}/file`, { path, projectPath: props.rootPath, text: "" });
      if (!alive) return;
      setCreating(false);
      setNewPath("");
      await loadDir(".");
      await openFile(path);
      editor?.focus();
    } catch (err) {
      if (alive) setError((err as Error).message);
    } finally {
      if (alive) setNewBusy(false);
    }
  }

  const watchKey = createMemo(() => {
    revision();
    const watched = new Set(["."]);
    for (const path of cache.buffers.keys()) if (path.includes("/")) watched.add(path.slice(0, path.lastIndexOf("/")));
    for (const directory of expanded()) watched.add(directory);
    return [...watched].slice(0, 64);
  }, undefined, { equals: (previous, next) => previous?.length === next.length && previous.every((value, index) => value === next[index]) });

  const subscribe = () => {
    if (active() && !folderMissing()) socketSend({ type: "project.watch", projectId: props.projectId, directories: watchKey() });
  };

  createEffect(() => {
    const visible = active() && !folderMissing();
    const directories = watchKey();
    if (visible) socketSend({ type: "project.watch", projectId: props.projectId, directories });
    else socketSend({ type: "project.unwatch", projectId: props.projectId });
  });

  onCleanup(onOpen(() => {
    subscribe();
    if (active() && !folderMissing()) {
      void loadDir(".");
      for (const path of cache.buffers.keys()) void refreshBuffer(path);
    }
  }));

  const pendingChanges = new Set<string>();
  let refreshAll = false;
  onCleanup(on("project.files-changed", ({ projectId, paths }) => {
    if (projectId !== props.projectId || !active() || folderMissing()) return;
    if (!paths.length) refreshAll = true;
    for (const path of paths) pendingChanges.add(path);
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      const changesList = refreshAll ? ["."] : [...pendingChanges];
      pendingChanges.clear();
      refreshAll = false;
      void loadDir(".");
      for (const path of expanded()) void loadDir(path);
      for (const path of cache.buffers.keys()) {
        if (changesList.some((changed) => changed === "." || changed === path || path.startsWith(changed + "/"))) void refreshBuffer(path);
      }
      const task = working();
      const path = workingPath();
      if (follow() && path && task && taskEligibleForPath(task, path, followedTasks) && changesList.some((p) => p === "." || p === path || path.startsWith(p + "/"))) {
        followedTasks.add(task.id);
        const credit = !cache.buffers.has(path) && task.tool === "write_file" && claimAgentWrite(path);
        void openFile(path, !current() || !dirty(current()!), { agentWrite: credit, preserveFocus: true });
      }
    }, 80);
  }));

  onCleanup(on("project.watch-state", ({ projectId, watching }) => {
    if (projectId === props.projectId && active() && !watching) void refreshProject(props.projectId);
  }));

  createEffect(() => {
    if (active()) void refreshProject(props.projectId);
  });

  createEffect(() => {
    if (active() && !folderMissing()) {
      setError("");
      void loadDir(".");
      untrack(() => {
        for (const path of expanded()) void loadDir(path);
        for (const path of cache.buffers.keys()) void refreshBuffer(path);
      });
    }
  });

  createEffect(() => {
    const value = filter().trim();
    const generation = ++searchRequest;
    if (!value || folderMissing()) { setFound([]); return; }
    const timer = setTimeout(() => {
      void get<MentionItem[]>(`/api/projects/${props.projectId}/mentions?q=${encodeURIComponent(value)}`).then((items) => {
        if (alive && searchRequest === generation) setFound(items.filter((item) => item.kind === "file"));
      }).catch((err) => { if (alive && searchRequest === generation) setError((err as Error).message); });
    }, 140);
    onCleanup(() => clearTimeout(timer));
  });

  createEffect(() => {
    const req = fileRequest();
    if (active() && req?.projectId === props.projectId) untrack(() => { void openFile(req.path); });
  });

  let seenModel: ThreadModel | undefined;
  createEffect(() => {
    const currentModel = model();
    const task = working();
    const path = workingPath();
    const modelChanged = currentModel !== seenModel;
    seenModel = currentModel;
    if (modelChanged && task?.status === "done") {
      creditedTasks.add(task.id);
    } else if (task && path && task.status === "done" && FILE_TOOLS.includes(task.tool ?? "") && lastFinishedTask?.id !== task.id) {
      lastFinishedTask = { id: task.id, path, at: Date.now() };
    }
    const visible = active();
    const following = follow();
    if (!visible || !following || !task || !path || task.status !== "done" || !FILE_TOOLS.includes(task.tool ?? "")) return;
    if (followedTasks.has(task.id)) return;
    followedTasks.add(task.id);
    untrack(() => {
      const credit = !cache.buffers.has(path) && task.tool === "write_file" && claimAgentWrite(path);
      void openFile(path, !current() || !dirty(current()!), { agentWrite: credit, preserveFocus: true });
    });
  });

  // While the agent writes, follow it to that file at once, unless the open tab holds a draft.
  let editingFollowed = "";
  createEffect(() => {
    const path = editing();
    const task = working();
    if (!path || !task || !active() || !follow() || folderMissing()) return;
    const key = `${task.id}:${path}`;
    if (editingFollowed === key) return;
    editingFollowed = key;
    untrack(() => {
      const open = current();
      if (selected() === path || (open && dirty(open))) return;
      if (cache.buffers.has(path)) { suppressAutoFocus = true; select(path); }
      else if (task.tool === "edit_file") void openFile(path, true, { quiet: true, preserveFocus: true });
    });
  });

  createEffect(() => {
    const file = current();
    const path = selected();
    if (!active() || !file || !path || file.file.binary || file.file.truncated || file.file.text === null) return;
    const threadId = props.threadId();
    onCleanup(registerOpenedFile(props.projectId, threadId, path));
  });

  // Disk metadata (hash/size) changes on every save. Only structural editor changes may
  // replace CodeMirror; replacing it for a fresh hash would steal focus between keystrokes.
  const editorKey = createMemo(() => {
    const path = selected();
    const file = current();
    return JSON.stringify([
      path,
      !!file,
      file ? !file.file.editable : true,
      !!file?.file.binary,
      !!file?.file.truncated,
      typeof file?.file.text === "string",
      app.settings.tabSize ?? 4,
      !!app.settings.wrapCode,
    ]);
  });

  createEffect(() => {
    const key = editorKey();
    untrack(() => {
      const [path, present, readOnly, binary, truncated, textAvailable, tabSize, wrapCode] = JSON.parse(key) as [string | null, boolean, boolean, boolean, boolean, boolean, number, boolean];
      const file = path ? cache.buffers.get(path) : undefined;
      const generation = ++editorGeneration;
      const keepFocus = !suppressAutoFocus && !!editor && host.contains(document.activeElement);
      suppressAutoFocus = false;
      if (editor) {
        editor.destroy();
        const old = cache.buffers.get(editorPath ?? "");
        if (old) old.session = editor.session;
      }
      editor = undefined;
      editorPath = null;
      setCodeSel(null);
      if (!present || !file || !path || !textAvailable || binary || truncated) return;
      void import("./editor").then(({ createStudioEditor }) => {
        if (!alive || editorGeneration !== generation || selected() !== path) return;
        editor = createStudioEditor(host, {
          path,
          text: file.text,
          readOnly,
          tabSize,
          wrapCode,
          session: file.session,
          onChange: (text) => { file.text = text; if (savedNote()) setSavedNote(""); touch(); },
          onCursor: (line, column) => setCursor({ line, column }),
          onSave: () => void save(path),
          onSearch: () => { setSearchOpen(true); queueMicrotask(() => { searchInput?.focus(); searchInput?.select(); }); },
          onSelection: (selection) => setCodeSel(selection && selection.text.trim() ? selection : null),
          onCite: (selection) => citeCode(false, selection),
          onAgentLinesCleared: () => clearAgentDiff(path),
        });
        file.session = editor.session;
        editorPath = path;
        const marks = agentDiffs()[path];
        if (marks) {
          editor.highlightAgentLines(marks.lines);
          if (scrollToAgentChange === path) editor.goToLine(marks.first);
        }
        if (scrollToAgentChange === path) scrollToAgentChange = null;
        if (pendingJump?.path === path) {
          editor.goToLine(pendingJump.line, pendingJump.column, true);
          pendingJump = null;
        }
        if (pendingFocus === path) { pendingFocus = null; editor.focus(); }
        if (keepFocus && document.activeElement === document.body) editor.focus();
      }).catch((err) => { if (alive && editorGeneration === generation) setError((err as Error).message); });
    });
  });

  createEffect(() => { if (creating()) queueMicrotask(() => newInput?.focus()); });

  onCleanup(() => {
    alive = false;
    request++;
    searchRequest++;
    editorGeneration++;
    clearTimeout(refreshTimer);
    clearTimeout(savedTimer);
    if (editor) {
      editor.destroy();
      const old = cache.buffers.get(editorPath ?? "");
      if (old) old.session = editor.session;
    }
    socketSend({ type: "project.unwatch", projectId: props.projectId });
    if (!cache.buffers.size) projects.delete(JSON.stringify([props.projectId, props.rootPath]));
  });

  function find(backwards = false) {
    if (!query()) { setSearchResult(null); return; }
    setSearchResult(editor ? editor.find(query(), backwards) : { count: 0, index: 0 });
  }

  function closeSearch() {
    setSearchOpen(false);
    setSearchResult(null);
    editor?.focus();
  }

  function cancelCreate() {
    setCreating(false);
    setNewPath("");
    queueMicrotask(() => newFileButton?.focus());
  }

  // Siter / Hva gjør dette?: the code with its file:line label as a removable card in the Kodeagent's
  // field. «Hva gjør dette?» also asks at once, but only from an empty field on an idle thread.
  const narrow = () => {
    const toggle = document.querySelector(".studio-mobile-switch");
    return !!toggle && getComputedStyle(toggle).display !== "none";
  };
  function citeCode(ask: boolean, given?: StudioCodeSelection) {
    const path = editorPath;
    const selection = given ?? editor?.selection();
    if (!path || !selection || folderMissing() || !selection.text.trim()) return;
    if (selection.length > MAX_CITE) {
      toast(t("Velg inntil 64 000 tegn"), "info");
      return;
    }
    clearCodeSel();
    const citation = formatCodeCitation(path, selection.fromLine, selection.toLine, selection.text);
    setStudioAgentOpen(true);
    if (narrow()) setStudioMobileView("agent");
    deliverToComposer(props.threadId() ?? gridFor(appScope()).focused(), {
      text: ask ? t("Hva gjør denne koden?") : "",
      images: [],
      citations: [citation],
      ...(ask ? { submit: true } : {}),
    });
  }

  function clearCodeSel() {
    editor?.dismissSelection();
    setCodeSel(null);
  }

  const placeCodeBar = () => {
    const coords = codeSel()?.coords;
    if (!codeBar || !coords) return;
    const margin = 8;
    const above = coords.top - codeBar.offsetHeight - 8;
    codeBar.style.left = `${Math.max(margin, Math.min(coords.left - 8, innerWidth - codeBar.offsetWidth - margin))}px`;
    codeBar.style.top = `${Math.max(margin, Math.min(above >= margin ? above : coords.bottom + 8, innerHeight - codeBar.offsetHeight - margin))}px`;
  };
  createEffect(() => { codeSel(); queueMicrotask(placeCodeBar); });
  createEffect(() => { if (!active() || folderMissing()) setCodeSel(null); });

  function openProjectSearch() {
    if (narrow()) setStudioMobileView("files");
    setTreeOpen(true);
    setSideMode("search");
    queueMicrotask(() => { projectSearchInput?.focus(); projectSearchInput?.select(); });
  }

  // Ctrl+P (Quick Open) and Ctrl+Shift+F (Søk) belong to Studio only while it is on screen, so they
  // never take the browser's print, the terminal's readline keys, or an open dialog's keys.
  const inside = (node: EventTarget | null, element: Element | undefined) => !!element && node instanceof Node && element.contains(node);
  const overlayOpen = () => !!document.querySelector('.dialog, .palette, [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
  const onKey = (event: KeyboardEvent) => {
    if (!alive || !active() || event.isComposing) return;
    const mod = isMac ? event.metaKey : event.ctrlKey;
    const logical = event.key.toLowerCase();
    const key = !logical || logical === "unidentified" ? (event.code === "KeyP" ? "p" : event.code === "KeyF" ? "f" : logical) : logical;
    const inTerminalOrBrowser = event.target instanceof Element && !!event.target.closest(".xterm, .browser-panel");
    if (mod && !event.altKey && !event.shiftKey && key === "p") {
      if (inTerminalOrBrowser || overlayOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      if (!folderMissing()) setQuickOpen(true);
      return;
    }
    if (mod && !event.altKey && event.shiftKey && key === "f") {
      if (inTerminalOrBrowser || overlayOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      openProjectSearch();
      return;
    }
    if (!codeSel()) return;
    const inBar = inside(event.target, codeBar);
    if (!inBar && !inside(event.target, host)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      clearCodeSel();
      if (inBar) editor?.focus();
    } else if (event.altKey && event.key === "Enter" && !inBar) {
      event.preventDefault();
      event.stopPropagation();
      codeBar?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    } else if (inBar && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const buttons = [...codeBar!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      buttons[event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }
  };
  // Clicking the toolbar must not move focus or the editor's selection; clicking outside dismisses it.
  const onPointer = (event: PointerEvent) => {
    if (inside(event.target, codeBar)) event.preventDefault();
    else if (codeSel() && !inside(event.target, host)) clearCodeSel();
  };
  const onFocus = (event: FocusEvent) => { if (codeSel() && !inside(event.target, codeBar) && !inside(event.target, host)) clearCodeSel(); };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("focusin", onFocus);
  window.addEventListener("resize", clearCodeSel);
  onCleanup(() => {
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPointer, true);
    document.removeEventListener("focusin", onFocus);
    window.removeEventListener("resize", clearCodeSel);
  });

  const recentFiles = () => {
    revision();
    const open = [...cache.buffers.keys()];
    return [...cache.recent.filter((path) => cache.buffers.has(path)), ...open.filter((path) => !cache.recent.includes(path))];
  };

  const title = () => project()?.name ?? t("Prosjekt");
  const oldDrafts = () => {
    revision();
    return [...projects.values()]
      .filter((entry) => entry.projectId === props.projectId && entry.root !== props.rootPath)
      .flatMap((entry) => [...entry.buffers].filter(([, file]) => dirty(file)).map(([path, file]) => ({ root: entry.root, path, file })));
  };

  return (
    <section class="studio-files" classList={{ "studio-tree-hidden": !treeOpen() }} data-testid="studio-files" aria-label={t("Prosjektfiler og editor")}>
      <aside class="studio-explorer" hidden={!treeOpen()} aria-label={t("Filutforsker")}>
        <header class="studio-explorer-head">
          <span><IconFolder size={14} /><strong>{title()}</strong></span>
          <button
            type="button"
            class="icon-button"
            aria-label={t("Åpne fil raskt")}
            title={t("Åpne fil raskt · Ctrl+P")}
            aria-haspopup="dialog"
            disabled={folderMissing()}
            data-testid="studio-quick-open-button"
            onClick={() => setQuickOpen(true)}
          >
            <IconSearch size={14} />
          </button>
          <button
            ref={newFileButton}
            type="button"
            class="icon-button"
            aria-label={t("Ny fil")}
            title={t("Ny fil")}
            disabled={folderMissing()}
            onClick={() => { setTreeOpen(true); setCreating(true); }}
          >
            <IconPlus size={15} />
          </button>
        </header>
        <div class="studio-side-switch" role="group" aria-label={t("Sidefelt")}>
          <button type="button" aria-pressed={sideMode() === "files"} onClick={() => setSideMode("files")}>{t("Filer")}</button>
          <button type="button" aria-pressed={sideMode() === "search"} title={t("Søk i prosjektet · Ctrl+Shift+F")} onClick={openProjectSearch}>{t("Søk")}</button>
        </div>
        {/* Both views stay mounted, so a search survives a look at the tree. */}
        <div class="studio-files-mode" hidden={sideMode() !== "search"}>
          <ProjectSearch projectId={props.projectId} disabled={folderMissing()} ref={(input) => { projectSearchInput = input; }} onOpen={(match) => void openAt(match)} />
        </div>
        <div class="studio-files-mode" hidden={sideMode() !== "files"}>
        <label class="studio-file-filter">
          <IconSearch size={13} />
          <input
            aria-label={t("Filtrer prosjektfiler")}
            placeholder={t("Finn en fil…")}
            value={filter()}
            disabled={folderMissing()}
            onInput={(e) => setFilter(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filter()) {
                e.preventDefault();
                setFilter("");
              }
            }}
          />
        </label>
        <Show when={creating()}>
          <form
            class="studio-new-file"
            onSubmit={(e) => void createFile(e)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                cancelCreate();
              }
            }}
          >
            <input
              ref={newInput}
              aria-label={t("Navn på ny fil")}
              placeholder={t("fil.ts eller mappe/fil.ts")}
              value={newPath()}
              onInput={(e) => setNewPath(e.currentTarget.value)}
              disabled={newBusy()}
            />
            <div>
              <button class="btn btn-small" type="submit" disabled={!newPath().trim() || newBusy()}>{t("Opprett fil")}</button>
              <button class="icon-button" type="button" aria-label={t("Avbryt ny fil")} onClick={cancelCreate}><IconClose size={13} /></button>
            </div>
            <small>{t("Mapper må finnes fra før.")}</small>
          </form>
        </Show>
        <div class="studio-tree" role="tree" data-testid="studio-tree" aria-label={t("Prosjektfiler")}>
          <Show
            when={!folderMissing()}
            fallback={<p class="studio-tree-empty">{t("Prosjektmappen ble ikke funnet. Koble den til på nytt for å vise filer.")}</p>}
          >
            <Show
              when={filter().trim()}
              fallback={
                <For each={listing(".")} fallback={<p class="studio-tree-empty">{dirs.has(".") ? t("Mappen er tom") : t("Laster filer…")}</p>}>
                  {(entry) => (
                    <FileTreeEntry
                      entry={entry}
                      depth={0}
                      selected={selected()}
                      listing={listing}
                      expanded={(p) => expanded().has(p)}
                      toggle={toggleDir}
                      open={(e) => void openFile(e.path)}
                      working={workingPath()}
                      changes={changes()}
                    />
                  )}
                </For>
              }
            >
              <For each={found()} fallback={<p class="studio-tree-empty">{t("Ingen filer funnet")}</p>}>
                {(entry) => (
                  <button type="button" class="studio-found-file" data-path={entry.path} onClick={() => { if (entry.path) void openFile(entry.path); }} title={entry.path}>
                    <FileTypeIcon name={entry.path} size={15} />
                    <span>{entry.path}</span>
                  </button>
                )}
              </For>
            </Show>
          </Show>
        </div>
        </div>
        <footer class="studio-explorer-foot">
          <button type="button" aria-label={t("Følg agentens filer")} aria-pressed={follow()} classList={{ active: follow() }} onClick={() => setFollow(!follow())}>
            <span class="studio-live-dot" aria-hidden="true" />
            {t("Følg agentens filer")}
          </button>
          <span>{folderMissing() ? t("Overvåking satt på pause") : t("Filer oppdateres fortløpende")}</span>
        </footer>
      </aside>
      <div class="studio-editor-column">
        <Show when={folderMissing() && project()}>
          {(missing) => (
            <div class="studio-folder-missing">
              <FolderMissingBar project={missing()} />
            </div>
          )}
        </Show>
        <Show when={oldDrafts().length}>
          <details class="studio-old-drafts" data-testid="studio-old-drafts">
            <summary>{t("Ulagrede utkast fra tidligere prosjektmappe ({count})", { count: oldDrafts().length })}</summary>
            <p>{t("Prosjektmappen er endret. Disse utkastene holdes adskilt og kan ikke lagres over filer i den nye mappen. Kopier innholdet du vil ta vare på.")}</p>
            <For each={oldDrafts()}>
              {(draft) => (
                <div>
                  <strong>{draft.path}</strong>
                  <small>{draft.root}</small>
                  <pre tabIndex={0} aria-label={t("Tidligere utkast {path}", { path: draft.path })}>{draft.file.text}</pre>
                </div>
              )}
            </For>
          </details>
        </Show>
        <div class="studio-tabbar">
          <button
            type="button"
            class="icon-button studio-tree-toggle"
            aria-label={treeOpen() ? t("Skjul prosjektfiler") : t("Vis prosjektfiler")}
            aria-expanded={treeOpen()}
            title={treeOpen() ? t("Skjul prosjektfiler") : t("Vis prosjektfiler")}
            onClick={() => setTreeOpen(!treeOpen())}
          >
            <IconFolder size={15} />
          </button>
          <div ref={tabsEl} class="studio-file-tabs" role="tablist" aria-label={t("Åpne filer")} data-testid="studio-tabs">
            <For each={buffers()}>
              {(path, index) => {
                const file = cache.buffers.get(path)!;
                const isSelected = () => selected() === path;
                return (
                  <div class="studio-file-tab" classList={{ active: isSelected() }} data-dirty={dirty(file)}>
                    <button
                      type="button"
                      role="tab"
                      id={`studio-tab-${index()}`}
                      data-studio-tab={path}
                      aria-label={path}
                      aria-selected={isSelected()}
                      aria-controls="studio-editor-panel"
                      tabindex={isSelected() || (!selected() && index() === 0) ? 0 : -1}
                      data-dirty={dirty(file)}
                      title={path}
                      onKeyDown={(e) => onTabKeyDown(e, path)}
                      onClick={() => select(path)}
                    >
                      <FileTypeIcon name={path} size={15} />
                      <span>{path.split("/").at(-1)}</span>
                      <Show when={editing() === path}><span class="studio-agent-pulse" aria-hidden="true" /></Show>
                      <Show when={dirty(file)}><span class="studio-dirty" aria-label={t("Ulagrede endringer")}>●</span></Show>
                    </button>
                    <button type="button" class="studio-tab-close" aria-label={t("Lukk {path}", { path })} title={t("Lukk {path}", { path })} disabled={file.saving} onClick={() => void close(path)}>
                      <IconClose size={12} />
                    </button>
                  </div>
                );
              }}
            </For>
          </div>
          <Show when={editing()}>
            {(path) => (
              <button
                type="button"
                class="studio-agent-editing"
                data-testid="studio-agent-editing"
                title={t("Agenten redigerer {path}", { path: path() })}
                aria-label={t("Agenten redigerer {path}", { path: path() })}
                onClick={() => void openFile(path(), true, { quiet: true })}
              >
                <span class="studio-agent-pulse" aria-hidden="true" />
                <span>{t("Agenten redigerer…")}</span>
              </button>
            )}
          </Show>
        </div>
        <Show when={error() && !folderMissing()}>
          <div class="studio-error" role="alert">
            <span>{error()}</span>
            <button type="button" aria-label={t("Lukk filfeil")} class="icon-button" onClick={() => setError("")}><IconClose size={12} /></button>
          </div>
        </Show>
        <div id="studio-editor-panel" class="studio-editor-panel" role={current() ? "tabpanel" : undefined} aria-label={selected() ?? undefined}>
          <Show when={current()}>
            {(file) => (
              <>
                <div class="studio-editor-toolbar">
                  <span class="studio-file-breadcrumb" title={selected() ?? ""}>{selected()}</span>
                  <Show when={file().file.reason}><span class="studio-readonly">{t("Skrivebeskyttet")}</span></Show>
                  <Show when={agentDiff()?.path === selected() ? agentDiff() : null}>
                    {(diff) => (
                      <span class="studio-agent-diff" data-testid="studio-agent-diff-pill" role="status">
                        <button type="button" class="studio-agent-diff-jump" title={t("Gå til første endring")} onClick={() => editor?.goToLine(diff().first, 1, true)}>
                          <span class="studio-agent-diff-mark" aria-hidden="true" />
                          {plural(diff().count, "Agenten endret {count} linje", "Agenten endret {count} linjer")}
                        </button>
                        <button type="button" class="icon-button" aria-label={t("Vis Endringer")} title={t("Vis Endringer")} onClick={() => setStudioTool("changes")}><IconDiff size={12} /></button>
                        <button type="button" class="icon-button" aria-label={t("Fjern markeringen")} title={t("Fjern markeringen")} onClick={() => { clearAgentDiff(); editor?.focus(); }}><IconClose size={11} /></button>
                      </span>
                    )}
                  </Show>
                  <button
                    type="button"
                    class="btn btn-small"
                    aria-label={t("Søk i fil")}
                    aria-pressed={searchOpen()}
                    title={t("Søk i fil · Ctrl+F")}
                    onClick={() => {
                      const next = !searchOpen();
                      setSearchOpen(next);
                      if (next) queueMicrotask(() => { searchInput?.focus(); searchInput?.select(); });
                      else { setSearchResult(null); editor?.focus(); }
                    }}
                  >
                    <IconSearch size={13} />
                  </button>
                  <button
                    type="button"
                    class="btn btn-small"
                    aria-label={t("Lagre fil")}
                    title={t("Lagre · Ctrl+S")}
                    disabled={!dirty(file()) || file().saving || !file().file.editable || folderMissing()}
                    onClick={() => void save()}
                  >
                    {file().saving ? t("Lagrer…") : t("Lagre")}
                  </button>
                </div>
                <Show when={searchOpen()}>
                  <form
                    class="studio-search"
                    onSubmit={(e) => { e.preventDefault(); find(); }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
                      else if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); find(true); }
                    }}
                  >
                    <input
                      ref={searchInput}
                      aria-label={t("Søk i åpen fil")}
                      placeholder={t("Søk i filen")}
                      value={query()}
                      onInput={(e) => { setQuery(e.currentTarget.value); setSearchResult(null); }}
                    />
                    <Show when={searchResult()}>
                      {(res) => (
                        <span class="studio-search-count" classList={{ miss: res().count === 0 }} aria-live="polite">
                          {res().count === 0 ? t("Ingen treff") : `${res().index} / ${res().count}`}
                        </span>
                      )}
                    </Show>
                    <button class="btn btn-small" type="button" onClick={() => find(true)}>{t("Forrige")}</button>
                    <button class="btn btn-small" type="submit">{t("Neste")}</button>
                    <button class="icon-button" aria-label={t("Lukk filsøk")} title={t("Lukk søk (Esc)")} type="button" onClick={closeSearch}>
                      <IconClose size={13} />
                    </button>
                  </form>
                </Show>
                <Show when={file().conflict}>
                  <div class="studio-conflict" role="status" data-testid="studio-conflict">
                    <strong>{file().conflict === "missing" ? t("Filen er slettet eller flyttet på disken") : t("Filen er endret på disken")}</strong>
                    <p>
                      {file().conflict === "missing"
                        ? t("Utkastet ditt er beholdt i minnet. Du kan lagre det på nytt som en fil eller beholde utkastet åpent.")
                        : file().conflictKept
                          ? t("Utkastet er beholdt. Sammenlign diskversjonen og ta med endringene du vil beholde før ny lagring.")
                          : t("Utkastet ditt er beholdt. Ingenting blir overskrevet automatisk.")}
                    </p>
                    <div>
                      <Show when={file().conflict !== "missing"}>
                        <button type="button" class="btn btn-small" onClick={() => void reloadDisk()}>{t("Last inn fra disk")}</button>
                        <button type="button" class="btn btn-small" onClick={() => setCompare(!compare())}>{compare() ? t("Skjul diskversjon") : t("Vis diskversjon")}</button>
                      </Show>
                      <Show when={file().conflict === "missing" && file().file.editable && !folderMissing()}>
                        <button type="button" class="btn btn-small" disabled={file().saving} onClick={() => void recreateDeleted()}>{t("Lagre på nytt")}</button>
                      </Show>
                      <button type="button" class="btn btn-small" onClick={() => { file().conflictKept = true; touch(); editor?.focus(); }}>{t("Behold utkast")}</button>
                      <Show when={compare() && file().conflict !== "missing"}>
                        <button type="button" class="btn btn-small" onClick={() => void acceptMerged()}>{t("Bruk redigert utkast")}</button>
                      </Show>
                    </div>
                    <Show when={compare() && file().conflict !== "missing"}>
                      <pre aria-label={t("Diskversjon")}>{(file().conflict as EditableFile).text ?? t("Innholdet kan ikke vises")}</pre>
                    </Show>
                  </div>
                </Show>
                <Show when={file().error && !file().conflict}><div class="studio-error" role="alert">{file().error}</div></Show>
                <Show when={file().file.reason}><div class="studio-readonly-reason">{lookupMessage(file().file.reason)}</div></Show>
              </>
            )}
          </Show>
          <div class="studio-editor-host" data-testid="studio-editor" ref={host} hidden={!current() || current()!.file.text === null || current()!.file.binary || current()!.file.truncated} />
          <Show when={!current()}>
            <div class="studio-editor-empty">
              <span class="studio-empty-icon"><IconFile size={27} /></span>
              <h2>{loading() ? t("Åpner fil…") : t("Ingen fil er åpen")}</h2>
              <p>{t("Velg en fil til venstre, eller be agenten lage noe. Nye filer og endringer vises her mens dere jobber.")}</p>
              <button class="btn" type="button" disabled={folderMissing()} onClick={() => { setTreeOpen(true); setCreating(true); }}>{t("Opprett en fil")}</button>
              <span>{t("Ctrl+P åpner en fil · Ctrl+Shift+F søker i prosjektet")}</span>
            </div>
          </Show>
          <Show when={current()?.file.binary || current()?.file.truncated}>
            <div class="studio-editor-empty">
              <span class="studio-empty-icon"><IconFile size={27} /></span>
              <h2>{current()?.file.binary ? t("Binærfil") : t("Filen er for stor for editoren")}</h2>
              <p>{t("Filen er beholdt på disken. Velg en tekstfil for å redigere.")}</p>
            </div>
          </Show>
        </div>
        <Show when={active() && !folderMissing() && codeSel()?.coords ? codeSel() : null}>
          {(selection) => (
            <Portal>
              <div
                ref={(element) => { codeBar = element; queueMicrotask(placeCodeBar); }}
                class="response-selection studio-code-actions"
                role="toolbar"
                aria-label={t("Handlinger for markert kode")}
                data-testid="studio-code-actions"
                title={t("Alt+Enter flytter fokus til handlingene. Esc lukker.")}
              >
                <button type="button" data-testid="studio-cite" disabled={selection().length > MAX_CITE} title={t("Legg koden som et sitat hos kodeagenten · Ctrl+L")} onClick={() => citeCode(false)}>
                  <IconQuote size={14} /><span>{t("Siter")}</span>
                </button>
                <span class="response-selection-divider" aria-hidden="true" />
                <button type="button" data-testid="studio-ask-explain" disabled={selection().length > MAX_CITE} title={t("Spør kodeagenten hva den markerte koden gjør")} onClick={() => citeCode(true)}>
                  <IconHelp size={14} /><span>{t("Hva gjør dette?")}</span>
                </button>
                <Show when={selection().length > MAX_CITE}><span class="response-selection-limit" role="status">{t("Velg inntil 64 000 tegn")}</span></Show>
              </div>
            </Portal>
          )}
        </Show>
        <span class="sr-only" role="status" aria-live="polite">
          {active() && !folderMissing() && codeSel()?.coords ? t("Kode valgt. Alt+Enter åpner handlingene.") : ""}
        </span>
        <Show when={quickOpen()}>
          <QuickOpen
            projectId={props.projectId}
            recent={recentFiles}
            onOpen={(path) => {
              pendingFocus = path;
              void openFile(path).then((opened) => {
                if (!opened) { if (pendingFocus === path) pendingFocus = null; return; }
                if (editorPath === path) { pendingFocus = null; editor?.focus(); }
              });
            }}
            onClose={() => setQuickOpen(false)}
          />
        </Show>
        <footer class="studio-editor-status">
          <span aria-live="polite">
            {savedNote() || (current() ? dirty(current()!) ? t("Ulagret utkast") : t("Lagret på disk") : "")}
          </span>
          <span>
            {current() ? t("Linje {line}, kolonne {column} · {eol} · UTF-8", { line: cursor().line, column: cursor().column, eol: current()!.file.eol.toUpperCase() }) : t("Velg en prosjektfil")}
          </span>
        </footer>
      </div>
    </section>
  );
}
