import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Project, RepoGroup } from "../../shared/protocol.ts";

const exec = promisify(execFile);
const TTL_MS = 30_000;
const PROJECT_BATCH_SIZE = 8;

async function git(cwd: string, ...args: string[]): Promise<string | null> {
  try {
    const { stdout } = await exec("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd,
      encoding: "utf8",
      timeout: 5_000,
      killSignal: "SIGKILL",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LC_ALL: "C",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return stdout;
  } catch {
    return null;
  }
}

async function inspectProject(project: Project) {
  try {
    const projectRoot = realpathSync(project.path);
    const common = await git(projectRoot, "rev-parse", "--path-format=absolute", "--git-common-dir");
    if (!common) return null;
    const commonDir = realpathSync(common.replace(/\n$/, ""));
    const [ref, worktrees] = await Promise.all([
      git(projectRoot, "rev-parse", "--abbrev-ref", "HEAD"),
      git(projectRoot, "worktree", "list", "--porcelain", "-z"),
    ]);
    const mainRoot = worktrees?.split("\0").find((field) => field.startsWith("worktree "))?.slice(9);
    if (!mainRoot) return null;
    let canonicalMainRoot = mainRoot;
    try { canonicalMainRoot = realpathSync(mainRoot); } catch { /* The main checkout may be unavailable. */ }
    const branch = ref?.trim();
    return { project, projectRoot, commonDir, mainRoot, canonicalMainRoot, branch: branch && branch !== "HEAD" ? branch : null };
  } catch {
    return null;
  }
}

export async function computeRepoGroups(projects: readonly Project[]): Promise<RepoGroup[]> {
  const eligible = projects.filter((project) => !project.folderMissing && !project.archived);
  const repositories = new Map<string, NonNullable<Awaited<ReturnType<typeof inspectProject>>>[]>();
  for (let offset = 0; offset < eligible.length; offset += PROJECT_BATCH_SIZE) {
    const checkouts = await Promise.all(eligible.slice(offset, offset + PROJECT_BATCH_SIZE).map(inspectProject));
    for (const checkout of checkouts) {
      if (!checkout) continue;
      const members = repositories.get(checkout.commonDir);
      if (members) members.push(checkout);
      else repositories.set(checkout.commonDir, [checkout]);
    }
  }

  const groups: RepoGroup[] = [];
  for (const [commonDir, checkouts] of repositories) {
    if (checkouts.length < 2) continue;
    const { mainRoot, canonicalMainRoot } = checkouts[0];
    const main = checkouts.find(({ projectRoot }) => projectRoot === canonicalMainRoot)?.project;
    const members = checkouts.map(({ project, branch }) => ({ projectId: project.id, branch, isMain: project.id === main?.id }));
    members.sort((a, b) => Number(b.isMain) - Number(a.isMain) || (a.branch ?? "").localeCompare(b.branch ?? ""));
    groups.push({
      key: createHash("sha1").update(commonDir).digest("hex").slice(0, 16),
      label: main?.name ?? path.basename(mainRoot),
      mainProjectId: main?.id ?? null,
      members,
    });
  }
  return groups;
}

export class RepoGroupCache {
  private entry?: { fingerprint: string; expiresAt: number; groups: Promise<RepoGroup[]> };

  get(projects: readonly Project[]): Promise<RepoGroup[]> {
    const fingerprint = JSON.stringify(projects
      .map(({ id, path, name, archived, folderMissing }) => [id, path, name, !!archived, !!folderMissing] as const)
      .sort(([a], [b]) => a.localeCompare(b)));
    if (this.entry?.fingerprint === fingerprint && performance.now() < this.entry.expiresAt) return this.entry.groups;

    const entry = { fingerprint, expiresAt: Infinity, groups: computeRepoGroups(projects) };
    this.entry = entry;
    void entry.groups.then(() => {
      entry.expiresAt = performance.now() + TTL_MS;
    }, () => {
      if (this.entry === entry) this.invalidate();
    });
    return entry.groups;
  }

  invalidate(): void {
    this.entry = undefined;
  }
}
