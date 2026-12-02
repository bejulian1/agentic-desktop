import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AcpToolKind } from "../../shared/acp-session.ts";
import type { DriverAvailability, Thread } from "../../shared/protocol.ts";
import { AcpAgentDriver } from "../src/drivers/acp/driver.ts";
import { SessionGrants } from "../src/drivers/acp/grants.ts";
import { availableModesOf, reasoningStepsFor, resolveEffort, sessionInfo } from "../src/drivers/acp/session-config.ts";
import { ofType, startHarness, tempDir, textOf, until, type Harness } from "./helpers.ts";

const MOCK = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const EXTENSION = fileURLToPath(new URL("./fixtures/acp-ext-config.mjs", import.meta.url));
const ENGINE = "acp:config-fixture";
const TOKEN = "sk_" + "live_" + "MockAcpPreviewOnly";
interface Trace {
  method: string;
  params: { sessionId?: string; configId?: string; value?: string; modeId?: string };
}

function traceOf(file: string): Trace[] {
  return readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

async function fixture(t: TestContext, config = true) {
  const temp = tempDir(t);
  const cwd = path.join(temp, "workspace");
  mkdirSync(cwd);
  const trace = path.join(temp, "rpc.jsonl");
  const h = await startHarness(t);
  await h.api("PATCH", "/api/settings", {
    customAcpAgents: [{
      id: ENGINE, name: "Mock ACP config", command: process.execPath, args: [MOCK, trace],
      ...(config && { env: { MOCK_ACP_EXT: EXTENSION, MOCK_FIXTURE_TOKEN: TOKEN } }),
    }],
  });
  const project = await h.project(cwd, { permissionMode: "full" });
  const thread = (modelId?: string) => h.api<Thread>("POST", "/api/threads", {
    projectId: project.id, mode: "code", engineId: ENGINE, modelId,
  });
  const driver = h.app.drivers.get(ENGINE);
  assert.ok(driver instanceof AcpAgentDriver);
  return { h, project, cwd, trace, thread, driver };
}

function message(h: Harness, thread: Thread, text: string) {
  return h.api("POST", `/api/threads/${thread.id}/messages`, { text });
}

async function approval(h: Harness, thread: Thread, count = 1) {
  const approvals = async () => ofType((await h.events(thread.id)).map(({ event }) => event), "approval.requested");
  await until(async () => (await approvals()).length === count, "ACP approval");
  return (await approvals())[count - 1];
}

const selected = (optionId: string) => JSON.stringify({ outcome: { outcome: "selected", optionId } });

test("ACP maps effort by value or label and reports only advertised steps", () => {
  const legacy = { type: "select", id: "tuning", name: "Thinking effort",
    options: [{ value: "HIGH", name: "Deep" }, { value: "balanced", name: "Medium" }] };
  const option = { type: "select", id: "level", category: "thought_level", options: [
    { group: "Effort", options: [{ value: "maximal", name: "Extra High" }, { value: "OFF" }, { value: "low" }] },
  ] };
  const config = [null, { type: "toggle", id: "reasoning" }, legacy, option];
  assert.deepEqual(resolveEffort("none", config), { option, value: "OFF" });
  assert.deepEqual(resolveEffort("max", config), { option, value: "maximal" });
  assert.deepEqual(reasoningStepsFor(config), ["none", "low", "xhigh"]);
  assert.deepEqual(resolveEffort("medium", [legacy]), { option: legacy, value: "balanced" });
  assert.deepEqual(resolveEffort("xhigh", [legacy]), { option: legacy, value: "HIGH" });
  assert.deepEqual(resolveEffort("max", [legacy]), { option: legacy, value: "HIGH" });
  const minimal = { ...legacy, options: [{ value: "minimal" }] };
  assert.deepEqual(resolveEffort("none", [minimal]), { option: minimal, value: "minimal" });
  assert.deepEqual(reasoningStepsFor([legacy]), ["medium", "high"]);
  assert.deepEqual(reasoningStepsFor([null, { type: "toggle", id: "thinking" }]), []);
  assert.equal(resolveEffort("none", [legacy]), undefined);
  assert.equal(resolveEffort(null, config), undefined);
  assert.equal(resolveEffort(undefined, config), undefined);
});

test("ACP extracts current mode and choices from both session shapes", () => {
  const modes = { availableModes: [{ id: "default", name: "Approve" }], currentModeId: "default" };
  const legacy = sessionInfo("session", "", { modes });
  assert.deepEqual(availableModesOf(legacy), { modes: [{ id: "default", name: "Approve", description: undefined }], currentModeId: "default" });
  const modern = sessionInfo("session", "", { modes, configOptions: [
    { type: "select", category: "mode", id: "workflow", currentValue: "plan", options: [{ value: "plan", name: "Plan" }] },
  ] });
  assert.deepEqual(availableModesOf(modern), { modes: [{ id: "plan", name: "Plan", description: undefined }], currentModeId: "plan" });
  assert.deepEqual(availableModesOf(sessionInfo("session", "", null)), { modes: [], currentModeId: null });
});

test("ACP local grants normalize titles and only persist for safe tool kinds within a session", () => {
  const grants = new SessionGrants();
  for (const kind of ["read", "search", "edit"] as const) {
    assert.equal(grants.allow("a", kind, "  Same\t Tool "), true);
    assert.equal(grants.isAllowed("a", kind, "same tool"), true);
    assert.equal(grants.isAllowed("b", kind, "same tool"), false);
  }
  const blocked: AcpToolKind[] = ["execute", "delete", "move", "other", "think", "fetch", "switch_mode"];
  for (const kind of blocked) {
    assert.equal(grants.allow("a", kind, "same tool"), false);
    assert.equal(grants.isAllowed("a", kind, "same tool"), false);
  }
  grants.allow("b", "read", "same tool");
  grants.clear("a");
  assert.equal(grants.isAllowed("a", "edit", "same tool"), false);
  assert.equal(grants.isAllowed("b", "read", "same tool"), true);
  grants.clearAll();
  assert.equal(grants.isAllowed("b", "read", "same tool"), false);
});

test("ACP approval selects the adapter's persistent option and keeps capped execute requests denied", async (t) => {
  const { h, project, thread } = await fixture(t, false);
  const open = await thread();
  await message(h, open, "permission");
  const event = await approval(h, open);
  assert.equal(event.canAllowAlways, true);
  assert.equal(event.detail, "Kjør: true");
  assert.equal(event.preview?.toolKind, "execute");
  await h.api("POST", `/api/approvals/${event.approvalId}`, { decision: "allow-always" });
  assert.equal(textOf(await h.finished(open.id)), selected("allow-persistent"));

  const capped = h.app.store.createThread(project.id, "code", null, { engineId: ENGINE, permissionCap: "ask" });
  await message(h, capped, "capped");
  const denied = await h.finished(capped.id);
  assert.equal(ofType(denied, "approval.requested").length, 0);
  assert.equal(textOf(denied), selected("no"));
});

test("ACP approval previews redact secrets and bound paths, diffs, command and option labels", async (t) => {
  const { h, cwd, thread } = await fixture(t);
  const open = await thread();
  await message(h, open, "preview");
  const event = await approval(h, open);
  const preview = event.preview;
  assert.ok(preview);
  assert.equal(preview.toolKind, "edit");
  assert.equal(preview.locations.length, 20);
  assert.deepEqual(preview.locations.slice(0, 2), [
    { path: "src/example.txt", line: 3 }, { path: path.join(cwd, "../outside.txt") },
  ]);
  assert.equal(preview.cwd, "src");
  assert.equal(preview.command?.length, 2000);
  assert.ok(preview.command?.startsWith("check [skjult] "));
  assert.equal(preview.options[0].label.length, 80);
  assert.equal(preview.options[0].kind, "allow_always");
  assert.equal(preview.diff?.path, "src/example.txt");
  assert.equal(preview.diff?.truncated, true);
  assert.equal(preview.diff?.oldText, "o".repeat(64 * 1024 - 2));
  assert.ok(preview.diff.newText.startsWith("[skjult] ñ"));
  assert.ok(Buffer.byteLength(preview.diff.newText) <= 64 * 1024);
  assert.equal(event.title, "Apply change using [skjult]");
  assert.equal(event.detail, "Rediger src/example.txt");
  assert.equal(JSON.stringify(event).includes(TOKEN), false);
  assert.equal(JSON.stringify(event).includes("omitted payload"), false);
  await h.api("POST", `/api/approvals/${event.approvalId}`, { decision: "allow-always" });
  assert.equal(textOf(await h.finished(open.id)), selected("allow-persistent"));
});

test("ACP fallback grants survive turns and are cleared when a warm session closes", async (t) => {
  const { h, thread, driver } = await fixture(t);
  const original = await thread();
  await message(h, original, "grant");
  const first = await approval(h, original);
  assert.equal(first.canAllowAlways, true);
  await h.api("POST", `/api/approvals/${first.approvalId}`, { decision: "allow-always" });
  assert.equal(textOf(await h.finished(original.id)), selected("yes"));

  await message(h, original, "same-grant");
  const repeated = await h.finished(original.id, 2);
  assert.equal(ofType(repeated, "approval.requested").length, 1);
  assert.equal(textOf(repeated), selected("yes").repeat(2));

  const other = await thread();
  await message(h, other, "same-grant");
  const second = await approval(h, other);
  await h.api("POST", `/api/approvals/${second.approvalId}`, { decision: "deny" });
  assert.equal(textOf(await h.finished(other.id)), selected("no"));

  const sessionId = h.app.store.thread(original.id)?.externalSessionId;
  assert.ok(sessionId);
  await driver.closeSession(original.id);
  await message(h, original, "same-grant");
  const afterClose = await approval(h, original, 2);
  assert.equal(h.app.store.thread(original.id)?.externalSessionId, sessionId);
  await h.api("POST", `/api/approvals/${afterClose.approvalId}`, { decision: "deny" });
  assert.ok(textOf(await h.finished(original.id, 3)).endsWith(selected("no")));
});

test("ACP setMode switches a live legacy session with session/set_mode", async (t) => {
  const { h, project, trace, thread, driver } = await fixture(t, false);
  const open = await thread();
  const signal = new AbortController().signal;
  await assert.rejects(driver.setMode(open.id, "plan", signal), { name: "NotFoundError" });
  await message(h, open, "first");
  await h.finished(open.id);
  await driver.setMode(open.id, "plan", signal);
  const updates = traceOf(trace).filter(({ method }) => method === "session/set_mode");
  assert.deepEqual(updates.map(({ params }) => params.modeId), ["yolo", "plan"]);
  assert.equal(updates[1].params.sessionId, h.app.store.thread(open.id)?.externalSessionId);

  const capped = h.app.store.createThread(project.id, "code", null, { engineId: ENGINE, permissionCap: "ask" });
  await message(h, capped, "first");
  await h.finished(capped.id);
  await assert.rejects(driver.setMode(capped.id, "yolo", signal), { name: "NotAllowedError" });
  await h.api("PATCH", `/api/threads/${open.id}`, { planMode: true });
  await assert.rejects(h.api("POST", `/api/threads/${open.id}/acp-session/mode`, { modeId: "yolo" }), { status: 403 });
  assert.deepEqual(traceOf(trace).filter(({ method }) => method === "session/set_mode").map(({ params }) => params.modeId), ["yolo", "plan"]);
});

test("ACP applies config modes, models and effort in order and tolerates a refused effort", async (t) => {
  const { h, trace, thread, driver } = await fixture(t);
  const open = await thread("large");
  await h.api("PATCH", `/api/threads/${open.id}`, { reasoning: "xhigh" });
  await message(h, open, "first");
  assert.equal(ofType(await h.finished(open.id), "run.finished").at(-1)?.status, "done");
  const actions = () => traceOf(trace).filter(({ method }) => method === "session/set_config_option" || method === "session/prompt")
    .map(({ method, params }) => method === "session/prompt" ? "prompt" : [params.configId, params.value]);
  assert.deepEqual(actions(), [["workflow", "yolo"], ["model-id", "large"], ["thinking-level", "HIGH"], "prompt"]);
  const availability = (await h.api<DriverAvailability[]>("POST", "/api/drivers/discover")).find(({ id }) => id === ENGINE);
  assert.deepEqual(availability?.models.map(({ id, reasoningSteps }) => [id, reasoningSteps]),
    [["small", ["low", "medium", "high"]], ["large", ["low", "medium", "high"]]]);

  const signal = new AbortController().signal;
  await driver.setMode(open.id, "plan", signal);
  await driver.setMode(open.id, "yolo", signal);
  await message(h, open, "second");
  await h.finished(open.id, 2);
  assert.deepEqual(actions().slice(4), [["workflow", "plan"], ["workflow", "yolo"], "prompt"]);
  assert.equal(traceOf(trace).some(({ method }) => method === "session/set_mode"), false);

  await h.api("PATCH", `/api/threads/${open.id}`, { modelId: null, reasoning: "medium" });
  await message(h, open, "third");
  assert.equal(ofType(await h.finished(open.id, 3), "run.finished").at(-1)?.status, "done");
  assert.deepEqual(actions().slice(7), [["thinking-level", "balanced"], "prompt"]);
});

test("entering plan mode during a pending permission request denies the edit", async (t) => {
  const { h, thread } = await fixture(t);
  const owner = await thread();
  await message(h, owner, "preview");
  const pending = await approval(h, owner);
  await h.api("PATCH", `/api/threads/${owner.id}`, { planMode: true });
  await h.api("POST", `/api/approvals/${pending.approvalId}`, { decision: "allow-always" });
  assert.equal(textOf(await h.finished(owner.id)), selected("no"));
});
