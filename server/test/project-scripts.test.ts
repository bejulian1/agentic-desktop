import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { DrawerTerminal, Project, ProjectScript, ProjectScriptRunState, ProjectScriptsSnapshot } from "../../shared/protocol.ts";
import { startHarness, tempDir, until } from "./helpers.ts";

function script(id: string, command: string, flags: Partial<ProjectScript> = {}): ProjectScript {
  return { id, name: id, command, icon: "play", ...flags };
}

test("project scripts save, reorder, detect presets and stream real PTY output", async (t) => {
  const h = await startHarness(t);
  const folder = tempDir(t);
  writeFileSync(path.join(folder, "package.json"), JSON.stringify({ scripts: { dev: "node index.js", "test; unsafe": "ignored" } }));
  writeFileSync(path.join(folder, "Makefile"), "test:\n\t@true\n");
  writeFileSync(path.join(folder, "pyproject.toml"), "[tool.pytest.ini_options]\n");
  writeFileSync(path.join(folder, "Cargo.toml"), "[package]\n");
  const project = await h.project(folder);
  const endpoint = `/api/projects/${project.id}/scripts`;
  const saved = [script("tail", "echo script-output; exec sleep 30", { source: "repo" }), script("fail", "exit 7")];

  const get = () => h.api<ProjectScriptsSnapshot>("GET", endpoint);
  assert.deepEqual((await get()).scripts, []);
  const suggestions = await h.api<ProjectScript[]>("GET", endpoint + "/suggestions");
  assert.deepEqual(suggestions.map(({ command }) => command), ["npm run dev", "make test", "python -m pytest", "cargo check", "cargo test", "cargo build"]);
  await assert.rejects(h.api("PUT", endpoint, { scripts: [saved[0], saved[0]] }), { status: 400 });
  await assert.rejects(h.api("PUT", endpoint, { scripts: [script("bad", "true", { previewUrl: "file:///tmp/foo" })] }), { status: 400 });
  await h.api("PUT", endpoint, { scripts: saved });
  assert.equal(h.app.store.project(project.id)?.scripts?.[0].source, "project");
  await h.api("PUT", endpoint, { scripts: [saved[1], { ...saved[0], name: "Tail output" }] });
  assert.deepEqual((await get()).scripts.map(({ name }) => name), ["fail", "Tail output"]);

  const ws = await h.socket();
  const run = await h.api<ProjectScriptRunState>("POST", endpoint + "/tail/run");
  assert.equal(run.status, "running");
  assert.equal((await h.api<ProjectScriptRunState>("POST", endpoint + "/tail/run")).terminalId, run.terminalId);
  const tabs = await h.api<DrawerTerminal[]>("GET", `/api/projects/${project.id}/terminal-drawer`);
  assert.equal(tabs.find(({ terminalId }) => terminalId === run.terminalId)?.shell, "Tail output");
  ws.send({ type: "terminal.attach", projectId: project.id, terminalId: run.terminalId, cols: 80, rows: 24 });
  await ws.waitFor((message) => (message.type === "terminal.opened" && message.replay.includes("script-output")) ||
    (message.type === "terminal.output" && message.data.includes("script-output")));
  assert.equal((await h.api<ProjectScriptRunState>("POST", endpoint + "/tail/stop")).status, "idle");
  assert.ok(h.app.terminals.isExited(run.terminalId!));

  await h.api("POST", endpoint + "/fail/run");
  const failed = await ws.waitFor((message) => message.type === "script.state" && message.state.scriptId === "fail" && message.state.status === "error");
  assert.equal(failed.type === "script.state" && failed.state.exitCode, 7);
  await h.api("PUT", endpoint, { scripts: [] });
  assert.deepEqual((await get()).scripts, []);
  assert.equal(h.app.store.project(project.id)?.scripts, undefined);
});

test("last thread stops running scripts and only a reviewed repository snapshot may run automatically", async (t) => {
  const h = await startHarness(t);
  const folder = tempDir(t);
  const config = path.join(folder, ".agentic", "scripts.json");
  const repoScripts = [script("cleanup", "echo repo > repo-settled", { runOnSettle: true })];
  mkdirSync(path.dirname(config));
  const outside = path.join(tempDir(t), "outside.json");
  writeFileSync(outside, JSON.stringify(repoScripts));
  symlinkSync(outside, config);
  const project = await h.project(folder);
  const endpoint = `/api/projects/${project.id}/scripts`;
  const get = () => h.api<ProjectScriptsSnapshot>("GET", endpoint);
  assert.ok("error" in (await get()).repo!);
  unlinkSync(config);
  writeFileSync(config, " ".repeat(128 * 1024) + JSON.stringify(repoScripts));
  assert.ok("error" in (await get()).repo!);
  writeFileSync(config, JSON.stringify({ scripts: repoScripts }));

  const first = await h.thread(project.id);
  const last = await h.thread(project.id);
  await h.api("PUT", endpoint, { scripts: [
    script("service", "echo service-ready; exec sleep 30", { stopOnSettle: true }),
    script("settle", "echo project >> settled", { runOnSettle: true }),
  ] });
  const status = async (id: string) => (await get()).runs.find((run) => run.scriptId === id)?.status;
  await h.api("POST", endpoint + "/service/run");
  await h.api("PATCH", `/api/threads/${first.id}`, { settled: true });
  assert.equal(await status("service"), "running");
  await h.api("POST", "/api/threads/archive", { ids: [last.id, last.id] });
  await until(async () => await status("settle") === "done", "project cleanup", 3000);
  assert.equal(await status("service"), "idle");
  assert.ok(!existsSync(path.join(folder, "repo-settled")));
  assert.equal(readFileSync(path.join(folder, "settled"), "utf8"), "project\n");

  const repo = (await get()).repo!;
  assert.ok("hash" in repo && !repo.trusted);
  const repoRun = endpoint + "/repo%3Acleanup/run";
  await assert.rejects(h.api("POST", repoRun, { repoHash: "stale" }), { status: 409 });
  await assert.rejects(h.api("PUT", endpoint, { trustRepoHash: "stale" }), { status: 409 });
  await h.api("PUT", endpoint, { trustRepoHash: repo.hash });
  const approved = await h.thread(project.id);
  await h.api("PATCH", `/api/threads/${approved.id}`, { archived: true });
  await until(async () => await status("repo:cleanup") === "done", "repository cleanup", 3000);
  assert.equal(readFileSync(path.join(folder, "repo-settled"), "utf8"), "repo\n");

  const altered = await h.thread(project.id);
  writeFileSync(config, JSON.stringify([script("cleanup", "echo changed > repo-settled", { runOnSettle: true })]));
  await h.api("PATCH", `/api/threads/${altered.id}`, { archived: true });
  await until(() => readFileSync(path.join(folder, "settled"), "utf8") === "project\nproject\nproject\n", "third cleanup", 3000);
  const changed = (await get()).repo;
  assert.ok(changed && "trusted" in changed && !changed.trusted);
  assert.equal(readFileSync(path.join(folder, "repo-settled"), "utf8"), "repo\n");
});

test("script previews use explicit URLs or confirmed ports owned by the script terminal", async (t) => {
  const h = await startHarness(t);
  const project = await h.project();
  const endpoint = `/api/projects/${project.id}/scripts`;
  const navigate = t.mock.method(h.app.browser, "navigate", async (_projectId: string, url: string) => url);
  await h.api("PUT", endpoint, { scripts: [
    script("explicit", "exec sleep 30", { autoOpenPreview: true, previewUrl: "http://localhost:4000/" }),
    script("detect", `exec node -e 'require("node:http").createServer((_, res) => res.end("ok")).listen(0, "127.0.0.1", function () { console.log("http://127.0.0.1:" + this.address().port) })'`, { autoOpenPreview: true }),
  ] });
  const ws = await h.socket();
  await h.api("POST", endpoint + "/explicit/run");
  assert.deepEqual(navigate.mock.calls[0].arguments, [project.id, "http://localhost:4000/"]);
  await h.api("POST", endpoint + "/explicit/stop");
  await h.api("POST", endpoint + "/detect/run");
  const notice = await ws.waitFor((message) => message.type === "script.state" && message.state.scriptId === "detect" && !!message.state.previewUrl, 3000);
  assert.ok(notice.type === "script.state" && notice.state.previewUrl);
  assert.match(notice.state.previewUrl, /^http:\/\/localhost:\d+$/);
  assert.deepEqual(navigate.mock.calls[1].arguments, [project.id, notice.state.previewUrl]);
  await h.api("POST", endpoint + "/detect/stop");
});

test("new worktrees inherit user scripts and exact repository approval", async (t) => {
  const root = tempDir(t);
  const folder = path.join(root, "repo");
  mkdirSync(path.join(folder, ".agentic"), { recursive: true });
  writeFileSync(path.join(folder, ".agentic", "scripts.json"), JSON.stringify([
    script("repo-hook", "echo repo > repo-setup", { runOnWorktreeCreate: true }),
  ]));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "core.hooksPath=/dev/null", ...args], {
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe",
  });
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "fixture");

  const h = await startHarness(t);
  const project = await h.project(folder);
  const endpoint = `/api/projects/${project.id}`;
  const saved = script("project-hook", "echo project > project-setup", { runOnWorktreeCreate: true });
  const snapshot = await h.api<ProjectScriptsSnapshot>("PUT", endpoint + "/scripts", { scripts: [saved] });
  const create = async (branch: string, base?: string) => (await h.api<{ project: Project }>("POST", endpoint + "/git/worktrees",
    { branch, base, path: path.join(root, branch) })).project;
  const untrusted = await create("untrusted");
  await until(() => existsSync(path.join(untrusted.path, "project-setup")), "project worktree hook", 3000);
  assert.ok(!existsSync(path.join(untrusted.path, "repo-setup")));

  assert.ok(snapshot.repo && "hash" in snapshot.repo);
  await h.api("PUT", endpoint + "/scripts", { trustRepoHash: snapshot.repo.hash });
  const trusted = await create("trusted");
  await until(() => existsSync(path.join(trusted.path, "repo-setup")), "trusted worktree hook", 3000);
  assert.equal(trusted.scripts?.[0].id, saved.id);
  assert.equal(readFileSync(path.join(trusted.path, "project-setup"), "utf8"), "project\n");
  assert.ok(!existsSync(path.join(folder, "project-setup")));

  git("switch", "-c", "different-base");
  writeFileSync(path.join(folder, ".agentic", "scripts.json"), JSON.stringify([
    script("repo-hook", "echo changed > repo-setup", { runOnWorktreeCreate: true }),
  ]));
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "change scripts");
  git("switch", "main");
  const changed = await create("different-worktree", "different-base");
  assert.equal(changed.scriptsTrustHash, undefined);
  await until(() => existsSync(path.join(changed.path, "project-setup")), "setup in different worktree", 3000);
  const changedScripts = await h.api<ProjectScriptsSnapshot>("GET", `/api/projects/${changed.id}/scripts`);
  assert.ok(changedScripts.repo && "trusted" in changedScripts.repo && !changedScripts.repo.trusted);
  assert.ok(!changedScripts.runs.some((run) => run.scriptId === "repo:repo-hook"));
  assert.ok(!existsSync(path.join(changed.path, "repo-setup")));
});
