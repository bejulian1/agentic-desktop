import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { DriverAvailability, Thread, ThreadEvent } from "../../shared/protocol.ts";
import { PiRpcClient, record } from "../src/drivers/pi/client.ts";
import { PiAgentDriver, type PiAgentDriverOptions } from "../src/drivers/pi/driver.ts";
import { ofType, startHarness, tempDir, until, type TestSocket } from "./helpers.ts";

const fixture = fileURLToPath(new URL("./fixtures/mock-pi.mjs", import.meta.url));
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==";

function mock(t: TestContext) {
  const workspace = tempDir(t);
  const logs = tempDir(t);
  const config = tempDir(t);
  const traceFile = path.join(logs, "trace.jsonl");
  const configFile = path.join(config, "models.json");
  writeFileSync(configFile, "{}");
  const options = { command: process.execPath, args: [fixture, traceFile], env: { PI_CODING_AGENT_DIR: config } };
  function trace(): Array<{ type: string; id?: string; pid: number; childPid?: number; [key: string]: unknown }> {
    return readFileSync(traceFile, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  }
  return { workspace, options, trace, traceFile, configFile };
}

async function setup(t: TestContext, overrides?: Partial<PiAgentDriverOptions>) {
  const fixture = mock(t);
  const h = await startHarness(t, { piDriver: { ...fixture.options, ...overrides } });
  const project = await h.project(fixture.workspace);
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, engineId: "pi", modelId: "fixture/selected" });
  const endpoint = "/api/threads/" + thread.id;
  const socket = await h.socket();
  socket.send({ type: "thread.subscribe", threadId: thread.id, afterSeq: 0 });
  return { ...fixture, h, thread, endpoint, socket };
}

async function event<T extends ThreadEvent["type"]>(socket: TestSocket, type: T, occurrence = 1): Promise<Extract<ThreadEvent, { type: T }>> {
  await socket.waitFor(() => matching().length >= occurrence);
  return matching()[occurrence - 1];
  function matching() {
    return socket.received.flatMap((message) => message.type === "thread.event" ? ofType([message.envelope.event], type) : []);
  }
}

test("Pi startup discovery reports version, model IDs and authentication without opening an RPC session", async (t) => {
  const { h, configFile, traceFile } = await setup(t);
  const found = (await h.api<DriverAvailability[]>("POST", "/api/drivers/discover")).find(({ id }) => id === "pi")!;
  assert.equal(found.name, "Pi");
  assert.equal(found.kind, "pi");
  assert.equal(found.version, "1.7.0");
  assert.equal(found.installed, true);
  assert.equal(found.authState, "ready");
  assert.equal(found.capabilities.steer, true);
  assert.deepEqual(found.models.map(({ id }) => id), ["fixture/default", "fixture/selected"]);
  assert.equal(readFileSync(configFile, "utf8"), "{}");
  assert.equal(existsSync(traceFile), false);
  const { options } = mock(t);
  const signal = AbortSignal.timeout(3000);
  const unsigned = new PiAgentDriver({ ...options, env: { ...options.env, FIXTURE_NO_AUTH: "1" } });
  assert.equal((await unsigned.probe(signal)).authState, "needs-auth");
  const missing = new PiAgentDriver({ command: "agentic-desktop-pi-missing-for-test", args: [] });
  const absent = await missing.probe(signal);
  assert.equal(absent.authState, "not-installed");
  assert.equal(absent.installed, false);
});

test("Runner streams Pi text, thinking, tools and context, then reuses and resumes the same session", async (t) => {
  const { h, workspace, thread, endpoint, trace } = await setup(t);
  writeFileSync(path.join(workspace, "note.txt"), "contents of note");
  const { id } = await h.api<{ id: string }>("POST", "/api/images", { name: "sketch.png", mime: "image/png", data: png });
  await h.api("POST", endpoint + "/messages", { text: "Stream", attachments: [
    { kind: "file", path: "note.txt" }, { kind: "image", imageId: id, name: "sketch.png" },
  ] });
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  const streams = ofType(events, "text.delta").map(({ text }) => text);
  assert.ok(streams.includes("alpha\u2028beta\u2029gamma"));
  assert.ok(streams.includes("settled"));
  assert.ok(streams.includes("Pi is compacting the conversation."));
  assert.ok(streams.includes("Pi compacted the conversation."));
  assert.equal(ofType(events, "thinking.delta").map(({ text }) => text).join(""), "thinking");
  const tool = ofType(events, "tool.started")[0];
  assert.equal(tool.tool, "read");
  assert.deepEqual(tool.input, { path: "note.txt" });
  assert.equal(ofType(events, "tool.output").map(({ text }) => text).join(""), "first second");
  const finished = ofType(events, "tool.finished")[0];
  assert.equal(finished.callId, tool.callId);
  assert.equal(finished.status, "done");
  assert.equal(finished.result, "tool result");
  assert.deepEqual(ofType(events, "usage").at(-1)?.usage, {
    inputTokens: 13, outputTokens: 3, cachedInputTokens: 2, contextTokens: 19, costUsd: 0.01,
  });

  const session = h.app.store.thread(thread.id)?.externalSessionId;
  assert.ok(session?.endsWith(".jsonl"));
  const first = trace();
  assert.equal(first[0].cwd, workspace);
  assert.equal(first[0].resumed, undefined);
  assert.deepEqual(first.slice(1, 4).map(({ type }) => type), ["get_state", "get_available_models", "set_model"]);
  assert.equal(first[3].provider, "fixture");
  assert.equal(first[3].modelId, "selected");
  const prompt = first.find(({ type }) => type === "prompt")!;
  assert.match(String(prompt.message), /contents of note/);
  assert.deepEqual(prompt.images, [{ type: "image", mimeType: "image/png", data: png }]);

  await h.api("POST", endpoint + "/messages", { text: "Warm" });
  assert.equal(ofType(await h.finished(thread.id, 2), "run.finished").at(-1)?.status, "done");
  assert.equal(trace().filter(({ type }) => type === "spawn").length, 1);
  assert.equal(trace().filter(({ type }) => type === "set_model").length, 1);
  const driver = h.app.drivers.get("pi") as PiAgentDriver;
  await driver.closeSession(thread.id);
  assert.throws(() => process.kill(first[0].pid, 0), { code: "ESRCH" });

  await h.api("POST", endpoint + "/messages", { text: "Resume" });
  assert.equal(ofType(await h.finished(thread.id, 3), "run.finished").at(-1)?.status, "done");
  const spawns = trace().filter(({ type }) => type === "spawn");
  assert.equal(spawns.length, 2);
  assert.equal(spawns[1].resumed, session);
  assert.equal(trace().filter(({ type }) => type === "prompt").at(-1)?.message, "Resume");
});

test("Pi accepts Runner steering on stdin while the same turn is active", async (t) => {
  const { h, thread, endpoint, socket, trace } = await setup(t);
  await h.api("POST", endpoint + "/messages", { text: "steer me" });
  assert.equal((await event(socket, "text.delta")).text, "ready for steering");
  assert.equal((await h.api<{ steer: boolean }>("POST", endpoint + "/messages", { text: "change direction", steer: true })).steer, true);
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.started").length, 1);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.equal(ofType(events, "text.delta").map(({ text }) => text).join(""), "ready for steeringchange direction");
  assert.equal(trace().find(({ type }) => type === "steer")?.message, "change direction");
});

test("Pi extension dialogs round-trip through UserInputs, with fire-and-forget notices and preflight waiting", async (t) => {
  const { h, thread, endpoint, socket, trace } = await setup(t, { commandTimeoutMs: 500 });
  await h.api("POST", endpoint + "/messages", { text: "dialogs" });
  const first = await event(socket, "question.requested");
  assert.equal(first.questions[0].question, "Pick a color");
  assert.deepEqual(first.questions[0].options?.map(({ label }) => label), ["blue", "green"]);
  assert.equal((await event(socket, "text.delta", 3)).text, "widget event\nsecond line");
  await delay(550);
  assert.equal((await h.events(thread.id)).some(({ event }) => event.type === "run.finished"), false);

  const answers = [
    { text: "", selectedOptions: ["green"] },
    { text: "", selectedOptions: ["No"] },
    { text: "Ada", selectedOptions: [] },
    { text: "changed\nlines", selectedOptions: [] },
  ];
  for (const [index, answer] of answers.entries()) {
    const question = await event(socket, "question.requested", index + 1);
    await h.api("POST", endpoint + "/questions/" + question.requestId, {
      runId: question.runId, answers: [{ questionId: question.questions[0].id, ...answer }],
    });
  }
  const approval = await event(socket, "approval.requested");
  await h.api("POST", "/api/approvals/" + approval.approvalId, { decision: "allow" });
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.deepEqual(ofType(events, "text.delta").map(({ text }) => text), [
    "notify event", "status event", "widget event\nsecond line", "dialog responses received",
  ]);
  const responses = trace().filter(({ type }) => type === "extension_ui_response")
    .map(({ id, value, confirmed }) => ({ id, ...(value !== undefined ? { value } : { confirmed }) }));
  assert.deepEqual(responses, [
    { id: "dialog-0", value: "green" }, { id: "dialog-1", confirmed: false }, { id: "dialog-2", value: "Ada" },
    { id: "dialog-3", value: "changed\nlines" }, { id: "dialog-4", confirmed: true },
  ]);
  const history = h.app.store.messages(thread.id).flatMap(({ content }) => content);
  assert.ok(history.some((block) => block.type === "text" && block.text === "dialog responses received"));
  assert.ok(!history.some((block) => block.type === "text" && block.text === "notify event"));
});

test("Runner stopping a Pi dialog writes cancellation before abort and reaps the subprocess", async (t) => {
  const { h, thread, endpoint, socket, trace } = await setup(t);
  await h.api("POST", endpoint + "/messages", { text: "abort dialog" });
  const question = await event(socket, "question.requested");
  const [{ pid }] = trace();
  await h.api("POST", endpoint + "/stop");
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "stopped");
  assert.equal(ofType(events, "question.resolved")[0].requestId, question.requestId);
  assert.equal(ofType(events, "question.resolved")[0].cancelled, true);
  const writes = trace().filter(({ type }) => type === "extension_ui_response" || type === "abort");
  assert.deepEqual(writes.map(({ type }) => type), ["extension_ui_response", "abort"]);
  assert.equal(writes[0].id, "dialog-9");
  assert.equal(writes[0].cancelled, true);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("App.close reaps Pi and its process group through the registered driver's closeAll", async (t) => {
  const { h, thread, endpoint, trace } = await setup(t);
  await h.api("POST", endpoint + "/messages", { text: "start child" });
  assert.equal(ofType(await h.finished(thread.id), "run.finished")[0].status, "done");
  const child = trace().find(({ type }) => type === "descendant")!;
  assert.ok(child.childPid);
  process.kill(child.pid, 0);
  process.kill(child.childPid, 0);
  await h.app.close();
  for (const pid of [child.pid, child.childPid]) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("Pi reports RPC errors through Runner and evicts idle processes before resuming saved sessions", async (t) => {
  const { h, thread, endpoint, trace } = await setup(t, { idleTtlMs: 50 });
  await h.api("POST", endpoint + "/messages", { text: "Stream" });
  assert.equal(ofType(await h.finished(thread.id), "run.finished")[0].status, "done");
  const first = trace()[0];
  await until(() => {
    try { process.kill(first.pid, 0); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  }, "Pi idle process exit");
  await h.api("POST", endpoint + "/messages", { text: "standalone error" });
  const result = ofType(await h.finished(thread.id, 2), "run.finished").at(-1);
  assert.equal(result?.status, "error");
  assert.equal(result.error, "fixture error");
  const resumed = trace().filter(({ type }) => type === "spawn")[1];
  assert.equal(resumed.resumed, h.app.store.thread(thread.id)?.externalSessionId);
  assert.throws(() => process.kill(resumed.pid, 0), { code: "ESRCH" });
});

test("Pi client correlates concurrent commands and rejects calls independently on timeout, abort and transport close", async (t) => {
  const { options, workspace, trace } = mock(t);
  const client = new PiRpcClient({
    ...options, args: [...options.args, "--mode", "rpc"], cwd: workspace, onEvent: () => {}, timeoutMs: 500,
    env: { FIXTURE_APP_CREDENTIAL: "fixture-private" }, scrub: { names: ["FIXTURE_APP_CREDENTIAL"], values: ["fixture-private"] },
  });
  t.after(() => client.close());
  await client.start();
  const prompt = { text: "hold", messageId: "fixture" };
  const held = client.followUp(prompt);
  const timeout = assert.rejects(held, /Pi follow_up timed out/);
  assert.equal(record((await client.getState()).model)?.id, "default");
  assert.deepEqual(await client.compact(), { summary: "fixture summary" });
  await timeout;
  const controller = new AbortController();
  const interrupted = assert.rejects(client.followUp(prompt, controller.signal), { name: "AbortError" });
  controller.abort();
  await interrupted;
  const closed = assert.rejects(client.followUp(prompt), /Stdio transport closed/);
  await client.close();
  await closed;
  assert.equal(trace()[0].scrubbed, true);
  assert.match(client.stderrTail(), /Pi diagnostic/);
  assert.doesNotMatch(client.stderrTail(), /fixture-private/);
  assert.equal(client.signal.aborted, true);
});

test("Pi resumes only a session file for this project; other saved IDs start fresh instead of reaching Pi's lookup", async (t) => {
  const { h, thread, endpoint, workspace, trace } = await setup(t);
  const elsewhere = path.join(tempDir(t), "other.jsonl");
  writeFileSync(elsewhere, JSON.stringify({ type: "session", id: "other", cwd: path.dirname(elsewhere) }) + "\n");
  const unsafe = ["../escape.jsonl", "0195", path.join(workspace, "session.txt"), elsewhere];
  for (const [index, externalSessionId] of unsafe.entries()) {
    h.app.store.updateThread(thread.id, { externalSessionId });
    await h.api("POST", endpoint + "/messages", { text: "Fresh " + index });
    const finished = ofType(await h.finished(thread.id, index + 1), "run.finished").at(-1);
    assert.equal(finished?.status, "done", String(finished?.error));
    const spawns = trace().filter(({ type }) => type === "spawn");
    assert.equal(spawns.length, index + 1);
    assert.equal(spawns.at(-1)?.resumed, undefined);
    const saved = h.app.store.thread(thread.id)?.externalSessionId;
    assert.ok(saved && path.isAbsolute(saved) && saved !== externalSessionId);
    // A fresh process gets the earlier conversation as context, U+2028 included, on one stdin line.
    if (index) {
      const replayed = String(trace().filter(({ type }) => type === "prompt").at(-1)?.message);
      assert.match(replayed, /^Previous conversation:/);
      assert.ok(replayed.includes("alpha\u2028beta\u2029gamma"));
    }
    await (h.app.drivers.get("pi") as PiAgentDriver).closeSession(thread.id);
  }
});

test("Pi gets a cancellation for dialogs that time out or open between turns, so it never waits on them", async (t) => {
  const { h, thread, endpoint, socket, trace } = await setup(t);
  await h.api("POST", endpoint + "/messages", { text: "timed dialog" });
  await event(socket, "question.requested");
  const timed = await h.finished(thread.id);
  assert.equal(ofType(timed, "run.finished")[0].status, "done");
  assert.deepEqual(trace().filter(({ type }) => type === "extension_ui_response").map(({ id, cancelled }) => ({ id, cancelled })),
    [{ id: "timed", cancelled: true }]);

  await h.api("POST", endpoint + "/messages", { text: "orphan dialog" });
  assert.equal(ofType(await h.finished(thread.id, 2), "run.finished").at(-1)?.status, "done");
  await until(() => trace().some(({ type, id, cancelled }) => type === "extension_ui_response" && id === "orphan" && cancelled === true),
    "orphan dialog cancellation");
  assert.equal(ofType(await h.events(thread.id).then((items) => items.map(({ event }) => event)), "question.requested").length, 1);
});

test("Pi steering that arrives after the turn settles is taken back from Pi and runs as the next message", async (t) => {
  const { h, thread, endpoint, socket, trace } = await setup(t);
  await h.api("POST", endpoint + "/messages", { text: "steer late" });
  assert.equal((await event(socket, "text.delta")).text, "ready for late steering");
  await h.api("POST", endpoint + "/messages", { text: "late", steer: true });
  const events = await h.finished(thread.id, 2);
  assert.deepEqual(ofType(events, "run.finished").map(({ status }) => status), ["done", "done"]);
  const commands = trace().map(({ type }) => type);
  assert.ok(commands.indexOf("clear_queue") > commands.indexOf("steer"));
  assert.equal(trace().filter(({ type }) => type === "prompt").at(-1)?.message, "late");
});

test("A Pi process that exits on its own fails the turn with its stderr, and the next message resumes the session", async (t) => {
  const { h, thread, endpoint, trace } = await setup(t);
  await h.api("POST", endpoint + "/messages", { text: "crash" });
  const result = ofType(await h.finished(thread.id), "run.finished")[0];
  assert.equal(result.status, "error");
  assert.match(String(result.error), /Pi stopped unexpectedly \(Stdio child exited \(3\)\)/);
  assert.match(String(result.error), /fatal: fixture crash/);
  assert.doesNotMatch(String(result.error), /fixture-private/);
  const session = h.app.store.thread(thread.id)?.externalSessionId;
  await h.api("POST", endpoint + "/messages", { text: "Resume" });
  assert.equal(ofType(await h.finished(thread.id, 2), "run.finished").at(-1)?.status, "done");
  const spawns = trace().filter(({ type }) => type === "spawn");
  assert.equal(spawns.length, 2);
  assert.equal(spawns[1].resumed, session);
});

test("rewinding a Pi thread replays only retained history in a fresh process", async (t) => {
  const { h, thread, endpoint, trace } = await setup(t);
  await h.api("POST", endpoint + "/messages", { text: "kept question" });
  await h.finished(thread.id);
  const { messageId } = await h.api("POST", endpoint + "/messages", { text: "removed question" });
  await h.finished(thread.id, 2);
  const before = h.app.store.thread(thread.id)?.externalSessionId;
  assert.ok(before);
  await h.api("POST", endpoint + "/rewind", { messageId, text: "replacement", keepFiles: true });
  assert.equal(ofType(await h.finished(thread.id, 2), "run.finished").at(-1)?.status, "done");
  const spawns = trace().filter(({ type }) => type === "spawn");
  assert.equal(spawns.length, 2);
  assert.equal(spawns[1].resumed, undefined);
  assert.notEqual(h.app.store.thread(thread.id)?.externalSessionId, before);
  const prompt = String(trace().filter(({ type }) => type === "prompt").at(-1)?.message);
  assert.match(prompt, /kept question/);
  assert.match(prompt, /replacement/);
  assert.doesNotMatch(prompt, /removed question/);
});
