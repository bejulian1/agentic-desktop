import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Thread, ThreadEvent } from "../../shared/protocol.ts";
import { AgentTerminalHub, agentTerminalHub } from "../src/drivers/acp/terminal-hub.ts";
import { AcpTerminals } from "../src/drivers/acp/terminal.ts";
import { ofType, startHarness, tempDir, textOf, until } from "./helpers.ts";

const MOCK = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const EXT = fileURLToPath(new URL("./fixtures/acp-ext-terminal.mjs", import.meta.url));
const ENGINE = "acp:terminal-fixture";

async function fixture(t: TestContext, env: Record<string, string> = {}) {
  const h = await startHarness(t);
  await h.api("PATCH", "/api/settings", { customAcpAgents: [{
    id: ENGINE, name: "Terminal fixture", command: process.execPath,
    args: [MOCK, path.join(tempDir(t), "rpc.jsonl")], env: { ...env, MOCK_ACP_EXT: EXT },
  }] });
  const project = await h.project(undefined, { permissionMode: "full" });
  const newThread = () => h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code", engineId: ENGINE });
  const thread = await newThread();
  const threadUrl = "/api/threads/" + thread.id;
  const terminalUrl = threadUrl + "/agent-terminals";
  t.after(() => agentTerminalHub.clear(thread.id));
  return {
    h, project, thread, newThread, terminalUrl,
    send: (text: string) => h.api("POST", threadUrl + "/messages", { text }),
    terminals: () => h.api<ReturnType<typeof agentTerminalHub.list>>("GET", terminalUrl),
  };
}

function outputForTerminal(events: ThreadEvent[]) {
  const tool = ofType(events, "tool.started").find(({ summary }) => summary === "Run fixture command");
  assert.ok(tool, "the ACP tool call has a card");
  return ofType(events, "tool.output").filter(({ callId }) => callId === tool.callId);
}

test("ACP streams ordered terminal output before exit, including output produced before linking", async (t) => {
  const { h, thread, project, send, terminals } = await fixture(t);
  await send("terminal-stream");
  await until(async () => (await h.events(thread.id)).some(({ event }) =>
    event.type === "tool.output" && event.text.includes("first ")), "live tool output", 5_000);
  const [running] = await terminals();
  assert.equal(running.exited, false);
  assert.equal(running.cwd, project.path);
  assert.match(running.tail, /^first /);
  writeFileSync(path.join(project.path, "terminal-may-exit"), "");

  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  const expected = "first " + "x".repeat(160) + "\nsecond\nthird\n";
  assert.equal(outputForTerminal(events).map(({ text }) => text).join(""), expected);
  const finished = events.findIndex(({ type }) => type === "tool.finished");
  assert.ok(finished > events.findLastIndex(({ type }) => type === "tool.output"));
  const [exited] = await terminals();
  assert.equal(exited.id, running.id);
  assert.equal(exited.exited, true);
  assert.equal(exited.exitCode, 0);
  assert.equal(exited.tail, expected);
});

test("ACP finishes a released terminal and a terminal-free tool once, in wire order", async (t) => {
  const { h, thread, send } = await fixture(t);
  await send("terminal-late-link");
  const events = await h.finished(thread.id);
  const starts = ofType(events, "tool.started");
  assert.deepEqual(starts.map(({ tool }) => tool), ["execute", "acp.other"]);
  assert.equal(outputForTerminal(events).map(({ text }) => text).join(""), "already finished\n");
  const finishes = ofType(events, "tool.finished");
  assert.deepEqual(finishes.map(({ callId, status }) => [callId, status]), starts.map(({ callId }) => [callId, "done"]));
  assert.ok(events.indexOf(finishes[0]) < events.indexOf(starts[1]));
});

test("the stop route only targets terminals in its thread and unblocks ACP wait_for_exit", async (t) => {
  const { h, thread, newThread, terminalUrl, terminals, send } = await fixture(t);
  await send("terminal-sleep");
  let terminalId: string | undefined;
  await until(async () => {
    terminalId = (await terminals()).find(({ exited }) => !exited)?.id;
    return terminalId !== undefined;
  }, "the sleeping terminal", 5_000);
  const other = await newThread();
  await assert.rejects(h.api("POST", "/api/threads/" + other.id + "/agent-terminals/" + terminalId + "/kill"),
    { status: 404, body: { error: "Fant ikke terminalen" } });
  assert.equal((await terminals())[0].exited, false);
  assert.deepEqual(await h.api("POST", terminalUrl + "/" + terminalId + "/kill"), { ok: true });

  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.deepEqual(JSON.parse(textOf(events)), { exitCode: null, signal: "SIGTERM" });
  assert.equal((await terminals())[0].exited, true);
});

test("ACP redacts a secret split across pipe chunks in tool events and the terminal tail", async (t) => {
  const secret = "sk_" + "live_" + "syntheticterminalfixture0123456789";
  const { h, thread, send, terminals } = await fixture(t, { FIXTURE_API_TOKEN: secret });
  await send("terminal-secret");
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  const output = outputForTerminal(events).map(({ text }) => text).join("");
  const tracked = await terminals();
  assert.equal(output, "before: [skjult]\nafter\n");
  assert.equal(tracked[0].tail, output);
  assert.ok(!JSON.stringify(tracked).includes(secret));
});

test("the terminal hub bounds UTF-8 output and retains the ten latest terminal snapshots", async (t) => {
  const hub = new AgentTerminalHub();
  const threadId = "isolated";
  const cwd = tempDir(t);
  const terminals = new AcpTerminals(5_000, { onCreate: (terminal) => hub.register(threadId, terminal) });
  t.after(async () => {
    await terminals.close();
    hub.clear(threadId);
  });
  const run = async (source: string) => {
    const { terminalId } = await terminals.create(process.execPath, ["-e", source], cwd, {}, 8);
    await terminals.get(terminalId).exited;
    await terminals.release(terminalId);
    return terminalId;
  };
  const oldest = await run("");
  for (let i = 0; i < 9; i++) await run("");
  const latest = await run("process.stdout.write('🌲'.repeat(20_000)); setTimeout(() => process.stdout.write('end'), 40)");
  const snapshots = hub.list(threadId);
  assert.equal(snapshots.length, 10);
  assert.equal(snapshots[0].id, latest);
  assert.equal(snapshots[0].tail, "🌲".repeat(16_383) + "end");
  assert.equal(hub.kill(threadId, oldest), false);
  hub.clear(threadId);
  assert.deepEqual(hub.list(threadId), []);
});
