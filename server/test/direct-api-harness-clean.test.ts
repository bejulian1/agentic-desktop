import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { DetectedGitHost, GitHostCatalogEntry } from "../../shared/git-hosts.ts";
import type { Project, Settings, Thread } from "../../shared/protocol.ts";
import { Store } from "../src/db.ts";
import { httpError, openaiText, openaiToolCall, sse, startFakeLlm, type FakeLlm } from "./fake-llm.ts";
import { ofType, startHarness, tempDir, textOf, type Harness } from "./helpers.ts";

async function model(h: Harness, llm: FakeLlm, name: string, supportsTools = true): Promise<string> {
  const provider = await h.api("POST", "/api/providers", {
    kind: "openai-compatible", name, baseUrl: `${llm.url}/v1`, apiKey: "fixture-key",
  });
  return (await h.api("POST", "/api/models", { providerId: provider.id, name, model: name, contextWindow: 100_000, supportsTools })).id;
}

test("Kode names a new thread from prose and recovers from an invalid tool call", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const modelId = await model(h, llm, "kode");
  const project = await h.project();
  writeFileSync(path.join(project.path, "parser.ts"), "export const example = 42;\n");
  const thread = await h.thread(project.id, "code", modelId);
  llm.reply(sse(openaiToolCall("read_file", {}, "invalid")));
  llm.reply(sse(openaiToolCall("read_file", { path: "parser.ts" }, "fixed")));
  llm.reply(sse(openaiText("I found the example.")));

  await h.api("POST", `/api/threads/${thread.id}/messages`, {
    text: "```ts\nconst unhelpfulTitle = true;\n```\n$ npm test\nCould you inspect the parser implementation?",
  });
  const events = await h.finished(thread.id);
  assert.equal(h.app.store.thread(thread.id)?.title, "Inspect the parser implementation");
  assert.deepEqual(ofType(events, "tool.finished").map(({ callId, status }) => [callId, status]), [
    ["invalid", "error"], ["fixed", "done"],
  ]);
  assert.match(llm.requests[1].body.messages.find(({ tool_call_id }: { tool_call_id?: string }) => tool_call_id === "invalid").content, /Mangler påkrevde felt: path/);
  assert.match(textOf(events), /I found the example/);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
});

test("Chat runs a fallback turn with the reserve model's tools and keeps the thread's selected model", async (t) => {
  const h = await startHarness(t);
  const primary = await startFakeLlm(t);
  const reserve = await startFakeLlm(t);
  const primaryId = await model(h, primary, "chat-primary", false);
  const reserveId = await model(h, reserve, "chat-reserve");
  await h.api("PATCH", "/api/settings", { fallbackModelId: reserveId });
  primary.reply(httpError(429, { error: { message: "Busy" } }, { "retry-after": "120" }));
  reserve.reply(sse(openaiToolCall("web_search", {})));
  reserve.reply(sse(openaiText("The reserve model answered.")));
  const thread = await h.thread(null, "chat", primaryId);
  await h.api("PATCH", `/api/threads/${thread.id}`, { chatTools: { web: true } });

  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "Please explain the weather forecast." });
  const events = await h.finished(thread.id);
  assert.equal(primary.requests.length, 1);
  assert.equal(primary.requests[0].body.tools, undefined);
  assert.equal(reserve.requests.length, 2);
  assert.ok(reserve.requests[0].body.tools.some(({ function: fn }: { function: { name: string } }) => fn.name === "web_search"));
  assert.match(ofType(events, "tool.finished")[0].result!, /Forventet for web_search/);
  assert.deepEqual(ofType(events, "model.changed").map(({ from, to, fallback }) => [from.modelId, to.modelId, fallback]), [[primaryId, reserveId, true]]);
  assert.equal(h.app.store.thread(thread.id)?.modelId, primaryId);
  assert.equal(h.app.store.thread(thread.id)?.title, "Explain the weather forecast");
  assert.equal(ofType(events, "run.finished")[0].status, "done");
});

test("startup loads legacy projects and threads without probing ACP or Pi executables", async (t) => {
  const dataDir = tempDir(t);
  const folder = tempDir(t);
  const bin = tempDir(t);
  const marker = path.join(bin, "cli-probe");
  for (const cli of ["pi", "codex", "claude", "gemini", "opencode", "fixture-agent"]) {
    writeFileSync(path.join(bin, cli), '#!/bin/sh\nprintf "%s\\n" "$0" >> "${0%/*}/cli-probe"\n', { mode: 0o700 });
  }
  const previousPath = process.env.PATH;
  process.env.PATH = [bin, previousPath].filter(Boolean).join(path.delimiter);
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  const store = new Store(dataDir);
  const project = store.createProject("Legacy project", folder, "ask");
  const thread = store.createThread(project.id, "code", null, { title: "Legacy conversation" });
  store.appendMessage(thread.id, { role: "user", content: [{ type: "text", text: "An existing message" }] });
  store.close();
  {
    using db = new DatabaseSync(path.join(dataDir, "agentic-desktop.db"));
    db.prepare("UPDATE projects SET default_acp_engine_id = ?, default_acp_model_id = ?, fallback_acp_engine_id = ? WHERE id = ?")
      .run("acp:fixture", "legacy-model", "pi", project.id);
    db.prepare("UPDATE threads SET engine_id = ?, external_session_id = ?, model_id = ? WHERE id = ?")
      .run("acp:fixture", "legacy-session", "legacy-model", thread.id);
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('settings', ?)").run(JSON.stringify({
      workspaceKind: "acp",
      enabledExternalDrivers: ["acp:fixture", "pi"],
      customAcpAgents: [{ id: "acp:fixture", name: "Fixture", command: path.join(bin, "fixture-agent") }],
    }));
  }

  const h = await startHarness(t, { dataDir, homeDir: folder });
  const boot = await h.api<{ projects: Project[]; threads: Thread[]; settings: Settings }>("GET", "/api/bootstrap");
  const [legacyProject] = boot.projects;
  const [legacyThread] = boot.threads;
  assert.equal(boot.settings.workspaceKind, "api");
  assert.equal(legacyProject.defaultAcpEngineId, "acp:fixture");
  assert.equal(legacyProject.defaultAcpModelId, "legacy-model");
  assert.equal(legacyProject.fallbackAcpEngineId, "pi");
  assert.equal(legacyThread.engineId, "acp:fixture");
  assert.equal(legacyThread.externalSessionId, "legacy-session");
  assert.deepEqual(await h.api("GET", "/api/drivers"), []);
  assert.deepEqual(await h.api("POST", "/api/drivers/discover"), []);
  await assert.rejects(h.api("GET", `/api/threads/${thread.id}/acp-session`), { status: 404 });
  await assert.rejects(h.api("POST", "/api/threads", { projectId: project.id, engineId: "pi" }), { status: 400 });

  const llm = await startFakeLlm(t);
  const modelId = await model(h, llm, "direct");
  await h.api("PATCH", `/api/threads/${thread.id}`, { modelId });
  llm.reply(sse(openaiText("The old thread can continue.")));
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "Continue this conversation" });
  assert.equal(ofType(await h.finished(thread.id), "run.finished")[0].status, "done");
  assert.match(JSON.stringify(llm.requests[0].body.messages), /An existing message/);
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, "legacy-session");
  const archived = await h.api("POST", "/api/threads/archive", { projectId: project.id, archived: true });
  assert.ok(archived.ids.includes(thread.id));
  assert.equal(existsSync(marker), false, "no external agent executable was launched");
});

test("the Direct API app exposes nine Git hosts and detects non-GitHub origins", async (t) => {
  const h = await startHarness(t);
  const { hosts } = await h.api<{ hosts: GitHostCatalogEntry[] }>("GET", "/api/git-hosts");
  assert.deepEqual(hosts.map(({ id }) => id), [
    "github", "gitlab", "bitbucket", "codeberg", "azure-devops", "gitea", "github-enterprise", "gitlab-self-managed", "gerrit",
  ]);
  const project = await h.project();
  const git = (...args: string[]) => execFileSync("git", ["-C", project.path, ...args], { stdio: "pipe" });
  git("init");
  for (const [host, remote] of [["gitlab", "https://gitlab.com/team/repo.git"], ["codeberg", "git@codeberg.org:team/repo.git"]]) {
    git("config", "--local", "remote.origin.url", remote);
    const found = await h.api<{ host: DetectedGitHost }>("GET", `/api/projects/${project.id}/git/host`);
    assert.equal(found.host.hostId, host);
    assert.equal(found.host.repo, "team/repo");
  }
});
