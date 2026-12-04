import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { aggregateProviderShares, type ApiProviderShare } from "../src/state/api-profile-usage.ts";

type ProviderBrand = ApiProviderShare["family"];

const resolveFamily = ({ modelId }: { modelId: string }) => ({
  family: modelId.split("/")[0] as ProviderBrand,
  label: modelId.split("/")[0],
});

test("groups models by provider family, counts them and sorts by total tokens", () => {
  const models = [
    { modelId: "openai/mini", name: "A", tokens: 700 },
    { modelId: "anthropic/opus", name: "B", tokens: 250 },
    { modelId: "anthropic/sonnet", name: "C", tokens: 800 },
    { modelId: "anthropic/haiku", name: "D", tokens: 0 },
  ] as const;
  const shares = aggregateProviderShares(models, resolveFamily);
  assert.deepEqual(shares, [
    { family: "anthropic", label: "anthropic", tokens: 1050, share: 0.6, color: "#D97757", models: 3 },
    { family: "openai", label: "openai", tokens: 700, share: 0.4, color: "#10A37F", models: 1 },
  ]);
});

test("uses the supplied resolver for model labels and opaque ids", () => {
  const shares = aggregateProviderShares([{ modelId: "1", name: "Gemini Flash", tokens: 32 }], ({ modelId, name }) => {
    assert.equal(modelId, "1");
    assert.equal(name, "Gemini Flash");
    return { family: "google", label: "Google" };
  });
  assert.deepEqual(shares, [
    { family: "google", label: "Google", tokens: 32, share: 1, color: "#4285F4", models: 1 },
  ]);
});

test("omits providers with a nonpositive total and normalizes the remaining shares", () => {
  const shares = aggregateProviderShares([
    { modelId: "openai/mini", name: "A", tokens: 3 },
    { modelId: "google/flash", name: "B", tokens: 0 },
    { modelId: "anthropic/opus", name: "C", tokens: -5 },
  ], resolveFamily);
  assert.deepEqual(shares.map(({ family, share }) => [family, share]), [["openai", 1]]);
  assert.deepEqual(aggregateProviderShares([], resolveFamily), []);
  assert.deepEqual(aggregateProviderShares([{ modelId: "demo/mock", name: "Mock", tokens: 0 }], resolveFamily), []);
});

test("uses a slate fallback and floors the denominator at one token", () => {
  const shares = aggregateProviderShares([{ modelId: "custom/model", name: "Test", tokens: 0.5 }], resolveFamily);
  assert.deepEqual(shares, [
    { family: "custom", label: "custom", tokens: 0.5, share: 0.5, color: "#64748B", models: 1 },
  ]);
});

test("matches the ProviderIcon accent palette without loading JSX in Node", async () => {
  // One palette: ProviderIcon re-exports the plain module that the usage view reads.
  const source = readFileSync(new URL("../src/ui/ProviderIcon.tsx", import.meta.url), "utf8");
  assert.match(source, /import \{ BRAND_ACCENT_COLORS[^}]*\} from "\.\.\/state\/provider-brands"/);
  assert.match(source, /export \{ BRAND_ACCENT_COLORS/);
  const { BRAND_ACCENT_COLORS } = await import("../src/state/provider-brands.ts");
  const expected: Record<string, string> = { ...BRAND_ACCENT_COLORS };
  assert.ok(Object.keys(expected).length > 0);
  const shares = aggregateProviderShares(Object.keys(expected).map((family) => ({
    modelId: family, name: family, tokens: 1,
  })), resolveFamily);
  assert.deepEqual(Object.fromEntries(shares.map(({ family, color }) => [family, color])), expected);
});
