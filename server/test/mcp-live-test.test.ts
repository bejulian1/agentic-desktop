// Test tilkobling (POST /api/mcp/test): a throwaway initialize + tools/list with the form's values.
// Nothing is saved, the process is always stopped, secrets are hidden, and an edited server's
// stored secret is used without ever being sent back. Also the indefinite snooze sentinel.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { looksSecret, parseMcpImport, type McpServerView, type McpState, type McpTestResult } from "../../shared/mcp.ts";
import { SNOOZE_INDEFINITE } from "../../shared/protocol.ts";
import { startFakeHttp } from "./mcp-fake-http.ts";
import { startHarness, tempDir, until } from "./helpers.ts";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "mcp-fake-stdio.ts");
// Synthetic, built from parts so nothing here looks like a real credential.
const TOKEN = ["fake", "live", "test", "value", "0123456789"].join("_");
const OTHER = ["fake", "second", "value", "9876543210"].join("_");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("MCP-test: stdio uten lagring, verktøyene listes, stderr skjult, prosessen stoppes, ingenting i nøkkelringen", async (t) => {
  const h = await startHarness(t);
  const dir = tempDir(t, "ad-mcp-test-");
  const pidFile = path.join(dir, "pids");
  const before = JSON.stringify(await h.keyring.load());
  const result = await h.api<McpTestResult>("POST", "/api/mcp/test", {
    name: "Fake", transport: "stdio", command: process.execPath, args: [FAKE],
    env: [{ name: "FAKE_TOKEN", value: TOKEN, secret: true }, { name: "FAKE_PIDFILE", value: pidFile, secret: false }],
  });
  assert.equal(result.ok, true, result.error ?? "");
  assert.equal(result.serverName, "fake-stdio");
  assert.equal(result.serverVersion, "1.0.0");
  assert.equal(result.protocolVersion, "2025-11-25");
  assert.ok(result.tools.some((tool) => tool.name === "echo" && tool.title === "Echo" && /Echoes/.test(tool.description ?? "")));
  assert.equal(result.tools.length, 8);
  assert.ok(typeof result.ms === "number");
  assert.ok(!JSON.stringify(result).includes(TOKEN), "the token never comes back");
  // The process is gone at once: the test always closes it.
  const pids = readFileSync(pidFile, "utf8").split("\n").map(Number).filter(Boolean);
  await until(() => pids.every((pid) => !alive(pid)), "the test process stopped", 5000);
  assert.deepEqual((await h.api<McpState>("GET", "/api/mcp")).servers, [], "nothing was saved");
  assert.equal(JSON.stringify(await h.keyring.load()), before, "no secret was written");

  // A secret without a value cannot be tested, a missing command fails cleanly.
  const missing = await h.api<McpTestResult>("POST", "/api/mcp/test", { name: "Fake", transport: "stdio", command: process.execPath, args: [FAKE], env: [{ name: "FAKE_TOKEN", secret: true }] });
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? "", /FAKE_TOKEN/);
  const broken = await h.api<McpTestResult>("POST", "/api/mcp/test", { name: "Borte", transport: "stdio", command: path.join(dir, "finnes-ikke"), args: [] });
  assert.equal(broken.ok, false);
  assert.ok(broken.error);
  // A server that exits before answering: the error and stderr are redacted.
  const exits = await h.api<McpTestResult>("POST", "/api/mcp/test", {
    name: "Dør", transport: "stdio", command: process.execPath,
    args: ["-e", "process.stderr.write('token=' + process.env.SECRET_TOKEN + '\\n'); process.exit(3)"],
    env: [{ name: "SECRET_TOKEN", value: TOKEN, secret: true }],
  });
  assert.equal(exits.ok, false);
  assert.ok(!JSON.stringify(exits).includes(TOKEN));

  // Validation is the same as for saving.
  const bad = await h.raw("POST", "/api/mcp/test", { headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "", transport: "stdio", command: "x" }) });
  assert.equal(bad.status, 400);
  const unknown = await h.raw("POST", "/api/mcp/test", { headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "X", transport: "stdio", command: "x", serverId: "finnes-ikke" }) });
  assert.equal(unknown.status, 404);
});

test("MCP-test: redigert server bruker lagret hemmelighet når feltet er tomt, uten å sende den tilbake", async (t) => {
  const h = await startHarness(t);
  const server = await h.api<McpServerView>("POST", "/api/mcp/servers", {
    name: "Fake", transport: "stdio", command: process.execPath, args: [FAKE], enabled: false,
    env: [{ name: "FAKE_TOKEN", value: TOKEN, secret: true }],
  });
  const keyring = JSON.stringify(await h.keyring.load());
  // Blank secret: the stored value is used (the fake prints it to stderr, which is hidden).
  const kept = await h.api<McpTestResult>("POST", "/api/mcp/test", {
    serverId: server.id, name: "Fake", transport: "stdio", command: process.execPath, args: [FAKE], env: [{ name: "FAKE_TOKEN", secret: true }],
  });
  assert.equal(kept.ok, true, kept.error ?? "");
  assert.match(kept.stderr ?? "", /token=\[skjult\]/);
  assert.ok(!JSON.stringify(kept).includes(TOKEN));
  // A new value in the form is tested, and is not stored by the test.
  const typed = await h.api<McpTestResult>("POST", "/api/mcp/test", {
    serverId: server.id, name: "Fake", transport: "stdio", command: process.execPath, args: [FAKE], env: [{ name: "FAKE_TOKEN", value: OTHER, secret: true }],
  });
  assert.equal(typed.ok, true, typed.error ?? "");
  assert.ok(!JSON.stringify(typed).includes(OTHER));
  assert.equal(JSON.stringify(await h.keyring.load()), keyring, "the keyring is unchanged");
  const stored = (await h.api<McpState>("GET", "/api/mcp")).servers.find((s) => s.id === server.id)!;
  assert.equal(stored.enabled, false, "the saved server is untouched");
  assert.equal(stored.status, "disabled");
  // Changing the command/endpoint must NOT reuse the stored secret without re-entering it.
  const changed = await h.api<McpTestResult>("POST", "/api/mcp/test", {
    serverId: server.id, name: "Fake", transport: "stdio", command: "/bin/true", args: [], env: [{ name: "FAKE_TOKEN", secret: true }],
  });
  assert.equal(changed.ok, false);
  assert.match(changed.error ?? "", /FAKE_TOKEN/);
});

test("MCP-test over HTTP: initialize og tools/list med hemmelig Authorization, sesjonen avsluttes", async (t) => {
  const fake = await startFakeHttp({ token: TOKEN });
  t.after(() => fake.close());
  const h = await startHarness(t);
  const result = await h.api<McpTestResult>("POST", "/api/mcp/test", { name: "HTTP", transport: "http", url: fake.url, headers: [{ name: "Authorization", value: TOKEN, secret: true }] });
  assert.equal(result.ok, true, result.error ?? "");
  assert.equal(result.tools.length, 2);
  assert.ok(result.protocolVersion);
  assert.equal(fake.requests.find((r) => r.method === "POST")!.headers.authorization, `Bearer ${TOKEN}`);
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  await until(() => fake.requests.some((r) => r.method === "DELETE"), "the test session ended");
  // A wrong token gives a clean error, still without the value in it.
  const denied = await h.api<McpTestResult>("POST", "/api/mcp/test", { name: "HTTP", transport: "http", url: fake.url, headers: [{ name: "Authorization", value: OTHER, secret: true }] });
  assert.equal(denied.ok, false);
  assert.ok(!JSON.stringify(denied).includes(OTHER));
  assert.deepEqual((await h.api<McpState>("GET", "/api/mcp")).servers, []);
});

test("Utsett på ubestemt tid: grenseverdien godtas, større avvises, og ny aktivitet vekker tråden", async (t) => {
  const h = await startHarness(t);
  const thread = await h.thread(null, "chat");
  const updated = await h.api("PATCH", `/api/threads/${thread.id}`, { snoozedUntil: SNOOZE_INDEFINITE });
  assert.equal(updated.snoozedUntil, SNOOZE_INDEFINITE);
  assert.equal(h.app.store.thread(thread.id)?.snoozedUntil, SNOOZE_INDEFINITE);
  const tooFar = await h.raw("PATCH", `/api/threads/${thread.id}`, { headers: { "content-type": "application/json" }, body: JSON.stringify({ snoozedUntil: SNOOZE_INDEFINITE + 1 }) });
  assert.equal(tooFar.status, 400);
  // New activity wakes even an indefinite snooze.
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "Vekk tråden" });
  await until(() => h.app.store.thread(thread.id)?.snoozedUntil === null, "the thread woke up", 10_000);
});

test("Importer fra JSON: mcpServers, servers, liste, ett objekt, HTTP-typer, hemmelige navn og feil", () => {
  const value = ["abc", "123"].join("-");
  const parsed = parseMcpImport(JSON.stringify({
    mcpServers: {
      files: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "."], env: { GITHUB_PERSONAL_ACCESS_TOKEN: value, LOG_LEVEL: "info", MY_PAT: value, PATH_EXTRA: "/opt" } },
      remote: { type: "streamable-http", url: "https://example.test/mcp", headers: { Authorization: `Bearer ${value}`, "X-Trace": "1" } },
      plain: { url: "https://example.test/other" },
      old: { type: "sse", url: "https://example.test/sse" },
      broken: { args: ["x"] },
    },
  }));
  assert.equal(parsed.error, undefined);
  const [files, remote, plain, old, broken] = parsed.servers;
  assert.equal(files.input.transport, "stdio");
  assert.deepEqual(files.input.args, ["-y", "@modelcontextprotocol/server-filesystem", "."]);
  assert.deepEqual(files.input.env!.map((p) => [p.name, p.secret]), [["GITHUB_PERSONAL_ACCESS_TOKEN", true], ["LOG_LEVEL", false], ["MY_PAT", true], ["PATH_EXTRA", false]]);
  assert.equal(remote.input.transport, "http");
  assert.deepEqual(remote.input.headers!.map((p) => [p.name, p.secret]), [["Authorization", true], ["X-Trace", false]]);
  assert.equal(plain.input.transport, "http");
  assert.equal(plain.error, undefined);
  assert.match(old.error ?? "", /SSE/);
  assert.match(broken.error ?? "", /command/);
  assert.equal(parseMcpImport(JSON.stringify({ servers: { vs: { type: "stdio", command: "node", args: ["s.js"] } } })).servers[0].input.command, "node");
  assert.equal(parseMcpImport(JSON.stringify([{ name: "a", command: "x" }])).servers[0].input.name, "a");
  assert.equal(parseMcpImport(JSON.stringify({ name: "solo", url: "https://example.test/mcp" })).servers[0].input.name, "solo");
  assert.ok(parseMcpImport("{ not json").error);
  assert.ok(parseMcpImport(JSON.stringify({ nothing: true })).error);
  assert.ok(looksSecret("API_KEY") && looksSecret("x-api-key") && looksSecret("Authorization") && !looksSecret("PATH") && !looksSecret("HOME"));
});
