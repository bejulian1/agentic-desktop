import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { UpdateItemStatus } from "../../shared/protocol.ts";
import { compareSemver, parseSha256Sums } from "../src/updates/app-release.ts";
import { UpdateRegistry, updateError } from "../src/updates/registry.ts";
import { startHarness, tempDir, until } from "./helpers.ts";

test("release version comparison and SHA256SUMS validation", () => {
  assert.ok(compareSemver("v1.10.0", "1.9.9") > 0);
  assert.equal(compareSemver("v1.4.0+local.2", "1.4.0"), 0);
  assert.ok(compareSemver("1.4.0-rc.10", "1.4.0-rc.2") > 0);
  assert.ok(compareSemver("1.4.0", "1.4.0-rc.10") > 0);
  assert.ok(compareSemver("1.4.0-rc.10", "1.4.0-rc.beta") < 0);
  assert.throws(() => compareSemver("1.4", "1.4.0"));
  assert.throws(() => compareSemver("1.4.0-rc.01", "1.4.0"));
  const a = "A".repeat(64);
  const b = "b".repeat(64);
  assert.deepEqual([...parseSha256Sums(`${a} *desktop.AppImage\r\n${b}  desktop.deb\n${a}  desktop.deb\n${b}  ../bad\ninvalid bad`)],
    [["desktop.AppImage", a.toLowerCase()]]);
});

test("release API uses loopback, emits progress, caches checks and opts in to startup checks", async (t) => {
  let indexRequests = 0;
  let shaRequests = 0;
  let tag = "v999.0.0";
  const checksum = "a".repeat(64);
  const dataDir = tempDir(t);
  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (request.url === "/checksums") {
      shaRequests++;
      response.end(`${checksum}  desktop.AppImage\n`);
    } else if (request.url === "/latest") {
      indexRequests++;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        tag_name: tag, html_url: origin + "/release", body: "Changes",
        assets: [
          { name: "desktop.AppImage", browser_download_url: origin + "/app", size: 123 },
          { name: "desktop.deb", browser_download_url: origin + "/deb" },
          { name: "malicious.deb", browser_download_url: "https://example.invalid/file" },
          { name: "SHA256SUMS", browser_download_url: origin + "/checksums" },
        ],
      }));
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { AGENTIC_UPDATE_API_URL: origin + "/latest", PATH: dataDir, XDG_DATA_HOME: dataDir };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const h = await startHarness(t, { dataDir, homeDir: dataDir });
  const list = (method: string, endpoint: string, body?: object) => h.api<UpdateItemStatus[]>(method, `/api/updates${endpoint}`, body);
  assert.equal((await list("GET", ""))[0].status, "idle");
  assert.equal(indexRequests, 0);
  const ws = await h.socket();
  const [available] = await list("POST", "/check");
  assert.equal(available.status, "available");
  assert.equal(available.latestVersion, "999.0.0");
  assert.equal(available.releaseNotes, "Changes");
  assert.equal(available.canAutoUpdate, false);
  assert.deepEqual(available.assets?.map(({ name, sha256 }) => [name, sha256]), [["desktop.AppImage", checksum], ["desktop.deb", undefined]]);
  await ws.waitFor((message) => message.type === "updates.changed" && message.items[0].status === "checking");
  await ws.waitFor((message) => message.type === "updates.changed" && message.items[0].status === "available");
  await list("POST", "/check", { ids: [available.id] });
  assert.equal(indexRequests, 1);
  assert.equal(shaRequests, 1);
  await assert.rejects(list("POST", "/apply", { ids: [available.id] }), { status: 409 });
  tag = "v0.1.0";
  const [old] = await list("POST", "/check", { force: true });
  assert.equal(old.status, "up-to-date");
  assert.equal(indexRequests, 2);
  assert.equal(shaRequests, 1);

  await h.api("PATCH", "/api/settings", { checkUpdatesOnStartup: true });
  assert.equal(indexRequests, 2);
  ws.close();
  await h.app.close();
  const restarted = await startHarness(t, { dataDir, homeDir: dataDir });
  await until(async () => (await restarted.api<UpdateItemStatus[]>("GET", "/api/updates"))[0].status === "up-to-date", "opt-in startup check", 3000);
  assert.equal(indexRequests, 3);
});

test("registry bounds checks across requests and rejects applying running or locked providers", async () => {
  const checks: Array<() => void> = [];
  let running = true;
  let updates = 0;
  let finishUpdate!: () => void;
  let installed = "1.0.0";
  const registry = new UpdateRegistry(() => undefined);
  for (const id of ["pi", "acp-a", "acp-b", "cli"]) {
    registry.register({
      id, kind: "pi", name: id,
      async check() {
        await new Promise<void>((resolve) => checks.push(resolve));
        if (id === "acp-b") throw new Error("Offline");
        return { installedVersion: installed, latestVersion: "2.0.0", updateAvailable: installed !== "2.0.0" };
      },
      ...(id === "pi" ? {
        isRunning: () => running,
        async update() {
          updates++;
          await new Promise<void>((resolve) => { finishUpdate = resolve; });
          installed = "2.0.0";
        },
      } : {}),
    });
  }
  const check = registry.checkAll({ ids: ["pi", "acp-a", "acp-b"] });
  const other = registry.checkAll({ ids: ["pi", "cli"], force: true });
  assert.equal(checks.length, 3);
  checks.shift()!();
  await until(() => checks.length === 3, "queued provider starts", 1500);
  for (const resolve of checks.splice(0)) resolve();
  const items = await check;
  await other;
  assert.equal(items.find(({ id }) => id === "acp-b")?.status, "error");
  assert.equal(items.find(({ id }) => id === "pi")?.status, "available");
  await assert.rejects(registry.updateMany(["pi"]), { status: 409 });
  assert.equal(updates, 0);
  running = false;
  const applying = registry.updateMany(["pi"]);
  assert.equal(updates, 1);
  await assert.rejects(registry.updateMany(["pi"]), { status: 409 });
  finishUpdate();
  await until(() => checks.length === 1, "post-update check", 1500);
  checks.shift()!();
  const updated = (await applying).find(({ id }) => id === "pi");
  assert.equal(updated?.installedVersion, "2.0.0");
  assert.equal(updated?.status, "up-to-date");
  registry.close();
});

test("update errors report a translatable timeout", () => {
  const error = new DOMException("Timed out", "TimeoutError");
  assert.equal(updateError(error), "Tidsavbrudd");
  assert.equal(updateError(new Error("Kunne ikke sjekke versjonen.")), "Kunne ikke sjekke versjonen.");
});
