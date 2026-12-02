import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { UsageMeterRange, UsageMeterReport } from "../../shared/acp-usage-meter.ts";
import type { DriverCapabilities, DriverListing, Thread, ThreadEvent, Usage } from "../../shared/protocol.ts";
import { Store } from "../src/db.ts";
import { buildUsageMeterReport } from "../src/drivers/usage-meter.ts";
import { PRICING_VERSION } from "../src/pricing.ts";
import { startHarness, tempDir } from "./helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 5, 15, 12, 37).getTime();

const usage = (inputTokens: number, outputTokens = 0, cachedInputTokens = 0, costUsd: number | null = null): Usage =>
  ({ inputTokens, outputTokens, cachedInputTokens, contextTokens: inputTokens + outputTokens, costUsd });

function near(actual: number | null, expected: number): void {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-10, `${actual} ≈ ${expected}`);
}

function seed(store: Store) {
  const db = (store as unknown as { db: DatabaseSync }).db;
  const thread = (engineId: string) => store.createThread(null, "code", null, { engineId });
  const run = (owner: Thread, id: string, at: number, modelId = owner.engineId ?? "direct") => {
    store.createRun({ id, threadId: owner.id, modelId, turnId: id, startSeq: store.lastSeq(owner.id) + 1 });
    db.prepare("UPDATE runs SET started_at = ? WHERE id = ?").run(at, id);
  };
  const event = (owner: Thread, payload: ThreadEvent, at: number) => {
    const { seq } = store.appendEvent(owner.id, payload);
    db.prepare("UPDATE events SET at = ? WHERE thread_id = ? AND seq = ?").run(at, owner.id, seq);
  };
  function sample(owner: Thread, id: string, at: number, tokens: number, modelId = "gpt-5.3-codex") {
    run(owner, id, at, modelId);
    event(owner, {
      type: "usage", runId: id, usage: usage(tokens),
      delta: {
        modelId, uncachedInputTokens: tokens, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, reportedCostUsd: null,
      },
    }, at);
  }
  return { thread, run, event, sample };
}

function fixture(t: TestContext, listings: DriverListing[] = []) {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  const report = (range: UsageMeterRange = "7d", options: Partial<Pick<Parameters<typeof buildUsageMeterReport>[0], "budgets" | "acpSessions">> = {}) =>
    buildUsageMeterReport({ store, drivers: { listings: () => listings }, range, now: NOW, ...options });
  return { store, report, ...seed(store) };
}

function listing(id: string, name: string, authState?: "ready" | "needs-auth" | "not-installed", kind: DriverListing["kind"] = "acp"): DriverListing {
  const capabilities: DriverCapabilities = {
    streaming: true, thinking: false, planMode: false, steer: false, resumeSession: true, mcpForwarding: false, multiModel: false,
  };
  return {
    id, kind, name, capabilities,
    availability: authState ? { id, kind, name, capabilities, installed: authState !== "not-installed", authState, checkedAt: NOW, models: [] } : null,
  };
}

test("reports all four ranges with contiguous buckets and a range-independent rolling 24h total", (t) => {
  const { thread, sample, report } = fixture(t);
  const owner = thread("acp:one");
  const firstDay = new Date(2026, 5, 9).getTime();
  const points = [
    [NOW - 200 * DAY, 100], [NOW - 40 * DAY, 90], [NOW - 20 * DAY, 80], [firstDay - 1, 70],
    [firstDay, 60], [NOW - DAY - 1, 40], [NOW - DAY, 10], [NOW - 2 * HOUR, 20], [NOW, 1], [NOW + 1, 999],
  ];
  for (const [i, [at, tokens]] of points.entries()) sample(owner, `r${i}`, at, tokens);

  for (const [range, length, total, chartTotal] of [
    ["24h", 24, 31, 31], ["7d", 7, 131, 131], ["30d", 30, 281, 281], ["all", 26, 471, 371],
  ] as const) {
    const result = report(range);
    assert.equal(result.range, range);
    assert.equal(result.generatedAt, NOW);
    assert.equal(result.pricingVersion, PRICING_VERSION);
    assert.equal(result.summary.totalTokens, total);
    assert.equal(result.todayTokens, 31);
    near(result.todayApiEquivalentUsd, 31 * 1.75 / 1e6);
    assert.equal(result.series.length, length);
    assert.equal(result.series.reduce((tokens, bucket) => tokens + bucket.totalTokens, 0), chartTotal);
    assert.ok(result.series.some((bucket) => bucket.totalTokens === 0 && bucket.apiEquivalentUsd === null && Object.keys(bucket.byDriver).length === 0));
    for (const [i, bucket] of result.series.entries()) {
      assert.match(bucket.label, range === "24h" ? /^\d{4}-\d{2}-\d{2}T\d{2}:00$/ : /^\d{4}-\d{2}-\d{2}$/);
      if (i > 0) assert.equal(bucket.startAt, result.series[i - 1].endAt);
      if (range === "24h") assert.equal(bucket.endAt - bucket.startAt, HOUR);
      if (range === "all") assert.equal(new Date(bucket.startAt).getDay(), 1);
    }
    assert.equal(result.series[0].byDriver["acp:one"]?.tokens, range === "24h" ? 10 : range === "7d" ? 60 : undefined);
  }
  const day = report("7d");
  assert.equal(day.series[0].startAt, firstDay);
  assert.equal(day.series.at(-1)!.totalTokens, 21);
  assert.equal(day.summary.activeDays, 3);
  near(day.series.at(-1)!.byDriver["acp:one"].apiEquivalentUsd, 21 * 1.75 / 1e6);
  assert.deepEqual(report("24h").series.slice(-3).map(({ totalTokens }) => totalTokens), [0, 20, 1]);
});

test("calculates split tokens, cache ratio, priced share, reported spend and legacy deltas across forks", (t) => {
  const PI = "pi";
  const CUSTOM = "acp:custom";
  const modelId = "claude-haiku-4-5";
  const { store, thread, run, event, report } = fixture(t, [listing(PI, "Pi", "ready", "pi"), listing(CUSTOM, "Custom", "ready")]);
  const pi = thread(PI);
  run(pi, "base", NOW - 30 * HOUR, modelId);
  event(pi, { type: "usage", runId: "base", usage: usage(120, 20, 30, 0.02) }, NOW - 30 * HOUR);
  run(pi, "pi", NOW - 4 * HOUR, modelId);
  event(pi, { type: "user.received", runId: "pi", messageId: "m1" }, NOW - 4 * HOUR);
  event(pi, { type: "user.received", runId: "pi", messageId: "m1" }, NOW - 4 * HOUR);
  event(pi, {
    type: "usage", runId: "pi", usage: usage(150, 25, 40, 0.035),
    delta: { modelId, uncachedInputTokens: 20, outputTokens: 5, cacheReadTokens: 10, cacheWriteTokens: 4, reportedCostUsd: 0.015 },
  }, NOW - 4 * HOUR);
  event(pi, { type: "usage", runId: "pi", usage: usage(180, 30, 50, 0.04) }, NOW - 3 * HOUR);
  const fork = store.forkThread(pi.id, "Fork");
  run(fork, "fork", NOW - HOUR, modelId);
  event(fork, { type: "user.received", runId: "fork", messageId: "m2" }, NOW - HOUR);
  event(fork, { type: "usage", runId: "fork", usage: usage(200, 40, 55, 0.045) }, NOW - HOUR);

  const custom = thread(CUSTOM);
  run(custom, "custom", NOW - 2 * HOUR);
  event(custom, {
    type: "usage", runId: "custom", usage: usage(20, 5, 20, 0),
    delta: { modelId: "unknown", uncachedInputTokens: 20, outputTokens: 5, cacheReadTokens: 20, cacheWriteTokens: 1, reportedCostUsd: 0 },
  }, NOW - 2 * HOUR);
  const direct = thread("direct");
  run(direct, "direct", NOW);
  event(direct, { type: "usage", runId: "direct", usage: usage(1000, 1000) }, NOW);

  const result = report("24h");
  const summary = result.summary;
  assert.deepEqual(
    [summary.totalTokens, summary.uncachedInputTokens, summary.outputTokens, summary.cacheReadTokens, summary.cacheWriteTokens],
    [150, 75, 25, 45, 5],
  );
  assert.deepEqual([summary.turns, summary.sessions, summary.messages, summary.activeDays], [3, 3, 2, 1]);
  near(summary.cacheHitRatio, 45 / 120);
  near(summary.pricedTokenShare, 104 / 150);
  near(summary.apiEquivalentUsd, 162.5 / 1e6);
  near(summary.reportedCostUsd, 0.025);
  const [piMeter, customMeter] = result.providers;
  assert.deepEqual(result.providers.map(({ driverId, tokens }) => [driverId, tokens]), [[PI, 104], [CUSTOM, 46]]);
  near(piMeter.share, 104 / 150);
  near(piMeter.cacheHitRatio, 25 / 80);
  near(customMeter.share, 46 / 150);
  assert.equal(customMeter.apiEquivalentUsd, null);
  assert.equal(customMeter.reportedCostUsd, 0);
  assert.equal(piMeter.lastActiveAt, NOW - HOUR);
  assert.deepEqual(result.models.map(({ driverName, modelId, tokens, turns, sessions }) => [driverName, modelId, tokens, turns, sessions]), [
    ["Pi", modelId, 104, 2, 2], ["Custom", "unknown", 46, 0, 1], ["Custom", "", 0, 1, 1],
  ]);
  // The full history includes the legacy baseline and agrees with the established ACP usage totals.
  const legacy = store.externalUsage("all", NOW).summary;
  const all = report("all");
  assert.equal(all.summary.totalTokens, legacy.totalTokens);
  near(all.summary.apiEquivalentUsd, legacy.apiEquivalentUsd!);
  near(all.summary.reportedCostUsd, legacy.reportedCostUsd!);
  assert.equal(all.series.length, 2);
});

test("keeps the same model separate across drivers and includes installed, enabled and historical drivers", (t) => {
  const { store, thread, sample, report } = fixture(t, [
    listing("direct", "Direct", "ready", "direct"),
    listing("acp:disabled", "Disabled", "not-installed"),
    listing("acp:r", "Z ready", "ready"),
    listing("acp:a", "A installed", "needs-auth"),
    listing("acp:b", "B enabled"),
    listing("acp:z", "A ready", "ready"),
  ]);
  store.updateSettings({ enabledExternalDrivers: ["acp:b", "direct", "acp:removed"] });
  sample(thread("acp:a"), "a", NOW - HOUR, 10);
  sample(thread("acp:removed"), "old", NOW - 2 * HOUR, 20);
  const result = report();
  assert.deepEqual(result.providers.map(({ driverId, installed, ready }) => [driverId, installed, ready]), [
    ["acp:removed", false, false], ["acp:a", true, false], ["acp:z", true, true], ["acp:r", true, true], ["acp:b", false, false],
  ]);
  assert.deepEqual(result.models.map(({ driverId, modelId, tokens }) => [driverId, modelId, tokens]), [
    ["acp:removed", "gpt-5.3-codex", 20], ["acp:a", "gpt-5.3-codex", 10],
  ]);
});

test("anchors the 5h and 7d windows independently of the selected range and applies soft budget pace", (t) => {
  const id = "acp:meter";
  const { thread, sample, report } = fixture(t);
  const owner = thread(id);
  sample(owner, "week-edge", NOW - 7 * DAY, 900);
  sample(owner, "week", NOW - 3 * DAY, 200);
  sample(owner, "hour-edge", NOW - 5 * HOUR, 50);
  sample(owner, "hour-start", NOW - 4 * HOUR, 20);
  sample(owner, "latest", NOW - HOUR, 80);
  const windows = report("24h").providers[0].windows;
  assert.deepEqual(windows, report("all").providers[0].windows);
  const [short, long] = windows;
  assert.deepEqual([short.id, short.windowMs, short.startedAt, short.resetsAt, short.tokens, short.turns], ["5h", 5 * HOUR, NOW - 4 * HOUR, NOW + HOUR, 100, 2]);
  assert.deepEqual([long.id, long.windowMs, long.startedAt, long.resetsAt, long.tokens, long.turns], ["7d", 7 * DAY, NOW - 3 * DAY, NOW + 4 * DAY, 350, 4]);
  near(short.apiEquivalentUsd, 100 * 1.75 / 1e6);
  near(long.apiEquivalentUsd, 350 * 1.75 / 1e6);
  assert.deepEqual([short.budgetTokens, short.usedPercent, short.remainingPercent, short.pace, short.elapsedPercent], [null, null, null, null, 80]);
  near(long.elapsedPercent, 300 / 7);

  for (const [budget, used, remaining, pace] of [[80, 100, 0, "ahead"], [125, 80, 20, "on"], [200, 50, 50, "under"], [0, null, null, null]] as const) {
    const [first, second] = report("7d", { budgets: { [id]: { window5hTokens: budget, window7dTokens: 1000 } } }).providers[0].windows;
    assert.deepEqual([first.budgetTokens, first.usedPercent, first.remainingPercent, first.pace], [budget || null, used, remaining, pace]);
    assert.deepEqual([second.budgetTokens, second.usedPercent, second.remainingPercent, second.pace], [1000, 35, 65, "on"]);
  }
});

test("propagates each thread's latest recent rate limit and ignores copied, expired or superseded errors", (t) => {
  const id = "acp:rate";
  const { store, thread, run, event, report } = fixture(t);
  const owner = thread(id);
  const expired = thread("acp:expired");
  const limited = (target: Thread, runId: string, at: number) => {
    event(target, { type: "run.finished", runId, status: "error", failure: { kind: "usage-limit", message: "Fixture limit", retryable: false } }, at);
  };
  run(owner, "limited", NOW - 6 * HOUR);
  limited(owner, "limited", NOW - 2 * HOUR);
  store.forkThread(owner.id, "Copied failure");
  run(expired, "expired", NOW - 6 * HOUR);
  limited(expired, "expired", NOW - 5 * HOUR);

  const windows = (driverId: string, options?: Parameters<typeof report>[1]) =>
    report("30d", options).providers.find((driver) => driver.driverId === driverId)!.windows;
  const [short, long] = windows(id);
  assert.deepEqual([short.rateLimited, short.tokens, short.turns, short.budgetTokens, short.usedPercent, short.remainingPercent, short.pace],
    [true, 0, 0, null, 100, 0, "ahead"]);
  assert.deepEqual([short.startedAt, short.resetsAt, long.rateLimited], [NOW - 2 * HOUR, NOW + 3 * HOUR, false]);
  assert.equal(windows(expired.engineId!)[0].rateLimited, false);
  assert.equal(windows(id, { budgets: { [id]: { window5hTokens: 1000 } } })[0].usedPercent, 100);
  const cleared = { get: () => ({ updatedAt: NOW, lastError: null }) };
  assert.equal(windows(id, { acpSessions: cleared })[0].rateLimited, false);

  run(owner, "success", NOW - HOUR);
  event(owner, { type: "run.finished", runId: "success", status: "done" }, NOW - HOUR);
  assert.equal(windows(id)[0].rateLimited, false);
  const live = { get: (threadId: string) => threadId === owner.id
    ? { updatedAt: NOW, lastError: { kind: "usage_limit", at: NOW - 10 } } : undefined };
  assert.equal(windows(id, { acpSessions: live })[0].rateLimited, true);
  const stale = { get: () => ({ updatedAt: NOW, lastError: { kind: "usage_limit", at: NOW - 6 * HOUR } }) };
  assert.equal(windows(id, { acpSessions: stale })[0].rateLimited, false);
});

test("a newer successful turn on another thread of the same driver clears its rate limit, but not another driver's", (t) => {
  const id = "acp:shared-limit";
  const { thread, run, event, report } = fixture(t);
  const limitedThread = thread(id);
  const laterThread = thread(id);
  const otherDriver = thread("acp:other-driver");
  run(limitedThread, "limited", NOW - 3 * HOUR);
  event(limitedThread, {
    type: "run.finished", runId: "limited", status: "error", failure: { kind: "usage-limit", message: "Fixture limit", retryable: false },
  }, NOW - 2 * HOUR);
  run(otherDriver, "other-ok", NOW - HOUR);
  event(otherDriver, { type: "run.finished", runId: "other-ok", status: "done" }, NOW - HOUR);
  const limited = () => report("7d").providers.find(({ driverId }) => driverId === id)!.windows[0].rateLimited;
  assert.equal(limited(), true, "a success on a different driver does not clear the limit");

  run(laterThread, "failed", NOW - 90 * 60_000);
  event(laterThread, {
    type: "run.finished", runId: "failed", status: "error", failure: { kind: "timeout", message: "Fixture failure", retryable: true },
  }, NOW - 90 * 60_000);
  assert.equal(limited(), true, "a later failure of another kind does not show that the limit lifted");

  run(laterThread, "ok", NOW - HOUR);
  event(laterThread, { type: "run.finished", runId: "ok", status: "done" }, NOW - HOUR);
  assert.equal(limited(), false);
});

test("returns an empty summary and neutral windows even for a ready provider with no turns", (t) => {
  const { report } = fixture(t, [listing("acp:idle", "Idle", "ready")]);
  const result = report("all");
  assert.deepEqual(result.series, []);
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.summary, {
    totalTokens: 0, uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRatio: 0,
    turns: 0, sessions: 0, messages: 0, activeDays: 0, apiEquivalentUsd: null, reportedCostUsd: null, pricedTokenShare: 1,
  });
  assert.deepEqual([result.todayTokens, result.todayApiEquivalentUsd, result.providers[0].share, result.providers[0].lastActiveAt], [0, null, 0, null]);
  assert.deepEqual(result.providers[0].windows, ([["5h", 5 * HOUR], ["7d", 7 * DAY]] as const).map(([id, windowMs]) => ({
    id, windowMs, startedAt: NOW, resetsAt: NOW + windowMs, tokens: 0, turns: 0, apiEquivalentUsd: null,
    budgetTokens: null, usedPercent: null, remainingPercent: null, elapsedPercent: 0, pace: null, rateLimited: false,
  })));
});

test("GET /api/acp/usage-meter returns usage and rate limits for all ranges and rejects invalid or mutating requests", async (t) => {
  const dataDir = tempDir(t);
  const h = await startHarness(t, { driverSetupEnv: () => ({ HOME: dataDir, PATH: dataDir }) });
  const { thread, sample, event } = seed(h.app.store);
  const owner = thread("acp:http-fixture");
  const now = Date.now();
  sample(owner, "http-run", now, 25);
  event(owner, {
    type: "run.finished", runId: "http-run", status: "error", failure: { kind: "usage-limit", message: "Fixture limit", retryable: false },
  }, now);

  const route = "/api/acp/usage-meter";
  for (const [query, range, buckets] of [
    ["", "7d", 7], ["?range=24h", "24h", 24], ["?range=7d", "7d", 7],
    ["?range=30d", "30d", 30], ["?range=all", "all", 1], ["?range=7d&budgets=ignored", "7d", 7],
  ] as const) {
    const result = await h.api<UsageMeterReport>("GET", route + query);
    assert.deepEqual([result.range, result.series.length, result.summary.totalTokens, result.todayTokens], [range, buckets, 25, 25]);
    assert.deepEqual(result.providers[0].windows.map(({ rateLimited, budgetTokens, tokens }) => [rateLimited, budgetTokens, tokens]),
      [[true, null, 25], [false, null, 25]]);
  }
  for (const query of ["?range=today", "?range=year", "?range="]) {
    await assert.rejects(h.api("GET", route + query), { status: 400, body: { error: "Ugyldig periode" } });
  }
  await assert.rejects(h.api("POST", route, { range: "all" }), { status: 404 });
});
