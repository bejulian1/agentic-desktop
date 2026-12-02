import assert from "node:assert/strict";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { AcpToolDetail, ServerMessage, Thread, ThreadEvent } from "../../shared/protocol.ts";
import type { EventLog } from "../src/agent/events.ts";
import { RunRedaction } from "../src/agent/redact.ts";
import type { Store } from "../src/db.ts";
import { AcpAgentDriver } from "../src/drivers/acp/driver.ts";
import { sessionInfo } from "../src/drivers/acp/session-config.ts";
import {
  applyReplaySessionUpdate, applySessionUpdate, parseSessionUpdate, sessionUpdateState,
  type AcpToolTrack, type ParsedUpdate,
} from "../src/drivers/acp/updates.ts";
import { AcpSessionStore, type AcpSessionPatch } from "../src/drivers/session-state.ts";
import { driverTurnEvents } from "../src/drivers/turn-events.ts";
import type { DriverEventSink } from "../src/drivers/types.ts";
import { ofType, startHarness, tempDir, textOf } from "./helpers.ts";

const CWD = path.resolve("/workspace");
const parse = (sessionUpdate: string, fields: Record<string, unknown> = {}, tools = new Map<string, AcpToolTrack>()) =>
  parseSessionUpdate({ sessionUpdate, ...fields }, tools, CWD);
const toolCall = (fields: Record<string, unknown> = {}) => ({
  sessionUpdate: "tool_call", toolCallId: "call", ...fields,
});
const modeConfig = {
  id: "permission", category: "mode", type: "select", currentValue: "review",
  options: [{ name: "Modes", options: [{ value: "review", name: "Review", description: "Review changes" }] }],
};

function event<Tag extends ParsedUpdate["tag"]>(events: ParsedUpdate[], tag: Tag) {
  const match = events.find((item) => item.tag === tag);
  assert.ok(match, `Expected ${tag}`);
  return match as Extract<ParsedUpdate, { tag: Tag }>;
}

test("ACP parser normalizes every tool kind and keeps start input and status", () => {
  const tools = new Map<string, AcpToolTrack>();
  const kinds = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"];
  for (const kind of [...kinds, "adapter_extension", 42, undefined]) {
    const expected = typeof kind === "string" && kinds.includes(kind) ? kind : "other";
    const rawInput = { command: ["node", "--version"] };
    const events = parse("tool_call", { toolCallId: "call", kind, title: "Inspect", rawInput, status: "pending" }, tools);
    assert.deepEqual(event(events, "tool.start"), {
      tag: "tool.start", id: "call", name: `acp.${expected}`, title: "Inspect", input: rawInput, status: "pending",
    });
    const { detail } = event(events, "tool.detail");
    assert.equal(detail.kind, expected);
    assert.equal(detail.command, "node --version");
  }
  assert.equal(tools.size, 0);
  assert.deepEqual(parseSessionUpdate(null, tools, CWD), []);
  assert.deepEqual(parse("tool_call_update", { toolCallId: "" }), []);
});

test("ACP parser merges normalized locations and limits diff text without breaking surrogate pairs", () => {
  const file = path.join(CWD, "src", "a.txt");
  const large = "x".repeat(65_535) + "🌲" + "tail";
  const fullBoundary = "🌲".repeat(32_768);
  const { detail } = event(parse("tool_call", {
    toolCallId: "call", kind: "edit",
    locations: [
      { path: file, line: 3 }, { path: "src/./a.txt", line: 3 },
      { path: file, line: 4 }, { path: path.join(CWD + "-other", "b.txt") },
    ],
    rawInput: { path: file, file_path: "src/b.txt", filePath: "src/c.txt", command: "x".repeat(2001) },
    content: [
      { type: "diff", path: file, oldText: large, newText: fullBoundary + "x" },
      { type: "diff", path: "new.txt", oldText: null, newText: "" },
      { type: "diff", path: "invalid.txt", newText: 123 },
    ],
  }), "tool.detail");
  assert.deepEqual(detail.locations, [
    { path: "src/a.txt", line: 3 }, { path: "src/a.txt", line: 4 }, { path: path.join(CWD + "-other", "b.txt") },
    { path: "src/a.txt" }, { path: "new.txt" }, { path: "invalid.txt" }, { path: "src/b.txt" }, { path: "src/c.txt" },
  ]);
  assert.deepEqual(detail.diffs, [
    { path: "src/a.txt", oldText: "x".repeat(65_535), newText: fullBoundary, truncated: true },
    { path: "new.txt", oldText: null, newText: "" },
  ]);
  assert.equal(detail.diffs[0]?.oldText?.isWellFormed(), true);
  assert.equal(detail.command?.length, 2000);
});

test("ACP parser caps the three detail lists and deduplicates terminal ids", () => {
  const content = Array.from({ length: 25 }, (_, i) => [
    { type: "diff", path: `file-${i}`, oldText: "old", newText: "new" },
    { type: "terminal", terminalId: `terminal-${i}` },
    { type: "terminal", terminalId: `terminal-${i}` },
  ]).flat();
  const { detail } = event(parse("tool_call", { toolCallId: "call", content }), "tool.detail");
  assert.equal(detail.locations.length, 20);
  assert.equal(detail.diffs.length, 20);
  assert.deepEqual(detail.terminalIds, Array.from({ length: 20 }, (_, i) => `terminal-${i}`));
});

test("ACP parser validates commands and preserves structured plans", () => {
  const invalidNames = ["", "/help", "with space", "-first", "é", "x".repeat(65), 3];
  const valid = { name: "Help_1:show.config-x", description: "d".repeat(310), input: { hint: "h".repeat(210) } };
  const { patch } = event(parse("available_commands_update", {
    availableCommands: [
      ...invalidNames.map((name) => ({ name })),
      valid,
      ...Array.from({ length: 139 }, (_, i) => ({ name: `cmd${i}`, description: "help" })),
    ],
  }), "session");
  assert.equal(patch.commands?.length, 128);
  assert.deepEqual(patch.commands?.[0], {
    name: valid.name, description: "d".repeat(300), hint: "h".repeat(200), source: "agent",
  });
  assert.equal(patch.commands?.at(-1)?.name, "cmd126");
  assert.deepEqual(parse("available_commands_update", { availableCommands: [] }), [{ tag: "session", patch: { commands: [] } }]);

  const entries = [
    { content: "x".repeat(1001), status: "in_progress", priority: "medium" },
    { content: "Ready", status: "completed", priority: "high" },
    { content: "Next", status: "new-status", priority: "low" },
    { content: "Later", priority: "unknown" },
    ...Array.from({ length: 110 }, (_, i) => ({ content: `Step ${i}` })),
  ];
  const plan = event(parse("plan", { entries }), "plan").entries;
  assert.equal(plan?.length, 100);
  assert.deepEqual(plan?.slice(0, 4), [
    { content: "x".repeat(1000), status: "in_progress", priority: "medium" },
    { content: "Ready", status: "completed", priority: "high" },
    { content: "Next", status: "pending", priority: "low" },
    { content: "Later", status: "pending" },
  ]);
  assert.deepEqual(parse("plan_removed"), [{ tag: "plan", entries: null }]);
});

test("ACP parser reports mode, title, context and independent USD cost", () => {
  assert.deepEqual(parse("current_mode_update", { currentModeId: "review" }), [{ tag: "session", patch: { currentModeId: "review" } }]);
  assert.deepEqual(parse("config_option_update", { configOptions: [modeConfig] }), [{
    tag: "session", patch: { currentModeId: "review", modes: [{ id: "review", name: "Review", description: "Review changes" }] },
  }]);
  assert.deepEqual(parse("session_info_update", { title: "t".repeat(201) }), [{ tag: "session", patch: { title: "t".repeat(200) } }]);
  assert.deepEqual(parse("usage_update", { used: 0, size: 200, cost: { amount: 0.25, currency: "USD" } }), [
    { tag: "session", patch: { context: { used: 0, size: 200 } } }, { tag: "cost", usd: 0.25 },
  ]);
  assert.deepEqual(parse("usage_update", { used: -1, size: 0, cost: { amount: 0 } }), [{ tag: "cost", usd: 0 }]);
  for (const fields of [
    { used: 1.5, size: 100 }, { used: 1, size: Number.MAX_SAFE_INTEGER + 1 },
    { used: 1, size: 0 }, { cost: { amount: 1, currency: "EUR" } }, { cost: { amount: Infinity } },
  ]) assert.deepEqual(parse("usage_update", fields), []);
});

test("ACP applier streams only new cumulative output even after truncation and links each terminal once", () => {
  const events: [string, ...unknown[]][] = [];
  const tools = new Map<string, AcpToolTrack>();
  const session = sessionInfo("fixture", "[]", {});
  const sink: DriverEventSink = {
    onTextDelta: () => assert.fail("Unexpected text"),
    onThinkingDelta: () => assert.fail("Unexpected thinking"),
    onToolStart: (tool) => events.push(["start", tool]),
    onToolDetail: (id, detail, title) => events.push(["detail", id, detail, title]),
    onToolOutput: (id, text) => events.push(["output", id, text]),
    onToolFinish: (tool) => events.push(["finish", tool]),
    onPlanUpdate: () => assert.fail("Unexpected plan"),
    onUsage: () => assert.fail("Unexpected usage"),
    onRequestApproval: async () => assert.fail("Unexpected approval request"),
    onRequestUserInput: async () => assert.fail("Unexpected user input request"),
    onRequestSecret: async () => assert.fail("Unexpected secret request"),
    onExternalSessionId: () => assert.fail("Unexpected session id"),
    onError: (error) => { throw error; },
  };
  const target = {
    session, tools, cwd: CWD, sink,
    linkTerminal: (terminalId: string, id: string) => events.push(["linked", terminalId, id]),
    markOutput: () => {},
  };
  const content = [{ type: "terminal", terminalId: "term" }];
  const initial = "x".repeat(17_000);
  const start = toolCall({ kind: "execute", title: "Running", content, rawOutput: initial });
  applySessionUpdate(target, start);
  const before = structuredClone(tools.get("call"));
  const update = { sessionUpdate: "tool_call_update", toolCallId: "call", rawOutput: initial + "new" };
  assert.deepEqual(event(parseSessionUpdate(update, tools, CWD), "tool.output"), { tag: "tool.output", id: "call", text: "new" });
  assert.deepEqual(structuredClone(tools.get("call")), before);
  applySessionUpdate(target, { ...update, content, title: "Finishing" });
  applySessionUpdate(target, { ...update, exitStatus: { exitCode: null }, status: "failed" });
  applySessionUpdate(target, { ...update, status: "completed" });
  const tool = tools.get("call")!;
  assert.equal(tool.output.length, 16_000);
  assert.match(tool.output, /^\[Tidligere utdata kuttet\]\nx+new$/);
  assert.equal(tool.truncatedOutput, true);
  assert.equal(tool.exitCode, null);
  assert.equal(tool.done, true);
  assert.deepEqual(events.filter(([tag]) => tag === "linked"), [["linked", "term", "call"]]);
  assert.deepEqual(events.map(([tag]) => tag), ["start", "linked", "detail", "output", "detail", "output", "detail", "finish"]);
  assert.deepEqual(events[0], ["start", { id: "call", name: "acp.execute", summary: "Running", input: undefined, status: "running" }]);
  assert.deepEqual(events.at(-1), ["finish", { id: "call", status: "error", result: tool.output }]);
  assert.deepEqual(events[5], ["output", "call", "new"]);
});

test("ACP replay applies metadata and suppresses historical events and charges", () => {
  const session = { ...sessionInfo("fixture", "[]", {}), costUsd: 1 };
  const patches: AcpSessionPatch[] = [];
  const replay = (sessionUpdate: string, fields: Record<string, unknown> = {}) =>
    applyReplaySessionUpdate(session, { sessionUpdate, ...fields }, (patch) => patches.push(patch));
  assert.equal(replay("agent_message_chunk", { content: { type: "text", text: "old text" } }), false);
  assert.equal(replay("agent_thought_chunk", { content: { type: "text", text: "old thought" } }), false);
  assert.equal(replay("tool_call", { toolCallId: "old", kind: "read" }), false);
  assert.equal(replay("plan", { entries: [{ content: "old plan" }] }), false);
  assert.equal(replay("plan_removed"), false);
  replay("config_option_update", { configOptions: [modeConfig] });
  replay("current_mode_update", { currentModeId: "default" });
  replay("session_info_update", { title: "Restored" });
  replay("available_commands_update", { availableCommands: [{ name: "check", description: "Check" }] });
  replay("usage_update", { used: 12, size: 100, cost: { amount: 20 } });
  assert.equal(session.costUsd, 1);
  assert.equal(session.modes.currentModeId, "default");
  assert.deepEqual(session.configOptions, [{ ...modeConfig, currentValue: "default" }]);
  assert.equal(patches.length, 5);
  assert.deepEqual(sessionUpdateState(session), {
    title: "Restored", currentModeId: "default", modes: [{ id: "review", name: "Review", description: "Review changes" }],
    commands: [{ name: "check", description: "Check", source: "agent" }], context: { used: 12, size: 100 },
  });
});

test("ACP session store merges partial state and skips equal snapshots", () => {
  const messages: ServerMessage[] = [];
  const store = new AcpSessionStore((message) => messages.push(message));
  store.patch("thread", "acp:mock", { title: "Session", context: { used: 10, size: 20 } });
  const merged = store.patch("thread", "acp:mock", { currentModeId: "review" });
  assert.equal(merged.title, "Session");
  assert.deepEqual(merged.context, { used: 10, size: 20 });
  assert.equal(store.patch("thread", "acp:mock", { context: { used: 10, size: 20 } }), merged);
  assert.equal(messages.length, 2);
});

test("driver turn events redact, coalesce per call, and flush before both finish paths", async () => {
  const secret = "sk_" + "test_fixture_1234567890";
  const redact = new RunRedaction();
  redact.add(secret);
  const events: ThreadEvent[] = [];
  const history: unknown[] = [];
  const plans: unknown[] = [];
  const signal = new AbortController();
  const { sink, finish } = driverTurnEvents({
    threadId: "thread", runId: "turn", signal: signal.signal, redact,
    store: {
      appendMessage: (_id: string, message: unknown) => history.push(message),
      updateThread: (_id: string, patch: unknown) => plans.push(patch),
    } as unknown as Store,
    log: { append: (_id: string, event: ThreadEvent) => events.push(event) } as unknown as EventLog,
    acknowledge() {}, threadChanged() {}, usageChanged() {}, outputWriter: () => () => {},
    bridges: {
      onRequestApproval: async () => "cancelled",
      onRequestUserInput: async () => ({ cancelled: true, answers: [] }),
      onRequestSecret: async () => ({ ok: false, cancelled: true }),
    },
  });
  const detail = (newText: string): AcpToolDetail => ({
    kind: "edit", diffs: [{ path: secret, oldText: secret, newText }],
    locations: [{ path: secret }], terminalIds: [secret], command: secret,
  });
  sink.onToolStart({ id: "first", name: "acp.edit" });
  sink.onToolDetail!("first", detail("stale"), `Edit ${secret}`);
  sink.onToolDetail!("first", detail(`new ${secret}`));
  assert.equal(ofType(events, "tool.updated").length, 0);
  await delay(170);
  const expectedDetail = {
    kind: "edit", diffs: [{ path: "[skjult]", oldText: "[skjult]", newText: "new [skjult]" }],
    locations: [{ path: "[skjult]" }], terminalIds: ["[skjult]"], command: "[skjult]",
  };
  assert.deepEqual(ofType(events, "tool.updated").map(({ title, detail }) => ({ title, detail })), [
    { title: "Edit [skjult]", detail: expectedDetail },
  ]);

  sink.onToolDetail!("first", detail("final"));
  sink.onToolFinish({ id: "first", status: "done" });
  assert.deepEqual(events.slice(-2).map(({ type }) => type), ["tool.updated", "tool.finished"]);
  assert.equal(ofType(events, "tool.updated").at(-1)?.detail.diffs[0]?.newText, "final");
  sink.onToolStart({ id: "second", name: "acp.edit" });
  sink.onToolDetail!("second", detail("aborted"));
  signal.abort();
  finish();
  assert.deepEqual(events.slice(-2).map(({ type }) => type), ["tool.updated", "tool.finished"]);
  assert.equal(ofType(events, "tool.finished").at(-1)?.status, "cancelled");
  await delay(170);
  assert.equal(ofType(events, "tool.updated").length, 3);
  assert.equal(history.length, 4);
  assert.equal(plans.length, 0);
});

test("Runner streams rich ACP updates and restores only metadata on session load", async (t) => {
  const h = await startHarness(t);
  const socket = await h.socket();
  const engineId = "acp:mock-rich";
  const trace = path.join(tempDir(t), "mock.jsonl");
  await h.api("PATCH", "/api/settings", { customAcpAgents: [{
    id: engineId, name: "Rich ACP", command: process.execPath,
    args: [fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url)), trace],
    env: { MOCK_ACP_EXT: new URL("./fixtures/acp-ext-rich.mjs", import.meta.url).href },
  }] });
  const project = await h.project();
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code", engineId });
  const send = (text: string) => h.api("POST", `/api/threads/${thread.id}/messages`, { text });
  const stateWithTitle = (title: string) => socket.waitFor<Extract<ServerMessage, { type: "acp.session" }>>(
    (message) => message.type === "acp.session" && message.state.threadId === thread.id && message.state.title === title,
  );

  await send("rich turn");
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0]?.status, "done");
  assert.equal(textOf(events), "Reviewed");
  const started = ofType(events, "tool.started");
  const updates = ofType(events, "tool.updated");
  assert.equal(started.length, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0]?.callId, started[0]?.callId);
  assert.equal(updates[0]?.title, "Review edit");
  assert.deepEqual(updates[0]?.detail, {
    kind: "edit", locations: [{ path: "src/change.txt", line: 3 }, { path: "src/change.txt" }],
    diffs: [{ path: "src/change.txt", oldText: "before\n", newText: "after\n" }],
    terminalIds: ["fixture-terminal"], command: "review change.txt", exitCode: 0,
  });
  assert.ok(events.indexOf(updates[0]!) < events.findIndex(({ type }) => type === "tool.finished"));
  assert.equal(ofType(events, "tool.output").map(({ text }) => text).join(""), "step one\nstep two");
  assert.equal(ofType(events, "plan.updated")[0]?.entries?.[1]?.status, "in_progress");
  assert.equal(h.app.store.thread(thread.id)?.plan, "- [x] Inspect the project\n- [ ] Review the change");
  assert.equal(h.app.store.usage(thread.id).costUsd, 0.25);
  assert.equal((await stateWithTitle("New session")).state.resumed, false);
  const { state } = await stateWithTitle("Review session");
  assert.equal(state.currentModeId, "review");
  assert.deepEqual(state.modes.map(({ id }) => id), ["default", "review"]);
  assert.deepEqual(state.commands, [{ name: "review", description: "Review a file", hint: "file", source: "agent" }]);
  await socket.waitFor((message) => message.type === "acp.session" &&
    message.state.threadId === thread.id && message.state.context?.used === 120 && message.state.context.size === 2000);

  const driver = h.app.drivers.get(engineId);
  assert.ok(driver instanceof AcpAgentDriver);
  await driver.closeSession(thread.id);
  await send("after replay");
  const resumed = await h.finished(thread.id, 2);
  assert.equal(ofType(resumed, "run.finished").at(-1)?.status, "done");
  assert.equal(textOf(resumed), "ReviewedResumed");
  assert.equal(ofType(resumed, "thinking.delta").length, 0);
  assert.equal(ofType(resumed, "tool.started").length, 1);
  assert.equal(ofType(resumed, "plan.updated").length, 1);
  assert.equal(h.app.store.usage(thread.id).costUsd, 0.25);
  const loaded = (await stateWithTitle("Loaded session")).state;
  assert.equal(loaded.resumed, true);
  assert.equal(loaded.sessionId, state.sessionId);
  assert.deepEqual(loaded.commands, [{ name: "resume", description: "Resume here", hint: "file", source: "agent" }]);
  assert.deepEqual(loaded.context, { used: 240, size: 2000 });
});
