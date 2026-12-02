// The three setup steps of the built-in agents (drivers/setup.ts). Every CLI here is a stub in a
// temporary PATH (and the only thing on it), HOME is a temporary folder, and npm is a stub: nothing
// reaches the network or the machine's own CLIs and logins. The stubs use shell builtins.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { DriverListing, DriverSetupStatus, Thread } from "../../shared/protocol.ts";
import { BUILT_IN_ACP_ADAPTERS } from "../src/drivers/acp/catalog.ts";
import { AcpAgentDriver, type AcpAdapter } from "../src/drivers/acp/driver.ts";
import { DriverRegistry } from "../src/drivers/registry.ts";
import { capture } from "../src/drivers/setup.ts";
import type { AgentDriver } from "../src/drivers/types.ts";
import { UpdateRegistry } from "../src/updates/registry.ts";
import { startHarness, tempDir, until, type Harness } from "./helpers.ts";

const ACP_FIXTURE = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const PI_FIXTURE = fileURLToPath(new URL("./fixtures/mock-pi.mjs", import.meta.url));

function script(file: string, body: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  return file;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

async function failure(work: Promise<unknown>): Promise<{ status: number; body: any }> {
  try { await work; } catch (error) { return error as { status: number; body: any }; }
  throw new Error("Expected the request to fail");
}

interface Setup { h: Harness; home: string; bin: string; state: string; trace: string }

// A harness whose built-in adapter for `id` resolves only from a temporary PATH and home.
async function setupHarness(t: TestContext, id: string, extra: Parameters<typeof startHarness>[1] = {}): Promise<Setup> {
  const home = tempDir(t, "ad-setup-home-");
  const bin = tempDir(t, "ad-setup-bin-");
  const state = tempDir(t, "ad-setup-state-");
  const trace = path.join(state, "rpc.jsonl");
  const env = { PATH: bin, HOME: home, XDG_DATA_HOME: "" };
  const h = await startHarness(t, { homeDir: home, driverSetupEnv: () => env, ...extra });
  const builtIn = BUILT_IN_ACP_ADAPTERS.find((adapter) => adapter.id === id);
  if (builtIn) {
    await h.app.drivers.unregister(id);
    const adapter: AcpAdapter = { ...builtIn, env: { PATH: bin, XDG_DATA_HOME: "" } };
    h.app.drivers.register(new AcpAgentDriver(adapter, {
      dataDir: tempDir(t), commandTimeoutMs: 5000, scrub: () => ({ names: [], values: [] }), harnessHome: home,
    }));
  }
  return { h, home, bin, state, trace };
}

async function setupOf(h: Harness, id: string): Promise<DriverSetupStatus> {
  const found = (await h.api<DriverListing[]>("GET", "/api/drivers")).find((driver) => driver.id === id);
  assert.ok(found?.setup, `setup for ${id}`);
  return found.setup;
}

function fakeCodex({ bin, state, trace }: Setup): void {
  script(path.join(bin, "codex"), `echo "$*" >> "${state}/codex-argv"
case "$1" in
  --version) echo "codex-cli 0.99.1" ;;
  login)
    if [ "$2" = "status" ]; then
      if [ -f "${state}/status-unknown" ]; then echo "unexpected"; exit 3; fi
      if [ -f "${state}/logged-in" ]; then echo "Logged in using ChatGPT"; exit 0; fi
      echo "Not logged in"; exit 1
    fi
    : > "${state}/logged-in"; echo "Successfully logged in" ;;
esac`);
  script(path.join(bin, "codex-acp"), `echo "$CODEX_PATH" > "${state}/codex-path"
behavior=""
if [ -f "${state}/behavior" ]; then read -r behavior < "${state}/behavior"; fi
exec "${process.execPath}" "${ACP_FIXTURE}" "${trace}" $behavior`);
}

test("Codex setup: missing CLI, logged out, unknown status, login terminal, failed test and activation", { timeout: 30_000 }, async (t) => {
  const setup = await setupHarness(t, "acp:codex");
  const { h, state, bin, trace } = setup;
  await h.api("POST", "/api/drivers/discover");
  let status = await setupOf(h, "acp:codex");
  assert.equal(status.guided, true);
  assert.equal(status.nextStep, 1);
  assert.equal(status.cli.installCommand, "npm install -g @openai/codex @agentclientprotocol/codex-acp");
  assert.equal(status.auth.loginCommand, "codex login");

  // Turns wait for setup, and activation reports the step that has not passed.
  const project = await h.project(tempDir(t));
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code", engineId: "acp:codex" });
  let refused = await failure(h.api("POST", `/api/threads/${thread.id}/messages`, { text: "too early" }));
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body, { error: "Agenten er ikke klar. Fullfør oppsettet i Innstillinger.", driverId: "acp:codex", nextStep: 1 });
  refused = await failure(h.api("POST", "/api/drivers/acp:codex/activate"));
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "Agenten er ikke klar ennå.");
  assert.equal(refused.body.nextStep, 1);
  assert.deepEqual(h.app.store.settings().enabledExternalDrivers, []);

  // Step 1: both binaries, the CLI's version read with --version.
  fakeCodex(setup);
  let listing = await h.api<DriverListing>("POST", "/api/drivers/acp:codex/probe", { stage: "cli" });
  assert.deepEqual(listing.setup?.cli.binaries, [
    { name: "codex", installed: true, version: "0.99.1", source: "path" },
    { name: "codex-acp", installed: true, version: null, source: "path" },
  ]);
  assert.equal(listing.setup?.nextStep, 3);

  // Step 2: logged out, then a status the check cannot read.
  listing = await h.api<DriverListing>("POST", "/api/drivers/acp:codex/probe", { stage: "auth" });
  assert.equal(listing.setup?.auth.state, "needs-auth");
  assert.equal(listing.setup?.nextStep, 2);
  refused = await failure(h.api("POST", `/api/threads/${thread.id}/messages`, { text: "still logged out" }));
  assert.equal(refused.body.nextStep, 2);
  writeFileSync(path.join(state, "status-unknown"), "");
  listing = await h.api<DriverListing>("POST", "/api/drivers/acp:codex/probe", { stage: "auth" });
  assert.equal(listing.setup?.auth.state, "unknown");
  assert.equal(listing.setup?.auth.error, "Kunne ikke lese innloggingsstatus.");
  rmSync(path.join(state, "status-unknown"));

  // The login runs its fixed argv in a private terminal that no project or observer sees.
  const seen: string[] = [];
  const watcher = ({ terminalId }: { terminalId: string }) => { seen.push(terminalId); };
  h.app.terminals.watchers.add(watcher);
  const terminal = await h.api<{ terminalId: string; projectId: string }>("POST", "/api/drivers/acp:codex/setup-terminal", { action: "login" });
  assert.equal(terminal.projectId, "driver-setup");
  assert.equal(await h.app.terminals.waitForExit(terminal.terminalId), 0);
  h.app.terminals.watchers.delete(watcher);
  assert.ok(!seen.includes(terminal.terminalId));
  assert.ok(!h.app.terminals.listDrawer(project.id).some(({ terminalId }) => terminalId === terminal.terminalId));
  assert.ok(existsSync(path.join(state, "logged-in")));
  listing = await h.api<DriverListing>("POST", "/api/drivers/acp:codex/probe", { stage: "auth" });
  assert.equal(listing.setup?.auth.state, "authenticated");
  assert.equal(listing.setup?.auth.detail, "ChatGPT");
  assert.equal(listing.setup?.nextStep, 3);

  // Step 3 against an adapter that asks for a login: back to step 2, without calling authenticate.
  writeFileSync(path.join(state, "behavior"), "auth");
  listing = await h.api<DriverListing>("POST", "/api/drivers/acp:codex/probe", { stage: "ready" });
  assert.equal(listing.setup?.probe.ok, false);
  assert.equal(listing.setup?.nextStep, 2);
  const methods = () => readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line).method as string);
  assert.deepEqual(methods(), ["initialize", "session/new"]);

  rmSync(path.join(state, "behavior"));
  listing = await h.api<DriverListing>("POST", "/api/drivers/acp:codex/activate");
  assert.equal(listing.setup?.nextStep, null);
  assert.equal(listing.setup?.probe.ok, true);
  assert.equal(listing.setup?.probe.modelCount, 2);
  assert.equal(listing.availability?.authState, "ready");
  assert.deepEqual(h.app.store.settings().enabledExternalDrivers, ["acp:codex"]);
  // The test never prompts and never authenticates; the adapter is told which Codex CLI to run.
  assert.ok(!methods().some((method) => method === "session/prompt" || method === "authenticate"));
  assert.equal(readFileSync(path.join(state, "codex-path"), "utf8").trim(), path.join(bin, "codex"));
  assert.deepEqual(readFileSync(path.join(state, "codex-argv"), "utf8").trim().split("\n").filter((line, index, all) => all.indexOf(line) === index),
    ["--version", "login status", "login"]);

  // Ready: the turn runs, and an idle adapter process can be closed (as after a harness update).
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "now ready" });
  await h.finished(thread.id);
  const pid = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line)).find(({ method }) => method === "session/prompt").pid;
  assert.ok(alive(pid));
  assert.equal(await h.app.drivers.closeIdleSessions("acp:codex"), true);
  await until(() => !alive(pid), "idle adapter to stop");
});

test("managed install runs the fixed npm plan into the app's prefix and reports a failure", { timeout: 30_000 }, async (t) => {
  const setup = await setupHarness(t, "acp:codex");
  const { h, home, bin, state } = setup;
  script(path.join(bin, "npm"), `echo "$*" >> "${state}/npm-argv"
if [ -f "${state}/npm-fail" ]; then echo "npm ERR! boom" >&2; exit 1; fi
prefix=""; previous=""
for arg in "$@"; do if [ "$previous" = "--prefix" ]; then prefix="$arg"; fi; previous="$arg"; done
/bin/mkdir -p "$prefix/bin"
printf '#!/bin/sh\\necho "codex-cli 1.0.0"\\n' > "$prefix/bin/codex"
printf '#!/bin/sh\\nexit 0\\n' > "$prefix/bin/codex-acp"
/bin/chmod +x "$prefix/bin/codex" "$prefix/bin/codex-acp"
echo "added 2 packages"`);
  writeFileSync(path.join(state, "npm-fail"), "");
  type Install = { ok: boolean; logs: string[]; error?: string; driver: DriverListing };
  let result = await h.api<Install>("POST", "/api/drivers/acp:codex/install");
  assert.equal(result.ok, false);
  assert.equal(result.error, "Harness-kommandoen mislyktes.");
  assert.ok(result.logs.includes("npm ERR! boom"));
  assert.equal(result.driver.setup?.cli.error, "Harness-kommandoen mislyktes.");
  assert.equal(result.driver.setup?.nextStep, 1);

  // Serialized against runs: no install while the driver has an active turn.
  h.app.drivers.markRunActive("acp:codex", "busy-thread");
  const refused = await failure(h.api("POST", "/api/drivers/acp:codex/install"));
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "Agenten har en aktiv kjøring.");
  h.app.drivers.markRunInactive("acp:codex", "busy-thread");

  rmSync(path.join(state, "npm-fail"));
  result = await h.api<Install>("POST", "/api/drivers/acp:codex/install");
  assert.equal(result.ok, true);
  assert.deepEqual(result.driver.setup?.cli.binaries.map(({ name, source, version }) => ({ name, source, version })), [
    { name: "codex", source: "managed", version: "1.0.0" },
    { name: "codex-acp", source: "managed", version: null },
  ]);
  assert.equal(result.driver.availability?.installed, true);
  const prefix = path.join(home, ".local", "share", "agentic-desktop", "harnesses", "codex-acp");
  const argv = readFileSync(path.join(state, "npm-argv"), "utf8").trim().split("\n").at(-1)!.split(" ");
  assert.deepEqual(argv.slice(0, 4), ["install", "--global", "--prefix", prefix]);
  assert.deepEqual(argv.slice(-2), ["@openai/codex@latest", "@agentclientprotocol/codex-acp@latest"]);
});

test("Gemini setup reads its login from ~/.gemini without running it, and finds the older ACP flag", { timeout: 20_000 }, async (t) => {
  const { h, home, bin } = await setupHarness(t, "acp:gemini");
  script(path.join(bin, "gemini"), `case "$1" in
  --version) echo "0.9.0" ;;
  --help) echo "  --experimental-acp  Starts the agent in ACP mode" ;;
esac`);
  let listing = await h.api<DriverListing>("POST", "/api/drivers/acp:gemini/probe", { stage: "auth" });
  assert.equal(listing.setup?.auth.state, "needs-auth");
  assert.equal(listing.setup?.auth.loginCommand, "gemini");
  assert.deepEqual((h.app.drivers.get("acp:gemini") as AcpAgentDriver)["args"]({ override: {} } as any), ["--experimental-acp"]);
  mkdirSync(path.join(home, ".gemini"));
  writeFileSync(path.join(home, ".gemini", "settings.json"), JSON.stringify({ security: { auth: { selectedType: "oauth-personal" } } }));
  writeFileSync(path.join(home, ".gemini", "oauth_creds.json"), "{}");
  listing = await h.api<DriverListing>("POST", "/api/drivers/acp:gemini/probe", { stage: "auth" });
  assert.equal(listing.setup?.auth.state, "authenticated");
  assert.equal(listing.setup?.nextStep, 3);
});

test("Pi setup reuses the offline probe and asks RPC for models without a session or a prompt", { timeout: 20_000 }, async (t) => {
  const logs = tempDir(t);
  const config = tempDir(t);
  writeFileSync(path.join(config, "models.json"), "{}");
  const trace = path.join(logs, "trace.jsonl");
  const { h, bin } = await setupHarness(t, "pi", {
    piDriver: { command: process.execPath, args: [PI_FIXTURE, trace], env: { PI_CODING_AGENT_DIR: config } },
  });
  script(path.join(bin, "pi"), `echo "1.7.0"`);
  const listing = await h.api<DriverListing>("POST", "/api/drivers/pi/activate");
  assert.equal(listing.setup?.guided, true);
  assert.equal(listing.setup?.auth.state, "authenticated");
  assert.equal(listing.setup?.probe.modelCount, 2);
  assert.equal(listing.setup?.nextStep, null);
  const entries = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.filter(({ type }) => type === "spawn").length, 1);
  assert.ok(!entries.some(({ type }) => type === "prompt"));
});

test("setup commands are killed with their process group on timeout, also an ACP peer that never answers", { timeout: 20_000 }, async (t) => {
  const dir = tempDir(t);
  const pidFile = path.join(dir, "child.pid");
  const file = script(path.join(dir, "slow"), `sleep 30 &\necho $! > "${pidFile}"\nwait`);
  await assert.rejects(capture(file, [], { cwd: dir, env: process.env, signal: new AbortController().signal, timeoutMs: 300 }), { name: "TimeoutError" });
  const child = Number(readFileSync(pidFile, "utf8"));
  await until(() => !alive(child), "the command's child to stop");

  const trace = path.join(dir, "rpc.jsonl");
  const driver = new AcpAgentDriver({ id: "acp:hang", name: "Hang", command: process.execPath, args: [ACP_FIXTURE, trace, "hang"] },
    { dataDir: dir, commandTimeoutMs: 1000, scrub: () => ({ names: [], values: [] }) });
  t.after(() => driver.close());
  await assert.rejects(driver.verify(AbortSignal.timeout(500)));
  await until(() => existsSync(trace), "the peer to start");
  const { pid } = JSON.parse(readFileSync(trace, "utf8").split("\n")[0]);
  await until(() => !alive(pid), "the peer to stop");
});

test("a finished harness update closes the driver's idle sessions, never one with an active run", async () => {
  let closed = 0;
  const capabilities = { streaming: true, thinking: false, planMode: false, steer: false, resumeSession: false, mcpForwarding: false, multiModel: false };
  const driver: AgentDriver = {
    id: "acp:fake", kind: "acp", name: "Fake", capabilities,
    async discover() { return { id: "acp:fake", kind: "acp", name: "Fake", capabilities, installed: true, authState: "ready", models: [], checkedAt: Date.now() }; },
    async startTurn() { return {}; },
    async closeIdleSessions() { closed++; },
    close() {},
  };
  const drivers = new DriverRegistry();
  drivers.register(driver);
  const updates = new UpdateRegistry(() => undefined, undefined, drivers);
  updates.register({
    id: "fake", driverId: "acp:fake", kind: "acp", name: "Fake",
    async check() { return { installedVersion: "1.0.0", latestVersion: "2.0.0", updateAvailable: true }; },
    async update() { return "2.0.0"; },
  });
  await updates.checkAll();
  await updates.updateMany(["fake"]);
  assert.equal(closed, 1);
  drivers.markRunActive("acp:fake", "thread");
  assert.equal((await updates.updateMany(["fake"])).find(({ id }) => id === "fake")?.status, "skipped");
  assert.equal(await drivers.closeIdleSessions("acp:fake"), false);
  assert.equal(closed, 1);
  await updates.close();
  await drivers.closeAll();
});
