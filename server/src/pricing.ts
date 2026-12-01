// API-equivalent prices for the Bruk tab (ACP / Pi): what the same tokens would cost at a provider's
// standard text API rates. External agents often run on a subscription, so this is a comparison
// value, never a bill. USD per 1M tokens; null where the provider has no such price.
import type { DriverUsageDelta } from "../../shared/protocol.ts";

export const PRICING_VERSION = "2026-12-01";

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number | null;
  cacheWrite: number | null;
}

const PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "gpt-5.3-codex": { input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: null },
  "gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15, cacheWrite: null },
  "gemini-3.1-pro-preview": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: null },
  "gemini-2.5-flash": { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: null },
};

// Short names agents report for the same model. "default" and long-context variants such as
// "sonnet[1m]" stay unpriced: their rate is not known from the name.
const ALIASES: Record<string, string> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-4-5",
  "claude-opus-5.5": "claude-opus-5-5",
  "claude-sonnet-5.5": "claude-sonnet-5-5",
  "claude-opus-4.6": "claude-opus-4-6",
  "claude-sonnet-4.6": "claude-sonnet-4-6",
  "claude-haiku-4.5": "claude-haiku-4-5",
};

// A dated snapshot of a catalog model costs the same: claude-haiku-4-5-20251001, model@20251001.
const SNAPSHOT = /(?:[-@]\d{8}|-\d{4}-\d{2}-\d{2}|-latest)$/;

/** The catalog id for a reported model id, or null when it has no known price. */
export function pricedModel(modelId: string | null | undefined): string | null {
  if (!modelId) return null;
  // Pi and OpenCode report provider/model; Bedrock style ids carry a vendor prefix.
  let id = modelId.trim().toLowerCase().split("/").at(-1)!.replace(/^(?:anthropic|openai|google)\./, "");
  if (PRICES[id]) return id;
  if (ALIASES[id]) return ALIASES[id];
  id = id.replace(SNAPSHOT, "");
  return PRICES[id] ? id : ALIASES[id] ?? null;
}

export function priceFor(modelId: string | null | undefined): ModelPrice | null {
  const id = pricedModel(modelId);
  return id ? PRICES[id] : null;
}

/** USD for the tokens of one step that have a price, and how many tokens had none. */
export function apiEquivalent(delta: Pick<DriverUsageDelta, "modelId" | "uncachedInputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">): { usd: number; pricedTokens: number; unpricedTokens: number } {
  const price = priceFor(delta.modelId);
  const parts: Array<[number, number | null | undefined]> = [
    [delta.uncachedInputTokens, price?.input],
    [delta.outputTokens, price?.output],
    [delta.cacheReadTokens ?? 0, price?.cacheRead],
    [delta.cacheWriteTokens ?? 0, price?.cacheWrite],
  ];
  let usd = 0, pricedTokens = 0, unpricedTokens = 0;
  for (const [tokens, rate] of parts) {
    if (tokens <= 0) continue;
    if (rate === null || rate === undefined) unpricedTokens += tokens;
    else {
      pricedTokens += tokens;
      usd += tokens * rate / 1_000_000;
    }
  }
  return { usd, pricedTokens, unpricedTokens };
}
