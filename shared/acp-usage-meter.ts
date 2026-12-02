export type UsageMeterRange = "24h" | "7d" | "30d" | "all";
export type UsagePace = "under" | "on" | "ahead";

export interface UsageWindowMeter {
  id: "5h" | "7d";
  windowMs: number;
  startedAt: number;
  resetsAt: number;
  tokens: number;
  turns: number;
  apiEquivalentUsd: number | null;
  /** Personal reference target in tokens, when configured. */
  budgetTokens: number | null;
  usedPercent: number | null;
  remainingPercent: number | null;
  elapsedPercent: number;
  pace: UsagePace | null;
  rateLimited: boolean;
}

export interface UsageProviderMeter {
  driverId: string;
  name: string;
  installed: boolean;
  ready: boolean;
  tokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheHitRatio: number;
  sessions: number;
  turns: number;
  apiEquivalentUsd: number | null;
  reportedCostUsd: number | null;
  share: number;
  /** Always ordered 5h, then 7d. */
  windows: UsageWindowMeter[];
  /** Most recent activity across the available history. */
  lastActiveAt: number | null;
}

export interface UsageModelBreakdown {
  modelId: string;
  driverId: string;
  driverName: string;
  tokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  sessions: number;
  turns: number;
  apiEquivalentUsd: number | null;
  reportedCostUsd: number | null;
}

export interface UsageSeriesBucket {
  startAt: number;
  endAt: number;
  label: string;
  totalTokens: number;
  apiEquivalentUsd: number | null;
  byDriver: Record<string, { tokens: number; apiEquivalentUsd: number | null }>;
}

export interface UsageMeterReport {
  range: UsageMeterRange;
  generatedAt: number;
  pricingVersion: string;
  summary: {
    totalTokens: number;
    uncachedInputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    cacheHitRatio: number;
    sessions: number;
    turns: number;
    messages: number;
    activeDays: number;
    apiEquivalentUsd: number | null;
    reportedCostUsd: number | null;
    pricedTokenShare: number;
  };
  /** Rolling 24-hour total, independent of the selected range. */
  todayTokens: number;
  todayApiEquivalentUsd: number | null;
  providers: UsageProviderMeter[];
  models: UsageModelBreakdown[];
  /** Hourly for 24h, daily for 7d and 30d, and up to 26 weeks for all. */
  series: UsageSeriesBucket[];
}
