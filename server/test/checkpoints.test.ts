import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { captureCheckpoint, pruneThreadCheckpoints, rewindToCheckpoint } from "../src/agent/checkpoints.ts";
import { ofType, startHarness, tempDir } from "./helpers.ts";

function repo(t: TestContext) {
  const dir = tempDir(t);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (file: string, text: string | Buffer) => writeFileSync(path.join(dir, file), text);
  const read = (file: string) => readFileSync(path.join(dir, file), "utf8");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  return { dir, git, read, write, file: (file: string) => path.join(dir, file) };
}

test("checkpoints rewind raw working-tree bytes and preserve the user's index, branch, and HEAD", async (t) => {
  const { dir, git, read, write, file } = repo(t);
  write(".gitignore", "ignored\ntracked-ignored\n");
  write(".gitattributes", "*.txt text\n");
  write("staged.txt", "initial\n");
  write("deleted.txt", "before\n");
  write("tracked-ignored", "original");
  git("add", "-A");
  git("add", "-f", "tracked-ignored");
  git("commit", "-qm", "initial");
  write("staged.txt", "staged\n");
  git("add", "staged.txt");
  write("staged.txt", "working\r\n");
  write("tracked-ignored", "working ignored");
  write("original\næ.txt", Buffer.from([0, 13, 10, 255]));
  write("ignored", "keep private local changes");
  write("shape", "file\n");
  symlinkSync("staged.txt", file("link"));
  const head = git("rev-parse", "HEAD");
  const index = readFileSync(file(".git/index"));
  const checkpoint = await captureCheckpoint(dir, "thread", "turn");
  assert.ok(checkpoint);
  assert.equal(checkpoint.fileCount, 8);
  assert.equal(git("show", checkpoint.ref + ":staged.txt"), "working\r\n");

  execFileSync("sh", ["-c", "printf shell > staged.txt; rm deleted.txt; printf new > added; rm shape; mkdir shape; printf new > shape/child"], { cwd: dir });
  write("tracked-ignored", "edited ignored");
  write("original\næ.txt", "changed");
  rmSync(file("link"));
  symlinkSync("added", file("link"));
  chmodSync(file("added"), 0o755);
  const after = await captureCheckpoint(dir, "thread", "turn", undefined, "after");
  assert.ok(after);
  assert.equal(git("show", after.ref + ":staged.txt"), "shell");
  assert.equal(git("show", after.ref + ":added"), "new");

  const result = await rewindToCheckpoint(dir, checkpoint.ref);
  assert.deepEqual(result.restoredFiles.sort(), ["deleted.txt", "link", "original\næ.txt", "shape", "staged.txt", "tracked-ignored"]);
  assert.deepEqual(result.removedFiles, ["added", "shape/child"]);
  assert.equal(read("staged.txt"), "working\r\n");
  assert.equal(read("deleted.txt"), "before\n");
  assert.equal(read("tracked-ignored"), "working ignored");
  assert.equal(read("ignored"), "keep private local changes");
  assert.equal(read("shape"), "file\n");
  assert.deepEqual(readFileSync(file("original\næ.txt")), Buffer.from([0, 13, 10, 255]));
  assert.equal(readlinkSync(file("link")), "staged.txt");
  assert.equal(existsSync(file("added")), false);
  assert.deepEqual(readFileSync(file(".git/index")), index);
  assert.equal(git("show", ":staged.txt"), "staged\n");
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("symbolic-ref", "HEAD").trim(), "refs/heads/main");
  assert.equal(git("stash", "list"), "");
  await pruneThreadCheckpoints(dir, "thread");
  assert.equal(git("for-each-ref", "refs/agentic/checkpoints"), "");
});

test("checkpoint scopes subprojects and rolls back on a conflicting ignored file", async (t) => {
  const { dir, git, read, write, file } = repo(t);
  const folder = file("src");
  mkdirSync(folder);
  write(".gitignore", "src/z/private\n");
  write("outside", "outside before");
  write("src/a", "before");
  write("src/z", "formerly a file");
  const checkpoint = await captureCheckpoint(folder, "thread", "unborn");
  assert.ok(checkpoint);
  assert.equal(checkpoint.fileCount, 2);
  assert.equal(existsSync(file(".git/index")), false);
  write("outside", "outside after");
  write("src/a", "after");
  rmSync(file("src/z"));
  mkdirSync(file("src/z"));
  write("src/z/private", "keep");
  await assert.rejects(rewindToCheckpoint(dir, checkpoint.ref), /different working directory/);
  await assert.rejects(rewindToCheckpoint(folder, "HEAD"), /Invalid Git checkpoint ref/);
  await assert.rejects(rewindToCheckpoint(folder, checkpoint.ref), /conflicts/);
  assert.equal(read("src/a"), "after");
  assert.equal(read("src/z/private"), "keep");
  rmSync(file("src/z/private"));
  assert.deepEqual(await rewindToCheckpoint(folder, checkpoint.ref), { ok: true, restoredFiles: ["a", "z"], removedFiles: [] });
  assert.equal(read("outside"), "outside after");
  assert.equal(read("src/a"), "before");
  assert.equal(existsSync(file(".git/index")), false);
  assert.equal(git("symbolic-ref", "HEAD").trim(), "refs/heads/main");
  assert.equal(await captureCheckpoint(tempDir(t), "thread", "plain"), null);
});

test("a normal Kode shell turn saves its before and after Git trees", async (t) => {
  const { dir, git, write, read } = repo(t);
  write("file.txt", "before");
  const h = await startHarness(t);
  const project = await h.project(dir, { permissionMode: "full" });
  const thread = await h.thread(project.id);
  const endpoint = `/api/threads/${thread.id}`;
  await h.api("POST", endpoint + "/messages", { shell: "printf after > file.txt" });
  await h.finished(thread.id);
  assert.equal(read("file.txt"), "after");
  const [before] = await h.api<{ ref: string; turnId: string }[]>("GET", endpoint + "/checkpoints");
  assert.equal(git("show", before.ref + ":file.txt"), "before");
  assert.equal(git("show", before.ref + "-after:file.txt"), "after");
  await h.api("POST", endpoint + `/checkpoints/${before.turnId}/rewind`);
  assert.equal(read("file.txt"), "before");
});

test("stopping during the pre-turn checkpoint never leaves a pending tool approval", async (t) => {
  const { dir, write, read } = repo(t);
  write("file.txt", "before");
  const h = await startHarness(t);
  const project = await h.project(dir, { permissionMode: "ask" });
  const thread = await h.thread(project.id);
  h.app.runner.send(thread.id, { text: "", shell: "printf after > file.txt" });
  assert.equal(h.app.runner.stop(thread.id), true);
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0]?.status, "stopped");
  assert.equal(events.some(({ type }) => type === "approval.requested"), false);
  assert.equal(read("file.txt"), "before");
});

test("checkpoint excludes Git metadata stored at a custom path inside the working tree", async (t) => {
  const dir = tempDir(t);
  const metadata = path.join(dir, "repo metadata");
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main", `--separate-git-dir=${metadata}`);
  const file = path.join(dir, "file");
  writeFileSync(file, "before");
  const baseline = await captureCheckpoint(dir, "thread", "separate-metadata");
  assert.ok(baseline);
  assert.equal(baseline.fileCount, 1);
  const config = path.join(metadata, "config");
  git("config", "core.fileMode", "false");
  const gitConfig = readFileSync(config);
  writeFileSync(file, "after");
  assert.deepEqual(await rewindToCheckpoint(dir, baseline.ref), { ok: true, restoredFiles: ["file"], removedFiles: [] });
  assert.deepEqual(readFileSync(config), gitConfig);
  assert.equal(readFileSync(file, "utf8"), "before");
});
