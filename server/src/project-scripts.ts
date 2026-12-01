import { sourceText } from "../../shared/i18n.ts";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { PROJECT_SCRIPT_ICONS, type Project, type ProjectScript, type ProjectScriptRunState, type ProjectScriptsSnapshot, type ServerMessage } from "../../shared/protocol.ts";
import type { Store } from "./db.ts";
import { HttpError } from "./errors.ts";
import { guardPath } from "./paths.ts";
import type { Terminals } from "./terminal.ts";

const REPO_SCRIPTS = ".agentic/scripts.json";
const MAX_FILE_SIZE = 128 * 1024;
const MAX_SCRIPTS = 40;
const SCRIPT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const FLAGS = ["async", "autoOpenPreview", "runOnWorktreeCreate", "runOnSettle", "stopOnSettle"] as const;

function readProjectFile(project: Project, file: string, dataDir: string): Buffer | undefined {
  const { abs } = guardPath(project.path, file, dataDir);
  let fd: number;
  try {
    fd = openSync(abs, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_FILE_SIZE) throw new Error("Invalid project file");
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length > info.size) throw new Error("Project file changed while being read");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function previewAddress(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048) throw new Error("Invalid URL");
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid URL");
  return url.href;
}

function cleanScripts(value: unknown, source: NonNullable<ProjectScript["source"]>): ProjectScript[] {
  const invalid = () => new HttpError(400, "Ugyldig skriptliste. Sjekk navn, kommando, ikon, ID og forhåndsvisningsadresse.");
  if (!Array.isArray(value) || value.length > MAX_SCRIPTS) throw invalid();
  const ids = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== "object") throw invalid();
    const { id, name, command, icon, previewUrl } = item;
    if (typeof id !== "string" || !SCRIPT_ID.test(id) || ids.has(id) ||
        typeof name !== "string" || !name.trim() || name.length > 60 || /[\x00-\x1f\x7f]/.test(name) ||
        typeof command !== "string" || !command.trim() || command.length > 4000 || command.includes("\0") ||
        !PROJECT_SCRIPT_ICONS.includes(icon)) throw invalid();
    ids.add(id);
    const script: ProjectScript = { id: source === "repo" ? `repo:${id}` : id, name: name.trim(), command: command.trim(), icon, source };
    for (const flag of FLAGS) {
      if (item[flag] !== undefined && typeof item[flag] !== "boolean") throw invalid();
      if (item[flag] !== undefined) script[flag] = item[flag];
    }
    if (previewUrl !== undefined && previewUrl !== "") {
      try { script.previewUrl = previewAddress(previewUrl); } catch { throw invalid(); }
    }
    return script;
  });
}

interface RepoScripts {
  hash: string;
  scripts: ProjectScript[];
}

function readRepoScripts(project: Project, dataDir: string): RepoScripts | { error: string } | null {
  if (project.folderMissing) return null;
  try {
    const bytes = readProjectFile(project, REPO_SCRIPTS, dataDir);
    if (!bytes) return null;
    const value = JSON.parse(bytes.toString("utf8"));
    return { hash: createHash("sha256").update(bytes).digest("hex"), scripts: cleanScripts(Array.isArray(value) ? value : value?.scripts, "repo") };
  } catch {
    return { error: sourceText("Kunne ikke lese .agentic/scripts.json. Sjekk filens format, størrelse og plassering.") };
  }
}

export function scriptSuggestions(project: Project, dataDir: string): ProjectScript[] {
  const read = (file: string) => {
    try { return readProjectFile(project, file, dataDir)?.toString("utf8"); } catch { return undefined; }
  };
  const suggestions: ProjectScript[] = [];
  const add = (name: string, command: string, icon: ProjectScript["icon"]) => {
    if (suggestions.length < MAX_SCRIPTS && !suggestions.some((s) => s.command === command)) {
      suggestions.push({ id: `suggestion-${suggestions.length}`, name, command, icon });
    }
  };
  const iconFor = (name: string): ProjectScript["icon"] => {
    for (const icon of ["test", "lint", "build", "debug"] as const) if (name.startsWith(icon)) return icon;
    return /^(dev|start|serve|run)$/.test(name) ? "play" : "configure";
  };
  try {
    const scripts = JSON.parse(read("package.json") ?? "{}")?.scripts;
    if (scripts && typeof scripts === "object" && !Array.isArray(scripts)) {
      for (const [name, command] of Object.entries(scripts)) {
        if (/^[a-zA-Z0-9][\w:.-]{0,49}$/.test(name) && typeof command === "string" && command.trim()) {
          add(name, `npm run ${name}`, iconFor(name));
        }
      }
    }
  } catch {
    // Other manifests can still provide suggestions.
  }
  const make = read("Makefile");
  for (const [, name] of make?.matchAll(/^([a-zA-Z0-9][\w.-]{0,49}):(?!=)/gm) ?? []) add(name, `make ${name}`, iconFor(name));
  const python = read("pyproject.toml");
  if (python) {
    if (/\bpytest\b/.test(python)) add("pytest", "python -m pytest", "test");
    if (/\bruff\b/.test(python)) add("ruff", "ruff check .", "lint");
    if (/(?:^|\n)\[build-system\]/.test(python)) add("build", "python -m build", "build");
    const entries = python.split(/^\[/m).find((part) => /^(?:project\.scripts|tool\.poetry\.scripts)\]/.test(part));
    for (const [, name] of entries?.matchAll(/^([a-zA-Z0-9][\w.-]{0,49})\s*=/gm) ?? []) add(name, name, "play");
  }
  if (read("Cargo.toml")) {
    add("cargo check", "cargo check", "lint");
    add("cargo test", "cargo test", "test");
    add("cargo build", "cargo build", "build");
  }
  return suggestions;
}

interface Run {
  state: ProjectScriptRunState;
  script: ProjectScript;
  finished: Promise<void>;
  stopping?: Promise<void>;
}

interface ProjectScriptsOptions {
  store: Store;
  dataDir: string;
  terminals: Terminals;
  publish: (message: ServerMessage) => void;
  openPreview: (projectId: string, url: string) => Promise<void>;
}

export class ProjectScripts {
  private runs = new Map<string, Map<string, Run>>();
  private pendingSettles = new Set<string>();
  private moving = new Set<string>();
  private closed = false;

  private options: ProjectScriptsOptions;

  constructor(options: ProjectScriptsOptions) {
    this.options = options;
  }

  suggestions(project: Project): ProjectScript[] {
    return scriptSuggestions(project, this.options.dataDir);
  }

  snapshot(project: Project): ProjectScriptsSnapshot {
    const repo = readRepoScripts(project, this.options.dataDir);
    const scripts = [...project.scripts ?? [], ...(repo && "scripts" in repo ? repo.scripts : [])];
    const runs = this.runs.get(project.id);
    const ids = new Set(scripts.map((s) => s.id));
    for (const [id, run] of runs ?? []) if (!ids.has(id) && run.state.status !== "running") runs?.delete(id);
    return {
      scripts,
      repo: repo && "hash" in repo ? { hash: repo.hash, trusted: project.scriptsTrustHash === repo.hash } : repo,
      runs: Array.from(runs?.values() ?? [], ({ state }) => state),
      suggestions: this.suggestions(project),
    };
  }

  save(project: Project, body: { scripts?: unknown; trustRepoHash?: unknown }): ProjectScriptsSnapshot {
    const { store, dataDir, publish } = this.options;
    const scripts = body.scripts === undefined ? project.scripts ?? [] : cleanScripts(body.scripts, "project");
    let hash = project.scriptsTrustHash ?? null;
    if (body.trustRepoHash !== undefined) {
      if (body.trustRepoHash === null) hash = null;
      else {
        const repo = readRepoScripts(project, dataDir);
        if (!repo || !("hash" in repo) || repo.hash !== body.trustRepoHash) throw new HttpError(409, "Skriptfilen er endret. Åpne prosjektinnstillingene igjen.");
        hash = repo.hash;
      }
    }
    store.saveProjectScripts(project.id, scripts, hash);
    const updated = store.project(project.id)!;
    publish({ type: "project.changed", project: updated });
    return this.snapshot(updated);
  }

  copyToWorktree(source: Project, target: Project): Project {
    const { store, dataDir } = this.options;
    const current = store.project(source.id);
    if (!current || current.path !== source.path) return target;
    const repo = readRepoScripts(target, dataDir);
    const reviewed = current.scriptsTrustHash ? readRepoScripts(current, dataDir) : null;
    // Trust follows the project into new worktrees only for the exact file the user reviewed.
    const hash = reviewed && "hash" in reviewed && reviewed.hash === current.scriptsTrustHash &&
      repo && "hash" in repo && repo.hash === reviewed.hash ? repo.hash : null;
    store.saveProjectScripts(target.id, current.scripts ?? [], hash);
    return store.project(target.id)!;
  }

  run(project: Project, id: string, repoHash?: unknown): ProjectScriptRunState {
    const repo = id.startsWith("repo:") ? readRepoScripts(project, this.options.dataDir) : null;
    const script = repo && "scripts" in repo ? repo.scripts.find((s) => s.id === id) : project.scripts?.find((s) => s.id === id);
    if (!script) throw new HttpError(404, "Fant ikke skriptet");
    if (repo && "hash" in repo && repo.hash !== (repoHash ?? project.scriptsTrustHash)) {
      throw new HttpError(409, "Skriptfilen er endret. Åpne skriptmenyen igjen.");
    }
    return this.start(project, script);
  }

  private start(project: Project, script: ProjectScript): ProjectScriptRunState {
    if (this.closed) throw new HttpError(503, "Appen avsluttes");
    if (this.moving.has(project.id)) throw new HttpError(409, "Prosjektmappen endres");
    let runs = this.runs.get(project.id);
    if (!runs) this.runs.set(project.id, runs = new Map());
    const current = runs.get(script.id);
    if (current?.state.status === "running") return current.state;
    const { terminals, publish } = this.options;
    const startedAt = Date.now();
    const identity = { projectId: project.id, scriptId: script.id, name: script.name, startedAt };
    let terminalId: string;
    try {
      terminalId = terminals.spawnCommand(project, script.name, script.command, script.autoOpenPreview ? { BROWSER: "none" } : {}, "drawer");
    } catch (err) {
      const state = { ...identity, status: "error" as const };
      runs.set(script.id, { state, script, finished: Promise.resolve() });
      publish({ type: "script.state", state });
      throw err;
    }
    const run: Run = { state: { ...identity, terminalId, status: "running" }, script, finished: Promise.resolve() };
    runs.set(script.id, run);
    run.finished = terminals.waitForExit(terminalId).then((exitCode) => {
      const status = run.stopping ? "idle" : exitCode === 0 ? "done" : "error";
      this.setState(run, { ...run.state, status, exitCode });
    });
    publish({ type: "terminal.drawer-started", projectId: project.id, tab: { terminalId, shell: script.name, cwd: project.path, exited: false } });
    this.setState(run, run.state);
    if (script.autoOpenPreview && script.previewUrl) this.openPreview(run, script.previewUrl);
    return run.state;
  }

  private setState(run: Run, state: ProjectScriptRunState): void {
    run.state = state;
    this.options.publish({ type: "script.state", state });
  }

  private openPreview(run: Run, url: string): void {
    if (this.closed || run.stopping || run.state.status !== "running" || run.state.previewUrl) return;
    this.setState(run, { ...run.state, previewUrl: url });
    void this.options.openPreview(run.state.projectId, url).catch(() => undefined);
  }

  serverDetected(projectId: string, terminalId: string, url: string): void {
    for (const run of this.runs.get(projectId)?.values() ?? []) {
      if (run.state.terminalId === terminalId && run.script.autoOpenPreview && !run.script.previewUrl) this.openPreview(run, url);
    }
  }

  async stop(projectId: string, id: string): Promise<ProjectScriptRunState> {
    const run = this.runs.get(projectId)?.get(id);
    if (!run) return { projectId, scriptId: id, status: "idle" };
    await this.stopRun(run);
    return run.state;
  }

  private async stopRun(run: Run): Promise<void> {
    if (run.state.status !== "running" || !run.state.terminalId) return;
    const terminalId = run.state.terminalId;
    const { terminals } = this.options;
    run.stopping ??= (async () => {
      await terminals.stop(terminalId);
      if (!terminals.isExited(terminalId)) await terminals.close(terminalId);
      await run.finished;
    })();
    await run.stopping;
  }

  runWorktreeSetup(project: Project): void {
    void this.runHooks(project.id, "runOnWorktreeCreate");
  }

  projectSettled(projectId: string): void {
    if (this.closed || this.pendingSettles.has(projectId) || this.options.store.hasUnsettledProjectThreads(projectId)) return;
    this.pendingSettles.add(projectId);
    // Archive operations can update several threads or finish a database transaction first.
    queueMicrotask(() => {
      void this.settle(projectId).finally(() => this.pendingSettles.delete(projectId));
    });
  }

  private async settle(projectId: string): Promise<void> {
    if (this.closed || this.moving.has(projectId) || this.options.store.hasUnsettledProjectThreads(projectId)) return;
    const runs = Array.from(this.runs.get(projectId)?.values() ?? []).filter((run) => run.script.stopOnSettle);
    await Promise.allSettled(runs.map((run) => this.stopRun(run)));
    await this.runHooks(projectId, "runOnSettle");
  }

  private eligible(project: Project, hook: "runOnWorktreeCreate" | "runOnSettle"): ProjectScript[] {
    const repo = readRepoScripts(project, this.options.dataDir);
    const trusted = repo && "hash" in repo && repo.hash === project.scriptsTrustHash ? repo.scripts : [];
    return [...project.scripts ?? [], ...trusted].filter((script) => script[hook]);
  }

  private async runHooks(projectId: string, hook: "runOnWorktreeCreate" | "runOnSettle"): Promise<void> {
    const project = this.options.store.project(projectId);
    if (!project) return;
    for (const entry of this.eligible(project, hook)) {
      if (this.closed || this.moving.has(projectId) || (hook === "runOnSettle" && this.options.store.hasUnsettledProjectThreads(projectId))) return;
      const current = this.options.store.project(projectId);
      if (!current || current.path !== project.path) return;
      const script = this.eligible(current, hook).find((item) => item.id === entry.id);
      if (!script) continue;
      try {
        this.start(current, script);
        if (!script.async) await this.runs.get(projectId)?.get(script.id)?.finished;
      } catch {
        // Start failures are reported through script.state. Other hooks still get a turn.
      }
    }
  }

  async duringFolderChange(projectId: string, change: () => Promise<void>): Promise<void> {
    if (this.moving.has(projectId)) throw new HttpError(409, "Prosjektmappen endres");
    this.moving.add(projectId);
    try {
      await change();
      this.runs.delete(projectId);
    } finally {
      this.moving.delete(projectId);
    }
  }

  close(): void {
    this.closed = true;
  }
}
