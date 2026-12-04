import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";
import { providerMonogram } from "../src/state/provider-brands.ts";
import { apiProviderColor, type ApiProviderShare } from "../src/state/api-profile-usage.ts";

// The Node test tsconfig has JSX disabled. Vite loads the component at runtime.
type Provider = { kind: "openai-compatible"; name: string; presetId?: string; baseUrl?: string };
type BrandExports = {
  BRAND_ACCENT_COLORS: Record<string, string>;
  BRAND_NAMES: Record<string, () => string>;
  ProviderIcon: (props: { brand?: string; provider?: Provider; model?: { model: string; name?: string }; size: number }) => unknown;
  providerBrand: (provider: Provider) => string;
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


test("custom providers share a deterministic, readable badge between the rail and their unknown models", () => {
  for (const [name, baseUrl, letters] of [
    ["abliteration.ai", "https://abliteration.ai/v1", "AB"],
    ["OpenAI Compatible", "https://api.birch.example/openai/v1", "BI"],
    ["North Star", "https://north.example", "NS"],
  ]) {
    const provider: Provider = { kind: "openai-compatible", name, baseUrl };
    const icon = (model?: string) => renderToString(() => ProviderIcon({ provider, model: model ? { model } : undefined, size: 16 }));
    for (const svg of [icon(), icon("abliterated-large")]) {
      assert.ok(svg.includes('data-brand="api"'));
      assert.ok(svg.includes(`aria-label="${name}"`));
      assert.ok(svg.includes(`>${letters}</text>`));
      assert.ok(!svg.includes(baseUrl));
    }
    assert.deepEqual(icon().match(/<rect[^>]+>/)?.[0], icon("abliterated-large").match(/<rect[^>]+>/)?.[0]);
  }
  // Cover every swatch with the last letter varying through consecutive code points.
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const { color } = providerMonogram(letter);
    const [r, g, b] = color.slice(1).match(/../g)!.map((hex) => {
      const component = parseInt(hex, 16) / 255;
      return component <= .04045 ? component / 12.92 : ((component + .055) / 1.055) ** 2.4;
    });
    assert.ok(1.05 / (.2126 * r + .7152 * g + .0722 * b + .05) >= 4.5, color);
  }
});

test("gateway and custom model rows resolve family marks from the model ID, then its name", () => {
  for (const name of ["OpenRouter", "Custom API"]) {
    const provider: Provider = { kind: "openai-compatible", name, baseUrl: "https://gateway.example/v1" };
    for (const [id, label, family] of [
      ["moonshotai/kimi-k2", "GPT alias", "moonshot"], ["deepseek-r1", "", "deepseek"],
      ["default", "Claude Sonnet", "anthropic"], ["gpt-5", "", "openai"], ["o1", "", "openai"],
      ["default", "Reasoning o3-mini", "openai"], ["o4-mini", "", "openai"], ["gemini-3", "", "google"],
      ["qwen3", "", "qwen"], ["mistral-large", "", "mistral"], ["meta-llama/llama-3", "", "meta"],
      ["grok-4", "", "xai"],
    ]) {
      const svg = renderToString(() => ProviderIcon({ provider, model: { model: id, name: label }, size: 16 }));
      assert.ok(svg.includes(`data-brand="${family}"`), id);
      assert.ok(svg.includes('viewBox="0 0 24 24"'), id);
    }
  }
});
