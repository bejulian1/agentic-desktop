import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { DriverListing } from "../../shared/protocol.ts";
import { BUILT_IN_ACP_ADAPTERS } from "../src/drivers/acp/catalog.ts";
import { AcpAgentDriver } from "../src/drivers/acp/driver.ts";
import type { AutoDetectResult } from "../src/drivers/setup.ts";
import { findProjectFavicon, forgetFavicon } from "../src/favicon.ts";
import { startHarness, tempDir, until } from "./helpers.ts";

const piFixture = fileURLToPath(new URL("./fixtures/mock-pi.mjs", import.meta.url));
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';

function put(root: string, rel: string, content: string, mode?: number): string {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, { mode });
  return file;
}

function cli(bin: string, trace: string, name: string, commands: Record<string, [number, string]>): void {
  put(bin, name, String.raw`#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2).join(" ");
appendFileSync(${JSON.stringify(trace)}, ${JSON.stringify(name)} + " " + args + "\n");
const [code, output] = ${JSON.stringify(commands)}[args] ?? [99, "Unexpected command"];
console.log(output);
process.exitCode = code;
`, 0o700);
}

async function isolatedDrivers(t: TestContext) {
  const home = tempDir(t);
  const bin = tempDir(t);
  const trace = path.join(home, "commands.log");
  const piTrace = path.join(home, "pi-rpc.jsonl");
  put(home, ".pi/agent/models.json", "{}");
  const env = { HOME: home, PATH: bin, XDG_DATA_HOME: "" };
  const h = await startHarness(t, {
    homeDir: home,
    driverSetupEnv: () => env,
    piDriver: { command: process.execPath, args: [piFixture, piTrace], env: { ...env, PI_CODING_AGENT_DIR: path.join(home, ".pi/agent") } },
  });
  for (const adapter of BUILT_IN_ACP_ADAPTERS) {
    await h.app.drivers.unregister(adapter.id);
    h.app.drivers.register(new AcpAgentDriver({ ...adapter, env }, {
      dataDir: h.app.config.dataDir, commandTimeoutMs: 1000, scrub: () => ({ names: [], values: [] }), harnessHome: home,
    }));
  }
  return { h, bin, trace, piTrace };
}

type Detection = AutoDetectResult & { drivers: DriverListing[]; enabledIds: string[] };

test("auto-detect reports all seventeen built-ins and enables only confirmed ready drivers when requested", async (t) => {
  const { h, bin, trace, piTrace } = await isolatedDrivers(t);
  cli(bin, trace, "agent", { "--version": [0, "cursor-agent 1.2.3"], status: [0, "Logged in as test"] });
  cli(bin, trace, "copilot", { "--version": [0, "1.2.3"], "auth status": [2, "Unknown subcommand"] });
  cli(bin, trace, "kiro-cli", { "--version": [0, "1.2.3"], whoami: [1, "Login required"] });
  cli(bin, trace, "codex", { "--version": [0, "1.2.3"], "login status": [0, "Logged in"] });
  h.app.store.updateSettings({ enabledExternalDrivers: ["acp:opencode"] });
  const resume = t.mock.method(h.app.runner, "resumeDriver", () => {});
  const ws = await h.socket();

  for (const autoEnable of ["true", 1, null, {}]) {
    await assert.rejects(h.api("POST", "/api/drivers/auto-detect", { autoEnable }), { status: 400, body: { error: "Bruk true/false." } });
  }
  assert.equal(existsSync(trace), false, "an invalid body is rejected before any CLI runs");

  const scan = await h.api<Detection>("POST", "/api/drivers/auto-detect");
  assert.deepEqual(scan.detectedIds, ["pi", "acp:cursor", "acp:copilot", "acp:kiro"]);
  assert.deepEqual(scan.readyIds, ["pi", "acp:cursor"]);
  assert.deepEqual(scan.needsAuthIds, ["acp:kiro"]);
  assert.deepEqual(scan.missingIds, [
    "acp:claude-code", "acp:codex", "acp:gemini", "acp:opencode", "acp:antigravity",
    "acp:goose", "acp:qwen-code", "acp:mistral-vibe", "acp:auggie", "acp:cline", "acp:kilo", "acp:junie", "acp:kimi-code",
  ]);
  assert.equal(scan.detectedIds.length + scan.missingIds.length, 17, "16 ACP adapters and Pi");
  assert.deepEqual(scan.enabledIds, ["acp:opencode"]);
  assert.equal(resume.mock.callCount(), 0);
  assert.equal(scan.drivers.find(({ id }) => id === "acp:cursor")?.setup?.cli.binaries[0]?.name, "agent");
  assert.equal(scan.drivers.find(({ id }) => id === "acp:copilot")?.setup?.auth.state, "unknown");
  assert.ok(!readFileSync(trace, "utf8").includes("codex login status"), "a CLI without its adapter skips auth");
  await ws.waitFor((message) => message.type === "drivers.changed" && message.drivers.some(({ id, setup }) => id === "acp:kiro" && setup?.auth.state === "needs-auth"));

  cli(bin, trace, "gh", { "auth status": [0, "Logged in to github.com"] });
  const enabled = await h.api<Detection>("POST", "/api/drivers/auto-detect", { autoEnable: true });
  assert.deepEqual(enabled.readyIds, ["pi", "acp:cursor", "acp:copilot"]);
  assert.deepEqual(enabled.enabledIds, ["acp:opencode", "pi", "acp:cursor", "acp:copilot"]);
  assert.deepEqual(resume.mock.calls.map(({ arguments: args }) => args), [["pi"], ["acp:cursor"], ["acp:copilot"]]);
  await ws.waitFor((message) => message.type === "settings.changed" && message.settings.enabledExternalDrivers?.includes("acp:copilot") === true);

  cli(bin, trace, "gh", { "auth status": [1, "You are not logged into any GitHub hosts."] });
  const signedOut = await h.api<Detection>("POST", "/api/drivers/auto-detect", { autoEnable: true });
  assert.deepEqual(signedOut.needsAuthIds, ["acp:copilot", "acp:kiro"]);
  assert.deepEqual(signedOut.enabledIds, enabled.enabledIds);
  assert.equal(resume.mock.callCount(), 3);
  assert.equal(existsSync(piTrace), false, "Pi never starts RPC during auto-detection");
  const invoked = new Set(readFileSync(trace, "utf8").trim().split("\n"));
  assert.deepEqual([...invoked].sort(), [
    "agent --version", "agent status", "codex --version", "copilot --version", "copilot auth status", "gh auth status", "kiro-cli --version", "kiro-cli whoami",
  ]);
});

test("native installers stay display-only and new providers support read-only manual auth probes", async (t) => {
  const { h, bin, trace } = await isolatedDrivers(t);
  cli(bin, trace, "npm", { "install -g": [0, "Unexpected install"] });
  cli(bin, trace, "cursor-agent", { "--version": [0, "1.2.3"], status: [0, "Not logged in"] });
  cli(bin, trace, "kiro-cli", { "--version": [0, "1.2.3"], whoami: [0, "Test account"] });
  cli(bin, trace, "copilot", { "--version": [0, "1.2.3"], "auth status": [0, "Signed in as test"] });
  for (const [id, state, command] of [
    ["acp:cursor", "needs-auth", "curl https://cursor.com/install -fsS | bash"],
    ["acp:kiro", "authenticated", "curl -fsSL https://cli.kiro.dev/install | bash"],
    ["acp:copilot", "authenticated", "npm install -g @github/copilot"],
  ]) {
    const driver = await h.api<DriverListing>("POST", `/api/drivers/${id}/probe`, { stage: "auth" });
    assert.equal(driver.setup?.auth.state, state);
    assert.equal(driver.setup?.cli.installCommand, command);
    assert.equal(driver.setup?.cli.canManagedInstall, id === "acp:copilot" && process.platform !== "win32");
    assert.equal(driver.setup?.cli.canTerminalInstall, id === "acp:copilot");
    if (id === "acp:copilot") continue;
    for (const [suffix, body] of [["install", undefined], ["setup-terminal", { action: "install" }]] as const) {
      await assert.rejects(h.api("POST", `/api/drivers/${id}/${suffix}`, body), { status: 409 });
    }
  }
  for (const [id, command] of [
    ["acp:goose", "curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash"],
    ["acp:mistral-vibe", "pip install mistral-vibe"],
    ["acp:junie", "curl -fsSL https://junie.jetbrains.com/install.sh | bash"],
    ["acp:antigravity", "curl -fsSL https://antigravity.google/cli/install.sh | bash"],
  ]) {
    const driver = await h.api<DriverListing>("POST", `/api/drivers/${id}/probe`, { stage: "cli" });
    assert.equal(driver.setup?.cli.ok, false, id);
    assert.equal(driver.setup?.cli.installCommand, command);
    assert.equal(driver.setup?.cli.canManagedInstall, false, id);
    assert.equal(driver.setup?.cli.canTerminalInstall, false, `${id}: the installer is shown, never run`);
    for (const [suffix, body] of [["install", undefined], ["setup-terminal", { action: "install" }]] as const) {
      await assert.rejects(h.api("POST", `/api/drivers/${id}/${suffix}`, body), { status: 409 });
    }
  }
  assert.ok(!readFileSync(trace, "utf8").includes("npm install"));
});

test("auto-detect stops a running command and skips waiting probes on shutdown", { timeout: 10_000 }, async (t) => {
  const { h, bin, trace } = await isolatedDrivers(t);
  const started = path.join(bin, "cursor.pid");
  put(bin, "cursor-agent", `#!${process.execPath}
if (process.argv[2] === "--version") console.log("1.2.3");
else {
  require("node:fs").writeFileSync(${JSON.stringify(started)}, String(process.pid));
  setInterval(() => {}, 1000);
}
`, 0o700);
  cli(bin, trace, "copilot", { "--version": [0, "1.2.3"] });
  const scan = h.app.driverSetup.autoDetectAll({ concurrency: 1 });
  await until(() => existsSync(started), "Cursor status check to start");
  h.app.driverSetup.close();
  await assert.rejects(scan, { name: "AbortError" });
  const pid = Number(readFileSync(started, "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(existsSync(trace), false, "Copilot's CLI check was still waiting");
});

test("project favicon lookup handles monorepo HTML declarations and preserves existing directory priority", (t) => {
  const root = tempDir(t);
  const icon = put(root, "apps/frontend/public/brand.svg", svg);
  put(root, "apps/frontend/index.html", '<link rel="icon" href="/brand.svg">');
  assert.equal(findProjectFavicon(root)?.file, icon);

  const fallback = tempDir(t);
  put(fallback, "src/app/icon.svg", svg);
  const preferred = put(fallback, "public/icon.svg", svg);
  assert.equal(findProjectFavicon(root, [fallback])?.file, icon);
  assert.equal(findProjectFavicon(tempDir(t), [path.join(fallback, "missing"), fallback])?.file, preferred);
});

test("both favicon routes inherit a linked checkout's icon and keep path guards", async (t) => {
  const main = tempDir(t);
  const linked = tempDir(t);
  const unlinked = tempDir(t);
  const dir = ".git/worktrees/linked";
  const entry = path.join(main, dir);
  put(main, ".git/HEAD", "ref: refs/heads/main\n");
  put(main, `${dir}/commondir`, "../..\n");
  put(main, `${dir}/gitdir`, path.relative(entry, path.join(linked, ".git")) + "\n");
  for (const root of [linked, unlinked]) put(root, ".git", `gitdir: ${path.relative(root, entry)}\n`);
  const mainIcon = put(main, "packages/web/public/favicon.svg", svg);
  const h = await startHarness(t);
  const project = await h.project(linked);
  const other = await h.project(unlinked);
  const url = `/api/projects/${project.id}/favicon`;
  const favicons = () => h.api<Record<string, number>>("GET", "/api/favicons");
  const icons = await favicons();
  assert.equal(typeof icons[project.id], "number");
  assert.equal(icons[other.id], undefined, "the metadata points back to a different checkout");
  const response = await h.raw("GET", url);
  assert.equal(response.status, 200);
  assert.equal(response.body, svg);
  assert.equal(response.headers["x-content-type-options"], "nosniff");

  const own = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"/>';
  const ownIcon = put(linked, "web/app/favicon.svg", own);
  forgetFavicon(linked);
  assert.equal((await h.raw("GET", url)).body, own);

  const outside = put(unlinked, "outside.svg", svg);
  symlinkSync(outside, path.join(main, "favicon.svg"));
  writeFileSync(mainIcon, "x".repeat(300 * 1024));
  unlinkSync(ownIcon);
  forgetFavicon(main);
  forgetFavicon(linked);
  assert.equal((await favicons())[project.id], undefined);
  assert.equal((await h.raw("GET", url)).status, 404);
});
