import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import {
  createWriteStream, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync,
} from "node:fs";
import { chmod, mkdtemp, readlink, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { TurnCheckpoint } from "../../../shared/protocol.ts";
import type { Store } from "../db.ts";
import { helperEnv } from "../env.ts";
import { isInside } from "../paths.ts";

const PREFIX = "refs/agentic/checkpoints/";
const REF = /^refs\/agentic\/checkpoints\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;
const MAX_OUTPUT = 32 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class GitError extends Error {
  readonly code: number | null;
  constructor(code: number | null, message: string) {
    super(message);
    this.code = code;
  }
}

function gitEnv(source = helperEnv()): NodeJS.ProcessEnv {
  return {
    ...helperEnv(source),
    LC_ALL: "C",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Agentic Desktop",
    GIT_COMMITTER_NAME: "Agentic Desktop",
    GIT_AUTHOR_EMAIL: "checkpoints@agentic.invalid",
    GIT_COMMITTER_EMAIL: "checkpoints@agentic.invalid",
  };
}

export function git(root: string, args: string[], env = gitEnv(), input?: string | Buffer, output?: string): Promise<Buffer> {
  const child = spawn("git", ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", "-c", "core.hooksPath=/dev/null", "-C", root, ...args], {
    env, stdio: ["pipe", "pipe", "pipe"], signal: AbortSignal.timeout(60_000),
  });
  const chunks: Buffer[] = [];
  let size = 0;
  let stderr = "";
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (size > MAX_OUTPUT) reject(new Error("Git checkpoint data exceeds the size limit"));
      else if (code !== 0) reject(new GitError(code, stderr.trim() || `Git checkpoint command failed: ${args[0]}`));
      else resolve();
    });
  });
  child.stderr.on("data", (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString(); });
  child.stdin.on("error", () => undefined);
  child.stdin.end(input);
  const written = output ? pipeline(child.stdout, createWriteStream(output, { flags: "wx", mode: 0o600 })) : undefined;
  if (!written) {
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_OUTPUT) chunks.push(chunk);
      else child.kill("SIGKILL");
    });
  }
  return Promise.all([exited, written]).then(() => Buffer.concat(chunks));
}

interface Workspace {
  root: string;
  folder: string;
  scope: string;
  key: string;
  metadataPaths: string[];
}

export async function repository(projectPath: string, env = gitEnv()): Promise<Workspace | null> {
  try {
    const folder = await realpath(projectPath);
    const top = utf8.decode(await git(folder, ["rev-parse", "--show-toplevel"], env)).replace(/\n$/, "");
    const root = await realpath(top);
    const scope = path.relative(root, folder).split(path.sep).join("/");
    if (scope) safePath(scope);
    const gitDirs = await Promise.all([
      git(root, ["rev-parse", "--absolute-git-dir"], env),
      git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], env),
    ].map(async (result) => realpath(utf8.decode(await result).replace(/\n$/, ""))));
    const metadataPaths = [...new Set(gitDirs)]
      .filter((dir) => isInside(root, dir))
      .map((dir) => path.relative(root, dir).split(path.sep).join("/"));
    // Linked worktrees share refs. Bind the snapshot to the path it was captured from without
    // putting that path in the Git commit.
    return { root, folder, scope, metadataPaths, key: createHash("sha256").update(folder).digest("hex") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof GitError && error.code === 128 && /not a git repository/.test(error.message)) return null;
    throw error;
  }
}

async function withIndex<T>(base: NodeJS.ProcessEnv, run: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const temp = await mkdtemp(path.join(tmpdir(), "agentic-index-"));
  try { return await run({ ...base, GIT_INDEX_FILE: path.join(temp, "index") }); }
  finally { await rm(temp, { recursive: true, force: true }); }
}

interface Entry { mode: string; oid: string }
type Entries = Map<string, Entry>;

function safePath(file: string): string[] {
  const parts = file.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /^\.git[ .]*$/i.test(part) ||
    (process.platform === "win32" && /[\\:]/.test(part)))) throw new Error("Unsafe path in Git checkpoint");
  return parts;
}

function treeEntries(output: Buffer, index = false, excluded: string[] = []): Entries {
  const entries: Entries = new Map();
  for (const item of utf8.decode(output).split("\0")) {
    if (!item) continue;
    const tab = item.indexOf("\t");
    const [mode, typeOrOid, stageOrOid] = item.slice(0, tab).split(" ");
    const file = item.slice(tab + 1);
    if (excluded.some((dir) => file === dir || file.startsWith(dir + "/"))) continue;
    safePath(file);
    if (index && stageOrOid !== "0") continue;
    if (!["100644", "100755", "120000", "160000"].includes(mode)) throw new Error("Unsupported Git checkpoint entry");
    entries.set(file, { mode, oid: index ? typeOrOid : stageOrOid });
  }
  return entries;
}

function writeIndex(root: string, env: NodeJS.ProcessEnv, entries: Entries): Promise<Buffer> {
  const records = [...entries].map(([file, entry]) => `${entry.mode} ${entry.oid}\t${file}\0`);
  return git(root, ["update-index", "-z", "--index-info"], env, records.join(""));
}

// hash-object --stdin-paths accepts Git's C-quoted syntax. Quoting bytes preserves LF, tabs,
// backslashes and non-ASCII paths without letting a filename become a second input record.
function quoteGitPath(file: string): string {
  const bytes = [...Buffer.from(file)].map((byte) =>
    byte < 32 || byte > 126 || byte === 34 || byte === 92 ? "\\" + byte.toString(8).padStart(3, "0") : String.fromCharCode(byte));
  return '"' + bytes.join("") + '"\n';
}

function fingerprint(stat: Stats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

async function snapshot(workspace: Workspace, env: NodeJS.ProcessEnv, remembered?: Entries) {
  const { root, scope, metadataPaths } = workspace;
  const scopePathspec = scope ? `:(top,literal)${scope}` : ":(top)";
  const indexFolder = path.dirname(env.GIT_INDEX_FILE!);
  const excluded = isInside(root, indexFolder) ? [...metadataPaths, path.relative(root, indexFolder)] : metadataPaths;
  const scopeArgs = ["--", scopePathspec, ...excluded.map((file) => `:(exclude,top,literal)${file}`)];
  const [head, staged] = await Promise.all([
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"], env).catch((error: unknown) => {
      if (error instanceof GitError && error.code === 1) return null;
      throw error;
    }),
    git(root, ["ls-files", "--stage", "-z", ...scopeArgs], { ...env, GIT_INDEX_FILE: undefined }),
  ]);
  const committed = head
    ? treeEntries(await git(root, ["ls-tree", "-rz", head.toString().trim(), "--", scopePathspec], env), false, excluded)
    : new Map<string, Entry>();
  const tracked: Entries = new Map([...committed, ...treeEntries(staged, true), ...(remembered ?? [])]);
  for (const [file, entry] of tracked) {
    const stat = workingStat(root, file);
    if (!stat || (stat.isDirectory() && entry.mode !== "160000")) tracked.delete(file);
  }
  await git(root, ["read-tree", "--empty"], env);
  if (tracked.size) await writeIndex(root, env, tracked);
  // Enumerate using Git's ignore and tracked-file rules without invoking configured clean filters.
  await git(root, ["-c", "core.sparseCheckout=false", "-c", "core.fileMode=true", "-c", "core.symlinks=true",
    "add", "-A", "--intent-to-add", "--sparse", ...scopeArgs], env);
  const entries = treeEntries(await git(root, ["ls-files", "--stage", "-z"], env), true);
  const regular: string[] = [];
  const next: Entries = new Map();
  const stamps = new Map<string, string>();
  for (const [file, entry] of entries) {
    const full = path.join(root, file);
    const stat = workingStat(root, file);
    if (entry.mode === "160000") continue; // A nested Git worktree is opaque to the parent repository.
    if (stat && remembered) stamps.set(file, fingerprint(stat));
    if (!stat || (!stat.isFile() && !stat.isSymbolicLink())) {
      next.set(file, { mode: "0", oid: "0".repeat(entry.oid.length) });
    } else if (stat.isSymbolicLink()) {
      const target = await readlink(full, { encoding: "buffer" });
      const oid = (await git(root, ["hash-object", "-w", "--stdin"], env, target)).toString().trim();
      next.set(file, { mode: "120000", oid });
    } else {
      regular.push(file);
      next.set(file, { mode: stat.mode & 0o100 ? "100755" : "100644", oid: "" });
    }
  }
  if (regular.length) {
    const hashes = (await git(root, ["hash-object", "-w", "--no-filters", "--stdin-paths"], env,
      regular.map(quoteGitPath).join(""))).toString().trim().split("\n");
    if (hashes.length !== regular.length) throw new Error("Could not hash all Git checkpoint files");
    regular.forEach((file, index) => { next.get(file)!.oid = hashes[index]; });
  }
  if (next.size) await writeIndex(root, env, next);
  const tree = (await git(root, ["write-tree"], env)).toString().trim();
  return { tree, entries: treeEntries(await git(root, ["ls-tree", "-rz", tree], env)), stamps };
}

function statAt(full: string) {
  try { return lstatSync(full); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

function workingStat(root: string, file: string, protectNested = false) {
  const parts = safePath(file);
  let full = root;
  for (const [i, part] of parts.entries()) {
    full = path.join(full, part);
    const stat = statAt(full);
    if (!stat || i === parts.length - 1) return stat;
    if (!stat.isDirectory() || (protectNested && statAt(path.join(full, ".git")))) return undefined;
  }
}

export async function captureCheckpoint(
  projectPath: string, threadId: string, turnId: string, summary?: string, phase: "before" | "after" = "before", source?: Record<string, string>,
): Promise<TurnCheckpoint | null> {
  const ref = `${PREFIX}${threadId}/${turnId}${phase === "after" ? "-after" : ""}`;
  if (!REF.test(ref)) throw new Error("Invalid Git checkpoint ID");
  const base = gitEnv(source);
  const workspace = await repository(projectPath, base);
  if (!workspace) return null;
  const { root, key } = workspace;
  return withIndex(base, async (env) => {
    const { tree, entries } = await snapshot(workspace, env);
    const commit = (await git(root, ["commit-tree", tree, "-m", `Agentic Desktop checkpoint (${phase})`, "-m", key], env)).toString().trim();
    await git(root, ["update-ref", "--no-deref", ref, commit, "0".repeat(commit.length)], env);
    return { threadId, turnId, ref, fileCount: entries.size, createdAt: Date.now(), ...(summary ? { summary } : {}) };
  });
}

export function listCheckpoints(db: Store, threadId: string): TurnCheckpoint[] {
  return db.listCheckpoints(threadId);
}

export interface CheckpointRewind { ok: true; restoredFiles: string[]; removedFiles: string[] }

export async function rewindToCheckpoint(projectPath: string, ref: string, source?: Record<string, string>): Promise<CheckpointRewind> {
  if (!REF.test(ref)) throw new Error("Invalid Git checkpoint ref");
  const base = gitEnv(source);
  const workspace = await repository(projectPath, base);
  if (!workspace) throw new Error("Could not find the Git checkpoint repository");
  const { root, scope, key, metadataPaths } = workspace;
  return withIndex(base, async (env) => {
    const commit = (await git(root, ["show-ref", "--hash", "--verify", ref], env)).toString().trim();
    const metadata = (await git(root, ["show", "-s", "--format=%b", commit], env)).toString().trim();
    if (metadata !== key) throw new Error("Checkpoint belongs to a different working directory");
    const desired = treeEntries(await git(root, ["ls-tree", "-rz", `${commit}^{tree}`], env));
    if (scope && [...desired.keys()].some((file) => !file.startsWith(scope + "/"))) throw new Error("Checkpoint contains paths outside the project");
    if ([...desired.keys()].some((file) =>
      metadataPaths.some((dir) => file === dir || file.startsWith(dir + "/") || dir.startsWith(file + "/")))) {
      throw new Error("Checkpoint contains a Git metadata path");
    }
    const { entries: current, stamps } = await snapshot(workspace, env, desired);
    const removedFiles = [...current.keys()].filter((file) => !desired.has(file));
    const restoredFiles = [...desired].filter(([file, entry]) => {
      const old = current.get(file);
      return entry.oid !== old?.oid || entry.mode !== old.mode;
    }).map(([file]) => file);
    const replace = [...removedFiles, ...restoredFiles.filter((file) => current.has(file))];
    if (replace.some((file) => current.get(file)?.mode === "160000") || restoredFiles.some((file) => desired.get(file)?.mode === "160000")) {
      throw new Error("A nested Git worktree changed since this checkpoint");
    }
    if (replace.length || restoredFiles.length) await restore(workspace, env, desired, stamps, replace, restoredFiles);
    const relative = (file: string) => scope ? file.slice(scope.length + 1) : file;
    return { ok: true, restoredFiles: restoredFiles.map(relative), removedFiles: removedFiles.map(relative) };
  });
}

async function restore(
  { root, folder }: Workspace, env: NodeJS.ProcessEnv, desired: Entries, stamps: Map<string, string>, replace: string[], install: string[],
): Promise<void> {
  // Staging lives on the worktree's filesystem so application and rollback can use rename().
  const staging = mkdtempSync(path.join(folder, ".agentic-rewind-"));
  const undo: Array<() => void> = [];
  let keepBackup = false;
  try {
    for (const [i, file] of install.entries()) {
      const entry = desired.get(file)!;
      const staged = path.join(staging, `new-${i}`);
      if (entry.mode === "120000") {
        const target = await git(root, ["cat-file", "blob", entry.oid], env);
        await symlink(target, staged);
      } else {
        await git(root, ["cat-file", "blob", entry.oid], env, undefined, staged);
        await chmod(staged, entry.mode === "100755" ? 0o755 : 0o644);
      }
    }

    for (const [i, file] of replace.entries()) {
      const stat = workingStat(root, file, true);
      if (!stat || fingerprint(stat) !== stamps.get(file)) throw new Error(`Working tree changed during rewind: ${file}`);
      const full = path.join(root, file);
      const saved = path.join(staging, `old-${i}`);
      renameSync(full, saved);
      undo.push(() => renameSync(saved, full));
    }
    for (const [i, file] of install.entries()) {
      const full = path.join(root, file);
      let parent = root;
      for (const part of safePath(file).slice(0, -1)) {
        parent = path.join(parent, part);
        const stat = statAt(parent);
        if (!stat) {
          mkdirSync(parent);
          const created = parent;
          undo.push(() => rmdirSync(created));
        } else if (!stat.isDirectory() || statAt(path.join(parent, ".git"))) {
          throw new Error(`Checkpoint conflicts with an existing path: ${file}`);
        }
      }
      const stat = statAt(full);
      if (stat?.isDirectory()) removeEmptyDirectories(full, undo);
      else if (stat) throw new Error(`Checkpoint conflicts with an existing path: ${file}`);
      const staged = path.join(staging, `new-${i}`);
      renameSync(staged, full);
      undo.push(() => renameSync(full, staged));
    }
  } catch (error) {
    const failures: unknown[] = [];
    for (const rollback of undo.reverse()) {
      try { rollback(); } catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      keepBackup = true;
      throw new AggregateError([error, ...failures], `Checkpoint rewind rollback failed. Recovery files: ${staging}`);
    }
    throw error;
  } finally {
    if (!keepBackup) rmSync(staging, { recursive: true, force: true });
  }
}

function removeEmptyDirectories(directory: string, undo: Array<() => void>): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || /^\.git$/i.test(entry.name)) throw new Error(`Checkpoint conflicts with existing files in ${directory}`);
    removeEmptyDirectories(path.join(directory, entry.name), undo);
  }
  const mode = lstatSync(directory).mode;
  rmdirSync(directory);
  undo.push(() => mkdirSync(directory, { mode }));
}

export async function pruneThreadCheckpoints(projectPath: string, threadId: string, source?: Record<string, string>): Promise<void> {
  if (!/^[A-Za-z0-9_-]+$/.test(threadId)) throw new Error("Invalid Git checkpoint thread ID");
  const base = gitEnv(source);
  const workspace = await repository(projectPath, base);
  if (!workspace) return;
  const { root } = workspace;
  const prefix = `${PREFIX}${threadId}/`;
  const refs = (await git(root, ["for-each-ref", "--format=%(refname)", prefix], base)).toString()
    .split("\n").filter((ref) => ref.startsWith(prefix) && REF.test(ref));
  if (refs.length) await git(root, ["update-ref", "--stdin"], base, refs.map((ref) => `option no-deref\ndelete ${ref}\n`).join(""));
}
