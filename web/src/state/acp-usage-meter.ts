import { batch, createSignal, untrack } from "solid-js";
import type { UsageMeterRange, UsageMeterReport, UsageWindowMeter } from "../../../shared/acp-usage-meter.ts";
import { get } from "../lib/api.ts";
import { t } from "../lib/i18n.ts";
import { runsFinished } from "./home.ts";

type UsageBudget = { window5hTokens?: number; window7dTokens?: number };
const BUDGETS_KEY = "ad-acp-usage-budgets";

const validBudget = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function loadBudgets(): Map<string, UsageBudget> {
  const budgets = new Map<string, UsageBudget>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(BUDGETS_KEY) ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return budgets;
    for (const [driverId, budget] of Object.entries(saved)) {
      if (!budget || typeof budget !== "object") continue;
      const window5hTokens = validBudget(budget.window5hTokens) ? budget.window5hTokens : undefined;
      const window7dTokens = validBudget(budget.window7dTokens) ? budget.window7dTokens : undefined;
      if (window5hTokens || window7dTokens) budgets.set(driverId, { window5hTokens, window7dTokens });
    }
  } catch { /* A missing or unavailable local store leaves the reference targets empty. */ }
  return budgets;
}

const [budgets, setBudgets] = createSignal(loadBudgets());

export function localUsageBudget(driverId: string): UsageBudget | undefined {
  return budgets().get(driverId);
}

export function setLocalUsageBudget(driverId: string, budget: UsageBudget): void {
  const next = new Map(untrack(budgets));
  const window5hTokens = validBudget(budget.window5hTokens) ? budget.window5hTokens : undefined;
  const window7dTokens = validBudget(budget.window7dTokens) ? budget.window7dTokens : undefined;
  if (window5hTokens || window7dTokens) next.set(driverId, { window5hTokens, window7dTokens });
  else next.delete(driverId);
  setBudgets(next);
  try { localStorage.setItem(BUDGETS_KEY, JSON.stringify(Object.fromEntries(next))); } catch { /* Keep using the in-memory targets. */ }
}

export function parseUsageBudget(input: string): number | null {
  const match = /^(\d+(?:[.,]\d+)?)\s*([km])?$/i.exec(input.trim());
  if (!match) return null;
  const suffix = match[2]?.toLowerCase();
  const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  const tokens = Math.round(Number(match[1].replace(",", ".")) * multiplier);
  return validBudget(tokens) ? tokens : null;
}

export function applyLocalBudget(window: UsageWindowMeter, budgetTokens: number | null): UsageWindowMeter {
  if (window.rateLimited) return { ...window, usedPercent: 100, remainingPercent: 0, pace: "ahead" };
  if (window.budgetTokens !== null || !budgetTokens || budgetTokens <= 0) return window;
  const usedPercent = Math.min(100, Math.round((window.tokens / budgetTokens) * 100));
  const pace = usedPercent > window.elapsedPercent + 8 ? "ahead" : usedPercent < window.elapsedPercent - 8 ? "under" : "on";
  return { ...window, usedPercent, remainingPercent: Math.max(0, 100 - usedPercent), pace };
}

export function formatResetCountdown(resetsAt: number, now = Date.now()): string {
  const totalMinutes = Math.floor((resetsAt - now) / 60_000);
  if (totalMinutes < 1) return t("Nullstilles snart");
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours >= 24) return t("Nullstilles om {days} d {hours} t", { days: Math.floor(totalHours / 24), hours: totalHours % 24 });
  if (totalHours >= 1) return t("Nullstilles om {hours} t {minutes} min", { hours: totalHours, minutes: totalMinutes % 60 });
  return t("Nullstilles om {minutes} min", { minutes: totalMinutes });
}

const AXIS_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 10];

/**
 * The top of the chart's value axis. The axis has four equal steps, so the top is four times a
 * round step: every gridline then reads as a round number (0, 1, 2, 3, 4 mill.) instead of a
 * rounded one (2,25 shown as «2,3 mill.»). Token counts get whole steps.
 */
export function chartAxisMaximum(peak: number, whole = false): number {
  if (!(peak > 0)) return whole ? 4 : 1;
  const quarter = peak / 4;
  const scale = 10 ** Math.floor(Math.log10(quarter));
  const step = (AXIS_STEPS.find((candidate) => candidate * scale >= quarter * (1 - 1e-9)) ?? 10) * scale;
  return 4 * (whole ? Math.max(1, Math.ceil(step)) : step);
}

const driverColors = new Map([
  ["acp:claude-code", "#D97757"],
  ["acp:codex", "#10A37F"],
  ["acp:gemini", "#4285F4"],
  ["acp:opencode", "#06B6D4"],
  ["pi", "#8B5CF6"],
  ["acp:cursor", "#64748B"],
  ["acp:copilot", "#3B82F6"],
  ["acp:kiro", "#7C3AED"],
  ["acp:antigravity", "#1A73E8"],
  ["acp:goose", "#2563EB"],
  ["acp:qwen-code", "#615CED"],
  ["acp:mistral-vibe", "#FF8205"],
  ["acp:auggie", "#7351D8"],
  ["acp:cline", "#1286A8"],
  ["acp:kilo", "#C69800"],
  ["acp:junie", "#249E3C"],
  ["acp:kimi-code", "#1783FF"],
]);
const fallbackColors = ["#0D9488", "#BE185D", "#A16207", "#4D7C0F", "#C2410C", "#0369A1", "#9333EA", "#B91C1C"];

export function driverAccentColor(driverId: string): string {
  const color = driverColors.get(driverId);
  if (color) return color;
  let hash = 0;
  for (let i = 0; i < driverId.length; i++) hash = (Math.imul(hash, 31) + driverId.charCodeAt(i)) | 0;
  return fallbackColors[(hash >>> 0) % fallbackColors.length];
}

type RangeState = { report?: UsageMeterReport; loading: boolean; error?: string };
type UsageRequest = { run: number; promise: Promise<void> };
const [ranges, setRanges] = createSignal<Partial<Record<UsageMeterRange, RangeState>>>({});
const [latestReport, setLatestReport] = createSignal<UsageMeterReport>();
export const [usageRange, setUsageRange] = createSignal<UsageMeterRange>("7d");
export const usageReport = () => ranges()[usageRange()]?.report;
export const usageLoading = () => ranges()[usageRange()]?.loading ?? false;
export const usageError = () => ranges()[usageRange()]?.error;

const pending = new Map<UsageMeterRange, UsageRequest>();
let requestId = 0;
let latestAccepted = 0;
let lastSuccessfulRun: number | undefined;

function updateRange(range: UsageMeterRange, state: Partial<RangeState>): void {
  setRanges((previous) => ({ ...previous, [range]: { loading: false, ...previous[range], ...state } }));
}

export function refreshUsageMeter(range = untrack(usageRange)): Promise<void> {
  const run = untrack(runsFinished);
  const previous = pending.get(range);
  if (previous?.run === run) return previous.promise;

  const id = ++requestId;
  const promise = get<UsageMeterReport>(`/api/acp/usage-meter?range=${range}`).then((report) => {
    if (pending.get(range)?.promise !== promise) return;
    if (report?.range !== range) throw new Error(t("Kunne ikke hente bruksdata."));
    pending.delete(range);
    batch(() => {
      updateRange(range, { report, loading: false });
      if (id < latestAccepted) return;
      latestAccepted = id;
      lastSuccessfulRun = run;
      setLatestReport(report);
    });
  }).catch((error: unknown) => {
    if (pending.get(range)?.promise !== promise) return;
    pending.delete(range);
    updateRange(range, { loading: false, error: error instanceof Error && error.message ? error.message : t("Kunne ikke hente bruksdata.") });
  });
  pending.set(range, { run, promise });
  updateRange(range, { loading: true, error: undefined });
  return promise;
}

let sidebarRequestedRun: number | undefined;

export function todayUsageSummary() {
  const run = runsFinished();
  if (sidebarRequestedRun !== run) {
    sidebarRequestedRun = run;
    // Let the page's effect start its selected range first. Every range carries the same 24-hour summary.
    queueMicrotask(() => {
      if (run !== untrack(runsFinished) || lastSuccessfulRun === run) return;
      if ([...pending.values()].some((request) => request.run === run)) return;
      void refreshUsageMeter("24h");
    });
  }
  const report = latestReport() ?? usageReport();
  return {
    tokens: report?.todayTokens,
    apiEquivalentUsd: report?.todayApiEquivalentUsd,
    rateLimited: report?.providers.some((provider) => provider.windows.some((window) => window.rateLimited)) ?? false,
  };
}
