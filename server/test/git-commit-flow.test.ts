import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { GitCommitResult, GitCommitStatus, GitPrDraft } from "../../shared/git-commit-flow.ts";
import { GOOD_TOKEN, startFakeGitHub } from "./fake-github.ts";
import { openaiText, sse, startFakeLlm } from "./fake-llm.ts";
import { startHarness, tempDir } from "./helpers.ts";

test("Changes Git API respects the index, targets a thread worktree, and links a GitHub PR", async t => {
  const root = tempDir(t, "ad-commit-flow-");
  const repo = path.join(root, "repo"), remote = path.join(root, "remote.git"), tree = path.join(root, "worktree");
  mkdirSync(repo);
  mkdirSync(remote);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = (folder: string, ...args: string[]) => execFileSync("git", ["-C", folder, ...args], {
    env: { ...env, HOME: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git(remote, "init", "--bare", "-b", "main");
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "core.hooksPath", "/dev/null");
  writeFileSync(path.join(repo, "demo.txt"), "initial\n");
  git(repo, "add", "--", "demo.txt");
  git(repo, "commit", "-m", "Initial");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-u", "origin", "main");
  git(repo, "worktree", "add", "-b", "work/commit", tree);

  let pr: { head: string; base: string; title: string; body: string; draft: boolean } | undefined;
  let prWrites = 0;
  const gh = await startFakeGitHub((req, res, url) => {
    if (!url.pathname.startsWith("/repos/acme/rakett/")) return false;
    const send = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname === "/repos/acme/rakett/git/ref/heads/work/commit") {
      send({ object: { sha: git(remote, "rev-parse", "refs/heads/work/commit") } });
      return true;
    }
    if (url.pathname !== "/repos/acme/rakett/pulls") return false;
    if (req.method === "GET") send(pr ? [{ number: 77, draft: pr.draft }] : []);
    else {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", part => { raw += part; });
      req.on("end", () => {
        pr = JSON.parse(raw);
        prWrites++;
        send({ number: 77, draft: pr?.draft });
      });
    }
    return true;
  });
  t.after(gh.close);
  const savedApi = process.env.AD_GITHUB_API;
  process.env.AD_GITHUB_API = gh.url;
  t.after(() => {
    if (savedApi === undefined) delete process.env.AD_GITHUB_API;
    else process.env.AD_GITHUB_API = savedApi;
  });
  const h = await startHarness(t, { homeDir: root });
  const project = await h.project(repo);
  const thread = h.app.store.createThread(project.id, "code", null, { worktreePath: tree, worktreeBranch: "work/commit" });
  const endpoint = `/api/projects/${project.id}/git`;
  const query = `?threadId=${thread.id}`;
  const status = () => h.api<GitCommitStatus>("GET", endpoint + "/status" + query);
  const post = <T = unknown>(action: string, body: object) => h.api<T>("POST", endpoint + "/" + action, { ...body, threadId: thread.id });

  const demo = path.join(tree, "demo.txt");
  const special = "-literal\tæ.txt";
  writeFileSync(demo, "staged text\n");
  writeFileSync(path.join(tree, special), "untracked text\n");
  symlinkSync(path.join(repo, "demo.txt"), path.join(tree, "outside-link"));
  const initial = await status();
  assert.equal(initial.branch, "work/commit");
  assert.equal(initial.upstream, null);
  assert.deepEqual(initial.files.map(file => [file.path, file.status]), [["demo.txt", ".M"], [special, "??"], ["outside-link", "??"]]);
  assert.equal((await h.api<GitCommitStatus>("GET", endpoint + "/status")).files.length, 0);
  await assert.rejects(post("stage", { paths: [":(glob)*"] }), { status: 409 });
  await assert.rejects(post("discard", { path: "../repo/demo.txt" }), { status: 400 });

  await post("stage", { paths: ["demo.txt", special] });
  await post("unstage", { paths: [special] });
  writeFileSync(demo, "working text\n");
  const mixed = (await status()).files.find(file => file.path === "demo.txt");
  assert.equal(mixed?.staged, true);
  assert.equal(mixed?.unstaged, true);

  const llm = await startFakeLlm(t);
  await assert.rejects(post("commit-message", {}), { status: 409 });
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Test", baseUrl: `${llm.url}/v1` });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Test", model: "commit-test", contextWindow: 100_000 });
  h.app.store.updateThread(thread.id, { modelId: model.id });
  llm.reply(sse(openaiText("Update demo\n\nDescribe the staged change.")));
  const { message } = await post<{ message: string }>("commit-message", {});
  assert.equal(message, "Update demo\n\nDescribe the staged change.");
  const request = llm.requests.at(-1)?.body;
  assert.match(JSON.stringify(request?.messages), /staged text/);
  assert.doesNotMatch(JSON.stringify(request?.messages), /working text|untracked text/);
  assert.equal(request?.tools, undefined);

  await post("discard", { path: "demo.txt" });
  assert.equal(readFileSync(demo, "utf8"), "staged text\n");
  await post("discard", { path: "outside-link" });
  assert.equal(readFileSync(path.join(repo, "demo.txt"), "utf8"), "initial\n");
  assert.equal(existsSync(path.join(tree, "outside-link")), false);
  const commit = await post<GitCommitResult>("commit", { message, push: true });
  assert.deepEqual(commit, { ok: true, sha: git(tree, "rev-parse", "HEAD"), branch: "work/commit", pushed: true });
  assert.equal(git(remote, "rev-parse", "refs/heads/work/commit"), commit.sha);
  assert.equal(git(tree, "show", "HEAD:demo.txt"), "staged text");
  assert.equal((await status()).upstream, "origin/work/commit");
  assert.equal((await status()).files.find(file => file.path === special)?.untracked, true);
  await post("discard", { path: special });
  assert.equal(existsSync(path.join(tree, special)), false);

  for (const name of ["--force", "@{-1}", "work..bad"]) await assert.rejects(post("branch", { action: "create", name }), { status: 400 });
  writeFileSync(demo, "carry work\n");
  await post("branch", { action: "create", name: "work/next" });
  assert.equal((await status()).branch, "work/next");
  assert.equal(h.app.store.thread(thread.id)?.worktreeBranch, "work/next");
  await post("branch", { action: "switch", name: "work/commit" });
  assert.equal(readFileSync(demo, "utf8"), "carry work\n");
  assert.equal(git(repo, "branch", "--show-current"), "main");
  await post("discard", { path: "demo.txt" });

  git(repo, "remote", "add", "github", "https://github.com/acme/rakett.git");
  await h.api("PUT", "/api/github/token", { token: GOOD_TOKEN });
  const draft = await h.api<GitPrDraft>("GET", endpoint + "/pr-draft" + query);
  assert.deepEqual(draft, { head: "work/commit", base: "main", title: "Update demo", body: "Describe the staged change." });
  const pull = await post("pr-draft", draft);
  assert.deepEqual(pr, { ...draft, draft: true });
  assert.deepEqual(pull, { repo: "acme/rakett", number: 77, url: "https://github.com/acme/rakett/pull/77", draft: true });
  assert.deepEqual(h.app.store.thread(thread.id)?.linkedPr, { repo: "acme/rakett", number: 77, url: "https://github.com/acme/rakett/pull/77" });
  assert.deepEqual(await post("open-pr", draft), pull);
  assert.equal(prWrites, 1);

  git(repo, "remote", "remove", "origin");
  writeFileSync(demo, "retain the local commit if push fails\n");
  const local = await post<GitCommitResult>("commit", { message: "Keep local commit", stageAll: true, push: true });
  assert.equal(local.pushed, false);
  assert.ok(local.pushError);
  assert.equal(local.sha, git(tree, "rev-parse", "HEAD"));
  assert.equal(git(remote, "rev-parse", "refs/heads/work/commit"), commit.sha);
});
