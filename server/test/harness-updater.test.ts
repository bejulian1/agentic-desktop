import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { UPDATE_LOG_LIMIT, type UpdateItemStatus } from "../../shared/protocol.ts";
import { DriverRegistry } from "../src/drivers/registry.ts";
import { runHarnessCommand } from "../src/updates/harness-process.ts";
import { managedHarnessPrefix } from "../src/updates/npm-harness.ts";
import { UpdateRegistry, updateError } from "../src/updates/registry.ts";
import { startHarness, tempDir, until } from "./helpers.ts";

function stub(file: string, script: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!${process.execPath}\n${script}\n`, { mode: 0o700 });
}

function useEnv(t: TestContext, env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

test("app and installed harnesses check together, apply concurrently and retain bounded WebSocket logs", { timeout: 15_000 }, async (t) => {
  const home = tempDir(t);
  const bin = path.join(home, "bin");
  const xdg = path.join(home, "xdg");
  const applyGate = path.join(home, "finish-installing");
  const upgradeArgs = path.join(home, "npm-args.json");
  const binaryVersion = path.join(home, "opencode-version");
  const opencode = path.join(home, ".opencode", "bin", "opencode");
  writeFileSync(binaryVersion, "1.9.0");
  // Installed under the name Pi was published as before. The manifest gives the version; this CLI prints none.
  const legacyPi = path.join(home, "lib", "node_modules", "@mariozechner", "pi-coding-agent");
  stub(path.join(legacyPi, "dist", "cli.js"), "process.exitCode = 1");
  writeFileSync(path.join(legacyPi, "package.json"), JSON.stringify({ name: "@mariozechner/pi-coding-agent", version: "1.9.0" }));
  mkdirSync(bin, { recursive: true });
  symlinkSync(path.join(legacyPi, "dist", "cli.js"), path.join(bin, "pi"));
  stub(opencode, `
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    if (args.join(" ") === "--version") console.log(fs.readFileSync(${JSON.stringify(binaryVersion)}, "utf8"));
    else if (args.join(" ") === "upgrade --method curl") {
      console.log("upgrading OpenCode");
      const timer = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(applyGate)})) return;
        clearInterval(timer);
        fs.writeFileSync(${JSON.stringify(binaryVersion)}, "1.10.0");
        console.error("OpenCode updated");
      }, 10);
    } else process.exitCode = 1;
  `);
  stub(path.join(bin, "npm"), `
    const fs = require("node:fs");
    const path = require("node:path");
    const args = process.argv.slice(2);
    fs.writeFileSync(${JSON.stringify(upgradeArgs)}, JSON.stringify(args));
    console.error("installing Pi");
    const timer = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(applyGate)})) return;
      clearInterval(timer);
      const prefix = args[args.indexOf("--prefix") + 1];
      fs.mkdirSync(path.join(prefix, "bin"), { recursive: true });
      fs.writeFileSync(path.join(prefix, "bin", "pi"), '#!' + process.execPath + '\\nconsole.log("1.10.0")\\n', { mode: 0o700 });
      for (let i = 1; i <= 215; i++) console.log("line " + i);
      process.stdout.write("Pi updated");
    }, 10);
  `);

  const releases = new Map([
    ["/app", { tag_name: "v999.0.0" }],
    ["/npm/@earendil-works/pi-coding-agent/latest", { version: "1.10.0" }],
    ["/github/repos/anomalyco/opencode/releases/latest", { tag_name: "v1.10.0" }],
  ]);
  const requests: string[] = [];
  const pending = new Map<string, ServerResponse>();
  let checkingTogether = true;
  let available = true;
  const source = createServer((req, res) => {
    const key = decodeURIComponent(req.url ?? "");
    requests.push(key);
    const release = releases.get(key);
    if (!available || !release) return void res.writeHead(404).end();
    if (!checkingTogether) return void res.end(JSON.stringify(release));
    pending.set(key, res);
    if (pending.size === releases.size) {
      checkingTogether = false;
      for (const [url, response] of pending) response.end(JSON.stringify(releases.get(url)));
    }
  });
  await new Promise<void>((resolve) => source.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    source.closeAllConnections();
    return new Promise<void>((resolve) => source.close(() => resolve()));
  });
  const origin = `http://127.0.0.1:${(source.address() as AddressInfo).port}`;
  useEnv(t, {
    PATH: bin, XDG_DATA_HOME: xdg, AGENTIC_UPDATE_API_URL: origin + "/app",
    AGENTIC_NPM_REGISTRY_URL: origin + "/npm", AGENTIC_HARNESS_GITHUB_API_URL: origin + "/github",
    OPENCODE_INSTALL_DIR: "", XDG_BIN_DIR: "",
  });

  const h = await startHarness(t, { dataDir: home, homeDir: home });
  const list = (items: UpdateItemStatus[]) => new Map(items.map((item) => [item.id, item]));
  const read = async () => list(await h.api<UpdateItemStatus[]>("GET", "/api/updates"));
  const initial = await read();
  assert.equal(initial.get("pi")?.installedVersion, "1.9.0");
  assert.equal(initial.get("acp:opencode")?.installedVersion, "1.9.0");
  assert.deepEqual(requests, []);

  const checked = list(await h.api<UpdateItemStatus[]>("POST", "/api/updates/check", { force: true }));
  assert.deepEqual(new Set(requests), new Set(releases.keys()));
  for (const id of ["agentic-desktop", "pi", "acp:opencode"]) assert.equal(checked.get(id)?.status, "available");
  for (const id of ["acp:claude-code", "acp:codex", "acp:gemini"]) {
    const item = checked.get(id);
    assert.ok(item);
    assert.equal(item.installedVersion, null);
    assert.equal(item.status, "idle");
    assert.equal(item.updateAvailable, false);
    assert.equal(item.canAutoUpdate, false);
    assert.equal(item.error, undefined);
  }

  const ws = await h.socket();
  const applying = h.api<UpdateItemStatus[]>("POST", "/api/updates/apply", {});
  void applying.catch(() => undefined);
  await ws.waitFor((message) => message.type === "updates.log" && message.id === "pi" && message.line === "installing Pi", 3000);
  await ws.waitFor((message) => message.type === "updates.log" && message.id === "acp:opencode" && message.line === "upgrading OpenCode", 3000);
  const during = await read();
  assert.equal(during.get("pi")?.status, "updating");
  assert.deepEqual(during.get("pi")?.logs, ["installing Pi"]);
  assert.equal(during.get("acp:opencode")?.status, "updating");
  writeFileSync(applyGate, "");

  const updated = list(await applying);
  const persisted = await read();
  for (const id of ["pi", "acp:opencode"]) {
    assert.equal(updated.get(id)?.installedVersion, "1.10.0");
    assert.equal(updated.get(id)?.status, "up-to-date");
    assert.deepEqual(persisted.get(id)?.logs, updated.get(id)?.logs);
  }
  assert.equal(updated.get("agentic-desktop")?.status, "available");
  const prefix = managedHarnessPrefix("pi", home, xdg);
  const args: string[] = JSON.parse(readFileSync(upgradeArgs, "utf8"));
  assert.deepEqual(args.slice(0, 4), ["install", "--global", "--prefix", prefix]);
  assert.equal(args[args.indexOf("--registry") + 1], origin + "/npm/");
  assert.equal(args.at(-1), "@earendil-works/pi-coding-agent@latest");
  assert.equal(updated.get("pi")?.logs?.length, UPDATE_LOG_LIMIT);
  assert.equal(updated.get("pi")?.logs?.[0], "line 17");
  assert.equal(updated.get("pi")?.logs?.at(-1), "Pi updated");

  renameSync(opencode, path.join(bin, "opencode"));
  available = false;
  const offline = list(await h.api<UpdateItemStatus[]>("POST", "/api/updates/check", { force: true }));
  assert.equal(offline.get("acp:opencode")?.installedVersion, "1.10.0");
  assert.equal(offline.get("acp:opencode")?.status, "error");
  assert.equal(offline.get("acp:opencode")?.canAutoUpdate, false);
  await assert.rejects(h.api("POST", "/api/updates/apply", { ids: ["acp:opencode"] }), { status: 409 });
});

test("update queue caps concurrency across requests and defers drivers active at execution", async (t) => {
  const drivers = new DriverRegistry();
  const registry = new UpdateRegistry(() => undefined, undefined, drivers);
  t.after(() => { registry.close(); return drivers.closeAll(); });
  const runningUpdates = new Map<string, () => void>();

  for (const id of ["a", "b", "c", "busy", "other"]) {
    drivers.register({
      id, name: id, kind: "acp",
      capabilities: { streaming: true, thinking: false, planMode: false, steer: false, resumeSession: false, mcpForwarding: false, multiModel: false },
      async discover() { throw new Error("unused"); },
      async startTurn() { throw new Error("unused"); },
      close() {},
    });
    let installed = "1.0.0";
    registry.register({
      id, driverId: id, name: id, kind: "acp",
      async check() { return { installedVersion: installed, latestVersion: "2.0.0", updateAvailable: installed !== "2.0.0" }; },
      async update() {
        await new Promise<void>((resolve) => runningUpdates.set(id, resolve));
        runningUpdates.delete(id);
        installed = "2.0.0";
      },
    });
  }

  await registry.checkAll();
  const batch = registry.updateMany(["a", "b", "c", "busy"]);
  const other = registry.updateMany(["other"]);
  assert.deepEqual([...runningUpdates.keys()], ["a", "b", "c"]);
  assert.deepEqual(["a", "busy", "other", "unknown"].map((id) => registry.isUpdating(id)), [true, true, true, false]);
  await assert.rejects(registry.updateMany(["busy"]), { status: 409 });
  drivers.markRunActive("busy", "thread");
  runningUpdates.get("a")!();
  await until(() => runningUpdates.has("other"), "queued update begins");
  assert.deepEqual([...runningUpdates.keys()], ["b", "c", "other"]);
  const busy = registry.list().find(({ id }) => id === "busy");
  assert.equal(busy?.status, "skipped");
  assert.equal(busy?.reason, "Hoppet over fordi agenten har en aktiv kjøring");
  assert.equal(busy?.updateAvailable, true);
  assert.deepEqual(["a", "busy", "other"].map((id) => registry.isUpdating(id)), [false, false, true]);
  assert.equal(drivers.activeRunsForDriver("busy"), 1);
  for (const finish of runningUpdates.values()) finish();
  await Promise.all([batch, other]);

  const stillBusy = await registry.updateMany(["busy"]);
  assert.equal(stillBusy.find(({ id }) => id === "busy")?.status, "skipped");
  drivers.markRunInactive("busy", "thread");
  const retry = registry.updateMany();
  assert.deepEqual([...runningUpdates.keys()], ["busy"]);
  runningUpdates.get("busy")!();
  const complete = (await retry).find(({ id }) => id === "busy");
  assert.equal(complete?.status, "up-to-date");
  assert.equal(complete?.reason, undefined);
});

function commandProvider(registry: UpdateRegistry, file: string, cwd: string) {
  let installed = "1.0.0";
  registry.register({
    id: "command", name: "command", kind: "acp",
    async check() { return { installedVersion: installed, latestVersion: "2.0.0", updateAvailable: installed !== "2.0.0" }; },
    async update(onLog, signal) {
      await runHarnessCommand(file, [], { cwd, env: process.env, signal, onLog });
      installed = "2.0.0";
    },
  });
}

test("an update finishes although its command leaves a process holding the output open", { timeout: 10_000 }, async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "installer");
  // Like a lifecycle script that starts a daemon: its own session, the installer's stdout and stderr.
  stub(file, `
    const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"],
      { detached: true, stdio: ["ignore", "inherit", "inherit"] });
    child.unref();
    console.log("daemon " + child.pid);
  `);
  const lines: string[] = [];
  const registry = new UpdateRegistry(() => undefined, (_id, line) => lines.push(line));
  t.after(() => {
    const pid = Number(lines.find((line) => line.startsWith("daemon "))?.slice(7));
    if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* Already gone. */ }
    return registry.close();
  });
  commandProvider(registry, file, dir);
  await registry.checkAll();

  const [item] = await registry.updateMany(["command"]);
  assert.equal(item.status, "up-to-date");
  assert.equal(item.installedVersion, "2.0.0");
  assert.match(item.logs?.[0] ?? "", /^daemon \d+$/);
});

test("closing the registry stops a running update and waits for its process", { timeout: 10_000 }, async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "installer");
  stub(file, `
    process.on("SIGTERM", () => console.log("still installing"));
    console.log("pid " + process.pid);
    setInterval(() => {}, 1000);
  `);
  const lines: string[] = [];
  const registry = new UpdateRegistry(() => undefined, (_id, line) => lines.push(line));
  t.after(() => registry.close());
  commandProvider(registry, file, dir);
  await registry.checkAll();

  const applying = registry.updateMany(["command"]);
  await until(() => lines.length > 0, "update process started");
  const pid = Number(lines[0].slice(4));
  assert.doesNotThrow(() => process.kill(pid, 0));
  await registry.close();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const [item] = await applying;
  assert.equal(item.status, "error");
  assert.equal(item.installedVersion, "1.0.0");
  await assert.rejects(registry.updateMany(["command"]), { name: "AbortError" });
});

test("a timed out check or update reports a translatable message", async () => {
  const error = await new Promise((resolve) => AbortSignal.timeout(1).addEventListener("abort", (event) => resolve((event.target as AbortSignal).reason)));
  assert.equal(updateError(error), "Tidsavbrudd");
  assert.equal(updateError(new Error("Harness-kommandoen mislyktes.")), "Harness-kommandoen mislyktes.");
});
