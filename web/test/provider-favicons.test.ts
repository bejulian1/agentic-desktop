import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";
import { apiProviderColor, type ApiProviderShare } from "../src/state/api-profile-usage.ts";

// The Node test tsconfig has JSX disabled. Vite loads the component at runtime.
type BrandExports = {
  BRAND_ACCENT_COLORS: Record<string, string>;
  BRAND_NAMES: Record<string, () => string>;
  ProviderIcon: (props: { brand: string; size: number }) => unknown;
  providerBrand: (provider: { kind: "openai-compatible"; name: string; presetId?: string; baseUrl?: string }) => string;
};

const { module: { BRAND_ACCENT_COLORS, BRAND_NAMES, ProviderIcon, providerBrand } } =
  await runnerImport<BrandExports>(
    fileURLToPath(new URL("../src/ui/ProviderIcon.tsx", import.meta.url)),
    { root: fileURLToPath(new URL("../", import.meta.url)), plugins: [solid({ ssr: true })] },
  );

test("resolves Perplexity, GitHub Models and Venice by preset ID or address", () => {
  const providers = [
    ["perplexity", "https://api.perplexity.ai", "perplexity"],
    ["github-models", "https://models.github.ai/inference", "github"],
    ["venice", "https://api.venice.ai/api/v1", "venice"],
  ] as const;
  for (const [presetId, baseUrl, brand] of providers) {
    assert.equal(providerBrand({ kind: "openai-compatible", name: "API", presetId }), brand);
    assert.equal(providerBrand({ kind: "openai-compatible", name: "API", baseUrl }), brand);
    const svg = renderToString(() => ProviderIcon({ brand, size: 16 }));
    assert.ok(svg.includes(`data-brand="${brand}"`), svg);
    assert.doesNotMatch(svg, /fill="#0EA5E9"/);
  }
});

test("defines a hex accent for each provider brand", () => {
  assert.deepEqual(Object.keys(BRAND_ACCENT_COLORS).sort(), Object.keys(BRAND_NAMES).sort());
  for (const accent of Object.values(BRAND_ACCENT_COLORS)) assert.match(accent, /^#[0-9a-f]{6}$/i);
});


test("Direct API marks use the same colors in usage analytics", () => {
  for (const [brand, color] of Object.entries(BRAND_ACCENT_COLORS)) {
    const svg = renderToString(() => ProviderIcon({ brand, size: 16 }));
    assert.ok(svg.includes(`data-brand="${brand}"`), svg);
    assert.ok(svg.includes(`aria-label="${BRAND_NAMES[brand]()}"`), svg);
    assert.ok(svg.includes('width="16" height="16" viewBox="0 0 16 16"'), svg);
    assert.equal(apiProviderColor(brand as ApiProviderShare["family"]), color, brand);
  }
});
