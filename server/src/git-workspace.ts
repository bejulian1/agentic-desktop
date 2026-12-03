// Shared runner for explicit manual Git actions. Hooks, fsmonitor and terminal prompts are disabled.
import { spawn, type ChildProcess } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { constants, existsSync, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { lineChangeCounts } from "../../shared/line-diff.ts";
import type { CustomGitHostConfig, DetectedGitHost, GitDiffFile, GitDiffResponse, GitWorkspaceState, Project } from "../../shared/protocol.ts";
import { withProjectChanges } from "./worktree-handoff.ts";
import { readGitHost } from "./git-hosts.ts";
import { HttpError } from "./errors.ts";
import { MAX_TEXT_FILE } from "./files.ts";
import { guardPath, guardProjectRoot, isInside, PathError } from "./paths.ts";

const MAX_DIFF_FILES = 60;
const MAX_DIFF_BYTES = 8 * 1024 * 1024;
const MAX_DIFF_LINES = 20_000;
const MAX_GIT_OUTPUT = 2 * 1024 * 1024;
const BASE_REF = /^[\p{L}\p{N}_][\p{L}\p{N}_.\/-]{0,239}$/u;
const UNTRACKED = Buffer.from("?? ");

type GitChange = {
  path: string;
  oldPath?: string;
  status: NonNullable<GitDiffFile["status"]>;
  oldMode?: string;
  newMode?: string;
  oldObject?: string;
  newObject?: string;
};
type DiffContent = { bytes: Buffer | null; binary?: true; tooLarge?: true };
type OutputLimit = { maxBytes?: number; truncated?: boolean };
const missing: DiffContent = { bytes: null };
const opaque: DiffContent = { bytes: null, binary: true };
const oversized: DiffContent = { bytes: null, tooLarge: true };

// Raw records carry the same names and status as --name-status, plus blob IDs and modes. NUL
// delimiters preserve spaces, tabs and newlines, and blob IDs let us pin reads to this diff.
function nulFields(output: Buffer): Buffer[] {
  const fields: Buffer[] = [];
  let start = 0;
  for (let end = output.indexOf(0); end !== -1; end = output.indexOf(0, start)) {
    fields.push(output.subarray(start, end));
    start = end + 1;
  }
  return fields;
}

function rawChanges(output: Buffer): Map<string, GitChange> {
  const fields = nulFields(output);
  const files = new Map<string, GitChange>();
  for (let i = 0; i < fields.length;) {
    const [oldMode, newMode, oldObject, newObject, code] = fields[i++].subarray(1).toString("ascii").split(" ");
    const first = fields[i++];
    const renamed = code.startsWith("R");
    const last = renamed ? fields[i++] : first;
    if (!first || !last) break; // The output limit can cut through a record.
    if (!isUtf8(first) || !isUtf8(last)) continue;
    const name = last.toString("utf8");
    const status = renamed ? "renamed" : code === "A" ? "added" : code === "D" ? "deleted" : "modified";
    files.set(name, { path: name, oldPath: renamed ? first.toString("utf8") : undefined, status, oldMode, newMode, oldObject, newObject });
  }
  return files;
}

function textContent(bytes: Buffer): DiffContent {
  if (bytes.length > MAX_TEXT_FILE) return oversized;
  if (bytes.includes(0) || !isUtf8(bytes)) return opaque;
  let lines = 0;
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) {
    if (++lines > MAX_DIFF_LINES) return oversized;
  }
  return { bytes };
}

interface GitWorkspaceOptions {
  dataDir: string;
  env: () => Record<string, string>;
  activeProjects: () => Project[];
  customGitHosts?: () => readonly CustomGitHostConfig[];
  rewinding?: () => boolean;
}

export class GitWorkspace {
  busy = false;
  private closed = false;
  private children = new Set<ChildProcess>();
  private hardStops = new Map<ChildProcess, ReturnType<typeof setTimeout>>();
  constructor(options: GitWorkspaceOptions) { this.options = options; }
  private options: GitWorkspaceOptions;
  async close(): Promise<void> {
    this.closed = true;
    const waiting = [...this.children].map((child) => new Promise<void>((resolve) => { child.once("close", () => resolve()); this.stop(child); }));
    await Promise.all(waiting);
  }
  private stop(child: ChildProcess): void {
    if (!child.pid) return;
    try { process.kill(-child.pid, "SIGTERM"); } catch { if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); }
    if (!this.hardStops.has(child)) this.hardStops.set(child, setTimeout(() => {
      if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } }
    }, 2000));
  }
  private clearStop(child: ChildProcess): void { clearTimeout(this.hardStops.get(child)); this.hardStops.delete(child); }
  git(root: string, args: string[], optional?: boolean): Promise<string | null>;
  git(root: string, args: string[], optional: boolean, raw: true, limit?: OutputLimit, indexFile?: string): Promise<Buffer | null>;
  git(root: string, args: string[], optional = false, raw = false, limit?: OutputLimit, indexFile?: string): Promise<string | Buffer | null> {
    if (this.closed) return Promise.reject(new HttpError(503, "Git-arbeidsområdet avsluttes"));
    const env = { ...this.options.env() };
    for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
    Object.assign(env, { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_NO_LAZY_FETCH: "1", LC_ALL: "C" });
    if (indexFile) env.GIT_INDEX_FILE = indexFile;
    return new Promise((resolve, reject) => {
      const child = spawn("git", ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", root, ...args], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      this.children.add(child);
      const out: Buffer[] = [], err: Buffer[] = []; let bytes = 0, failure: Error | null = null;
      const timer = setTimeout(() => { failure = new HttpError(504, "Git brukte for lang tid. Kontroller arbeidsområdet før du prøver igjen."); this.stop(child); }, 30_000);
      const maxBytes = limit?.maxBytes ?? MAX_GIT_OUTPUT;
      const collect = (list: Buffer[]) => (data: Buffer) => {
        if (limit?.truncated || failure) return;
        bytes += data.length;
        if (bytes <= maxBytes) list.push(data);
        else {
          if (list === out && limit) {
            limit.truncated = true;
            out.push(data.subarray(0, data.length - (bytes - maxBytes)));
          } else failure = new HttpError(413, "Git-resultatet er for stort");
          this.stop(child);
        }
      };
      child.stdout!.on("data", collect(out)); child.stderr!.on("data", collect(err));
      child.once("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer); this.clearStop(child); this.children.delete(child);
        reject(new HttpError(503, error.code === "ENOENT" ? "Git er ikke installert eller finnes ikke i PATH" : "Kunne ikke starte Git"));
      });
      child.once("close", (code) => {
        clearTimeout(timer); this.clearStop(child); this.children.delete(child);
        if (failure) return reject(failure);
        if (this.closed) return reject(new HttpError(503, "Git-arbeidsområdet avsluttes"));
        if (code === 0 || limit?.truncated) {
          const bytes = Buffer.concat(out);
          return resolve(raw ? bytes : bytes.toString("utf8"));
        }
        if (optional) return resolve(null);
        const detail = Buffer.concat(err).toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").trim().slice(0, 1200);
        reject(new HttpError(409, `Git kunne ikke fullføre handlingen${detail ? `: ${detail}` : "."}`));
      });
    });
  }
  async gitDiff(project: Project, scope: GitDiffResponse["scope"], baseRef?: string): Promise<GitDiffResponse> {
    if (baseRef !== undefined && !BASE_REF.test(baseRef)) throw new HttpError(400, "Ugyldig Git-grennavn");
    const folder = guardProjectRoot(project.path, this.options.dataDir);
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new HttpError(404, "Prosjektmappen finnes ikke");
    if (baseRef !== undefined && (await this.git(folder, ["check-ref-format", "--allow-onelevel", baseRef], true)) === null) {
      throw new HttpError(400, "Ugyldig Git-grennavn");
    }
    const response: GitDiffResponse = { scope, files: [], isGitRepo: false };
    const root = (await this.git(folder, ["rev-parse", "--show-toplevel"], true))?.replace(/\n$/, "");
    if (!root) return response;
    const repo = guardProjectRoot(root, this.options.dataDir);
    response.isGitRepo = true;
    const head = (await this.git(folder, ["rev-parse", "--verify", "HEAD^{commit}"], true))?.trim();
    if (head) response.headRef = "HEAD";
    let revisions: string[];
    if (scope === "branch") {
      if (!head) return response;
      const remoteDefault = (await this.git(folder, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], true))?.trim();
      const refs = [...new Set([baseRef, remoteDefault, "origin/main", "main", "origin/master", "master"])];
      let mergeBase: string | undefined;
      for (const ref of refs) {
        if (!ref) continue;
        const target = (await this.git(folder, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], true))?.trim();
        if (!target) continue;
        mergeBase = (await this.git(folder, ["merge-base", target, head], true))?.trim();
        if (!mergeBase) throw new HttpError(409, "Grenene har ingen felles commit");
        response.baseRef = ref;
        break;
      }
      if (!mergeBase) return response;
      revisions = [mergeBase, head];
    } else {
      const emptyTree = head ? undefined : (await this.git(folder, ["hash-object", "-t", "tree", "--stdin"]))!.trim();
      revisions = [head ?? emptyTree!];
    }
    const diffLimit: OutputLimit = {};
    const changes = rawChanges((await this.git(folder, [
      "diff", "--raw", "--no-abbrev", "-z", "--relative", "--find-renames", "--no-ext-diff", "--no-textconv",
      "--ignore-submodules=dirty", ...revisions, "--", ".",
    ], false, true, diffLimit))!);
    if (diffLimit.truncated) response.truncated = true;
    if (scope === "working") {
      const statusLimit: OutputLimit = {};
      const status = (await this.git(folder, [
        "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty", "--", ".",
      ], false, true, statusLimit))!;
      if (statusLimit.truncated) response.truncated = true;
      for (const record of nulFields(status)) {
        if (!record.subarray(0, UNTRACKED.length).equals(UNTRACKED) || !isUtf8(record)) continue;
        // Porcelain v1 is always relative to the repo root. Diff paths are project-relative.
        const name = path.relative(folder, path.resolve(repo, record.subarray(UNTRACKED.length).toString("utf8")));
        const tracked = changes.get(name);
        if (!tracked) changes.set(name, { path: name, status: "added" });
        else if (tracked.status === "deleted") changes.set(name, { ...tracked, status: "modified" });
      }
    }

    let bytes = 0;
    for (const change of changes.values()) {
      if (response.files.length >= MAX_DIFF_FILES) {
        response.truncated = true;
        break;
      }
      const file: GitDiffFile = { path: change.path, oldPath: change.oldPath, status: change.status, before: null, after: null, added: 0, removed: 0 };
      const before = await this.diffBlob(folder, change.oldMode, change.oldObject);
      const after = change.status === "deleted" ? missing : scope === "branch"
        ? await this.diffBlob(folder, change.newMode, change.newObject)
        : change.newMode && !["000000", "100644", "100755"].includes(change.newMode) ? opaque
          : await this.diffDiskFile(folder, change.path);
      if (before.tooLarge || after.tooLarge) file.tooLarge = true;
      if (before.binary || after.binary) file.binary = true;
      if (!file.tooLarge && !file.binary) {
        const size = (before.bytes?.length ?? 0) + (after.bytes?.length ?? 0);
        if (bytes + size > MAX_DIFF_BYTES) {
          response.truncated = true;
          break;
        }
        const oldText = before.bytes?.toString("utf8") ?? null;
        const newText = after.bytes?.toString("utf8") ?? null;
        const counts = lineChangeCounts(oldText, newText);
        if (counts.countsExact) {
          bytes += size;
          file.before = oldText;
          file.after = newText;
          file.added = counts.additions;
          file.removed = counts.deletions;
        } else file.tooLarge = true;
      }
      response.files.push(file);
    }
    return response;
  }
  private async diffBlob(folder: string, mode?: string, object?: string): Promise<DiffContent> {
    if (!mode || mode === "000000" || !object) return missing;
    if (mode !== "100644" && mode !== "100755") return opaque;
    // The output limit stops a large blob early, so its size needs no Git process of its own.
    const limit: OutputLimit = {};
    const bytes = await this.git(folder, ["cat-file", "blob", object], true, true, limit);
    if (limit.truncated) return oversized;
    return bytes === null ? opaque : textContent(bytes);
  }
  private async diffDiskFile(folder: string, name: string): Promise<DiffContent> {
    try {
      const { abs } = guardPath(folder, name, this.options.dataDir);
      if (abs !== path.resolve(folder, name)) return opaque; // Never follow symlinks in a diff.
      const file = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile()) return opaque;
        if (stat.size > MAX_TEXT_FILE) return oversized;
        const bytes = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await file.read({ buffer: bytes, offset, length: bytes.length - offset, position: offset });
          if (bytesRead === 0) return textContent(bytes.subarray(0, offset));
          offset += bytesRead;
        }
        return oversized; // A concurrent write grew the file.
      } finally {
        await file.close();
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return missing;
      if (err instanceof PathError || code === "ELOOP" || code === "EACCES" || code === "EPERM") return opaque;
      throw err;
    }
  }
  // A project whose folder is gone has no remote to read. The app shows that state itself (a mark
  // in the sidebar and a line over the message field), and the top bar asks for the host of every
  // project it names: an error here was a failed request in the console for each of them.
  gitHost(project: Project): Promise<DetectedGitHost | null> {
    const root = guardProjectRoot(project.path, this.options.dataDir);
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return Promise.resolve(null);
    return this.detectGitHost(root);
  }
  private detectGitHost(root: string): Promise<DetectedGitHost | null> {
    return readGitHost(this, root, this.options.customGitHosts?.() ?? [], this.options.env().PATH);
  }
  async status(project: Project): Promise<GitWorkspaceState> {
    if (!existsSync(project.path) || !statSync(project.path).isDirectory()) throw new HttpError(404, "Prosjektmappen finnes ikke");
    const empty: GitWorkspaceState = { repository: false, root: project.path, commonDir: null, branch: null, detached: false, hasCommits: false, dirty: false, branches: [], worktrees: [], suggestedParent: path.join(path.dirname(project.path), ".agentic-worktrees"), gitHost: null };
    const rootText = await this.git(project.path, ["rev-parse", "--show-toplevel"], true);
    if (!rootText) return { ...empty, message: "Mappen er ikke et Git-arbeidsområde. Initialiser og lag første commit i Git for å bruke grener og arbeidstrær." };
    const root = guardProjectRoot(rootText.replace(/\r?\n$/, ""), this.options.dataDir);
    const common = (await this.git(root, ["rev-parse", "--git-common-dir"]))!.replace(/\r?\n$/, "");
    const commonDir = guardProjectRoot(realpathSync(path.resolve(root, common)), this.options.dataDir);
    const branch = (await this.git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], true))?.trim() ?? null;
    const hasCommits = (await this.git(root, ["rev-parse", "--verify", "HEAD"], true)) !== null;
    const branches = (await this.git(root, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]))!.split("\n").filter(Boolean);
    const dirty = !!(await this.git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]))?.length;
    const worktrees: GitWorkspaceState["worktrees"] = [];
    const [raw, gitHost] = await Promise.all([this.git(root, ["worktree", "list", "--porcelain", "-z"]), this.detectGitHost(root)]);
    for (const block of raw!.split("\0\0")) {
      const fields = block.split("\0"), folder = fields.find((field) => field.startsWith("worktree "))?.slice(9);
      if (!folder) continue;
      worktrees.push({ path: folder, branch: fields.find((field) => field.startsWith("branch refs/heads/"))?.slice(18) ?? null, detached: fields.includes("detached"), locked: fields.some((field) => field === "locked" || field.startsWith("locked ")), prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")) });
    }
    return { ...empty, repository: true, root, commonDir, branch, detached: hasCommits && !branch, hasCommits, branches, dirty, worktrees, gitHost, suggestedParent: path.join(path.dirname(root), ".agentic-worktrees") };
  }
  async branchName(root: string, value: unknown): Promise<string> {
    if (typeof value !== "string" || !/^[^-\s\x00-\x1f\x7f][^\s\x00-\x1f\x7f]{0,119}$/u.test(value)) throw new HttpError(400, "Bruk et grennavn på 1–120 tegn uten mellomrom eller kontrolltegn");
    if ((await this.git(root, ["check-ref-format", "--branch", value], true))?.trim() !== value) throw new HttpError(400, "Ugyldig Git-grennavn");
    return value;
  }
  async mutation<T>(project: Project, work: (state: GitWorkspaceState) => Promise<T>, options: { newAgentWorktree?: boolean; allowUnborn?: boolean } = {}): Promise<T> {
    if (this.busy || this.options.rewinding?.()) throw new HttpError(409, "En Git-handling pågår. Vent til den er ferdig.");
    this.busy = true;
    try {
      const state = await this.status(project);
      if (!state.repository) throw new HttpError(409, "Prosjektmappen er ikke et Git-repo.");
      if (!state.hasCommits && !options.allowUnborn) throw new HttpError(409, "Prosjektet må være et Git-repo med minst én commit");
      for (const active of options.newAgentWorktree ? [] : this.options.activeProjects()) {
        const other = active.id === project.id ? state : await this.status(active);
        if (other.commonDir === state.commonDir) throw new HttpError(409, "En modell jobber i dette repoet. Stopp eller vent til arbeidet er ferdig.");
      }
      return await work(state);
    } finally { this.busy = false; }
  }
  switchBranch(project: Project, input: { branch: unknown; create?: boolean; base?: unknown }): Promise<GitWorkspaceState> {
    return this.mutation(project, async (state) => {
      const branch = await this.branchName(state.root, input.branch);
      if (state.dirty) throw new HttpError(409, "Arbeidsmappen har lokale endringer. Commit eller flytt endringene før grenbytte; appen sletter eller stasher dem ikke.");
      if (input.create) {
        if (state.branches.includes(branch)) throw new HttpError(409, "Grenen finnes allerede");
        const base = input.base === undefined || input.base === "HEAD" ? "HEAD" : typeof input.base === "string" && state.branches.includes(input.base) ? input.base : null;
        if (!base) throw new HttpError(400, "Startgrenen finnes ikke. Oppfrisk grenlisten.");
        await this.git(state.root, ["switch", "--no-guess", "-c", branch, base]);
      } else {
        if (!state.branches.includes(branch)) throw new HttpError(400, "Velg en lokal gren fra listen");
        await this.git(state.root, ["switch", "--no-guess", branch]);
      }
      return this.status(project);
    });
  }
  private async addWorktree(state: GitWorkspaceState, input: { branch: unknown; path?: unknown; base?: unknown; existing?: boolean }, resolvedBase?: string): Promise<string> {
    const branch = await this.branchName(state.root, input.branch);
    if (input.existing ? !state.branches.includes(branch) : state.branches.includes(branch)) throw new HttpError(409, input.existing ? "Grenen finnes ikke" : "Grenen finnes allerede. Velg en ny gren eller bruk en eksisterende.");
    if (state.worktrees.some((tree) => tree.branch === branch)) throw new HttpError(409, "Grenen er allerede åpen i et arbeidstre");
    const fallback = path.join(state.suggestedParent, `${path.basename(state.root)}-${branch.replaceAll("/", "-")}-${Date.now().toString(36)}`);
    if (input.path !== undefined && typeof input.path !== "string") throw new HttpError(400, "Ugyldig sti for arbeidstreet");
    const target = guardProjectRoot(typeof input.path === "string" && input.path.trim() ? input.path.trim() : fallback, this.options.dataDir);
    if (isInside(state.root, target) || isInside(target, state.root) || existsSync(target)) throw new HttpError(409, "Velg en ny mappe utenfor repoet. Eksisterende mapper blir ikke overskrevet.");
    const base = resolvedBase ?? (input.base === undefined || input.base === "HEAD" ? "HEAD" : typeof input.base === "string" && state.branches.includes(input.base) ? input.base : null);
    if (!base) throw new HttpError(400, "Startgrenen finnes ikke. Oppfrisk grenlisten.");
    await this.git(state.root, ["worktree", "add", ...(input.existing ? [] : ["--no-track", "-b", branch]), "--", target, input.existing ? branch : base]);
    return realpathSync(target);
  }
  createWorktree(project: Project, input: { branch: unknown; path?: unknown; base?: unknown; existing?: boolean }): Promise<{ path: string; state: GitWorkspaceState }> {
    return this.mutation(project, async (state) => ({ path: await this.addWorktree(state, input), state: await this.status(project) }));
  }
  handoffWorktree<T>(project: Project, branch: string, base: unknown, carry: boolean, bind: (folder: string) => T): Promise<T> {
    return this.mutation(project, async (state) => {
      if (state.worktrees[0]?.path !== state.root) throw new HttpError(409, "Tråden ligger allerede i et arbeidstre");
      const ref = base === undefined ? "HEAD" : base;
      if (typeof ref !== "string" || !BASE_REF.test(ref)) throw new HttpError(400, "Ugyldig Git-grennavn");
      const commit = (await this.git(state.root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], true))?.trim();
      if (!commit) throw new HttpError(400, "Startgrenen finnes ikke. Oppfrisk grenlisten.");
      const create = async (apply?: (tree: string) => Promise<void>) => {
        const tree = await this.addWorktree(state, { branch }, commit);
        try {
          await apply?.(tree);
          const folder = guardPath(tree, path.relative(state.root, project.path), this.options.dataDir).abs;
          if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new HttpError(409, "Prosjektmappen mangler i arbeidstreet");
          return bind(folder);
        } catch (error) {
          // An external process may have edited the new tree. Never force removal.
          if (await this.git(state.root, ["worktree", "remove", "--", tree], true) === null)
            throw new HttpError(409, `Tråden ble ikke flyttet. Kontroller arbeidstreet i ${tree}. ${error instanceof Error ? error.message : ""}`);
          await this.git(state.root, ["branch", "-d", "--", branch], true);
          throw error;
        }
      };
      if (!carry || !state.dirty) return create();
      return withProjectChanges(project.path, state.root, commit, this.options.dataDir,
        async (cwd, args, index) => (await this.git(cwd, args, false, true, undefined, index))!, create);
    });
  }
  createAgentWorktree<T>(project: Project, branch: string, start: (worktreePath: string) => T, signal: AbortSignal): Promise<T> {
    // Adding a new worktree at HEAD leaves active checkouts and their branches alone.
    return this.mutation(project, async (state) => {
      const relative = path.relative(state.root, realpathSync(project.path));
      if (relative && (await this.git(state.root, ["cat-file", "-t", `HEAD:${relative}`], true))?.trim() !== "tree") {
        throw new HttpError(409, "Prosjektmappen må finnes i Git-commiten for å lage et isolert arbeidstre.");
      }
      signal.throwIfAborted();
      const root = await this.addWorktree(state, { branch });
      try {
        signal.throwIfAborted();
        return start(path.join(root, relative));
      } catch (error) {
        // Only remove our newly created worktree if it is still clean.
        if (await this.git(state.root, ["worktree", "remove", "--", root], true) !== null) {
          await this.git(state.root, ["branch", "-d", "--", branch], true);
        }
        throw error;
      }
    }, { newAgentWorktree: true });
  }
}
