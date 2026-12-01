import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { DriverAvailability, Thread } from "../../shared/protocol.ts";
import { AcpCatalog, BUILT_IN_ACP_ADAPTERS } from "../src/drivers/acp/catalog.ts";
import { AcpAgentDriver } from "../src/drivers/acp/driver.ts";
import { PiAgentDriver } from "../src/drivers/pi/driver.ts";
import { DriverRegistry } from "../src/drivers/registry.ts";
import { npmHarnesses } from "../src/updates/harnesses.ts";
import { findNpmHarness, managedHarnessFile } from "../src/updates/npm-harness.ts";
import { startHarness, tempDir, until } from "./helpers.ts";

const piFixture = fileURLToPath(new URL("./fixtures/mock-pi.mjs", import.meta.url));

function stub(file: string, script = "exit 0") {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  return file;
}

// The managed prefix follows XDG_DATA_HOME; point it at a temporary folder so nothing reaches the real one.
function isolatedData(t: TestContext): { home: string; env: NodeJS.ProcessEnv } {
  const previous = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = tempDir(t);
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previous;
  });
  return { home: tempDir(t), env: process.env };
}

test("the Claude ACP adapter and its update use the same binaries, preferring claude-agent-acp", () => {
  const adapter = BUILT_IN_ACP_ADAPTERS.find(({ id }) => id === "acp:claude-code")!;
  const harness = npmHarnesses.find(({ id }) => id === "acp:claude-code")!;
  assert.equal(adapter.command, "claude-agent-acp");
  assert.deepEqual(adapter.fallbackCommands, ["claude-code-acp"]);
  assert.equal(harness.packageName, "@agentclientprotocol/claude-agent-acp");
  assert.deepEqual(harness.formerPackageNames, ["@zed-industries/claude-code-acp"]);
  assert.deepEqual([harness.binary, ...harness.formerBinaries ?? []], [adapter.command, ...adapter.fallbackCommands!]);
  for (const { id, command } of BUILT_IN_ACP_ADAPTERS) {
    const update = npmHarnesses.find((entry) => entry.id === id);
    if (update) assert.equal(update.binary, command, id);
  }
});

test("managed harness installs win over PATH, and the legacy Claude adapter is still found", async (t) => {
  const { home, env } = isolatedData(t);
  const bin = tempDir(t);
  const pathEnv = { ...env, PATH: bin };
  const legacy = stub(path.join(bin, "claude-code-acp"));
  const names = ["claude-agent-acp", "claude-code-acp"];
  assert.equal(await findNpmHarness(names, home, pathEnv), legacy);
  const onPath = stub(path.join(bin, "claude-agent-acp"));
  assert.equal(await findNpmHarness(names, home, pathEnv), onPath);
  const managed = stub(managedHarnessFile("claude-agent-acp", home, env));
  assert.equal(await findNpmHarness(names, home, pathEnv), managed);

  const options = { dataDir: tempDir(t), commandTimeoutMs: 1000, scrub: () => ({ names: [], values: [] }) };
  const adapter = { ...BUILT_IN_ACP_ADAPTERS.find(({ id }) => id === "acp:claude-code")!, env: { PATH: bin } };
  const signal = AbortSignal.timeout(3000);
  const plain = await new AcpAgentDriver(adapter, options).discover(signal);
  assert.equal(plain.installed, true);
  assert.equal(plain.command, "claude-agent-acp");
  // Only the legacy adapter on PATH: without a managed home the driver falls back to it; with one it
  // runs what «Oppdater» installed.
  const legacyBin = tempDir(t);
  stub(path.join(legacyBin, "claude-code-acp"));
  const legacyAdapter = { ...adapter, env: { PATH: legacyBin } };
  const fallback = await new AcpAgentDriver(legacyAdapter, options).discover(signal);
  assert.equal(fallback.installed, true);
  assert.equal(fallback.command, "claude-code-acp");
  const updated = await new AcpAgentDriver(legacyAdapter, { ...options, harnessHome: home }).discover(signal);
  assert.equal(updated.installed, true);
  assert.equal(updated.command, "claude-agent-acp");
  const missing = await new AcpAgentDriver({ ...adapter, env: { PATH: tempDir(t) } }, options).discover(signal);
  assert.equal(missing.installed, false);
  // A custom command for the built-in id drops the built-in fallbacks.
  const registry = new DriverRegistry();
  t.after(() => registry.closeAll());
  const catalog = new AcpCatalog(registry, options);
  catalog.update([{ id: "acp:claude-code", name: "Claude Code", command: "my-claude", env: { PATH: legacyBin } }]);
  const custom = await registry.get("acp:claude-code")!.discover(signal);
  assert.equal(custom.installed, false);
  assert.equal(custom.command, "my-claude");

  // Pi without an explicit command runs the managed install when there is one.
  const config = tempDir(t);
  writeFileSync(path.join(config, "models.json"), "{}");
  const trace = path.join(tempDir(t), "trace.jsonl");
  const pi = stub(managedHarnessFile("pi", home, env), `exec "${process.execPath}" "${piFixture}" "${trace}" "$@"`);
  const previous = process.env.AD_PI_COMMAND;
  delete process.env.AD_PI_COMMAND;
  t.after(() => { if (previous !== undefined) process.env.AD_PI_COMMAND = previous; });
  const found = await new PiAgentDriver({ harnessHome: home, env: { PI_CODING_AGENT_DIR: config } }).probe(signal);
  assert.equal(found.installed, true);
  assert.equal(found.command, pi);
  assert.equal(found.version, "1.7.0");
});

test("a harness update and a run on its driver lock each other out", { timeout: 15_000 }, async (t) => {
  const workspace = tempDir(t);
  const logs = tempDir(t);
  const config = tempDir(t);
  writeFileSync(path.join(config, "models.json"), "{}");
  const h = await startHarness(t, {
    piDriver: { command: process.execPath, args: [piFixture, path.join(logs, "trace.jsonl")], env: { PI_CODING_AGENT_DIR: config } },
  });
  const project = await h.project(workspace);
  await h.api<DriverAvailability[]>("POST", "/api/drivers/discover");
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, engineId: "pi", modelId: "fixture/selected" });

  let finishUpdate!: () => void;
  let installed = "1.0.0";
  h.app.updates.register({
    id: "test-pi", driverId: "pi", name: "Pi", kind: "pi",
    async check() { return { installedVersion: installed, latestVersion: "2.0.0", updateAvailable: installed !== "2.0.0" }; },
    async update() {
      await new Promise<void>((resolve) => { finishUpdate = resolve; });
      installed = "2.0.0";
    },
  });
  await h.app.updates.checkAll();
  const update = h.app.updates.updateMany(["test-pi"]);
  await until(() => !!finishUpdate, "update to start");
  assert.equal(h.app.updates.isUpdating("pi"), true);

  // Update → run: the message is refused before anything reaches the thread.
  await assert.rejects(h.api("POST", `/api/threads/${thread.id}/messages`, { text: "while updating" }), {
    status: 409, body: { error: "Agenten oppdateres nå. Prøv igjen når oppdateringen er ferdig." },
  });
  assert.equal((await h.events(thread.id)).length, 0);
  assert.equal(h.app.drivers.activeRunsForDriver("pi"), 0);
  assert.equal(h.app.runner.wakeForPull(thread.id, "PR activity"), "busy");

  finishUpdate();
  assert.equal((await update).find(({ id }) => id === "test-pi")?.status, "up-to-date");
  assert.equal(h.app.updates.isUpdating("pi"), false);

  // Run → update: an active run makes the update skip that harness.
  installed = "1.0.0";
  await h.app.updates.checkAll({ force: true });
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "after the update" });
  assert.equal(h.app.drivers.activeRunsForDriver("pi"), 1);
  const skipped = (await h.app.updates.updateMany(["test-pi"])).find(({ id }) => id === "test-pi");
  assert.equal(skipped?.status, "skipped");
  await h.finished(thread.id);
});
