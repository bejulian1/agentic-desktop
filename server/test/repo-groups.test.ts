import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Project } from "../../shared/protocol.ts";
import { computeRepoGroups, RepoGroupCache } from "../src/repo-groups.ts";

function tempDir(t: TestContext): string {
  const root = mkdtempSync(path.join(tmpdir(), "ad-repo-groups-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", [
    "-c", "core.hooksPath=/dev/null",
    "-c", "user.name=Test",
    "-c", "user.email=test@localhost",
    ...args,
  ], {
    cwd,
    stdio: "pipe",
    timeout: 5_000,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

function project(id: string, folder: string): Project {
  return {
    id, path: folder, name: id, permissionMode: "ask",
    createdAt: 0, lastUsedAt: 0, color: null, icon: null, defaultModelId: null, pinned: false,
  };
}

function repository(t: TestContext) {
  const root = tempDir(t);
  const main = project("Main project", path.join(root, "main checkout"));
  mkdirSync(main.path);
  git(main.path, "init", "-b", "main");
  git(main.path, "commit", "--allow-empty", "-m", "Initial commit");
  const addWorktree = (branch: string) => {
    const sibling = project(branch, path.join(root, `worktree ${branch}`));
    git(main.path, "worktree", "add", "-b", branch, sibling.path);
    return sibling;
  };
  return { root, main, addWorktree };
}

test("Git worktrees share a path-free group key and list the main project first", async (t) => {
  const { root, main, addWorktree } = repository(t);
  const sibling = addWorktree("feature");
  const mainAlias = path.join(root, "main alias");
  symlinkSync(main.path, mainAlias, "dir");
  const groups = await computeRepoGroups([sibling, { ...main, path: mainAlias }]);
  assert.equal(groups.length, 1);
  const [group] = groups;
  assert.match(group.key, /^[0-9a-f]{16}$/);
  assert.equal(group.label, main.name);
  assert.equal(group.mainProjectId, main.id);
  assert.deepEqual(group.members, [
    { projectId: main.id, branch: "main", isMain: true },
    { projectId: sibling.id, branch: "feature", isMain: false },
  ]);
  assert.ok(!JSON.stringify(group).includes(root));
});

test("A non-Git folder is omitted", async (t) => {
  assert.deepEqual(await computeRepoGroups([project("plain", tempDir(t))]), []);
});

test("Missing folders are skipped even when the saved flag is absent", async (t) => {
  const { root, main, addWorktree } = repository(t);
  const sibling = addWorktree("feature");
  assert.deepEqual(await computeRepoGroups([
    main,
    { ...sibling, folderMissing: true },
    project("missing", path.join(root, "missing")),
  ]), []);
});

test("A single registered repository is omitted", async (t) => {
  const { main } = repository(t);
  assert.deepEqual(await computeRepoGroups([main]), []);
});

test("Without an eligible main project, siblings use the checkout basename and sort by branch", async (t) => {
  const { main, addWorktree } = repository(t);
  const last = addWorktree("zebra");
  const first = addWorktree("alpha");
  const [group] = await computeRepoGroups([{ ...main, archived: true }, last, first]);
  assert.equal(group.mainProjectId, null);
  assert.equal(group.label, path.basename(main.path));
  assert.deepEqual(group.members, [
    { projectId: first.id, branch: "alpha", isMain: false },
    { projectId: last.id, branch: "zebra", isMain: false },
  ]);
});

test("The cache shares in-flight work and refreshes on project changes or invalidation", async (t) => {
  const { main, addWorktree } = repository(t);
  const sibling = addWorktree("feature");
  const projects = [main, sibling];
  const first = new RepoGroupCache();
  const pending = first.get(projects);
  assert.equal(first.get([sibling, main]), pending);
  assert.equal((await pending)[0].label, main.name);
  git(sibling.path, "branch", "-m", "renamed");
  assert.equal((await first.get(projects))[0].members[1].branch, "feature");
  first.invalidate();
  assert.equal((await first.get(projects))[0].members[1].branch, "renamed");
  assert.equal((await first.get([{ ...main, name: "Renamed project" }, sibling]))[0].label, "Renamed project");
  assert.deepEqual(await first.get([main]), []);
});
