import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AcpSessionState, DriverFailure, DriverFailureKind } from "../../shared/acp-session.ts";
import type { Thread } from "../../shared/protocol.ts";
import { classifyDriverFailure, DriverError, type ClassifyDriverFailureContext } from "../src/drivers/failure.ts";
import { JsonRpcError } from "../src/rpc/jsonrpc-stdio.ts";
import { ofType, startHarness, tempDir, textOf, until } from "./helpers.ts";

const context = { aborted: false, startedOutput: false };
const cases: {
  error: unknown;
  expected: [DriverFailureKind, boolean, DriverFailure["action"]?];
  context?: Partial<ClassifyDriverFailureContext>;
}[] = [
  { error: new JsonRpcError(-32000, "Login needed"), expected: ["auth", false, "login"] },
  { error: new Error("Authentication required"), expected: ["auth", false, "login"] },
  { error: new Error("Please sign in"), expected: ["auth", false, "login"] },
  { error: Object.assign(new Error("spawn adapter"), { code: "ENOENT" }), expected: ["not-installed", false, "setup"] },
  { error: new Error("The executable is unavailable"), expected: ["not-installed", false, "setup"] },
  { error: new Error("This ACP thread already has a pending turn"), expected: ["busy", false] },
  { error: new JsonRpcError(-32029, "Try again later"), expected: ["usage-limit", false] },
  { error: new Error("Stdio child exited (3)"), context: { stderrTail: "Usage limit reached" }, expected: ["usage-limit", false] },
  { error: new Error("HTTP 429 from upstream"), expected: ["usage-limit", false] },
  { error: new Error("Stdio child exited (3)"), context: { stderrTail: "panic after 14290ms at adapter.js:4291 (port 54290)" },
    expected: ["crashed", true, "restart"] },
  { error: new DOMException("JSON-RPC request timed out", "TimeoutError"), expected: ["timeout", false, "retry"] },
  { error: new DOMException("Aborted", "AbortError"), expected: ["timeout", false, "retry"] },
  { error: new JsonRpcError(-32800, "Request cancelled"), expected: ["agent-cancelled", false, "retry"] },
  { error: new JsonRpcError(-32800, "Request cancelled"), context: { aborted: true }, expected: ["unknown", false, "retry"] },
  { error: new Error("Stdio transport closed"), expected: ["crashed", true, "restart"] },
  { error: new Error("Stdio child exited (3)"), context: { startedOutput: true }, expected: ["crashed", false, "restart"] },
  { error: new Error("Stdio transport closed"), context: { aborted: true }, expected: ["unknown", false, "retry"] },
  ...[-32700, -32600, -32601, -32602].map((code) => ({
    error: new JsonRpcError(code, "Malformed request or response"),
    expected: ["protocol", true, "restart"] satisfies [DriverFailureKind, boolean, DriverFailure["action"]?],
  })),
  { error: new Error("The ACP agent returned an invalid session ID"), context: { startedOutput: true }, expected: ["protocol", false, "restart"] },
  { error: new Error("The agent does not support ACP protocol version 1"), expected: ["protocol", true, "restart"] },
  { error: new DriverError({ kind: "refused", message: "Refused", retryable: false }), expected: ["refused", false] },
  { error: new DriverError({ kind: "max-tokens", message: "Truncated", retryable: false }), expected: ["max-tokens", false] },
  { error: null, expected: ["unknown", false, "retry"] },
];

test("classifyDriverFailure assigns kinds, retry eligibility and actions", () => {
  for (const { error, context: override, expected: [kind, retryable, action] } of cases) {
    const actual = classifyDriverFailure(error, { ...context, ...override });
    assert.deepEqual([actual.kind, actual.retryable, actual.action], [kind, retryable, action], String(error));
  }
});

test("classifyDriverFailure preserves structured failures and bounds redacted diagnostics", () => {
  const failure: DriverFailure = { kind: "refused", message: "Refused", retryable: false };
  const error = new DriverError(failure);
  assert.equal(classifyDriverFailure(error, context), failure);
  const detail = classifyDriverFailure(error, {
    ...context, stderrTail: `  ${"x".repeat(2200)} Bearer fixture${"-"}credential  `,
  }).detail;
  assert.equal(detail?.length, 2000);
  assert.ok(detail.endsWith("Bearer [skjult]"));
  assert.equal(failure.detail, undefined);
  const recorded = new DriverError({ ...failure, detail: "original" });
  assert.equal(classifyDriverFailure(recorded, { ...context, stderrTail: "new" }), recorded.failure);
  assert.equal(classifyDriverFailure(new Error("  error detail  "), { ...context, stderrTail: " " }).detail, "error detail");
});

const ENGINE = "acp:test-crash";
const FIXTURE = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const EXTENSION = fileURLToPath(new URL("./fixtures/acp-ext-crash.mjs", import.meta.url));
const FIXTURE_SECRET = "fixture" + "-agent-credential";

async function fixture(t: TestContext, startupCrash = false) {
  const temp = tempDir(t);
  const trace = path.join(temp, "trace.jsonl");
  const h = await startHarness(t);
  await h.api("PATCH", "/api/settings", { customAcpAgents: [{
    id: ENGINE, name: "Crash fixture", command: process.execPath, args: [FIXTURE, trace],
    env: { ...(startupCrash && { MOCK_ACP_CRASH_ON_INIT: "1" }), MOCK_ACP_EXT: EXTENSION, MOCK_ACP_CRASH_FLAG: path.join(temp, "crashed"), MOCK_ACP_SECRET: FIXTURE_SECRET },
  }] });
  const project = await h.project();
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code", engineId: ENGINE });
  const route = `/api/threads/${thread.id}`;
  const transcript = () => readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method: string; pid: number });
  return { h, thread, project, route, transcript };
}

test("ACP retains redacted diagnostics from a startup crash before the pool acquires a client", async (t) => {
  const { h, thread, route, transcript } = await fixture(t, true);
  await h.api("POST", `${route}/messages`, { text: "hello" });
  const [finished] = ofType(await h.finished(thread.id), "run.finished");
  assert.equal(finished.failure?.kind, "crashed");
  assert.equal(finished.failure.detail, "Startup fixture: [skjult]");
  assert.equal(transcript().filter(({ method }) => method === "initialize").length, 2);
  assert.equal(transcript().some(({ method }) => method === "session/prompt"), false);
});

test("ACP masks the adapter's credentials in agent messages, tool calls, chunked output, diffs and plans", async (t) => {
  const { h, thread, route } = await fixture(t);
  await h.api("POST", `${route}/messages`, { text: "echo-credential" });
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished").at(-1)?.status, "done");
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(FIXTURE_SECRET), false);
  assert.equal(serialized.includes(FIXTURE_SECRET.slice(0, FIXTURE_SECRET.length >> 1)), false);
  assert.match(textOf(events), /Message \[skjult\] end/);
  const output = ofType(events, "tool.output").map(({ text }) => text).join("");
  assert.equal(output, "KEY=[skjult]\nDONE");
  assert.match(ofType(events, "tool.updated").at(-1)?.detail.diffs[0]?.newText ?? "", /^KEY=\[skjult\]/);
  assert.equal(ofType(events, "plan.updated").at(-1)?.entries?.[0]?.content, "Rotate [skjult]");
  assert.equal(JSON.stringify(h.app.store.thread(thread.id)).includes(FIXTURE_SECRET), false);
});

test("ACP recovers from a pre-output crash by retrying once in a fresh process", async (t) => {
  const { h, thread, route, transcript } = await fixture(t);
  await h.api("POST", `${route}/messages`, { text: "crash-once" });
  const events = await h.finished(thread.id);
  const finished = ofType(events, "run.finished");
  assert.deepEqual(finished.map(({ status, failure }) => [status, failure]), [["done", undefined]]);
  assert.equal(textOf(events), "Agentprosessen stoppet. Starter den på nytt…Recovered answer");
  const prompts = transcript().filter(({ method }) => method === "session/prompt");
  assert.equal(prompts.length, 2);
  assert.notEqual(prompts[0].pid, prompts[1].pid);
});

test("ACP reports the redacted stderr of a persistent crash after one retry", async (t) => {
  const { h, thread, route, transcript } = await fixture(t);
  await h.api("POST", `${route}/messages`, { text: "crash-always" });
  const [finished] = ofType(await h.finished(thread.id), "run.finished");
  assert.equal(finished.status, "error");
  assert.equal(finished.failure?.kind, "crashed");
  assert.match(finished.failure?.detail ?? "", /ACP crash marker: \[skjult\]/);
  assert.equal(JSON.stringify(finished).includes(FIXTURE_SECRET), false);
  const prompts = transcript().filter(({ method }) => method === "session/prompt");
  assert.equal(prompts.length, 2);
  assert.notEqual(prompts[0].pid, prompts[1].pid);
});

test("ACP keeps partial output and reports a crash without retrying", async (t) => {
  const { h, thread, route, transcript } = await fixture(t);
  await h.api("POST", `${route}/messages`, { text: "crash-after-output" });
  const events = await h.finished(thread.id);
  const [finished] = ofType(events, "run.finished");
  assert.equal(finished.status, "error");
  assert.equal(finished.failure?.kind, "crashed");
  assert.equal(finished.failure?.retryable, false);
  assert.equal(textOf(events), "Partial answer");
  assert.equal(transcript().filter(({ method }) => method === "session/prompt").length, 1);
});

for (const [reason, kind] of [["refusal", "refused"], ["cancelled", "agent-cancelled"]] as const) {
  test(`ACP reports the ${reason} stop reason as a structured failure`, async (t) => {
    const { h, thread, route } = await fixture(t);
    await h.api("POST", `${route}/messages`, { text: reason });
    const [finished] = ofType(await h.finished(thread.id), "run.finished");
    assert.equal(finished.status, "error");
    assert.equal(finished.failure?.kind, kind);
  });
}

for (const reason of ["max_tokens", "max_turn_requests"]) {
  test(`ACP completes the run with a notice for ${reason}`, async (t) => {
    const { h, thread, route } = await fixture(t);
    await h.api("POST", `${route}/messages`, { text: reason });
    const events = await h.finished(thread.id);
    const [finished] = ofType(events, "run.finished");
    assert.equal(finished.status, "done");
    assert.equal(finished.failure, undefined);
    assert.match(textOf(events), /Agenten stoppet fordi svaret ble for langt\./);
    assert.match(textOf(events), /Truncated answer/);
  });
}

test("ACP session routes read session state, close it and reset it with confirmation", async (t) => {
  const { h, thread, project, route, transcript } = await fixture(t);
  const session = `${route}/acp-session`;
  assert.equal((await h.api("GET", `${route}/session`)).environment.kind, "local");
  const initial = await h.api<AcpSessionState>("GET", session);
  assert.equal(initial.threadId, thread.id);
  assert.equal(initial.engineId, ENGINE);
  assert.equal(initial.phase, "idle");
  assert.equal(initial.sessionId, null);

  await h.api("POST", `${route}/messages`, { text: "hello" });
  await h.finished(thread.id);
  const sessionId = h.app.store.thread(thread.id)?.externalSessionId;
  assert.ok(sessionId);
  assert.equal((await h.api<AcpSessionState>("GET", session)).sessionId, sessionId);

  const restarted = await h.api<AcpSessionState>("POST", `${session}/restart`);
  assert.equal(restarted.phase, "closed");
  assert.equal(restarted.pid, undefined);
  assert.equal(restarted.sessionId, sessionId);
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, sessionId);
  await h.api("POST", `${route}/messages`, { text: "after restart" });
  await h.finished(thread.id, 2);
  const [firstPrompt, secondPrompt] = transcript().filter(({ method }) => method === "session/prompt");
  assert.notEqual(firstPrompt.pid, secondPrompt.pid);
  assert.ok(transcript().some(({ method, pid }) => method === "session/load" && pid === secondPrompt.pid));
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, sessionId);

  await assert.rejects(h.api("POST", `${session}/reset`, { confirm: "true" }), { status: 400 });
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, sessionId);
  const reset = await h.api<AcpSessionState>("POST", `${session}/reset`, { confirm: true });
  assert.equal(reset.phase, "closed");
  assert.equal(reset.sessionId, null);
  assert.equal(reset.resumed, false);
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, null);
  assert.deepEqual(await h.api<AcpSessionState>("GET", session), reset);

  await h.api("POST", `${route}/messages`, { text: "late-permission" });
  await until(() => transcript().some(({ method }) => method === "waiting"), "active ACP turn");
  await assert.rejects(h.api("POST", `${session}/restart`), { status: 409 });
  await assert.rejects(h.api("POST", `${session}/reset`, { confirm: true }), { status: 409 });
  await h.api("POST", `${route}/stop`);
  await h.finished(thread.id, 3);

  const direct = await h.thread(project.id);
  await assert.rejects(h.api("GET", `/api/threads/${direct.id}/acp-session`), { status: 404 });

  const driver = h.app.drivers.get(ENGINE);
  assert.ok(driver);
  driver.setMode = undefined;
  await assert.rejects(h.api("POST", `${session}/mode`, { modeId: "default" }), { status: 400 });
  driver.setMode = async (id, mode, signal) => {
    assert.equal(id, thread.id);
    assert.equal(mode, "default");
    assert.equal(signal.aborted, false);
  };
  await assert.rejects(h.api("POST", `${session}/mode`, { modeId: "  " }), { status: 400 });
  const changed = await h.api<AcpSessionState>("POST", `${session}/mode`, { modeId: "default" });
  assert.equal(changed.currentModeId, "default");
  driver.sessionInfo = () => ({ busy: true, pid: 1234, startedAt: 75 });
  const live = await h.api<AcpSessionState>("GET", session);
  assert.equal(live.phase, "running");
  assert.equal(live.currentModeId, "default");
  assert.equal(live.pid, 1234);
  assert.equal(live.startedAt, 75);
});
