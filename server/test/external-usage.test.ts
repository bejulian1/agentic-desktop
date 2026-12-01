// Bruk (ACP / Pi): Store.externalUsage over legacy and normalized usage events, forks, the local
// day boundary and API-equivalent pricing, and the normalized usage an ACP turn records.
import assert from "node:assert/strict";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { DriverUsageDelta, ExternalUsageReport, Thread, ThreadEvent, Usage } from "../../shared/protocol.ts";
import { Store } from "../src/db.ts";
import { apiEquivalent, pricedModel } from "../src/pricing.ts";
import { ofType, startHarness, tempDir } from "./helpers.ts";

const ACP_FIXTURE = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));

const usage = (inputTokens: number, outputTokens: number, cachedInputTokens: number, costUsd: number | null = null): Usage =>
  ({ inputTokens, outputTokens, cachedInputTokens, contextTokens: inputTokens + outputTokens, costUsd });
const delta = (modelId: string | null, uncachedInputTokens: number, outputTokens: number, cacheReadTokens: number | null,
  cacheWriteTokens: number | null, reportedCostUsd: number | null = null, reportedCostKind?: DriverUsageDelta["reportedCostKind"]): DriverUsageDelta =>
  ({ modelId, uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reportedCostUsd, ...(reportedCostKind && { reportedCostKind }) });
const close = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12, `${actual} ≈ ${expected}`);

test("pricing resolves aliases, snapshots and provider prefixes, and leaves unknown rates unpriced", () => {
  assert.equal(pricedModel("claude-haiku-4-5-20251001"), "claude-haiku-4-5");
  assert.equal(pricedModel("anthropic/claude-sonnet-4-6"), "claude-sonnet-4-6");
  assert.equal(pricedModel("opus"), "claude-opus-5-5");
  assert.equal(pricedModel("Claude-Opus-4.6"), "claude-opus-4-6");
  assert.equal(pricedModel("gemini-2.5-flash@20250617"), "gemini-2.5-flash");
  assert.equal(pricedModel("default"), null);
  assert.equal(pricedModel("sonnet[1m]"), null);
  const codex = apiEquivalent(delta("gpt-5.3-codex", 1_000_000, 0, 0, 500));
  assert.deepEqual(codex, { usd: 1.75, pricedTokens: 1_000_000, unpricedTokens: 500 });
});

test("externalUsage counts each turn once across forks, splits days at local midnight and tracks price coverage", (t) => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  const db = (store as unknown as { db: DatabaseSync }).db;
  const now = new Date(2026, 5, 15, 0, 30).getTime();
  const today = new Date(2026, 5, 15, 0, 10).getTime();
  const yesterday = new Date(2026, 5, 14, 23, 50).getTime();
  const late: Array<{ thread: string; seq: number }> = [];
  const run = (thread: Thread, id: string, modelId: string) =>
    store.createRun({ id, threadId: thread.id, modelId, turnId: id, startSeq: store.lastSeq(thread.id) + 1 });
  const append = (thread: Thread, event: ThreadEvent, before = false) => {
    const { seq } = store.appendEvent(thread.id, event);
    if (before) late.push({ thread: thread.id, seq });
  };

  // Claude Code: a legacy event yesterday without a model, then a normalized one today.
  const claude = store.createThread(null, "code", null, { engineId: "acp:claude-code" });
  run(claude, "a1", "acp:claude-code");
  append(claude, { type: "user.received", messageId: "m1", runId: "a1" }, true);
  append(claude, { type: "usage", runId: "a1", usage: usage(100, 10, 20) }, true);
  run(claude, "a2", "claude-sonnet-4-6");
  append(claude, { type: "user.received", messageId: "m2", runId: "a2" });
  append(claude, { type: "usage", runId: "a2", usage: usage(150, 15, 50), delta: delta("claude-sonnet-4-6", 50, 5, 30, 10) });
  // A fork copies those events with the source's run IDs; its own legacy event starts from the copied totals.
  const fork = store.forkThread(claude.id, "Fork");
  run(fork, "f1", "claude-sonnet-4-6");
  append(fork, { type: "user.received", messageId: "m3", runId: "f1" });
  append(fork, { type: "usage", runId: "f1", usage: usage(200, 25, 50) });
  // Pi: a context-only update, then a turn with its own split and a CLI estimate.
  const pi = store.createThread(null, "code", null, { engineId: "pi" });
  run(pi, "p1", "anthropic/claude-haiku-4-5");
  append(pi, { type: "usage", runId: "p1", usage: usage(0, 0, 0) });
  append(pi, { type: "usage", runId: "p1", usage: usage(13, 3, 2, 0.01), delta: { ...delta("anthropic/claude-haiku-4-5", 10, 3, 2, 1, 0.01, "cli-estimate"), modelProvider: "anthropic" } });
  // Codex: a model switch between turns, a cache write without a rate, a model without a price, a reported 0.
  const codex = store.createThread(null, "code", null, { engineId: "acp:codex" });
  run(codex, "c1", "gpt-5.3-codex");
  append(codex, { type: "usage", runId: "c1", usage: usage(120, 10, 0, 0), delta: delta("gpt-5.3-codex", 100, 10, 0, 20, 0, "provider") });
  run(codex, "c2", "mystery-1");
  append(codex, { type: "usage", runId: "c2", usage: usage(160, 10, 0, 0), delta: delta("mystery-1", 40, 0, null, null) });
  // Direct API threads are not part of Bruk.
  const direct = store.createThread(null, "code", null);
  run(direct, "d1", "mock-demo");
  append(direct, { type: "usage", runId: "d1", usage: usage(1000, 1000, 0, 1) });

  db.prepare("UPDATE events SET at = ?").run(today);
  db.prepare("UPDATE runs SET started_at = ?").run(today);
  db.prepare("UPDATE runs SET started_at = ? WHERE id = 'a1'").run(yesterday);
  for (const { thread, seq } of late) db.prepare("UPDATE events SET at = ? WHERE thread_id = ? AND seq = ?").run(yesterday, thread, seq);

  const report: ExternalUsageReport = store.externalUsage("today", now);
  const { summary } = report;
  assert.equal(report.pricingVersion.length > 0, true);
  assert.deepEqual(
    [summary.totalTokens, summary.uncachedInputTokens, summary.outputTokens, summary.cacheReadTokens, summary.cacheWriteTokens],
    [341, 250, 28, 32, 31]);
  assert.deepEqual([summary.sessions, summary.turns, summary.messages, summary.unpricedTokens], [4, 5, 2, 60]);
  close(summary.apiEquivalentUsd, (271.5 + 300 + 26.45 + 315) / 1e6);
  close(summary.pricedTokenShare, 281 / 341);
  close(summary.reportedCostUsd, 0.01);
  assert.equal(summary.reportedCostKind, "mixed");

  const driver = (id: string) => report.byDriver.find(({ key }) => key === id)!;
  assert.deepEqual(report.byDriver.map(({ key, totalTokens }) => [key, totalTokens]), [["acp:codex", 170], ["acp:claude-code", 155], ["pi", 16]]);
  assert.deepEqual([driver("acp:claude-code").sessions, driver("acp:claude-code").turns, driver("acp:claude-code").messages], [2, 2, 2]);
  // A reported 0 stays 0; no report stays null.
  assert.equal(driver("acp:codex").reportedCostUsd, 0);
  assert.equal(driver("acp:codex").reportedCostKind, "provider");
  assert.equal(driver("acp:claude-code").reportedCostUsd, null);
  assert.equal(driver("acp:claude-code").reportedCostKind, null);
  assert.equal(driver("pi").reportedCostKind, "cli-estimate");
  close(driver("acp:codex").pricedTokenShare, 110 / 170);
  assert.deepEqual(report.byModel.map(({ key, totalTokens }) => [key, totalTokens]),
    [["claude-sonnet-4-6", 155], ["gpt-5.3-codex", 130], ["mystery-1", 40], ["anthropic/claude-haiku-4-5", 16]]);
  assert.equal(report.byModel.find(({ key }) => key === "mystery-1")!.apiEquivalentUsd, null);

  // Yesterday's legacy turn is in the last 7 days, with its model and cache write unknown.
  const week = store.externalUsage("7d", now);
  assert.deepEqual([week.summary.totalTokens, week.summary.turns, week.summary.messages, week.summary.sessions], [471, 6, 3, 4]);
  const unknown = week.byModel.find(({ key }) => key === "")!;
  assert.deepEqual([unknown.totalTokens, unknown.uncachedInputTokens, unknown.cacheReadTokens, unknown.cacheWriteTokens], [130, 100, 20, 0]);
  assert.equal(unknown.apiEquivalentUsd, null);
  assert.equal(unknown.pricedTokenShare, 0);
  assert.deepEqual(store.externalUsage("all", now).summary.totalTokens, 471);
  // An empty period has no price to show, and nothing unpriced either.
  const empty = store.externalUsage("today", new Date(2026, 5, 20).getTime()).summary;
  assert.deepEqual([empty.totalTokens, empty.apiEquivalentUsd, empty.pricedTokenShare, empty.reportedCostUsd], [0, null, 1, null]);
});

test("an ACP turn records its split: reasoning as output, cache apart, and the session's running cost as a delta", { timeout: 20_000 }, async (t) => {
  const workspace = tempDir(t);
  const trace = path.join(tempDir(t), "rpc.jsonl");
  const h = await startHarness(t);
  await h.api("PATCH", "/api/settings", { customAcpAgents: [{ id: "acp:usage", name: "Usage", command: process.execPath, args: [ACP_FIXTURE, trace] }] });
  const project = await h.project(workspace);
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code", engineId: "acp:usage" });
  let all = [] as ThreadEvent[];
  for (const [index, text] of ["usage", "usage"].entries()) {
    await h.api("POST", `/api/threads/${thread.id}/messages`, { text });
    all = await h.finished(thread.id, index + 1);
  }
  const events = ofType(all, "usage");
  assert.deepEqual(events.map(({ delta }) => delta), [1, 2].map(() => ({
    modelId: "small", uncachedInputTokens: 100, outputTokens: 25, cacheReadTokens: 40, cacheWriteTokens: 10,
    reportedCostUsd: 0.25, reportedCostKind: "cli-estimate",
  })));
  assert.equal(events.at(-1)!.usage.costUsd, 0.5);
  const report = await h.api<ExternalUsageReport>("GET", "/api/drivers/usage?range=all");
  const group = report.byDriver.find(({ key }) => key === "acp:usage")!;
  assert.equal(group.name, "Usage");
  assert.deepEqual([group.totalTokens, group.turns, group.messages, group.sessions], [350, 2, 2, 1]);
  assert.equal(group.reportedCostUsd, 0.5);
  await assert.rejects(h.api("GET", "/api/drivers/usage?range=year"), { status: 400 });
});
