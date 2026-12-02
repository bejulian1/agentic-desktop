import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Settings, Thread } from "../../shared/protocol.ts";
import { AcpAgentDriver } from "../src/drivers/acp/driver.ts";
import { externalIdleTimeout, externalRuntimeSettings } from "../src/drivers/acp/runtime-settings.ts";
import { PiAgentDriver } from "../src/drivers/pi/driver.ts";
import { DriverRegistry } from "../src/drivers/registry.ts";
import type { DriverEventSink, DriverTurnRequest } from "../src/drivers/types.ts";
import { workspaceSettings } from "../src/http/driver-routes.ts";
import { ofType, startHarness, tempDir, until } from "./helpers.ts";

const acpFixture = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const piFixture = fileURLToPath(new URL("./fixtures/mock-pi.mjs", import.meta.url));
const baseSettings = (): Settings => ({ theme: "dark", defaultModelId: null, defaultPermissionMode: "ask", autoOpenAgentThreads: false });
const trace = (file: string): Array<{ method: string; type: string; params: any; pid: number; [key: string]: any }> =>
  existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
function request(cwd: string, threadId = "thread"): DriverTurnRequest {
  return { cwd, threadId, turnId: "turn", runId: "run", messageId: "message", projectId: null,
    text: "hello", modelId: null, reasoning: null, planMode: false, permissionMode: "full", externalSessionId: null, history: [] };
}
function sink() {
  let externalId: string | null = null;
  const events: DriverEventSink = {
    onTextDelta() {}, onThinkingDelta() {}, onToolStart() {}, onToolOutput() {}, onToolFinish() {}, onPlanUpdate() {}, onUsage() {},
    async onRequestApproval() { return "deny"; }, async onRequestUserInput() { throw new Error("Unexpected dialog"); },
    async onRequestSecret() { return { ok: false, cancelled: true }; },
    onExternalSessionId(id) { externalId = id; }, onError(error) { throw error; },
  };
  return { events, externalId: () => externalId };
}

test("runtime validation bounds overrides, copies values and rejects malformed settings", () => {
  const source = { "acp:codex": { command: " node ", extraArgs: ["--version"], extraEnv: { SAMPLE: "value=with=equals" }, defaultModel: " model ", idleTimeoutMin: 500, forwardMcp: false } };
  const saved = workspaceSettings({ acpDriverOverrides: source, acpDefaultDriverId: null,
    acpAutoResumeSessions: false, acpCaptureCheckpoints: false, acpForwardMcpDefault: false });
  assert.equal(saved.acpDriverOverrides?.["acp:codex"].idleTimeoutMin, 120);
  assert.equal(saved.acpDriverOverrides?.["acp:codex"].command, "node");
  assert.equal(saved.acpDriverOverrides?.["acp:codex"].defaultModel, "model");
  source["acp:codex"].extraArgs.push("later");
  source["acp:codex"].extraEnv.SAMPLE = "changed";
  assert.deepEqual(saved.acpDriverOverrides?.["acp:codex"].extraArgs, ["--version"]);
  assert.equal(saved.acpDriverOverrides?.["acp:codex"].extraEnv?.SAMPLE, "value=with=equals");
  assert.equal(workspaceSettings({ acpDriverOverrides: { pi: { idleTimeoutMin: -5 } } }).acpDriverOverrides?.pi.idleTimeoutMin, 1);
  for (const field of ["acpAutoResumeSessions", "acpCaptureCheckpoints", "acpForwardMcpDefault"]) assert.throws(() => workspaceSettings({ [field]: "false" }));
  for (const value of [[], null, { pi: null }, { direct: {} }, { pi: { command: " " } }, { pi: { command: "bad\0" } },
    { pi: { defaultModel: "x".repeat(513) } }, { pi: { extraArgs: Array(21).fill("x") } },
    { pi: { extraEnv: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`KEY_${i}`, "x"])) } },
    { pi: { extraEnv: { "INVALID=KEY": "x" } } }, { pi: { extraEnv: { KEY: "bad\0" } } },
    { pi: { idleTimeoutMin: Infinity } }, { pi: { idleTimeoutMin: "5" } }, { pi: { forwardMcp: 1 } }]) {
    assert.throws(() => workspaceSettings({ acpDriverOverrides: value }));
  }
  assert.throws(() => workspaceSettings({ acpDefaultDriverId: "direct" }));
  assert.throws(() => workspaceSettings({ acpDefaultDriverId: "invalid id" }));
  assert.deepEqual(workspaceSettings({ acpDriverOverrides: {} }).acpDriverOverrides, {});
  const defaults = externalRuntimeSettings(undefined, "pi");
  assert.equal(defaults.autoResume, true); assert.equal(defaults.forwardMcp, true);
  assert.equal(externalIdleTimeout(defaults, 1234), 1234);
  assert.equal(externalIdleTimeout(externalRuntimeSettings({ ...baseSettings(), acpDriverOverrides: { pi: { idleTimeoutMin: 3 } } }, "pi"), 1), 180_000);
});

test("ACP executes command/args/env/model overrides, gates MCP and starts fresh when resume is disabled", async (t) => {
  const cwd = tempDir(t);
  const file = path.join(cwd, "acp-trace.jsonl");
  const wrapper = path.join(cwd, "acp-wrapper.mjs");
  writeFileSync(wrapper, `import assert from 'node:assert/strict'; assert.equal(process.env.RUNTIME_SAMPLE, 'configured'); await import(${JSON.stringify(acpFixture)});`);
  let settings: Settings = { ...baseSettings(), acpDriverOverrides: { "acp:runtime": {
    command: process.execPath, extraArgs: [wrapper, file], extraEnv: { RUNTIME_SAMPLE: "configured" }, defaultModel: "large", idleTimeoutMin: 2,
  } }, acpForwardMcpDefault: false };
  let forwarded = 0;
  const server = { type: "http" as const, name: "local", url: "http://localhost:1/mcp", headers: [] };
  const driver = new AcpAgentDriver({ id: "acp:runtime", name: "Runtime", command: "missing-runtime-test" }, {
    dataDir: cwd, commandTimeoutMs: 3000, scrub: () => ({ names: new Set(), values: [] }),
    mcpServers: async () => { forwarded++; return [server]; },
  });
  const registry = new DriverRegistry();
  registry.configureRuntimeSettings(() => settings); registry.register(driver);
  t.after(() => registry.closeAll());
  assert.equal((await driver.discover(AbortSignal.timeout(3000))).installed, true);
  const output = sink();
  let input = request(cwd);
  await driver.startTurn(input, output.events, AbortSignal.timeout(3000));
  assert.equal(forwarded, 0);
  assert.deepEqual(trace(file).find(({ method }) => method === "session/new")?.params.mcpServers, []);
  assert.equal(trace(file).find(({ method }) => method === "session/set_model")?.params.modelId, "large");
  input = { ...input, externalSessionId: output.externalId() };
  assert.equal(await registry.closeIdleProcesses(), 1);
  settings = { ...settings, acpForwardMcpDefault: true };
  await driver.startTurn(input, output.events, AbortSignal.timeout(3000));
  assert.equal(forwarded, 1);
  assert.deepEqual(trace(file).find(({ method }) => method === "session/load")?.params.mcpServers, [server]);
  const loads = trace(file).filter(({ method }) => method === "session/load").length;
  settings = { ...settings, acpAutoResumeSessions: false, acpDriverOverrides: {
    "acp:runtime": { ...settings.acpDriverOverrides!["acp:runtime"], forwardMcp: false },
  } };
  await driver.startTurn(input, output.events, AbortSignal.timeout(3000));
  await driver.startTurn(input, output.events, AbortSignal.timeout(3000));
  assert.equal(trace(file).filter(({ method }) => method === "session/load").length, loads);
  assert.equal(trace(file).filter(({ method }) => method === "session/new").length, 3);
  assert.equal(forwarded, 1);
  assert.equal(await registry.closeIdleProcesses(), 1);
  assert.equal(await registry.closeIdleProcesses(), 0);
});

test("Pi executes runtime overrides, selects default model and omits --session when auto-resume is disabled", async (t) => {
  const cwd = tempDir(t), file = path.join(cwd, "pi-trace.jsonl"), wrapper = path.join(cwd, "pi-wrapper.mjs");
  writeFileSync(path.join(cwd, "models.json"), "{}");
  writeFileSync(wrapper, `import assert from 'node:assert/strict'; assert.equal(process.env.RUNTIME_SAMPLE, 'pi-configured'); await import(${JSON.stringify(piFixture)});`);
  let settings: Settings = { ...baseSettings(), acpDriverOverrides: { pi: {
    command: process.execPath, extraArgs: [wrapper, file], extraEnv: { RUNTIME_SAMPLE: "pi-configured", PI_CODING_AGENT_DIR: cwd }, defaultModel: "fixture/selected",
  } } };
  const driver = new PiAgentDriver({ command: "missing-runtime-test" });
  driver.configureRuntimeSettings(() => settings);
  t.after(() => driver.close());
  const output = sink();
  const input = request(cwd);
  await driver.startTurn(input, output.events, AbortSignal.timeout(3000));
  assert.ok(trace(file).some(({ type }) => type === "set_model"));
  const externalSessionId = output.externalId();
  assert.ok(externalSessionId);
  assert.equal(await driver.closeIdleProcesses(), 1);
  await driver.startTurn({ ...input, externalSessionId }, output.events, AbortSignal.timeout(3000));
  assert.equal(trace(file).filter(({ type }) => type === "spawn")[1].resumed, externalSessionId);
  settings = { ...settings, acpAutoResumeSessions: false };
  await driver.startTurn({ ...input, externalSessionId }, output.events, AbortSignal.timeout(3000));
  await driver.startTurn({ ...input, externalSessionId }, output.events, AbortSignal.timeout(3000));
  assert.ok(trace(file).filter(({ type }) => type === "spawn").slice(2).every(({ resumed }) => resumed === undefined));
  assert.equal(await driver.closeIdleProcesses(), 1);
  assert.equal(await driver.closeIdleProcesses(), 0);
});

test("API uses the preferred driver, skips external checkpoints and keeps active processes alive", async (t) => {
  const cwd = tempDir(t), file = path.join(cwd, "api-trace.jsonl");
  execFileSync("git", ["init", "-q", cwd]);
  writeFileSync(path.join(cwd, "file.txt"), "initial");
  const h = await startHarness(t);
  const id = "acp:runtime";
  await h.api("PATCH", "/api/settings", {
    workspaceKind: "acp", customAcpAgents: [{ id, name: "Runtime", command: process.execPath, args: [acpFixture, file] }],
    enabledExternalDrivers: [id], acpDefaultDriverId: id, acpCaptureCheckpoints: false,
  });
  // Completing setup lets the default selector choose this isolated fixture.
  await h.api("POST", `/api/drivers/${encodeURIComponent(id)}/activate`, {});
  const project = await h.project(cwd, { permissionMode: "full" });
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code" });
  assert.equal(thread.engineId, id);
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "hello" });
  assert.equal(ofType(await h.finished(thread.id), "run.finished")[0].status, "done");
  assert.deepEqual(await h.api("GET", `/api/threads/${thread.id}/checkpoints`), []);
  assert.equal(execFileSync("git", ["-C", cwd, "for-each-ref", "--format=%(refname)", "refs/agentic/checkpoints"], { encoding: "utf8" }), "");
  assert.deepEqual(await h.api("POST", "/api/drivers/close-idle", {}), { closed: 1 });
  await h.api("PATCH", "/api/settings", { acpCaptureCheckpoints: true });
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "hello" });
  await h.finished(thread.id, 2);
  assert.equal((await h.api<any[]>("GET", `/api/threads/${thread.id}/checkpoints`)).length, 1);
  // A different workspace has an idle process while the first has a waiting active turn.
  const second = await h.project(tempDir(t), { permissionMode: "full" });
  const idle = await h.api<Thread>("POST", "/api/threads", { projectId: second.id, engineId: id });
  await h.api("POST", `/api/threads/${idle.id}/messages`, { text: "hello" });
  await h.finished(idle.id);
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "wait" });
  await until(() => trace(file).some(({ method }) => method === "terminal-pid"), "active fixture waiting");
  assert.deepEqual(await h.api("POST", "/api/drivers/close-idle", {}), { closed: 1 });
  assert.equal(h.app.drivers.activeRunsForDriver(id), 1);
  await h.api("POST", `/api/threads/${thread.id}/stop`, {});
  await h.finished(thread.id, 3);
  // Explicit engine choices keep precedence; Chat remains Direct API.
  const direct = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, engineId: "direct" });
  assert.equal(direct.engineId, "direct");
  assert.equal((await h.api<Thread>("POST", "/api/threads", { mode: "chat" })).engineId, "direct");
});

test("telemetry presets cover known harnesses and explicit environment values win", () => {
  const settings = { ...baseSettings(), acpDisableHarnessTelemetry: true };
  for (const id of ["acp:claude-code", "acp:codex", "acp:gemini", "acp:opencode", "pi", "acp:custom:sample"]) {
    assert.equal(externalRuntimeSettings(settings, id).override.extraEnv?.DO_NOT_TRACK, "1");
  }
  const claude = externalRuntimeSettings(settings, "acp:claude-code").override.extraEnv;
  assert.equal(claude?.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
  assert.equal(claude?.DISABLE_TELEMETRY, "1");
  assert.equal(externalRuntimeSettings(settings, "acp:gemini").override.extraEnv?.GEMINI_TELEMETRY_ENABLED, "false");
  assert.equal(externalRuntimeSettings(settings, "acp:opencode").override.extraEnv?.OPENCODE_DISABLE_AUTOUPDATE, "true");
  const explicit = { ...settings, acpDriverOverrides: { "acp:gemini": { extraEnv: { DO_NOT_TRACK: "0", GEMINI_TELEMETRY_ENABLED: "true" } } } };
  assert.deepEqual(externalRuntimeSettings(explicit, "acp:gemini").override.extraEnv, explicit.acpDriverOverrides["acp:gemini"].extraEnv);
  assert.notEqual(externalRuntimeSettings(settings, "pi").processKey, externalRuntimeSettings(baseSettings(), "pi").processKey);
  assert.equal(externalRuntimeSettings(baseSettings(), "pi").override.extraEnv, undefined);
});

test("new runtime and notification flags validate, persist and preserve legacy notification modes", async (t) => {
  const h = await startHarness(t);
  for (const key of ["acpKeepAwakeWhileRunning", "acpDisableHarnessTelemetry", "notifyOnApproval", "notifyOnQuestion", "notifyOnDone", "notifyOnError", "hideNotificationTitle"]) {
    assert.equal((await h.api<Settings>("PATCH", "/api/settings", { [key]: true }))[key as keyof Settings], true);
    assert.equal((await h.api<Settings>("PATCH", "/api/settings", { [key]: false }))[key as keyof Settings], false);
    const invalid = await h.raw("PATCH", "/api/settings", { headers: { "content-type": "application/json" }, body: JSON.stringify({ [key]: 1 }) });
    assert.equal(invalid.status, 400, key);
  }
  await h.api("PATCH", "/api/settings", { notifyOnDone: false, threadNotifications: "notify" });
  assert.equal(h.app.store.settings().notifyOnDone, false);
  assert.equal(h.app.store.settings().threadNotifications, "notify");
  await h.api("PATCH", "/api/settings", { notifyOnDone: "always" });
  assert.equal(h.app.store.settings().threadNotifications, "notify");
});
