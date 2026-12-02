import type {
  UsageMeterRange, UsageMeterReport, UsageModelBreakdown, UsageProviderMeter, UsageSeriesBucket, UsageWindowMeter,
} from "../../../shared/acp-usage-meter.ts";
import type { DriverUsageDelta, Usage } from "../../../shared/protocol.ts";
import { emptyUsage, type Store } from "../db.ts";
import { apiEquivalent, PRICING_VERSION } from "../pricing.ts";
import type { DriverRegistry } from "./registry.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WINDOWS = [
  { id: "5h", windowMs: 5 * HOUR, budgetKey: "window5hTokens" },
  { id: "7d", windowMs: 7 * DAY, budgetKey: "window7dTokens" },
] as const;

interface ActivityValue {
  tokens: number;
  apiEquivalentUsd: number | null;
}

interface UsageValue extends ActivityValue {
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reportedCostUsd: number | null;
  pricedTokens: number;
}

interface Breakdown extends UsageValue {
  turns: number;
  sessions: Set<string>;
}

interface WindowActivity extends ActivityValue {
  startedAt: number | null;
  turns: number;
}

interface ProviderActivity {
  totals: Breakdown;
  models: Map<string, Breakdown>;
  windows: WindowActivity[];
  lastActiveAt: number | null;
  rateLimited: boolean;
}

type Activity = { type: "turn" } | { type: "message"; id: string } | { type: "usage"; value: UsageValue };
type UsageRun = ReturnType<Store["externalUsageData"]>["runs"][number];
type UsageBudget = { window5hTokens?: number; window7dTokens?: number };

interface MeterOptions {
  store: Pick<Store, "externalUsageData" | "settings">;
  drivers: Pick<DriverRegistry, "listings">;
  acpSessions?: {
    get(threadId: string): { updatedAt: number; lastError?: { kind: string; at?: number } | null } | undefined;
  };
  range: UsageMeterRange;
  now: number;
  budgets?: Record<string, UsageBudget>;
}

const activityValue = (): ActivityValue => ({ tokens: 0, apiEquivalentUsd: null });
const breakdown = (): Breakdown => ({
  ...activityValue(), uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  reportedCostUsd: null, pricedTokens: 0, turns: 0, sessions: new Set(),
});

function addValue(total: ActivityValue, value: ActivityValue): void {
  total.tokens += value.tokens;
  if (value.apiEquivalentUsd !== null) total.apiEquivalentUsd = (total.apiEquivalentUsd ?? 0) + value.apiEquivalentUsd;
}

function addActivity(total: Breakdown, threadId: string, activity: Activity): void {
  total.sessions.add(threadId);
  if (activity.type === "turn") total.turns++;
  if (activity.type !== "usage") return;
  const value = activity.value;
  addValue(total, value);
  total.uncachedInputTokens += value.uncachedInputTokens;
  total.outputTokens += value.outputTokens;
  total.cacheReadTokens += value.cacheReadTokens;
  total.cacheWriteTokens += value.cacheWriteTokens;
  total.pricedTokens += value.pricedTokens;
  if (value.reportedCostUsd !== null) total.reportedCostUsd = (total.reportedCostUsd ?? 0) + value.reportedCostUsd;
}

function describe({ sessions, pricedTokens, ...totals }: Breakdown) {
  return { ...totals, sessions: sessions.size };
}

const cacheHitRatio = (totals: UsageValue) =>
  totals.cacheReadTokens / Math.max(1, totals.uncachedInputTokens + totals.cacheReadTokens);

function legacyDelta(usage: Usage, previous: Usage, driverId: string): DriverUsageDelta {
  const input = Math.max(0, usage.inputTokens - previous.inputTokens);
  const cached = Math.max(0, usage.cachedInputTokens - previous.cachedInputTokens);
  // Pi included cache reads in the legacy input counter.
  return {
    modelId: null,
    uncachedInputTokens: driverId === "pi" ? Math.max(0, input - cached) : input,
    outputTokens: Math.max(0, usage.outputTokens - previous.outputTokens),
    cacheReadTokens: cached,
    cacheWriteTokens: null,
    reportedCostUsd: usage.costUsd == null ? null : Math.max(0, usage.costUsd - (previous.costUsd ?? 0)),
  };
}

function usageValue(delta: DriverUsageDelta, modelId: string | null): UsageValue {
  const { uncachedInputTokens, outputTokens } = delta;
  const cacheReadTokens = delta.cacheReadTokens ?? 0;
  const cacheWriteTokens = delta.cacheWriteTokens ?? 0;
  const price = apiEquivalent({ ...delta, modelId });
  return {
    uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    tokens: uncachedInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    apiEquivalentUsd: price.pricedTokens ? price.usd : null,
    pricedTokens: price.pricedTokens,
    reportedCostUsd: delta.reportedCostUsd ?? null,
  };
}

function localDayStart(at: number, offset = 0): number {
  const date = new Date(at);
  date.setDate(date.getDate() + offset);
  return date.setHours(0, 0, 0, 0);
}

interface SeriesBin extends ActivityValue {
  startAt: number;
  endAt: number;
  label: string;
  byDriver: Map<string, ActivityValue>;
}

function seriesBins(range: UsageMeterRange, now: number): SeriesBin[] {
  const bin = (startAt: number, endAt: number, label: string): SeriesBin => ({
    ...activityValue(), startAt, endAt, label, byDriver: new Map(),
  });
  if (range === "24h") {
    // Use 24 elapsed hours, including both sides of a daylight-saving transition.
    return Array.from({ length: 24 }, (_, i) => {
      const start = now - (24 - i) * HOUR;
      return bin(start, start + HOUR, new Date(start).toISOString().slice(0, 13) + ":00");
    });
  }
  const weekly = range === "all";
  const count = range === "7d" ? 7 : range === "30d" ? 30 : 26;
  const daysPerBin = weekly ? 7 : 1;
  const daysSinceMonday = weekly ? (new Date(now).getDay() + 6) % 7 : 0;
  return Array.from({ length: count }, (_, i) => {
    const offset = (i - count + 1) * daysPerBin - daysSinceMonday;
    const start = localDayStart(now, offset);
    return bin(start, localDayStart(now, offset + daysPerBin), new Date(start).toLocaleDateString("sv-SE"));
  });
}

function addToSeries(bins: SeriesBin[], driverId: string, at: number, value: UsageValue): void {
  const bin = bins.findLast(({ startAt }) => at >= startAt);
  if (!bin || !value.tokens) return;
  const driver = bin.byDriver.get(driverId) ?? activityValue();
  bin.byDriver.set(driverId, driver);
  addValue(driver, value);
  addValue(bin, value);
}

function windowMeter(
  { id, windowMs }: (typeof WINDOWS)[number], activity: WindowActivity, now: number, budget: number | undefined, rateLimited: boolean,
): UsageWindowMeter {
  const { tokens, turns, apiEquivalentUsd } = activity;
  const startedAt = activity.startedAt ?? now;
  const budgetTokens = budget !== undefined && Number.isFinite(budget) && budget > 0 ? budget : null;
  const usedPercent = rateLimited ? 100 : budgetTokens === null ? null : Math.max(0, Math.min(100, 100 * (tokens / budgetTokens)));
  const elapsedPercent = 100 * ((now - startedAt) / windowMs);
  const pace = usedPercent === null ? null : usedPercent > elapsedPercent + 8 ? "ahead" : usedPercent < elapsedPercent - 8 ? "under" : "on";
  return {
    id, windowMs, startedAt, resetsAt: startedAt + windowMs, tokens, turns, apiEquivalentUsd, budgetTokens,
    usedPercent, remainingPercent: usedPercent === null ? null : 100 - usedPercent, elapsedPercent, pace, rateLimited,
  };
}

export function buildUsageMeterReport({ store, drivers, acpSessions, range, now, budgets }: MeterOptions): UsageMeterReport {
  const bins = seriesBins(range, now);
  const rangeStart = range === "all" ? -Infinity : bins[0].startAt;
  const todayStart = now - DAY;
  const summary = breakdown();
  const today = activityValue();
  const messages = new Set<string>();
  const activeDays = new Set<number>();
  let firstActivityAt = Infinity;
  const providers = new Map<string, ProviderActivity>();
  function providerFor(driverId: string): ProviderActivity {
    let provider = providers.get(driverId);
    if (!provider) {
      provider = {
        totals: breakdown(), models: new Map(), lastActiveAt: null, rateLimited: false,
        windows: WINDOWS.map(() => ({ ...activityValue(), startedAt: null, turns: 0 })),
      };
      providers.set(driverId, provider);
    }
    return provider;
  }
  function record({ driverId, threadId }: UsageRun, at: number, modelId: string | null, activity: Activity): void {
    const provider = providerFor(driverId);
    provider.lastActiveAt = Math.max(provider.lastActiveAt ?? at, at);
    firstActivityAt = Math.min(firstActivityAt, at);
    for (const [index, window] of provider.windows.entries()) {
      if (at <= now - WINDOWS[index].windowMs) continue;
      window.startedAt = Math.min(window.startedAt ?? at, at);
      if (activity.type === "turn") window.turns++;
      if (activity.type === "usage") addValue(window, activity.value);
    }
    if (activity.type === "usage" && at >= todayStart) addValue(today, activity.value);
    if (at < rangeStart) return;
    activeDays.add(localDayStart(at));
    if (activity.type === "message") messages.add(activity.id);
    if (activity.type === "usage") addToSeries(bins, driverId, at, activity.value);
    const key = modelId ?? "";
    const model = provider.models.get(key) ?? breakdown();
    provider.models.set(key, model);
    addActivity(summary, threadId, activity);
    addActivity(provider.totals, threadId, activity);
    addActivity(model, threadId, activity);
  }

  const failureSince = now - WINDOWS[0].windowMs;
  const data = store.externalUsageData(now, failureSince);
  const runs = new Map(data.runs.map((run) => [run.id, run]));
  for (const run of runs.values()) record(run, run.startedAt, run.modelId, { type: "turn" });

  let previousThread: string | undefined;
  let previousUsage = emptyUsage();
  for (const { threadId, at, event } of data.usage) {
    const before = threadId === previousThread ? previousUsage : emptyUsage();
    previousThread = threadId;
    previousUsage = event.usage;
    const run = runs.get(event.runId);
    if (run?.threadId !== threadId) continue;
    const delta = event.delta ?? legacyDelta(event.usage, before, run.driverId);
    const modelId = delta.modelId ?? run.modelId;
    record(run, at, modelId, { type: "usage", value: usageValue(delta, modelId) });
  }
  for (const { threadId, at, event } of data.received) {
    const run = runs.get(event.runId);
    if (run?.threadId === threadId) record(run, at, run.modelId, { type: "message", id: event.messageId });
  }

  // This branch persists classified failures with the run's completion event.
  const latest = new Map<string, { at: number; kind?: string }>();
  // A newer successful turn on any thread of the same driver shows that its limit has lifted.
  const lastSuccess = new Map<string, number>();
  for (const { threadId, at, event } of data.finished) {
    const run = runs.get(event.runId);
    if (run?.threadId !== threadId) continue;
    latest.set(threadId, { at, kind: event.failure?.kind });
    if (event.status === "done") lastSuccess.set(run.driverId, Math.max(lastSuccess.get(run.driverId) ?? at, at));
  }
  for (const { id, driverId } of data.threads) {
    const recorded = latest.get(id);
    const live = acpSessions?.get(id);
    const liveAt = live?.lastError?.at ?? live?.updatedAt;
    const failure = live?.lastError !== undefined && liveAt !== undefined && liveAt <= now && (!recorded || liveAt >= recorded.at)
      ? { at: liveAt, kind: live.lastError?.kind }
      : recorded;
    if (!failure || failure.at <= failureSince || (failure.kind !== "usage-limit" && failure.kind !== "usage_limit")) continue;
    if ((lastSuccess.get(driverId) ?? -Infinity) > failure.at) continue;
    const provider = providerFor(driverId);
    provider.rateLimited = true;
    provider.lastActiveAt = Math.max(provider.lastActiveAt ?? failure.at, failure.at);
    for (const window of provider.windows) window.startedAt = Math.min(window.startedAt ?? failure.at, failure.at);
  }

  const enabled = new Set(store.settings().enabledExternalDrivers ?? []);
  const listings = new Map(drivers.listings().filter(({ kind }) => kind !== "direct").map((driver) => [driver.id, driver]));
  for (const [id, driver] of listings) {
    if (driver.availability?.installed || enabled.has(id)) providerFor(id);
  }

  const providerMeters: UsageProviderMeter[] = [];
  const models: UsageModelBreakdown[] = [];
  for (const [driverId, { totals, windows, lastActiveAt, rateLimited, models: driverModels }] of providers) {
    const listing = listings.get(driverId);
    const name = listing?.name ?? driverId;
    const installed = listing?.availability?.installed ?? false;
    const budget = budgets?.[driverId];
    providerMeters.push({
      ...describe(totals), driverId, name, installed, ready: installed && listing?.availability?.authState === "ready",
      cacheHitRatio: cacheHitRatio(totals), share: summary.tokens ? totals.tokens / summary.tokens : 0, lastActiveAt,
      windows: WINDOWS.map((window, index) => windowMeter(window, windows[index], now, budget?.[window.budgetKey], window.id === "5h" && rateLimited)),
    });
    for (const [modelId, model] of driverModels) {
      models.push({ ...describe(model), modelId, driverId, driverName: name });
    }
  }

  const { tokens, ...totals } = describe(summary);
  const series: UsageSeriesBucket[] = bins
    .filter(({ endAt }) => range !== "all" || endAt > firstActivityAt)
    .map(({ startAt, endAt, label, tokens, apiEquivalentUsd, byDriver }) => ({
      startAt, endAt, label, totalTokens: tokens, apiEquivalentUsd, byDriver: Object.fromEntries(byDriver),
    }));
  return {
    range, generatedAt: now, pricingVersion: PRICING_VERSION,
    summary: {
      ...totals, totalTokens: tokens, cacheHitRatio: cacheHitRatio(summary), messages: messages.size,
      activeDays: activeDays.size, pricedTokenShare: tokens ? summary.pricedTokens / tokens : 1,
    },
    todayTokens: today.tokens, todayApiEquivalentUsd: today.apiEquivalentUsd,
    providers: providerMeters.sort((a, b) => b.tokens - a.tokens || Number(b.ready) - Number(a.ready) || a.name.localeCompare(b.name)),
    models: models.sort((a, b) => b.tokens - a.tokens || a.driverId.localeCompare(b.driverId) || a.modelId.localeCompare(b.modelId)),
    series,
  };
}
