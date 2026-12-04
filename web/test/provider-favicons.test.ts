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
    assert.match(svg, /width="16" height="16"/, brand);
    assert.match(svg, /viewBox="0 0 (?:16 16|24 24)"/, brand);
    assert.equal(apiProviderColor(brand as ApiProviderShare["family"]), color, brand);
  }
});

test("official marks are bundled, and two copies of a gradient mark never share an id", () => {
  for (const brand of ["anthropic", "openai", "google", "openrouter", "xai", "ollama", "deepseek", "meta"]) {
    const svg = renderToString(() => ProviderIcon({ brand, size: 16 }));
    assert.match(svg, /viewBox="0 0 24 24"/, `${brand} uses its official 24px mark`);
    assert.doesNotMatch(svg, /https?:\/\//, `${brand} loads nothing from the network`);
  }
  const ids = (svg: string) => [...svg.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  // Two copies on one page.
  const all = ids(renderToString(() => [ProviderIcon({ brand: "google", size: 16 }), ProviderIcon({ brand: "google", size: 16 })]));
  assert.ok(all.length >= 2, "the Gemini mark has its gradient");
  assert.equal(new Set(all).size, all.length, all.join());
  assert.ok(all.every((id) => !id.includes("__UID__")));
});

test("catalog presets and local servers resolve to their own marks", () => {
  const cases = [
    ["ollama", "http://127.0.0.1:11434/v1", "ollama"],
    ["lm-studio", "http://127.0.0.1:1234/v1", "lmstudio"],
    ["bedrock", "", "bedrock"],
    ["azure-openai", "", "azure"],
    ["zai", "https://api.z.ai/api/paas/v4", "zai"],
    ["deepinfra", "https://api.deepinfra.com/v1/openai", "deepinfra"],
    ["docker-model-runner", "http://127.0.0.1:12434/engines/v1", "docker"],
  ] as const;
  for (const [presetId, baseUrl, brand] of cases) {
    assert.equal(providerBrand({ kind: "openai-compatible", name: "API", presetId, baseUrl }), brand, presetId);
  }
});
