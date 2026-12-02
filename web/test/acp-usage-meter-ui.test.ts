import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { UsageMeterRange, UsageMeterReport, UsageWindowMeter } from "../../shared/acp-usage-meter.ts";

// Isolate the store from the rest of the desktop state, including socket and browser setup.
const home = "data:text/javascript,let run=0;export const runsFinished=()=>run;export const finishRun=()=>run++;";
const stateUrl = new URL("../src/state/acp-usage-meter.ts", import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, resolve) {
    return resolve(context.parentURL === stateUrl.href && specifier === "./home.ts" ? home : specifier, context);
  },
});
const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
});
const {
  applyLocalBudget, chartAxisMaximum, driverAccentColor, formatResetCountdown, localUsageBudget, parseUsageBudget, refreshUsageMeter,
  setLocalUsageBudget, setUsageRange, todayUsageSummary, usageError, usageLoading, usageReport,
} = await import(stateUrl.href);
const { finishRun } = await import(home);
hooks.deregister();

function meter(overrides: Partial<UsageWindowMeter> = {}): UsageWindowMeter {
  return {
    id: "5h", windowMs: 18_000_000, startedAt: 0, resetsAt: 18_000_000,
    tokens: 500, turns: 2, apiEquivalentUsd: null, budgetTokens: null,
    usedPercent: null, remainingPercent: null, elapsedPercent: 50, pace: null, rateLimited: false,
    ...overrides,
  };
}

test("en manglende eller ugyldig grense beholder vinduet uten prosent", () => {
  const original = meter();
  for (const budget of [null, 0, -1, NaN]) assert.equal(applyLocalBudget(original, budget), original);
});

test("en lokal grense gir avrundet og avgrenset brukt og gjenstående andel", () => {
  const original = meter({ tokens: 556 });
  assert.deepEqual(applyLocalBudget(original, 1000), { ...original, usedPercent: 56, remainingPercent: 44, pace: "on" });
  assert.deepEqual(applyLocalBudget(original, 200), { ...original, usedPercent: 100, remainingPercent: 0, pace: "ahead" });
  assert.equal(original.usedPercent, null);
});

test("tempoet endres først utenfor åtte prosentpoeng fra tidsmarkøren", () => {
  for (const [tokens, pace] of [[410, "under"], [420, "on"], [500, "on"], [580, "on"], [590, "ahead"]] as const) {
    assert.equal(applyLocalBudget(meter({ tokens }), 1000).pace, pace);
  }
});

test("beregningen fra serveren har forrang over en lokal grense", () => {
  const original = meter({ budgetTokens: 2000, usedPercent: 25, remainingPercent: 75, pace: "under" });
  assert.equal(applyLocalBudget(original, 1000), original);
});

test("bruksbegrensning overstyrer både lokal og serverberegnet prosent og tempo", () => {
  for (const budgetTokens of [null, 1000]) {
    const original = meter({ budgetTokens, elapsedPercent: 99, rateLimited: true });
    assert.deepEqual(applyLocalBudget(original, 5000), { ...original, usedPercent: 100, remainingPercent: 0, pace: "ahead" });
  }
});

test("nedtellingen viser dager og timer, timer og minutter, eller minutter", () => {
  const now = 1_000_000;
  const fromNow = (minutes: number) => formatResetCountdown(now + minutes * 60_000, now);
  assert.equal(fromNow(4 * 1440 + 3 * 60 + 45), "Nullstilles om 4 d 3 t");
  assert.equal(fromNow(134.5), "Nullstilles om 2 t 14 min");
  assert.equal(fromNow(14), "Nullstilles om 14 min");
  for (const minutes of [0.5, 0, -1]) assert.equal(fromNow(minutes), "Nullstilles snart");
});

test("innebygde agenter får sine farger og andre får en stabil reservefarge", () => {
  const builtin = {
    "acp:claude-code": "#D97757", "acp:codex": "#10A37F", "acp:gemini": "#4285F4", "acp:opencode": "#06B6D4",
    pi: "#8B5CF6", "acp:cursor": "#64748B", "acp:copilot": "#3B82F6", "acp:kiro": "#7C3AED",
  };
  for (const [id, color] of Object.entries(builtin)) assert.equal(driverAccentColor(id), color);
  const fallback = driverAccentColor("acp:ekstern");
  assert.match(fallback, /^#[\dA-F]{6}$/);
  assert.equal(driverAccentColor("acp:ekstern"), fallback);
  assert.notEqual(driverAccentColor("acp:ekstern-2"), fallback);
});

test("referansegrenser kan oppgis som tokens, tusen eller millioner og lagres per agent", () => {
  assert.equal(parseUsageBudget("500000"), 500_000);
  assert.equal(parseUsageBudget(" 5M "), 5_000_000);
  assert.equal(parseUsageBudget("1,5 m"), 1_500_000);
  assert.equal(parseUsageBudget("4.5k"), 4500);
  for (const invalid of ["", "0", "-500", "10 GB", "1e6", "9999999999999999999"]) assert.equal(parseUsageBudget(invalid), null);

  setLocalUsageBudget("acp:codex", { window5hTokens: 5_000_000, window7dTokens: 50_000_000 });
  setLocalUsageBudget("pi", { window7dTokens: 500_000 });
  assert.equal(localUsageBudget("acp:codex")?.window5hTokens, 5_000_000);
  setLocalUsageBudget("acp:codex", {});
  assert.equal(localUsageBudget("acp:codex"), undefined);
  assert.deepEqual(JSON.parse(storage.get("ad-acp-usage-budgets")!), { pi: { window7dTokens: 500_000 } });
});

function report(range: UsageMeterRange, todayTokens: number): UsageMeterReport {
  return {
    range, generatedAt: Date.now(), pricingVersion: "test",
    summary: {
      totalTokens: todayTokens, uncachedInputTokens: todayTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      cacheHitRatio: 0, sessions: 1, turns: 1, messages: 1, activeDays: 1, apiEquivalentUsd: null, reportedCostUsd: null, pricedTokenShare: 0,
    },
    todayTokens, todayApiEquivalentUsd: null, providers: [], models: [], series: [],
  };
}

test("sidelesingen henter 24 timer ved behov og deler ny rapport med brukssiden", async (context) => {
  const requests: { url: string; resolve: (res: Response) => void }[] = [];
  context.mock.method(globalThis, "fetch", (url: string) =>
    new Promise<Response>((resolve) => requests.push({ url, resolve })));
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(todayUsageSummary().tokens, undefined);
  todayUsageSummary();
  await flush();
  assert.deepEqual(requests.map(({ url }) => url), ["/api/acp/usage-meter?range=24h"]);

  finishRun();
  todayUsageSummary();
  const pageRequest = refreshUsageMeter("7d");
  assert.equal(usageLoading(), true);
  assert.equal(refreshUsageMeter("7d"), pageRequest);
  await flush();
  assert.deepEqual(requests.map(({ url }) => url), ["/api/acp/usage-meter?range=24h", "/api/acp/usage-meter?range=7d"]);

  requests[1].resolve(Response.json(report("7d", 200)));
  await pageRequest;
  assert.equal(usageLoading(), false);
  assert.equal(usageError(), undefined);
  assert.equal(usageReport()?.range, "7d");
  assert.deepEqual(todayUsageSummary(), { tokens: 200, apiEquivalentUsd: null, rateLimited: false });

  requests[0].resolve(Response.json(report("24h", 100)));
  await flush();
  setUsageRange("24h");
  assert.equal(usageReport()?.range, "24h");
  assert.equal(todayUsageSummary().tokens, 200);

  finishRun();
  todayUsageSummary();
  await flush();
  assert.equal(requests[2].url, "/api/acp/usage-meter?range=24h");
  requests[2].resolve(Response.json(report("24h", 300)));
  await flush();
  assert.equal(todayUsageSummary().tokens, 300);
});

test("et ugyldig svar beholder sist viste rapport og kan hentes på nytt", async (context) => {
  setUsageRange("7d");
  const fetch = context.mock.method(globalThis, "fetch", async () => Response.json(report("7d", 400)));
  await refreshUsageMeter();
  const stored = usageReport();
  assert.equal(stored?.todayTokens, 400);
  fetch.mock.mockImplementation(async () => new Response("<html>"));
  await refreshUsageMeter();
  assert.equal(usageLoading(), false);
  assert.equal(usageError(), "Kunne ikke hente bruksdata.");
  assert.equal(usageReport(), stored);

  fetch.mock.mockImplementation(async () => Response.json(report("7d", 420)));
  await refreshUsageMeter();
  assert.equal(usageError(), undefined);
  assert.equal(usageReport()?.todayTokens, 420);
});

test("diagrammets akse ender på fire runde trinn som rommer toppen", () => {
  // Every gridline is a quarter of the top, so the top is four times a round step.
  for (const [peak, top] of [
    [2_767_500, 4_000_000], [25_000, 40_000], [10_300_000, 12_000_000], [4_000_000, 4_000_000], [4_000_001, 6_000_000],
    [960_000, 1_000_000], [36_000, 40_000], [199, 200], [7, 8], [1, 4], [0.0728, 0.08], [31.6, 40], [0.004, 0.004],
  ]) {
    const whole = Number.isInteger(peak);
    const maximum = chartAxisMaximum(peak, whole);
    assert.ok(Math.abs(maximum - top) <= top * 1e-9, `${peak} → ${maximum}, expected ${top}`);
    assert.ok(maximum >= peak, `${peak} fits under ${maximum}`);
    if (whole) assert.ok(Number.isInteger(maximum / 4), `${peak}: whole tokens on every gridline`);
  }
  // An empty chart still has an axis to draw.
  assert.equal(chartAxisMaximum(0), 1);
  assert.equal(chartAxisMaximum(0, true), 4);
  assert.equal(chartAxisMaximum(Number.NaN), 1);
});
