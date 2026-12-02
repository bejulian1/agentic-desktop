// Wave 4: a fallback Direct API model (app-wide and per project) and each project's default
// external agent and model for new threads.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { NO_FALLBACK_MODEL, type Project, type Settings } from "../../shared/protocol.ts";
import { isFallbackEligibleError } from "../src/agent/runner.ts";
import type { AgentDriver } from "../src/drivers/types.ts";
import { HttpError } from "../src/errors.ts";
import { ProviderError } from "../src/providers/types.ts";
import { hang, httpError, openaiChunk, openaiText, sse, startFakeLlm, type FakeLlm } from "./fake-llm.ts";
import { ofType, startHarness, tempDir, textOf, until, type Harness } from "./helpers.ts";

const capabilities = {
  streaming: true, thinking: true, planMode: true, steer: true, resumeSession: true, mcpForwarding: false, multiModel: false,
};

function mockDriver(id: string): AgentDriver {
  return {
    id, name: id, kind: "acp", capabilities,
    async discover() { return { id, kind: "acp", name: id, installed: true, authState: "ready", models: [{ id: "peer-model", name: "Peer Model" }], capabilities, checkedAt: Date.now() }; },
    async startTurn() { return {}; },
    close() {},
  };
}

async function fakeModel(h: Harness, llm: FakeLlm, name: string): Promise<string> {
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name, baseUrl: `${llm.url}/v1`, apiKey: "test-key" });
  return (await h.api("POST", "/api/models", { providerId: provider.id, name, model: name.toLowerCase(), contextWindow: 100_000 })).id;
}

const settingsOf = async (h: Harness): Promise<Settings> => (await h.api<{ settings: Settings }>("GET", "/api/bootstrap")).settings;

const send = (h: Harness, threadId: string, text: string) => h.api("POST", `/api/threads/${threadId}/messages`, { text });

async function runModelIds(h: Harness, threadId: string): Promise<string[]> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(h.app.config.dataDir, "agentic-desktop.db"), { readOnly: true });
  try {
    return (db.prepare("SELECT model_id FROM runs WHERE thread_id = ? ORDER BY start_seq").all(threadId) as Array<{ model_id: string }>).map((r) => r.model_id);
  } finally {
    db.close();
  }
}

test("PATCH /api/settings sets, clears and validates the global fallback model", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const modelId = await fakeModel(h, llm, "Reserve");
  assert.equal((await settingsOf(h)).fallbackModelId, null);
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { fallbackModelId: modelId })).fallbackModelId, modelId);
  assert.equal((await settingsOf(h)).fallbackModelId, modelId);
  await assert.rejects(h.api("PATCH", "/api/settings", { fallbackModelId: "missing" }), /400.*reservemodellen/);
  await assert.rejects(h.api("PATCH", "/api/settings", { fallbackModelId: 42 }), /400/);
  assert.equal((await settingsOf(h)).fallbackModelId, modelId, "a rejected patch changes nothing");
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { fallbackModelId: "" })).fallbackModelId, null);
  await h.api("PATCH", "/api/settings", { fallbackModelId: modelId });
  assert.equal((await h.api<Settings>("PATCH", "/api/settings", { fallbackModelId: null })).fallbackModelId, null);
});

test("PATCH /api/projects/:id handles the fallback model and the default agent and its model", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const modelId = await fakeModel(h, llm, "Reserve");
  h.app.drivers.register(mockDriver("acp:test"));
  h.app.drivers.register(mockDriver("acp:other"));
  const project = await h.project();
  assert.equal(project.fallbackModelId, null);
  assert.equal(project.defaultAcpEngineId, null);
  assert.equal(project.defaultAcpModelId, null);
  const patch = (body: Record<string, unknown>) => h.api<Project>("PATCH", `/api/projects/${project.id}`, body);

  assert.equal((await patch({ fallbackModelId: modelId })).fallbackModelId, modelId);
  assert.equal((await patch({ fallbackModelId: NO_FALLBACK_MODEL })).fallbackModelId, NO_FALLBACK_MODEL);
  assert.equal((await patch({ fallbackModelId: "" })).fallbackModelId, null);
  assert.equal((await patch({ fallbackModelId: modelId })).fallbackModelId, modelId);
  assert.equal((await patch({ fallbackModelId: null })).fallbackModelId, null);
  await assert.rejects(patch({ fallbackModelId: "missing" }), /400.*reservemodellen/);
  await assert.rejects(patch({ fallbackModelId: 7 }), /400/);

  let saved = await patch({ defaultAcpEngineId: "acp:test", defaultAcpModelId: "  peer-model  " });
  assert.equal(saved.defaultAcpEngineId, "acp:test");
  assert.equal(saved.defaultAcpModelId, "peer-model");
  assert.equal(h.app.store.project(project.id)?.defaultAcpModelId, "peer-model", "persisted");
  // Unknown, Direct API, too long or not a string: refused, and nothing changes.
  for (const bad of ["acp:missing", "direct", "x".repeat(101), 5, "   "]) {
    await assert.rejects(patch({ defaultAcpEngineId: bad }), /400/, String(bad));
  }
  for (const bad of ["x".repeat(201), "   ", 3]) await assert.rejects(patch({ defaultAcpModelId: bad }), /400/, String(bad));
  saved = h.app.store.project(project.id)!;
  assert.deepEqual([saved.defaultAcpEngineId, saved.defaultAcpModelId], ["acp:test", "peer-model"]);

  // Another field alone keeps them.
  saved = await patch({ name: "Omdøpt" });
  assert.deepEqual([saved.defaultAcpEngineId, saved.defaultAcpModelId], ["acp:test", "peer-model"]);
  // Clearing the model alone keeps the agent.
  saved = await patch({ defaultAcpModelId: "" });
  assert.deepEqual([saved.defaultAcpEngineId, saved.defaultAcpModelId], ["acp:test", null]);
  saved = await patch({ defaultAcpModelId: "peer-model" });
  // Clearing the agent clears its model too, unless the same patch names one.
  saved = await patch({ defaultAcpEngineId: null });
  assert.deepEqual([saved.defaultAcpEngineId, saved.defaultAcpModelId], [null, null]);
  saved = await patch({ defaultAcpEngineId: "acp:test", defaultAcpModelId: "peer-model" });
  saved = await patch({ defaultAcpEngineId: "" });
  assert.deepEqual([saved.defaultAcpEngineId, saved.defaultAcpModelId], [null, null]);
  // Another agent: the old agent's model does not follow.
  await patch({ defaultAcpEngineId: "acp:test", defaultAcpModelId: "peer-model" });
  saved = await patch({ defaultAcpEngineId: "acp:other" });
  assert.deepEqual([saved.defaultAcpEngineId, saved.defaultAcpModelId], ["acp:other", null]);
  // The same agent again keeps its model.
  await patch({ defaultAcpModelId: "other-model" });
  saved = await patch({ defaultAcpEngineId: "acp:other" });
  assert.deepEqual([saved.defaultAcpEngineId, saved.defaultAcpModelId], ["acp:other", "other-model"]);
  // The list of projects carries the fields too.
  const listed = (await h.api<{ projects: Project[] }>("GET", "/api/bootstrap")).projects.find((p) => p.id === project.id)!;
  assert.deepEqual([listed.fallbackModelId, listed.defaultAcpEngineId, listed.defaultAcpModelId], [null, "acp:other", "other-model"]);
});

test("POST /api/threads: the project's default agent model only when that agent is chosen; Direct API is unchanged", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const direct = await fakeModel(h, llm, "Direkte");
  h.app.drivers.register(mockDriver("acp:test"));
  h.app.drivers.register(mockDriver("acp:other"));
  const project = await h.project(undefined, { defaultModelId: direct, defaultAcpEngineId: "acp:test", defaultAcpModelId: "peer-model" });
  const create = (body: Record<string, unknown>) => h.api("POST", "/api/threads", { projectId: project.id, mode: "code", ...body });

  assert.equal((await create({})).modelId, direct, "Direct API threads keep the project's Direct API model");
  assert.equal((await create({})).engineId ?? "direct", "direct");
  assert.equal((await create({ engineId: "direct" })).modelId, direct);
  assert.equal((await create({ engineId: "acp:test" })).modelId, "peer-model");
  assert.equal((await create({ engineId: "acp:test", modelId: null })).modelId, "peer-model");
  assert.equal((await create({ engineId: "acp:test", modelId: "chosen" })).modelId, "chosen", "an explicit model wins");
  assert.equal((await create({ engineId: "acp:other" })).modelId, null, "another agent gets no model of the default agent");
  await h.api("PATCH", `/api/projects/${project.id}`, { defaultAcpModelId: null });
  assert.equal((await create({ engineId: "acp:test" })).modelId, null);
});

test("new worktree projects inherit the fallback model and the default agent", async (t) => {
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
  const llm = await startFakeLlm(t);
  const modelId = await fakeModel(h, llm, "Reserve");
  h.app.drivers.register(mockDriver("acp:test"));
  const project = await h.project(folder, { fallbackModelId: modelId, defaultAcpEngineId: "acp:test", defaultAcpModelId: "peer-model" });
  const fields = (p: Project) => [p.fallbackModelId, p.defaultAcpEngineId, p.defaultAcpModelId];

  const created = (await h.api<{ project: Project }>("POST", `/api/projects/${project.id}/git/worktrees`, { branch: "feature-a", path: path.join(root, "feature-a") })).project;
  assert.deepEqual(fields(created), [modelId, "acp:test", "peer-model"]);
  assert.deepEqual(fields(h.app.store.project(created.id)!), [modelId, "acp:test", "peer-model"]);

  // Handoff of a thread to a new worktree.
  await h.api("PATCH", `/api/projects/${project.id}`, { fallbackModelId: NO_FALLBACK_MODEL });
  const thread = await h.thread(project.id);
  const moved = await h.api<{ project: Project }>("POST", `/api/threads/${thread.id}/handoff-worktree`, { branch: "feature-b" });
  assert.deepEqual(fields(moved.project), [NO_FALLBACK_MODEL, "acp:test", "peer-model"]);
});

test("deleting a model or its provider clears a stale fallback model in settings and projects", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const first = await fakeModel(h, llm, "Første");
  const second = await fakeModel(h, llm, "Andre");
  const kept = await h.project(undefined, { fallbackModelId: NO_FALLBACK_MODEL });
  const project = await h.project(undefined, { fallbackModelId: first });
  await h.api("PATCH", "/api/settings", { fallbackModelId: first });

  await h.api("DELETE", `/api/models/${first}`);
  assert.equal((await settingsOf(h)).fallbackModelId, null);
  assert.equal((await h.api<Project>("GET", `/api/projects/${project.id}`)).fallbackModelId, null);
  assert.equal((await h.api<Project>("GET", `/api/projects/${kept.id}`)).fallbackModelId, NO_FALLBACK_MODEL, "\"none\" is not a model and stays");

  // A provider takes its models with it.
  await h.api("PATCH", "/api/settings", { fallbackModelId: second });
  await h.api("PATCH", `/api/projects/${project.id}`, { fallbackModelId: second });
  const providerId = h.app.store.model(second)!.providerId;
  await h.api("DELETE", `/api/providers/${providerId}`);
  assert.equal((await settingsOf(h)).fallbackModelId, null);
  assert.equal((await h.api<Project>("GET", `/api/projects/${project.id}`)).fallbackModelId, null);
});

test("isFallbackEligibleError: overload, rate limits and network errors; never a request or key error", () => {
  for (const status of [408, 429, 500, 502, 503, 504, 529]) {
    assert.equal(isFallbackEligibleError(new ProviderError(`HTTP ${status}`, { status })), true, `status ${status}`);
  }
  // A long Retry-After turns a 429/503 into retryable: false; it still falls back.
  assert.equal(isFallbackEligibleError(new ProviderError("vent 600 s", { status: 429, retryable: false })), true);
  assert.equal(isFallbackEligibleError(new ProviderError("Fikk ikke kontakt", { retryable: true })), true);
  for (const message of ["fetch failed", "read ECONNRESET", "connect ECONNREFUSED 127.0.0.1:1", "ETIMEDOUT", "network error"]) {
    assert.equal(isFallbackEligibleError(new Error(message)), true, message);
  }
  assert.equal(isFallbackEligibleError(Object.assign(new Error("socket"), { code: "ECONNRESET" })), true);
  assert.equal(isFallbackEligibleError(new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ECONNREFUSED" }) })), true);

  for (const status of [400, 401, 403, 404, 413, 422]) {
    assert.equal(isFallbackEligibleError(new ProviderError(`HTTP ${status}`, { status })), false, `status ${status}`);
  }
  assert.equal(isFallbackEligibleError(new ProviderError("Mangler API-nøkkel")), false);
  assert.equal(isFallbackEligibleError(new HttpError(503, "Serveren stopper")), false);
  assert.equal(isFallbackEligibleError(new HttpError(400, "Ingen modell er valgt")), false);
  assert.equal(isFallbackEligibleError(new DOMException("Stoppet", "AbortError")), false);
  assert.equal(isFallbackEligibleError(new Error("Modellen returnerte et tomt svar.")), false);
  assert.equal(isFallbackEligibleError("fetch failed"), false);
  assert.equal(isFallbackEligibleError(undefined), false);
});

interface Pair { h: Harness; primary: FakeLlm; reserve: FakeLlm; primaryId: string; reserveId: string }

async function pair(t: TestContext): Promise<Pair> {
  const h = await startHarness(t);
  const primary = await startFakeLlm(t);
  const reserve = await startFakeLlm(t);
  return { h, primary, reserve, primaryId: await fakeModel(h, primary, "Primær"), reserveId: await fakeModel(h, reserve, "Reserve") };
}

test("a 429 the app will not wait for falls back once to the project's fallback model; the thread keeps its model", async (t) => {
  const { h, primary, reserve, primaryId, reserveId } = await pair(t);
  const other = await startFakeLlm(t);
  const globalId = await fakeModel(h, other, "Global");
  await h.api("PATCH", "/api/settings", { fallbackModelId: globalId });
  primary.always(httpError(429, { error: { message: "rate limited" } }, { "retry-after": "600" }));
  reserve.reply(sse(openaiText("Svar fra reserven")));
  const project = await h.project(undefined, { fallbackModelId: reserveId });
  const thread = await h.thread(project.id, "code", primaryId);
  await send(h, thread.id, "hei");
  const events = await h.finished(thread.id);

  const end = ofType(events, "run.finished")[0];
  assert.equal(end.status, "done", end.error ?? "");
  assert.equal(textOf(events), "Svar fra reserven");
  assert.equal(primary.requests.length, 1);
  assert.equal(reserve.requests.length, 1);
  assert.equal(other.requests.length, 0, "the project's fallback wins over the app's");
  assert.equal(reserve.requests[0].body.model, "reserve");
  const [changed] = ofType(events, "model.changed");
  assert.equal(changed.from.modelId, primaryId);
  assert.equal(changed.to.modelId, reserveId);
  const retry = ofType(events, "run.retrying").at(-1)!;
  assert.equal(retry.maxAttempts, 1);
  assert.match(retry.reason, /Primær feilet \(HTTP 429: rate limited[\s\S]*\)\. Bytter til reservemodell: Reserve\./);
  assert.ok(!retry.reason.includes("test-key"));
  assert.equal(h.app.store.thread(thread.id)!.modelId, primaryId, "the thread keeps its own model");
  assert.deepEqual(await runModelIds(h, thread.id), [reserveId], "the run records the model that answered");

  // The next turn starts on the thread's own model again.
  primary.always(sse(openaiText("Tilbake")));
  await send(h, thread.id, "igjen");
  const next = await h.finished(thread.id, 2);
  assert.equal(ofType(next, "run.finished")[1].status, "done");
  assert.equal(primary.requests.length, 2);
  assert.equal(reserve.requests.length, 1);
});

test("a 503 after the normal retries falls back to the app's fallback model when the project inherits", async (t) => {
  const { h, primary, reserve, primaryId, reserveId } = await pair(t);
  await h.api("PATCH", "/api/settings", { fallbackModelId: reserveId });
  primary.always(httpError(503, { error: { message: "overloaded" } }));
  reserve.reply(sse(openaiText("Reserven svarer")));
  // A chat outside any project, and a project thread whose fallback is null (inherit).
  const chat = await h.thread(null, "chat", primaryId);
  await send(h, chat.id, "hei");
  let events = await h.finished(chat.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.equal(textOf(events), "Reserven svarer");
  assert.equal(primary.requests.length, 4, "three normal retries first");
  assert.deepEqual(ofType(events, "run.retrying").map((r) => r.maxAttempts), [3, 3, 3, 1]);
  assert.equal(ofType(events, "model.changed").length, 1);

  const project = await h.project();
  assert.equal(project.fallbackModelId, null);
  reserve.reply(sse(openaiText("Igjen fra reserven")));
  const thread = await h.thread(project.id, "code", primaryId);
  await send(h, thread.id, "hei");
  events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.equal(textOf(events), "Igjen fra reserven");
  assert.equal(h.app.store.thread(thread.id)!.modelId, primaryId);
});

test("no fallback: \"none\" on the project, a bad request, partial output, a failing fallback, or a stop", async (t) => {
  const { h, primary, reserve, primaryId, reserveId } = await pair(t);
  await h.api("PATCH", "/api/settings", { fallbackModelId: reserveId });
  reserve.always(sse(openaiText("Skal ikke brukes")));

  // "none" on the project turns the app's fallback off there.
  primary.always(httpError(429, { error: { message: "rate limited" } }, { "retry-after": "600" }));
  const off = await h.project(undefined, { fallbackModelId: NO_FALLBACK_MODEL });
  const offThread = await h.thread(off.id, "code", primaryId);
  await send(h, offThread.id, "hei");
  let events = await h.finished(offThread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "error");
  assert.match(ofType(events, "run.finished")[0].error!, /rate limited/);
  assert.equal(ofType(events, "model.changed").length, 0);
  assert.equal(reserve.requests.length, 0);

  // A bad request is the same on any model.
  primary.always(httpError(400, { error: { message: "bad request" } }));
  const bad = await h.thread(null, "chat", primaryId);
  await send(h, bad.id, "hei");
  events = await h.finished(bad.id);
  assert.equal(ofType(events, "run.finished")[0].status, "error");
  assert.equal(reserve.requests.length, 0);
  // An invalid key too.
  primary.always(httpError(401, { error: { message: "invalid key" } }));
  const key = await h.thread(null, "chat", primaryId);
  await send(h, key.id, "hei");
  events = await h.finished(key.id);
  assert.equal(ofType(events, "run.finished")[0].status, "error");
  assert.equal(reserve.requests.length, 0);

  // The model had started to answer: starting over on another model would repeat or contradict it.
  primary.always(sse(openaiChunk({ role: "assistant", content: "Halvt svar" }) + `data: ${JSON.stringify({ error: { message: "overloaded", code: 503 } })}\n\n`));
  const partial = await h.thread(null, "chat", primaryId);
  await send(h, partial.id, "hei");
  events = await h.finished(partial.id);
  assert.equal(ofType(events, "run.finished")[0].status, "error");
  assert.equal(textOf(events), "Halvt svar");
  assert.equal(ofType(events, "model.changed").length, 0);
  assert.equal(reserve.requests.length, 0);

  // The fallback fails as well: one hop, then the run ends with the fallback's error.
  primary.always(httpError(503, { error: { message: "primary down" } }));
  reserve.always(httpError(503, { error: { message: "reserve down" } }));
  const both = await h.thread(null, "chat", primaryId);
  const before = primary.requests.length;
  await send(h, both.id, "hei");
  events = await h.finished(both.id);
  const end = ofType(events, "run.finished")[0];
  assert.equal(end.status, "error");
  assert.match(end.error!, /reserve down/);
  assert.equal(primary.requests.length - before, 4);
  assert.equal(reserve.requests.length, 4, "the fallback's own retries, and no further hop");
  assert.equal(ofType(events, "model.changed").length, 1);
  assert.equal(h.app.store.thread(both.id)!.modelId, primaryId);

  // A stop while the primary works never starts the fallback.
  reserve.always(sse(openaiText("Skal ikke brukes")));
  const reserveBefore = reserve.requests.length;
  const startedBefore = primary.requests.length;
  primary.always(hang());
  const stopped = await h.thread(null, "chat", primaryId);
  await send(h, stopped.id, "hei");
  await until(() => primary.requests.length > startedBefore, "the primary request");
  await h.api("POST", `/api/threads/${stopped.id}/stop`);
  events = await h.finished(stopped.id);
  assert.equal(ofType(events, "run.finished")[0].status, "stopped");
  assert.equal(ofType(events, "model.changed").length, 0);
  assert.equal(reserve.requests.length, reserveBefore);
});

test("a fallback model that is the thread's own model is not tried again", async (t) => {
  const { h, primary, reserve, primaryId } = await pair(t);
  await h.api("PATCH", "/api/settings", { fallbackModelId: primaryId });
  primary.always(httpError(429, { error: { message: "rate limited" } }, { "retry-after": "600" }));
  const thread = await h.thread(null, "chat", primaryId);
  await send(h, thread.id, "hei");
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "error");
  assert.equal(primary.requests.length, 1);
  assert.equal(reserve.requests.length, 0);
  assert.equal(ofType(events, "model.changed").length, 0);
});
