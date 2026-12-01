import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { DriverAvailability, Settings, Thread, TurnCheckpoint } from "../../shared/protocol.ts";
import { DriverRegistry, type DriverListing } from "../src/drivers/registry.ts";
import type { AgentDriver, DriverTurnRequest } from "../src/drivers/types.ts";
import { workspaceSettings } from "../src/http/driver-routes.ts";
import { ofType, startHarness, tempDir, until } from "./helpers.ts";

const capabilities = {
  streaming: true, thinking: true, planMode: true, steer: true, resumeSession: true, mcpForwarding: false, multiModel: false,
};

function mockDriver(overrides: Partial<AgentDriver> = {}): AgentDriver {
  const id = overrides.id ?? "acp:test";
  return {
    id, name: id, kind: "acp", capabilities,
    async discover() { return { id, kind: "acp", name: id, installed: true, authState: "ready", models: [{ id: "peer-model", name: "Peer Model" }], capabilities, checkedAt: Date.now() }; },
    async startTurn() { return {}; },
    close() {},
    ...overrides,
  };
}

test("registry bounds probe concurrency, shares in-flight probes, caches and handles failures", async () => {
  const registry = new DriverRegistry();
  let parallel = 0, peak = 0, probes = 0, closes = 0;
  for (let i = 0; i < 9; i++) {
    const driver = mockDriver({ id: `acp:${i}`, close: () => { closes++; } });
    const original = driver.discover.bind(driver);
    driver.discover = async (signal) => {
      peak = Math.max(peak, ++parallel);
      probes++;
      try {
        await new Promise((resolve) => setImmediate(resolve));
        if (i === 2) throw new Error("probe failed");
        return original(signal);
      } finally {
        parallel--;
      }
    };
    registry.register(driver);
  }
  assert.equal(registry.list().length, 9);
  assert.equal(registry.listings()[0].availability, null);
  const discovery = registry.discoverAll();
  assert.equal(registry.discoverAll({ force: true }), discovery);
  assert.equal((await discovery).find(({ id }) => id === "acp:2")?.authState, "error");
  assert.ok(peak > 1 && peak <= 4);
  await registry.discoverAll();
  assert.equal(probes, 9);
  await registry.discoverAll({ force: true });
  assert.equal(probes, 18);
  registry.markRunActive("acp:0", "thread");
  await assert.rejects(registry.unregister("acp:0"), /active runs/);
  registry.markRunInactive("acp:0", "thread");
  assert.equal(await registry.unregister("acp:0"), true);
  await registry.closeAll();
  assert.equal(closes, 9);
});

test("external turns stream and persist events, use existing interaction bridges and checkpoint files", async (t) => {
  const folder = tempDir(t);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" });
  const file = path.join(folder, "file");
  const testSecret = "isolated-mock-value";
  git("init", "-q", "-b", "main");
  writeFileSync(file, "before");
  const h = await startHarness(t);
  const socket = await h.socket();
  const project = await h.project(folder);
  const driverId = "acp:test";
  const released = Promise.withResolvers<void>();
  const readyForSteering = Promise.withResolvers<void>();
  const runs: DriverTurnRequest[] = [];
  const steered: string[] = [];
  let cancelled = 0;
  let closed = 0;
  let secretPath: string | undefined;
  h.app.drivers.register(mockDriver({
    async startTurn(request, sink, signal) {
      runs.push(request);
      if (runs.length === 2) {
        signal.throwIfAborted();
        await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
        return {};
      }
      sink.onExternalSessionId("external-session");
      sink.onThinkingDelta("thinking");
      sink.onTextDelta("first ");
      sink.onTextDelta("answer");
      sink.onToolStart({ id: "tool", name: "write", input: { file: "file" }, status: "awaiting-approval" });
      assert.equal(await sink.onRequestApproval({ callId: "tool", title: "Write file?", detail: "file" }), "allow");
      const result = await sink.onRequestUserInput({ callId: "tool", questions: [{ id: "q", question: "Which value?" }] });
      assert.equal(result.answers[0].text, "after");
      const secret = await sink.onRequestSecret({ label: "Mock token", reason: "Check file delivery" });
      assert.ok(secret.ok && "file" in secret);
      secretPath = secret.file;
      assert.equal(readFileSync(secret.file, "utf8"), testSecret);
      sink.onToolOutput("tool", testSecret.slice(0, 8));
      sink.onToolOutput("tool", testSecret.slice(8));
      writeFileSync(file, result.answers[0].text);
      sink.onToolFinish({ id: "tool", status: "done", result: "written" });
      sink.onPlanUpdate("Updated plan");
      sink.onUsage({ inputTokens: 3, outputTokens: 2, cachedInputTokens: 1, contextTokens: 5, costUsd: null });
      readyForSteering.resolve();
      await Promise.race([released.promise, new Promise<void>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })]);
      return { externalSessionId: "external-session" };
    },
    async steer(threadId, prompt) {
      assert.equal(threadId, runs[0].threadId);
      steered.push(prompt.text);
    },
    async cancel() { cancelled++; },
    close() { closed++; },
  }));

  const initial = await h.api<DriverListing[]>("GET", "/api/drivers");
  assert.equal(initial.find(({ id }) => id === "direct")?.availability?.authState, "ready");
  assert.equal(initial.find(({ id }) => id === driverId)?.availability, null);
  const discovered = await h.api<DriverAvailability[]>("POST", "/api/drivers/discover");
  assert.equal(discovered.find(({ id }) => id === driverId)?.models[0].id, "peer-model");
  await socket.waitFor((message) => message.type === "drivers.changed" && message.drivers.some(({ id }) => id === driverId));
  assert.equal(h.app.store.settings().workspaceKind, "api");
  const settings = await h.api<Settings>("PATCH", "/api/settings", { workspaceKind: "acp", workspaceChosen: true, enabledExternalDrivers: [driverId] });
  assert.equal(settings.workspaceKind, "acp");
  assert.equal(settings.workspaceChosen, true);
  assert.deepEqual(settings.enabledExternalDrivers, [driverId]);
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { workspaceKind: null })).workspaceKind, "api");

  const thread = await h.api<Thread>("POST", "/api/threads", { mode: "code", projectId: project.id, engineId: driverId, modelId: "peer-model" });
  assert.equal(thread.engineId, driverId);
  assert.equal(thread.externalSessionId, null);
  const endpoint = `/api/threads/${thread.id}`;
  socket.send({ type: "thread.subscribe", threadId: thread.id, afterSeq: 0 });
  await h.api("POST", endpoint + "/messages", { text: "Use the external driver" });
  const created = await socket.waitFor((message) => message.type === "checkpoint.created" && message.checkpoint.threadId === thread.id);
  assert.equal(created.type, "checkpoint.created");
  const { checkpoint } = created;
  assert.deepEqual(await h.api("GET", endpoint + "/checkpoints"), [checkpoint]);
  assert.equal(h.app.drivers.activeRunsForDriver(driverId), 1);
  await assert.rejects(h.api("POST", endpoint + `/checkpoints/${checkpoint.turnId}/rewind`), { status: 409 });

  const approval = await socket.waitFor((message) => message.type === "thread.event" && message.envelope.event.type === "approval.requested");
  assert.ok(approval.type === "thread.event" && approval.envelope.event.type === "approval.requested");
  await h.api("POST", `/api/approvals/${approval.envelope.event.approvalId}`, { decision: "allow" });
  const question = await socket.waitFor((message) => message.type === "thread.event" && message.envelope.event.type === "question.requested");
  assert.ok(question.type === "thread.event" && question.envelope.event.type === "question.requested");
  await h.api("POST", endpoint + `/questions/${question.envelope.event.requestId}`, {
    runId: question.envelope.event.runId, answers: [{ questionId: "q", text: "after", selectedOptions: [] }],
  });
  const secretRequest = await socket.waitFor((message) => message.type === "secret.requests" && message.requests.length === 1);
  assert.equal(secretRequest.type, "secret.requests");
  await h.api("POST", endpoint + `/secret/${secretRequest.requests[0].id}`, { values: { value: testSecret } });
  await readyForSteering.promise;
  const steering = await h.api<{ steer: boolean }>("POST", endpoint + "/messages", { text: "Steer this turn", steer: true });
  assert.equal(steering.steer, true);
  await until(() => steered.length === 1, "external steering");
  assert.deepEqual(steered, ["Steer this turn"]);
  released.resolve();
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.equal(ofType(events, "text.delta").map(({ text }) => text).join(""), "first answer");
  assert.equal(ofType(events, "thinking.delta")[0].text, "thinking");
  assert.equal(ofType(events, "tool.output").map(({ text }) => text).join(""), "[skjult]");
  assert.equal(ofType(events, "tool.finished")[0].result, "written");
  assert.equal(ofType(events, "tool.started")[0].callId, ofType(events, "tool.finished")[0].callId);
  assert.deepEqual(ofType(events, "usage")[0].usage, { inputTokens: 3, outputTokens: 2, cachedInputTokens: 1, contextTokens: 5, costUsd: null });
  const messages = h.app.store.messages(thread.id);
  const blocks = messages.flatMap(({ content }) => content);
  for (const type of ["thinking", "text", "tool_use", "tool_result"]) assert.ok(blocks.some((block) => block.type === type));
  assert.doesNotMatch(JSON.stringify({ events, messages, ws: socket.received }), new RegExp(testSecret));
  assert.equal(existsSync(secretPath!), false);
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, "external-session");
  assert.equal(h.app.store.thread(thread.id)?.plan, "Updated plan");
  assert.equal(h.app.drivers.activeRunsForDriver(driverId), 0);
  assert.equal(git("show", checkpoint.ref + "-after:file"), "after");
  await socket.waitFor((message) => message.type === "thread.event" && message.envelope.event.type === "tool.output");

  await h.api("POST", endpoint + "/messages", { text: "Resume" });
  await until(() => runs.length === 2, "external resume");
  assert.equal(runs[1].externalSessionId, "external-session");
  assert.equal(runs[1].modelId, "peer-model");
  assert.equal(runs[1].history.at(-1)?.content[0].type, "text");
  await h.api("POST", endpoint + "/stop");
  assert.equal(ofType(await h.finished(thread.id, 2), "run.finished").at(-1)?.status, "stopped");
  assert.equal(cancelled, 1);
  assert.equal(h.app.drivers.activeRunsForDriver(driverId), 0);
  assert.deepEqual(await h.api("POST", endpoint + `/checkpoints/${checkpoint.turnId}/rewind`), { ok: true, restoredFiles: ["file"], removedFiles: [] });
  assert.equal(readFileSync(file, "utf8"), "before");
  await h.api("DELETE", endpoint);
  assert.deepEqual(h.app.store.listCheckpoints(thread.id), [] satisfies TurnCheckpoint[]);
  await until(() => git("for-each-ref", "refs/agentic/checkpoints").length === 0, "checkpoint cleanup");
  await h.app.close();
  assert.equal(closed, 1);
});

test("workspace settings validate and bound external agent configuration", () => {
  const agent = { id: "custom", name: " Custom ", command: " agent ", args: ["--acp"], env: { MODE: "acp" } };
  assert.deepEqual(workspaceSettings({ workspaceKind: "acp", customAcpAgents: [agent] }), {
    workspaceKind: "acp", customAcpAgents: [{ ...agent, name: "Custom", command: "agent" }],
  });
  for (const body of [
    { workspaceKind: "cli" },
    { enabledExternalDrivers: ["../escape"] },
    { customAcpAgents: [agent, agent] },
    { customAcpAgents: Array.from({ length: 65 }, (_, i) => ({ ...agent, id: `a${i}` })) },
    { customAcpAgents: [{ ...agent, command: "x".repeat(4097) }] },
    { customAcpAgents: [{ ...agent, args: Array(257).fill("x") }] },
    { customAcpAgents: [{ ...agent, env: { "BAD-NAME": "x" } }] },
    { customAcpAgents: [{ ...agent, env: { NUL: "a\0b" } }] },
  ]) assert.throws(() => workspaceSettings(body), { status: 400 });
});
