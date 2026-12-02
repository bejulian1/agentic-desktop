import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ServerMessage, Thread } from "../../shared/protocol.ts";
import { PiRpcClient } from "../src/drivers/pi/client.ts";
import { parsePiCompact, piCommands } from "../src/drivers/pi/commands.ts";
import { ofType, startHarness, tempDir } from "./helpers.ts";

const mockPi = fileURLToPath(new URL("./fixtures/mock-pi.mjs", import.meta.url));
const compactCommand = { name: "compact", description: "Oppsummer samtalen og frigjør kontekst", hint: "[instruksjoner]", source: "pi" };

function fixture(t: TestContext, env?: Record<string, string>) {
  const cwd = tempDir(t);
  const traceFile = path.join(cwd, "trace.jsonl");
  const options = { command: process.execPath, args: [mockPi, traceFile], cwd, env: { PI_CODING_AGENT_DIR: cwd, ...env } };
  const trace = (): Array<{ type: string; customInstructions?: string; message?: string }> =>
    readFileSync(traceFile, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  return { options, trace };
}

async function discover(t: TestContext, env?: Record<string, string>) {
  const { options } = fixture(t, env);
  const client = new PiRpcClient({ ...options, args: [...options.args, "--mode", "rpc"], onEvent: () => {} });
  try {
    await client.start();
    return await piCommands(client);
  } finally {
    await client.close();
  }
}

async function threadFixture(t: TestContext, env?: Record<string, string>) {
  const { options, trace } = fixture(t, env);
  const h = await startHarness(t, { piDriver: options });
  const project = await h.project(options.cwd);
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, engineId: "pi", modelId: "fixture/default" });
  const socket = await h.socket();
  socket.send({ type: "thread.subscribe", threadId: thread.id, afterSeq: 0 });
  const endpoint = `/api/threads/${thread.id}/messages`;
  return { h, thread, socket, trace, endpoint };
}

test("Pi maps available commands, bounds descriptions and adds the compact command", async (t) => {
  assert.deepEqual(await discover(t), [
    compactCommand,
    { name: "fixture:review-changes", description: "Review recent changes", source: "pi" },
    { name: "notes", description: "n".repeat(300), source: "pi" },
    { name: "quick_check", description: "", source: "pi" },
  ]);
});

test("Pi preserves an existing compact command and tolerates an unsupported get_commands RPC", async (t) => {
  const listed = await discover(t, { FIXTURE_PI_LISTS_COMPACT: "1" });
  assert.deepEqual(listed.filter(({ name }) => name === "compact"), [{ name: "compact", description: "Already listed by Pi", source: "pi" }]);
  assert.deepEqual(await discover(t, { FIXTURE_PI_NO_GET_COMMANDS: "1" }), []);
});

test("Pi compact parses the exact command and preserves multiline instructions", () => {
  assert.deepEqual(parsePiCompact(" \t/compact \n"), {});
  assert.deepEqual(parsePiCompact("/compact  Behold vedtak.\nTa med status.  "), { instructions: "Behold vedtak.\nTa med status." });
  for (const text of ["/compaction", "/compact-more", "bruk /compact", "/COMPACT"]) assert.equal(parsePiCompact(text), null);
});

test("Pi publishes live commands and compacts without prompting, reusing the command list per session", async (t) => {
  const { h, thread, socket, trace, endpoint } = await threadFixture(t);

  await h.api("POST", endpoint, { text: "/compact" });
  const state = await socket.waitFor<Extract<ServerMessage, { type: "acp.session" }>>((message) =>
    message.type === "acp.session" && message.state.threadId === thread.id && message.state.commands.length > 0);
  assert.deepEqual(state.state.commands[0], compactCommand);
  assert.equal(state.state.engineId, "pi");
  await h.finished(thread.id);
  await h.api("POST", endpoint, { text: "/compact   Behold vedtak.\nTa med status.  " });

  const events = await h.finished(thread.id, 2);
  assert.deepEqual(ofType(events, "run.finished").map(({ status }) => status), ["done", "done"]);
  assert.deepEqual(ofType(events, "text.delta").map(({ text }) => text), ["Samtalen er komprimert.", "Samtalen er komprimert."]);
  const calls = trace();
  assert.equal(calls.filter(({ type }) => type === "get_commands").length, 1);
  assert.equal(calls.some(({ type }) => type === "prompt"), false);
  const compactions = calls.filter(({ type }) => type === "compact");
  assert.equal(compactions.length, 2);
  assert.equal(Object.hasOwn(compactions[0], "customInstructions"), false);
  assert.equal(compactions[1].customInstructions, "Behold vedtak.\nTa med status.");

  // A new Pi session would normally receive replayed history before the prompt text.
  h.app.store.updateThread(thread.id, { externalSessionId: null });
  const text = "/fixture:review-changes Behold  mellomrom";
  await h.api("POST", endpoint, { text });
  await h.finished(thread.id, 3);
  assert.deepEqual(trace().filter(({ type }) => type === "prompt").map(({ message }) => message), [text]);
  assert.equal(trace().filter(({ type }) => type === "get_commands").length, 2);
});

test("Pi queues compact when submitted as steering during a prompt", async (t) => {
  const { h, thread, socket, trace, endpoint } = await threadFixture(t);
  await h.api("POST", endpoint, { text: "steer me" });
  await socket.waitFor((message) => message.type === "thread.event" && message.envelope.event.type === "text.delta" &&
    message.envelope.event.text === "ready for steering");
  await h.api("POST", endpoint, { text: "/compact", steer: true });
  await h.api("POST", endpoint, { text: "finish the prompt", steer: true });
  const events = await h.finished(thread.id, 2);
  assert.deepEqual(ofType(events, "run.finished").map(({ status }) => status), ["done", "done"]);
  assert.deepEqual(trace().filter(({ type }) => type === "steer").map(({ message }) => message), ["finish the prompt"]);
  assert.equal(trace().filter(({ type }) => type === "compact").length, 1);
});

test("Pi reports RPC and asynchronous compaction failures and accepts the next turn", async (t) => {
  const { h, thread, trace, endpoint } = await threadFixture(t);
  for (const [i, instructions] of ["fixture rejection", "fixture event failure"].entries()) {
    await h.api("POST", endpoint, { text: "/compact " + instructions });
    const events = await h.finished(thread.id, i + 1);
    const finished = ofType(events, "run.finished").at(-1);
    assert.equal(finished?.status, "error");
    assert.match(finished.error ?? "", /Fixture compact/);
    assert.equal(ofType(events, "text.delta").length, 0);
  }
  await h.api("POST", endpoint, { text: "/compact" });
  assert.equal(ofType(await h.finished(thread.id, 3), "run.finished").at(-1)?.status, "done");
  assert.equal(trace().filter(({ type }) => type === "prompt").length, 0);
});

test("Pi runs the turn when the command list cannot be read and asks again on the next turn", async (t) => {
  const { h, thread, socket, trace, endpoint } = await threadFixture(t, { FIXTURE_PI_BROKEN_GET_COMMANDS: "1" });
  await h.api("POST", endpoint, { text: "hello" });
  const first = await h.finished(thread.id);
  assert.equal(ofType(first, "run.finished").at(-1)?.status, "done");
  assert.equal(trace().filter(({ type }) => type === "prompt").length, 1);

  await h.api("POST", endpoint, { text: "/compact" });
  const state = await socket.waitFor<Extract<ServerMessage, { type: "acp.session" }>>((message) =>
    message.type === "acp.session" && message.state.threadId === thread.id && message.state.commands.length > 0);
  assert.deepEqual(state.state.commands[0], compactCommand);
  assert.equal(ofType(await h.finished(thread.id, 2), "run.finished").at(-1)?.status, "done");
  assert.equal(trace().filter(({ type }) => type === "get_commands").length, 2);
});
