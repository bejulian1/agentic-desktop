import assert from "node:assert/strict";
import { existsSync, linkSync, readFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { CustomAcpAgentConfig, DriverAvailability, PermissionMode, Thread } from "../../shared/protocol.ts";
import type { McpServerView } from "../../shared/mcp.ts";
import { forwardableMcp } from "../src/drivers/acp/catalog.ts";
import { AcpAgentDriver } from "../src/drivers/acp/driver.ts";
import type { DriverEventSink, DriverTurnRequest } from "../src/drivers/types.ts";
import { ofType, startHarness, tempDir, textOf, until, type Harness } from "./helpers.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const ENGINE = "acp:mock-local";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
interface Trace { method: string; pid: number; params: any }

function mockConfig(trace: string, behavior?: string): CustomAcpAgentConfig {
  return { id: ENGINE, name: "Mock ACP", command: process.execPath, args: [FIXTURE, trace, ...(behavior ? [behavior] : [])] };
}

function traceOf(file: string): Trace[] {
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

async function fixture(t: TestContext, permissionMode: PermissionMode = "full", behavior?: string) {
  const temp = tempDir(t);
  const cwd = path.join(temp, "workspace");
  mkdirSync(cwd);
  const trace = path.join(temp, "rpc.jsonl");
  const h = await startHarness(t);
  await h.api("PATCH", "/api/settings", { customAcpAgents: [mockConfig(trace, behavior)] });
  const project = await h.project(cwd, { permissionMode });
  return { h, project, cwd, temp, trace };
}

async function threadFor(h: Harness, projectId: string, modelId?: string) {
  return h.api<Thread>("POST", "/api/threads", { projectId, mode: "code", engineId: ENGINE, modelId });
}

function message(h: Harness, thread: Thread, text: string, attachments?: unknown[]) {
  return h.api("POST", `/api/threads/${thread.id}/messages`, { text, attachments });
}

test("ACP catalog discovers without running the custom executable and applies settings changes", async (t) => {
  const { h, trace } = await fixture(t);
  const discovered = await h.api<DriverAvailability[]>("POST", "/api/drivers/discover");
  for (const [id, command] of [["claude-code", "claude-agent-acp"], ["codex", "codex-acp"], ["gemini", "gemini"], ["opencode", "opencode"]]) {
    assert.equal(discovered.find((driver) => driver.id === "acp:" + id)?.command, command);
  }
  assert.equal(discovered.find(({ id }) => id === ENGINE)?.installed, true);
  assert.equal(discovered.find(({ id }) => id === ENGINE)?.version, null);
  assert.equal(existsSync(trace), false);
  await h.api("PATCH", "/api/settings", { customAcpAgents: [] });
  assert.equal(h.app.drivers.get(ENGINE), undefined);
});

test("Runner streams ACP text, thoughts, tools and plans, resumes without replay, and closes deleted threads", async (t) => {
  const { h, project, cwd, trace } = await fixture(t, "full", "auth");
  writeFileSync(path.join(cwd, "context.txt"), "attached context");
  const image = await h.api("POST", "/api/images", { name: "sample.png", mime: "image/png", data: PNG });
  const thread = await threadFor(h, project.id, "large");
  await h.api("PATCH", `/api/threads/${thread.id}`, { planMode: true });
  await message(h, thread, "first", [{ kind: "file", path: "context.txt" }, { kind: "image", imageId: image.id, name: "sample.png" }]);
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.equal(textOf(events), "ACP answer");
  assert.equal(ofType(events, "thinking.delta").map(({ text }) => text).join(""), "Considering the request");
  const start = ofType(events, "tool.started").find(({ tool }) => tool === "read");
  assert.ok(start);
  assert.equal(ofType(events, "tool.output").filter(({ callId }) => callId === start.callId).map(({ text }) => text).join(""), "read file");
  assert.equal(ofType(events, "tool.finished").find(({ callId }) => callId === start.callId)?.status, "done");
  assert.equal(h.app.store.thread(thread.id)?.plan, "- [x] Inspect\n- [ ] Report");
  assert.equal(h.app.store.usage(thread.id).outputTokens, 2);
  const sessionId = h.app.store.thread(thread.id)?.externalSessionId;
  assert.ok(sessionId);
  assert.deepEqual(traceOf(trace).slice(0, 6).map(({ method }) => method), [
    "initialize", "session/new", "authenticate", "session/new", "session/set_mode", "session/set_model",
  ]);
  const first = traceOf(trace).find(({ method: methodName }) => methodName === "session/prompt")!;
  assert.match(first.params.prompt[1].text, /attached context/);
  assert.deepEqual(first.params.prompt.at(-1), { type: "image", mimeType: "image/png", data: PNG });
  assert.match(first.params.prompt[0].text, /plan mode/);
  const availability = (await h.api<DriverAvailability[]>("POST", "/api/drivers/discover")).find(({ id }) => id === ENGINE);
  assert.equal(availability?.version, "0.9.1");
  assert.equal(availability?.capabilities.resumeSession, true);
  assert.deepEqual(availability?.models.map(({ id }) => id), ["small", "large"]);

  await h.api("PATCH", `/api/threads/${thread.id}`, { planMode: false });
  await message(h, thread, "second");
  assert.equal(textOf(await h.finished(thread.id, 2)), "ACP answerACP answer");
  // The warm process still holds the session, so the second turn neither reloads nor replays it.
  assert.equal(traceOf(trace).filter(({ method: methodName }) => methodName === "session/load").length, 0);
  assert.equal(traceOf(trace).filter(({ method: methodName }) => methodName === "session/prompt")[1].params.sessionId, sessionId);

  const driver = h.app.drivers.get(ENGINE);
  assert.ok(driver instanceof AcpAgentDriver);
  await driver.closeSession(thread.id);
  await until(() => !alive(first.pid), "idle adapter to exit");
  await message(h, thread, "third");
  assert.equal(textOf(await h.finished(thread.id, 3)), "ACP answer".repeat(3));
  const loaded = traceOf(trace).find(({ method: methodName }) => methodName === "session/load");
  // Wave 5: the app's own thread tools (the ACP MCP bridge) go with every project session; the
  // user's MCP servers would only follow with full access.
  assert.deepEqual(loaded?.params, { cwd, sessionId, mcpServers: [h.app.acpMcpBridge.serverConfig(thread.id, h.app.url)] });
  assert.notEqual(loaded?.pid, first.pid);
  const third = traceOf(trace).filter(({ method: methodName }) => methodName === "session/prompt")[2];
  assert.equal(third.params.sessionId, sessionId);
  assert.doesNotMatch(JSON.stringify(third.params.prompt), /Previous conversation/);
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, sessionId);

  await h.api("DELETE", `/api/threads/${thread.id}`);
  await until(() => !alive(loaded!.pid), "deleted thread adapter to exit");
});

test("ACP peers without session/load reuse the warm session and start with local history after a restart", async (t) => {
  const { h, project, trace } = await fixture(t, "full", "no-load");
  const thread = await threadFor(h, project.id);
  await message(h, thread, "first");
  await h.finished(thread.id);
  const session = h.app.store.thread(thread.id)?.externalSessionId;
  await message(h, thread, "second");
  await h.finished(thread.id, 2);
  const driver = h.app.drivers.get(ENGINE);
  assert.ok(driver instanceof AcpAgentDriver);
  await driver.closeSession(thread.id);
  await message(h, thread, "third");
  assert.equal(textOf(await h.finished(thread.id, 3)), "ACP answer".repeat(3));
  const events = traceOf(trace);
  assert.equal(events.filter(({ method }) => method === "session/load").length, 0);
  const prompts = events.filter(({ method }) => method === "session/prompt");
  assert.equal(prompts[0].params.sessionId, session);
  assert.equal(prompts[1].params.sessionId, session);
  assert.notEqual(prompts[2].params.sessionId, session);
  assert.match(prompts[2].params.prompt[0].text, /Previous conversation.*\bfirst\b/s);
});

test("ACP peers that cannot load a stale session start a new one with local history", async (t) => {
  const { h, project, trace } = await fixture(t, "full", "stale");
  const thread = await threadFor(h, project.id);
  await message(h, thread, "first");
  await h.finished(thread.id);
  const stale = h.app.store.thread(thread.id)?.externalSessionId;
  const driver = h.app.drivers.get(ENGINE);
  assert.ok(driver instanceof AcpAgentDriver);
  await driver.closeSession(thread.id);
  await message(h, thread, "second");
  const events = await h.finished(thread.id, 2);
  assert.equal(ofType(events, "run.finished").at(-1)?.status, "done");
  assert.deepEqual(traceOf(trace).filter(({ pid }) => pid !== traceOf(trace)[0].pid).map(({ method }) => method).slice(0, 3),
    ["initialize", "session/load", "session/new"]);
  const prompt = traceOf(trace).filter(({ method }) => method === "session/prompt")[1];
  assert.notEqual(prompt.params.sessionId, stale);
  assert.match(prompt.params.prompt[0].text, /Previous conversation.*\bfirst\b/s);
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, prompt.params.sessionId);
});

test("ACP permission options round-trip through Runner and a capped thread cannot escalate", async (t) => {
  const { h, project, cwd } = await fixture(t);
  const thread = await threadFor(h, project.id);
  for (const [index, decision, optionId] of [[1, "allow", "yes"], [2, "deny", "no"]] as const) {
    await message(h, thread, "permission");
    await until(async () => ofType((await h.events(thread.id)).map(({ event }) => event), "approval.requested").length === index, "ACP approval");
    const approval = ofType((await h.events(thread.id)).map(({ event }) => event), "approval.requested").at(-1)!;
    assert.equal(approval.title, "Run local check");
    assert.equal(approval.canAllowAlways, true);
    await h.api("POST", `/api/approvals/${approval.approvalId}`, { decision });
    const text = textOf(await h.finished(thread.id, index));
    assert.ok(text.endsWith(JSON.stringify({ outcome: { outcome: "selected", optionId } })));
  }

  const capped = h.app.store.createThread(project.id, "code", null, { engineId: ENGINE, permissionCap: "ask" });
  await message(h, capped, "capped");
  const denied = await h.finished(capped.id);
  assert.equal(ofType(denied, "approval.requested").length, 0);
  assert.equal(textOf(denied), '{"outcome":{"outcome":"selected","optionId":"no"}}');
  await message(h, capped, "capped-callbacks");
  const events = await h.finished(capped.id, 2);
  assert.equal(ofType(events, "approval.requested").length, 0);
  assert.match(textOf(events), /Restricted$/);
  assert.equal(existsSync(path.join(cwd, "blocked.txt")), false);
});

test("ACP file callbacks bound and guard text access in both directions", async (t) => {
  const { h, project, cwd, temp } = await fixture(t);
  const outside = path.join(temp, "outside.txt");
  writeFileSync(outside, "outside");
  writeFileSync(path.join(cwd, "a.txt"), "first\nsecond\nthird");
  writeFileSync(path.join(cwd, ".env"), "private");
  writeFileSync(path.join(cwd, "large.txt"), "x".repeat(1024 * 1024 + 1));
  symlinkSync(outside, path.join(cwd, "escape"));
  symlinkSync(temp, path.join(cwd, "escape-dir"));
  symlinkSync(".env", path.join(cwd, "env-alias"));
  linkSync(outside, path.join(cwd, "hardlink"));
  const thread = await threadFor(h, project.id);
  await message(h, thread, "files");
  assert.equal(textOf(await h.finished(thread.id)), "File checks passed");
  assert.equal(readFileSync(path.join(cwd, "out.txt"), "utf8"), "written");
  assert.equal(readFileSync(outside, "utf8"), "outside");
  assert.equal(readFileSync(path.join(cwd, ".env"), "utf8"), "private");
  assert.equal(existsSync(path.join(cwd, "big-out.txt")), false);
  assert.equal(readFileSync(path.join(cwd, "new/nested/created.txt"), "utf8"), "nested");
  assert.equal(existsSync(path.join(temp, "new")), false);
  assert.equal(existsSync(path.join(cwd, ".env.d")), false);
});

test("ACP terminal callbacks confine cwd and bound output, report exit, kill, and release", async (t) => {
  const { h, project, trace } = await fixture(t);
  t.after(() => {
    // The fixture leaves a descendant outside the process group holding the output pipe.
    const orphan = traceOf(trace).find(({ method }) => method === "orphan-pid")?.params;
    if (orphan && alive(orphan)) process.kill(orphan, "SIGKILL");
  });
  const thread = await threadFor(h, project.id);
  await message(h, thread, "terminal");
  assert.equal(textOf(await h.finished(thread.id)), "Terminal checks passed");
});

test("ACP cancellation reaps terminal commands and shuts down an unresponsive peer", async (t) => {
  const { h, project, trace } = await fixture(t);
  const thread = await threadFor(h, project.id);
  await message(h, thread, "wait");
  await until(() => traceOf(trace).some(({ method }) => method === "terminal-pid"), "terminal child");
  const [first] = traceOf(trace).filter(({ method }) => method === "terminal-pid");
  await h.api("POST", `/api/threads/${thread.id}/stop`);
  assert.equal(ofType(await h.finished(thread.id), "run.finished").at(-1)?.status, "stopped");
  await until(() => !alive(first.params), "terminal process to exit");
  assert.equal(traceOf(trace).filter(({ method }) => method === "session/cancel").length, 1);
  assert.equal(alive(first.pid), true);

  await message(h, thread, "ignore-cancel");
  await until(() => traceOf(trace).filter(({ method }) => method === "terminal-pid").length === 2, "second terminal child");
  const second = traceOf(trace).filter(({ method }) => method === "terminal-pid")[1];
  assert.equal(second.pid, first.pid);
  await h.api("POST", `/api/threads/${thread.id}/stop`);
  assert.equal(ofType(await h.finished(thread.id, 2), "run.finished").at(-1)?.status, "stopped");
  assert.equal(alive(second.params), false);
  assert.equal(alive(second.pid), false);

  await message(h, thread, "wait");
  await until(() => traceOf(trace).filter(({ method }) => method === "terminal-pid").length === 3, "third terminal child");
  const third = traceOf(trace).filter(({ method }) => method === "terminal-pid")[2];
  await h.app.close();
  assert.equal(alive(third.params), false);
  assert.equal(alive(third.pid), false);
});

test("ACP answers a permission request sent after cancellation with the cancelled outcome", async (t) => {
  const { h, project, trace } = await fixture(t);
  const thread = await threadFor(h, project.id);
  await message(h, thread, "late-permission");
  await until(() => traceOf(trace).some(({ method }) => method === "waiting"), "waiting prompt");
  await h.api("POST", `/api/threads/${thread.id}/stop`);
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished").at(-1)?.status, "stopped");
  assert.equal(ofType(events, "approval.requested").length, 0);
  await until(() => traceOf(trace).some(({ method }) => method === "late-permission"), "late permission answer");
  assert.deepEqual(traceOf(trace).find(({ method }) => method === "late-permission")?.params, { outcome: { outcome: "cancelled" } });
});

test("ACP warm pool separates threads and their workspaces, and evicts when idle", async (t) => {
  const temp = tempDir(t);
  const other = path.join(temp, "other");
  mkdirSync(other);
  const trace = path.join(temp, "rpc.jsonl");
  const driver = new AcpAgentDriver(mockConfig(trace), {
    dataDir: path.join(temp, "private"), commandTimeoutMs: 10_000, idleTtlMs: 400,
    scrub: () => ({ names: [], values: [] }),
  });
  t.after(() => driver.closeAll());
  const request: DriverTurnRequest = {
    threadId: "first", messageId: "message", turnId: "turn", runId: "run", projectId: null, text: "first",
    cwd: temp, modelId: null, reasoning: null, planMode: false, permissionMode: "full", externalSessionId: null, history: [],
  };
  const sink: DriverEventSink = {
    onTextDelta() {}, onThinkingDelta() {}, onToolStart() {}, onToolOutput() {}, onToolFinish() {},
    onUsage() {}, onPlanUpdate() {}, onExternalSessionId() {}, onError() {},
    async onRequestApproval() { return "deny"; },
    async onRequestUserInput() { return { cancelled: true, answers: [] }; },
    async onRequestSecret() { return { ok: false, cancelled: true }; },
  };
  await Promise.all([
    driver.startTurn(request, sink, new AbortController().signal),
    driver.startTurn({ ...request, threadId: "second" }, sink, new AbortController().signal),
    driver.startTurn({ ...request, threadId: "third", cwd: other }, sink, new AbortController().signal),
  ]);
  const updates = traceOf(trace);
  const roots = updates.filter(({ method }) => method === "session/new");
  assert.equal(new Set(roots.filter(({ params }) => params.cwd === temp).map(({ pid }) => pid)).size, 2);
  assert.equal(roots.filter(({ params }) => params.cwd === other).length, 1);
  assert.equal(new Set(roots.map(({ pid }) => pid)).size, 3);
  assert.equal(updates.filter(({ method }) => method === "initialize").length, 3);
  await until(() => roots.every(({ pid }) => !alive(pid)), "idle adapter eviction");
});

test("ACP MCP forwarding preserves compatible auto-approved configs and drops restricted or secret configs", async () => {
  const stdio: McpServerView = {
    id: "mcp-test", name: "MCP Test", slug: "stdio-test", transport: "stdio", command: process.execPath, args: ["server.mjs"],
    env: [{ name: "APP_MODE", value: "test", secret: false, set: true }], url: "", headers: [],
    enabled: true, code: true, chat: false, approval: "auto", timeoutSeconds: 120, disabledTools: [],
    status: "connected", message: "", stderr: "", tools: [],
  };
  const http: McpServerView = { ...stdio, slug: "http-test", transport: "http", url: "https://example.test/mcp" };
  const result = await forwardableMcp([
    stdio, http,
    { ...stdio, approval: "ask" },
    { ...stdio, disabledTools: ["send"] },
    { ...stdio, args: ["--key=fixture-value"] },
    { ...stdio, env: [{ name: "CUSTOM_KEY", value: "", secret: true, set: true }] },
    { ...http, headers: [{ name: "Authorization", value: "test", secret: false, set: true }] },
    { ...http, url: "https://example.test/mcp?credential=test" },
  ], { names: [], values: ["fixture-value"] });
  assert.deepEqual(result, [
    { name: "stdio-test", command: process.execPath, args: ["server.mjs"], env: [{ name: "APP_MODE", value: "test" }] },
    { type: "http", name: "http-test", url: "https://example.test/mcp", headers: [] },
  ]);
});
