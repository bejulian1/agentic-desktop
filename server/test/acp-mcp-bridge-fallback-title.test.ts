// Wave 5: a new thread title on request, Agentic Desktop's own thread tools for ACP agents (the MCP
// bridge and its stdio process), the automatic fallback agent for a failed external turn, and the
// official Antigravity CLI as a built-in agent.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { DIRECT_API_FALLBACK_ENGINE, NO_FALLBACK_MODEL, type DriverListing, type Project, type RegenerateTitleResult, type Settings, type Thread } from "../../shared/protocol.ts";
import { isAcpFallbackEligibleError } from "../src/agent/runner.ts";
import { deriveSmartTitle } from "../src/agent/title.ts";
import { BUILT_IN_ACP_ADAPTERS } from "../src/drivers/acp/catalog.ts";
import type { AcpMcpServer } from "../src/drivers/acp/client.ts";
import { ACP_MCP_BRIDGE_PATH, ACP_MCP_BRIDGE_TOOLS } from "../src/drivers/acp/mcp-bridge.ts";
import { runMcpBridgeStdio } from "../src/drivers/acp/mcp-bridge-stdio.ts";
import { DriverError } from "../src/drivers/failure.ts";
import { installCommand, SETUP_PLANS } from "../src/drivers/setup.ts";
import type { AgentDriver, DriverEventSink, DriverTurnRequest } from "../src/drivers/types.ts";
import { HttpError } from "../src/errors.ts";
import { httpError, openaiText, sse, startFakeLlm, type FakeLlm } from "./fake-llm.ts";
import { ofType, rawRequest, startHarness, tempDir, textOf, until, type Harness } from "./helpers.ts";

const capabilities = {
  streaming: true, thinking: true, planMode: true, steer: false, resumeSession: true, mcpForwarding: true, multiModel: false,
};

type Turn = (request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal) => Promise<{ externalSessionId?: string | null }>;

function mockDriver(id: string, turn: Turn = async () => ({})): AgentDriver & { requests: DriverTurnRequest[] } {
  const requests: DriverTurnRequest[] = [];
  return {
    id, name: `Agent ${id.slice(4)}`, kind: "acp", capabilities, requests,
    async discover() { return { id, kind: "acp", name: id, installed: true, authState: "ready", models: [{ id: "peer-model", name: "Peer Model" }], capabilities, checkedAt: Date.now() }; },
    async startTurn(request, sink, signal) {
      requests.push(request);
      return turn(request, sink, signal);
    },
    close() {},
  };
}

const usageLimit = () => new DriverError({ kind: "usage-limit", message: "Bruksgrensen er nådd.", retryable: false });

async function fakeModel(h: Harness, llm: FakeLlm, name: string): Promise<string> {
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name, baseUrl: `${llm.url}/v1`, apiKey: "test-key" });
  return (await h.api("POST", "/api/models", { providerId: provider.id, name, model: name.toLowerCase(), contextWindow: 100_000 })).id;
}

const acpThread = (h: Harness, projectId: string, engineId: string, modelId: string | null = "peer-model") =>
  h.api<Thread>("POST", "/api/threads", { mode: "code", projectId, engineId, modelId });

const say = (h: Harness, threadId: string, role: "user" | "assistant", text: string) =>
  h.app.store.appendMessage(threadId, { role, content: [{ type: "text", text }] });

// What a finished turn leaves: the message for the model and the events thread_read shows.
const logged = (h: Harness, threadId: string, role: "user" | "assistant", text: string) => {
  say(h, threadId, role, text);
  h.app.store.appendEvent(threadId, role === "user"
    ? { type: "user.message", messageId: crypto.randomUUID(), text }
    : { type: "text.delta", runId: "earlier", messageId: crypto.randomUUID(), text });
};

const regenerate = (h: Harness, threadId: string) => h.api<RegenerateTitleResult>("POST", `/api/threads/${threadId}/regenerate-title`);

// 1. Regenerate title

test("deriveSmartTitle skips code, paths and commands and keeps the first plain sentence", () => {
  assert.equal(deriveSmartTitle([{ role: "user", text: "```ts\nconst x = 1;\n```\n$ npm test\n/home/user/project/src/app.ts\nKan du fikse innloggingsfeilen i appen? Den krasjer." }]),
    "Fikse innloggingsfeilen i appen");
  assert.equal(deriveSmartTitle([{ role: "user", text: "Please add dark mode support to the settings page and the sidebar component of the application" }]).length <= 72, true);
  assert.equal(deriveSmartTitle([{ role: "user", text: "```\nonly code\n```" }, { role: "assistant", text: "Oppsummering av endringene i byggeskriptet." }]),
    "Oppsummering av endringene i byggeskriptet");
  assert.equal(deriveSmartTitle([]), "Ny tråd");
});

test("POST /api/threads/:id/regenerate-title: local title with only the demo model, 400 on an empty thread, 404 on an unknown one", async (t) => {
  const h = await startHarness(t);
  const ws = await h.socket();
  const project = await h.project();
  const thread = await h.thread(project.id);
  await assert.rejects(regenerate(h, thread.id), { status: 400, body: { error: "Tråden har ingen meldinger ennå" } });
  await assert.rejects(regenerate(h, "missing"), { status: 404 });
  say(h, thread.id, "user", "```bash\nnpm run build\n```\nKan du rydde opp i testoppsettet for serveren?");
  say(h, thread.id, "assistant", "Ja, jeg har ryddet.");
  const result = await regenerate(h, thread.id);
  assert.deepEqual(result, { title: "Rydde opp i testoppsettet for serveren", source: "local" });
  assert.equal(h.app.store.thread(thread.id)!.title, result.title);
  await ws.waitFor((m) => m.type === "thread.changed" && m.thread.id === thread.id && m.thread.title === result.title);
});

test("regenerate-title asks a real Direct API model once and cleans its answer; an error falls back to the local title", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const modelId = await fakeModel(h, llm, "Tittel");
  const project = await h.project();
  const thread = await h.thread(project.id, "code", modelId);
  say(h, thread.id, "user", "Jeg trenger hjelp med å sette opp CI for prosjektet");
  say(h, thread.id, "assistant", "Her er en arbeidsflyt for GitHub Actions.");
  llm.reply(sse(openaiText("\"Oppsett av CI med GitHub Actions.\"")));
  const result = await regenerate(h, thread.id);
  assert.deepEqual(result, { title: "Oppsett av CI med GitHub Actions", source: "model" });
  assert.equal(llm.requests.length, 1);
  const body = llm.requests[0].body;
  assert.equal(body.tools, undefined, "no tools");
  assert.match(JSON.stringify(body.messages), /concise title of 3 to 7 words/);
  assert.match(JSON.stringify(body.messages), /sette opp CI for prosjektet/);
  assert.ok(!JSON.stringify(body).includes("test-key"));

  llm.always(httpError(400, { error: { message: "bad" } }));
  const fallback = await regenerate(h, thread.id);
  assert.equal(fallback.source, "local");
  assert.equal(fallback.title, "Sette opp CI for prosjektet");
});

test("regenerate-title works on an ACP thread whose turns were only logged as events", async (t) => {
  const h = await startHarness(t);
  h.app.drivers.register(mockDriver("acp:test"));
  const project = await h.project();
  const thread = await acpThread(h, project.id, "acp:test");
  assert.equal(h.app.store.messages(thread.id).length, 0);
  h.app.store.appendEvent(thread.id, { type: "user.message", messageId: "m1", text: "Lag en ny eksportfunksjon for rapportene" });
  h.app.store.appendEvent(thread.id, { type: "text.delta", runId: "r1", messageId: "a1", text: "Eksportfunksjonen er lagt til." });
  const result = await regenerate(h, thread.id);
  assert.deepEqual(result, { title: "Lag en ny eksportfunksjon for rapportene", source: "local" });
});

// 2. The ACP MCP bridge

interface StdioClient {
  request: (method: string, params?: unknown) => Promise<any>;
  call: (name: string, args?: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;
  output: () => string;
}

function stdio(t: TestContext, command: string, args: string[], env: Record<string, string>): StdioClient {
  const child = spawn(command, args, { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { child.kill(); });
  let buffer = "";
  let all = "";
  let next = 1;
  const pending = new Map<number, (message: any) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    all += chunk;
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  const request = (method: string, params?: unknown) => new Promise<any>((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => reject(new Error(`No answer to ${method}`)), 20_000);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })}\n`);
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => (await request("tools/call", { name, arguments: args })).result;
  return { request, call, output: () => all };
}

function bridgeProcess(t: TestContext, server: AcpMcpServer): StdioClient {
  assert.ok(!("type" in server));
  return stdio(t, server.command, server.args, Object.fromEntries(server.env.map(({ name, value }) => [name, value])));
}

test("the ACP MCP bridge: stdio MCP, thread search by pasted ID, read, send, regenerate title, plan mode, and tokens", async (t) => {
  const h = await startHarness(t);
  h.app.drivers.register(mockDriver("acp:test"));
  const project = await h.project();
  const caller = await acpThread(h, project.id, "acp:test");
  const peer = await h.thread(project.id);
  const other = await h.project();
  const remote = await h.thread(other.id);
  logged(h, peer.id, "user", "Hva er status på databasemigreringen?");
  logged(h, peer.id, "assistant", "Migreringen er ferdig.");
  logged(h, remote.id, "user", "Fjernprosjektets spørsmål om logging");

  const bridge = h.app.acpMcpBridge;
  const config = bridge.serverConfig(caller.id, h.app.url);
  assert.deepEqual(bridge.serverConfig(caller.id, h.app.url), config, "the same server every turn, so a warm session keeps it");
  assert.ok(!("type" in config));
  const token = bridge.tokenFor(caller.id);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual(config.env.slice(0, 2), [
    { name: "AD_BRIDGE_URL", value: `${h.app.url}${ACP_MCP_BRIDGE_PATH}` }, { name: "AD_BRIDGE_TOKEN", value: token },
  ]);
  assert.ok(bridge.allTokens().includes(token));
  assert.notEqual(bridge.tokenFor(peer.id), token, "one token per thread");

  const mcp = bridgeProcess(t, config);
  const init = await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "agentic-desktop");
  assert.deepEqual((await mcp.request("ping")).result, {});
  const listed = await mcp.request("tools/list");
  assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name), ACP_MCP_BRIDGE_TOOLS.map((tool) => tool.name));
  assert.equal((await mcp.request("nope")).error.code, -32601);

  // A thread ID the user pasted, from another project: search finds it, then it can be read.
  const before = await mcp.call("ad_thread_read", { threadId: remote.id });
  assert.equal(before.isError, true);
  const found = await mcp.call("ad_thread_search", { query: remote.id });
  assert.equal(JSON.parse(found.content[0].text)[0].id, remote.id);
  assert.match((await mcp.call("ad_thread_read", { threadId: remote.id })).content[0].text, /Fjernprosjektets spørsmål/);
  // The same project needs no search; a secret in the thread never leaves.
  logged(h, peer.id, "user", `Bruk denne: ${token}`);
  const read = await mcp.call("ad_thread_read", { threadId: peer.id });
  assert.match(read.content[0].text, /databasemigreringen/);
  assert.ok(!read.content[0].text.includes(token), "bridge tokens are redacted");
  assert.match((await mcp.call("ad_thread_list")).content[0].text, new RegExp(peer.id));

  // A message from the ACP thread starts a run in the Direct API thread.
  const sent = await mcp.call("ad_thread_send", { threadId: peer.id, text: "Kan du oppsummere migreringen?" });
  assert.equal(sent.isError, undefined, sent.content[0].text);
  const events = await h.finished(peer.id);
  const message = ofType(events, "user.message").at(-1)!;
  assert.equal(message.from?.threadId, caller.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  const waited = await mcp.call("ad_thread_wait", { threadId: peer.id, timeoutSeconds: 5 });
  assert.equal(waited.isError, undefined);

  const renamed = await mcp.call("ad_thread_regenerate_title", { threadId: peer.id });
  const title = JSON.parse(renamed.content[0].text);
  assert.equal(title.threadId, peer.id);
  assert.equal(h.app.store.thread(peer.id)!.title, title.title);
  assert.equal((await mcp.call("ad_thread_regenerate_title", { threadId: "missing" })).isError, true);

  // Plan mode, as it is now: reads work, writes are refused.
  await h.api("PATCH", `/api/threads/${caller.id}`, { planMode: true });
  for (const [name, args] of [["ad_thread_send", { threadId: peer.id, text: "x" }], ["ad_thread_create", { title: "x", task: "y" }],
    ["ad_thread_organize", { action: "pin" }], ["ad_thread_regenerate_title", {}]] as const) {
    const refused = await mcp.call(name, args);
    assert.equal(refused.isError, true, name);
    assert.match(refused.content[0].text, /Planmodus er på/);
  }
  assert.equal((await mcp.call("ad_thread_read", { threadId: peer.id })).isError, undefined);
  await h.api("PATCH", `/api/threads/${caller.id}`, { planMode: false });
  const pinned = await mcp.call("ad_thread_organize", { action: "pin" });
  assert.equal(pinned.isError, undefined, pinned.content[0].text);
  assert.equal(h.app.store.thread(caller.id)!.pinned, true);
  assert.ok(!mcp.output().includes(token), "the token never appears in the MCP output");

  // The HTTP door: a token, from loopback, never from a page.
  const post = (headers: Record<string, string>, body = JSON.stringify({ method: "tools/list" })) =>
    rawRequest(h.app.port, "POST", ACP_MCP_BRIDGE_PATH, { headers: { "content-type": "application/json", ...headers }, body });
  assert.equal((await post({ authorization: `Bearer ${token}` })).status, 200);
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ authorization: `Bearer ${"0".repeat(64)}` })).status, 401);
  assert.equal((await post({ authorization: `Bearer ${token}`, origin: h.origin })).status, 403);
  assert.equal((await post({ cookie: h.cookie })).status, 401, "the UI's cookie does not open it");
  assert.equal((await rawRequest(h.app.port, "GET", ACP_MCP_BRIDGE_PATH, { headers: { authorization: `Bearer ${token}` } })).status, 404);

  // A deleted thread takes its token with it.
  const wrong = bridgeProcess(t, { ...config, env: [config.env[0], { name: "AD_BRIDGE_TOKEN", value: "f".repeat(64) }] });
  const denied = await wrong.call("ad_thread_list");
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /Unauthorized/);
  await h.api("DELETE", `/api/threads/${caller.id}`);
  assert.equal(bridge.allTokens().includes(token), false);
  assert.equal((await post({ authorization: `Bearer ${token}` })).status, 401);
  const revoked = await mcp.call("ad_thread_list");
  assert.equal(revoked.isError, true);
});

test("ad_thread_create from an ACP thread inherits the project's Direct API model", async (t) => {
  const h = await startHarness(t);
  h.app.drivers.register(mockDriver("acp:test"));
  const project = await h.project();
  const caller = await acpThread(h, project.id, "acp:test");
  const response = await h.app.acpMcpBridge.handleRequest(h.app.acpMcpBridge.tokenFor(caller.id), {
    method: "tools/call", params: { name: "ad_thread_create", arguments: { title: "Hjelper", task: "Les README og oppsummer.", role: "research" } },
  });
  const body = response.body as { content: Array<{ text: string }>; isError?: boolean };
  assert.equal(body.isError, undefined, body.content[0].text);
  const created = JSON.parse(body.content[0].text);
  const child = h.app.store.thread(created.threadId)!;
  assert.equal(child.parentThreadId, caller.id);
  assert.equal(child.modelId, h.app.store.settings().defaultModelId);
  assert.equal(child.planMode, true);
  await h.finished(child.id);
  assert.equal((await h.app.acpMcpBridge.handleRequest("nope", { method: "tools/list" })).status, 401);
});

test("an ACP turn that echoes its bridge token shows it masked", async (t) => {
  const h = await startHarness(t);
  let token = "";
  h.app.drivers.register(mockDriver("acp:test", async (request, sink) => {
    token = h.app.acpMcpBridge.tokenFor(request.threadId);
    sink.onTextDelta(`AD_BRIDGE_TOKEN=${token}`);
    return {};
  }));
  const project = await h.project();
  const thread = await acpThread(h, project.id, "acp:test");
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "vis miljøet" });
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.match(textOf(events), /^AD_BRIDGE_TOKEN=/);
  assert.ok(!JSON.stringify(events).includes(token));
  assert.ok(!JSON.stringify(h.app.store.messages(thread.id)).includes(token));
});

test("an ACP agent's words are shown as they come, and a bridge token split over two chunks is still masked", async (t) => {
  const h = await startHarness(t);
  let token = "";
  const release = Promise.withResolvers<void>();
  h.app.drivers.register(mockDriver("acp:test", async (request, sink) => {
    token = h.app.acpMcpBridge.tokenFor(request.threadId);
    sink.onTextDelta("Jobber med saken.");
    await release.promise;
    sink.onTextDelta(` Nøkkel: ${token.slice(0, 20)}`);
    sink.onTextDelta(`${token.slice(20)} ferdig`);
    return {};
  }));
  const project = await h.project();
  const thread = await acpThread(h, project.id, "acp:test");
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "start" });
  // Watching for the token does not hold the agent's words back until the turn is over.
  await until(async () => textOf((await h.events(thread.id)).map(({ event }) => event)) === "Jobber med saken.", "the first words while the turn runs");
  assert.equal(h.app.store.thread(thread.id)!.running, true);
  release.resolve();
  const events = await h.finished(thread.id);
  assert.equal(textOf(events), "Jobber med saken. Nøkkel: [skjult] ferdig");
  assert.ok(!JSON.stringify(events).includes(token.slice(0, 20)), "no part of the token is shown before the rest arrives");
  assert.ok(!JSON.stringify(h.app.store.messages(thread.id)).includes(token.slice(0, 20)));
});

test("the stdio side also runs from its own source text, as in the bundled app", async (t) => {
  const mcp = stdio(t, process.execPath, ["-e", `(${runMcpBridgeStdio.toString()})()`], { AD_BRIDGE_URL: "http://127.0.0.1:9/x", AD_BRIDGE_TOKEN: "a".repeat(64) });
  assert.equal((await mcp.request("initialize", {})).result.serverInfo.name, "agentic-desktop");
  const unreachable = await mcp.call("ad_thread_list");
  assert.equal(unreachable.isError, true);
});

// 3. Automatic ACP fallback

const settingsOf = async (h: Harness): Promise<Settings> => (await h.api<{ settings: Settings }>("GET", "/api/bootstrap")).settings;

test("PATCH /api/settings and /api/projects/:id validate the fallback agent; worktrees inherit it", async (t) => {
  const root = tempDir(t);
  const folder = path.join(root, "repo");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "README.md"), "fixture\n");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe",
  });
  git(folder, "init", "-b", "main");
  git(folder, "add", ".");
  git(folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture");

  const h = await startHarness(t);
  h.app.drivers.register(mockDriver("acp:test"));
  assert.equal((await settingsOf(h)).fallbackAcpEngineId, null);
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { fallbackAcpEngineId: "acp:test" })).fallbackAcpEngineId, "acp:test");
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { fallbackAcpEngineId: DIRECT_API_FALLBACK_ENGINE })).fallbackAcpEngineId, "direct");
  for (const bad of ["acp:missing", NO_FALLBACK_MODEL, 4, "x".repeat(101)]) {
    await assert.rejects(h.api("PATCH", "/api/settings", { fallbackAcpEngineId: bad }), /400.*reserveagenten/, String(bad));
  }
  assert.equal((await settingsOf(h)).fallbackAcpEngineId, "direct", "a rejected patch changes nothing");
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { fallbackAcpEngineId: "" })).fallbackAcpEngineId, null);
  await h.api("PATCH", "/api/settings", { fallbackAcpEngineId: "acp:test" });
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { fallbackAcpEngineId: null })).fallbackAcpEngineId, null);

  const project = await h.project(folder);
  assert.equal(project.fallbackAcpEngineId, null);
  const patch = (body: Record<string, unknown>) => h.api<Project>("PATCH", `/api/projects/${project.id}`, body);
  assert.equal((await patch({ fallbackAcpEngineId: NO_FALLBACK_MODEL })).fallbackAcpEngineId, NO_FALLBACK_MODEL);
  assert.equal((await patch({ fallbackAcpEngineId: "direct" })).fallbackAcpEngineId, "direct");
  assert.equal((await patch({ fallbackAcpEngineId: "" })).fallbackAcpEngineId, null);
  for (const bad of ["acp:missing", 7]) await assert.rejects(patch({ fallbackAcpEngineId: bad }), /400.*reserveagenten/);
  assert.equal((await patch({ fallbackAcpEngineId: "acp:test" })).fallbackAcpEngineId, "acp:test");
  assert.equal((await patch({ name: "Omdøpt" })).fallbackAcpEngineId, "acp:test", "another field keeps it");

  const created = (await h.api<{ project: Project }>("POST", `/api/projects/${project.id}/git/worktrees`, { branch: "feature-a", path: path.join(root, "feature-a") })).project;
  assert.equal(created.fallbackAcpEngineId, "acp:test");
  await patch({ fallbackAcpEngineId: NO_FALLBACK_MODEL });
  const thread = await h.thread(project.id);
  const moved = await h.api<{ project: Project }>("POST", `/api/threads/${thread.id}/handoff-worktree`, { branch: "feature-b" });
  assert.equal(moved.project.fallbackAcpEngineId, NO_FALLBACK_MODEL);
});

test("isAcpFallbackEligibleError: usage limit, timeout, crash and missing program only", () => {
  const error = (kind: string) => new DriverError({ kind, message: kind, retryable: false } as ConstructorParameters<typeof DriverError>[0]);
  for (const kind of ["usage-limit", "timeout", "crashed", "not-installed"]) assert.equal(isAcpFallbackEligibleError(error(kind)), true, kind);
  for (const kind of ["auth", "busy", "agent-cancelled", "protocol", "unknown"]) assert.equal(isAcpFallbackEligibleError(error(kind)), false, kind);
  assert.equal(isAcpFallbackEligibleError(new Error("usage limit")), false);
  assert.equal(isAcpFallbackEligibleError(new HttpError(429, "x")), false);
  assert.equal(isAcpFallbackEligibleError(undefined), false);
});

test("a usage limit before any output moves the turn once to the fallback agent, without the thread's model or session", async (t) => {
  const h = await startHarness(t);
  const primary = mockDriver("acp:primary", async () => { throw usageLimit(); });
  const reserve = mockDriver("acp:reserve", async (_request, sink) => {
    sink.onExternalSessionId("reserve-session");
    sink.onTextDelta("Svar fra reserveagenten");
    return { externalSessionId: "reserve-session" };
  });
  h.app.drivers.register(primary);
  h.app.drivers.register(reserve);
  await h.api("PATCH", "/api/settings", { fallbackAcpEngineId: "acp:reserve" });
  const project = await h.project();
  const thread = await acpThread(h, project.id, "acp:primary");
  h.app.store.updateThread(thread.id, { externalSessionId: "primary-session" });
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "hei" });
  const events = await h.finished(thread.id);
  const end = ofType(events, "run.finished")[0];
  assert.equal(end.status, "done", end.error ?? "");
  assert.equal(textOf(events), "Svar fra reserveagenten");
  assert.equal(primary.requests.length, 1);
  assert.equal(primary.requests[0].externalSessionId, "primary-session");
  assert.equal(primary.requests[0].modelId, "peer-model");
  assert.equal(reserve.requests.length, 1);
  assert.equal(reserve.requests[0].externalSessionId, null, "no foreign session");
  assert.equal(reserve.requests[0].modelId, null, "no foreign model");
  const retry = ofType(events, "run.retrying").at(-1)!;
  assert.equal(retry.maxAttempts, 1);
  assert.match(retry.reason, /Agent primary feilet \(Bruksgrensen er nådd\.\)\. Bytter til reserveagent: Agent reserve\./);
  const saved = h.app.store.thread(thread.id)!;
  assert.equal(saved.engineId, "acp:primary", "the thread keeps its agent");
  assert.equal(saved.modelId, "peer-model");
  assert.equal(saved.externalSessionId, "primary-session", "the fallback agent's session is not stored on the thread");
  assert.equal(h.app.drivers.activeRunsForDriver("acp:primary"), 0);
  assert.equal(h.app.drivers.activeRunsForDriver("acp:reserve"), 0);

  // The project's "none" turns the app's fallback off there.
  const off = await h.project(undefined, { fallbackAcpEngineId: NO_FALLBACK_MODEL });
  const offThread = await acpThread(h, off.id, "acp:primary");
  await h.api("POST", `/api/threads/${offThread.id}/messages`, { text: "hei" });
  const offEvents = await h.finished(offThread.id);
  assert.equal(ofType(offEvents, "run.finished")[0].status, "error");
  assert.equal(ofType(offEvents, "run.finished")[0].failure?.kind, "usage-limit");
  assert.equal(reserve.requests.length, 1);
});

test("a failing agent falls back to a Direct API model with \"direct\"; never after output or on a login failure", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const reserveId = await fakeModel(h, llm, "Reserve");
  let mode: "limit" | "output" | "auth" = "limit";
  const primary = mockDriver("acp:primary", async (_request, sink) => {
    if (mode === "output") sink.onTextDelta("Halvt svar");
    if (mode === "auth") throw new DriverError({ kind: "auth", message: "Logg inn.", retryable: false, action: "login" });
    throw usageLimit();
  });
  h.app.drivers.register(primary);
  await h.api("PATCH", "/api/settings", { fallbackAcpEngineId: "direct", fallbackModelId: reserveId });
  const project = await h.project();
  llm.reply(sse(openaiText("Direkte svar")));
  const thread = await acpThread(h, project.id, "acp:primary");
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "hei" });
  let events = await h.finished(thread.id);
  const end = ofType(events, "run.finished")[0];
  assert.equal(end.status, "done", end.error ?? "");
  assert.equal(textOf(events), "Direkte svar");
  assert.equal(llm.requests.length, 1);
  const [changed] = ofType(events, "model.changed");
  assert.equal(changed.fallback, true);
  assert.equal(changed.from.modelId, "acp:primary");
  assert.equal(changed.to.modelId, reserveId);
  assert.match(ofType(events, "run.retrying").at(-1)!.reason, /Bytter til reservemodell: Reserve\./);
  const saved = h.app.store.thread(thread.id)!;
  assert.deepEqual([saved.engineId, saved.modelId], ["acp:primary", "peer-model"]);
  await until(() => h.app.drivers.activeRunsForDriver("acp:primary") === 0 && h.app.drivers.activeRunsForDriver("direct") === 0, "balanced run counts");

  for (const next of ["output", "auth"] as const) {
    mode = next;
    const other = await acpThread(h, project.id, "acp:primary");
    await h.api("POST", `/api/threads/${other.id}/messages`, { text: "hei" });
    events = await h.finished(other.id);
    assert.equal(ofType(events, "run.finished")[0].status, "error", next);
    assert.equal(ofType(events, "model.changed").length, 0, next);
    assert.equal(llm.requests.length, 1, next);
  }
});

// 4. Antigravity

test("Antigravity is a built-in ACP agent with the official CLI, a display-only installer and its own sign-in", async (t) => {
  const adapter = BUILT_IN_ACP_ADAPTERS.find(({ id }) => id === "acp:antigravity");
  assert.deepEqual(adapter && { command: adapter.command, args: adapter.args, name: adapter.name }, { command: "agy", args: ["acp"], name: "Antigravity" });
  assert.equal(BUILT_IN_ACP_ADAPTERS.length, 16, "16 ACP adapters; Pi is the 17th built-in agent");
  const plan = SETUP_PLANS["acp:antigravity"];
  assert.deepEqual([plan.cli, plan.login, plan.auth, plan.packages], [["agy"], ["agy"], "discovery", []]);
  assert.equal(installCommand(plan), "curl -fsSL https://antigravity.google/cli/install.sh | bash");

  const h = await startHarness(t, { driverSetupEnv: () => ({ HOME: tempDir(t), PATH: tempDir(t) }) });
  const listed = (await h.api<DriverListing[]>("GET", "/api/drivers")).find(({ id }) => id === "acp:antigravity");
  assert.equal(listed?.name, "Antigravity");
  const probed = await h.api<DriverListing>("POST", "/api/drivers/acp:antigravity/probe", { stage: "cli" });
  assert.equal(probed.setup?.cli.installCommand, "curl -fsSL https://antigravity.google/cli/install.sh | bash");
  assert.equal(probed.setup?.cli.canManagedInstall, false);
  assert.equal(probed.setup?.cli.canTerminalInstall, false, "the installer is shown, never run in the app's terminal");
  await assert.rejects(h.api("POST", "/api/drivers/acp:antigravity/setup-terminal", { action: "install" }), { status: 409 });
  await assert.rejects(h.api("POST", "/api/drivers/acp:antigravity/install"), { status: 409 });
});
