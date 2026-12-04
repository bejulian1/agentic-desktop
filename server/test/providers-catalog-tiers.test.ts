// The primary Direct API presets come first, followed by the rest of the catalog.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProviderPreset } from "../../shared/protocol.ts";
import { PRIMARY_PROVIDER_PRESET_IDS, PROVIDER_PRESETS, providerPreset } from "../src/providers/presets.ts";
import { startHarness } from "./helpers.ts";

test("the six primary Direct API presets come first, then the extras, with Egendefinert last", () => {
  assert.deepEqual(PRIMARY_PROVIDER_PRESET_IDS, ["anthropic", "openai", "gemini", "openrouter", "xai", "ollama"]);
  const ids = PROVIDER_PRESETS.map(({ id }) => id);
  assert.deepEqual(ids.slice(0, 6), [...PRIMARY_PROVIDER_PRESET_IDS]);
  assert.equal(new Set(ids).size, ids.length, "no duplicate preset IDs");
  assert.equal(ids.at(-1), "custom");
  assert.equal(PROVIDER_PRESETS.at(-1)?.tier, undefined);

  const named = PROVIDER_PRESETS.slice(0, -1);
  assert.ok(named.slice(0, 6).every(({ tier }) => tier === "primary"));
  assert.ok(named.slice(6).every(({ tier }) => tier === "extra"));
  assert.ok(named.every(({ checked, beta }) => checked && beta !== true), "every named preset is checked against its docs");

  // The model labs lead the extras, and the local servers close them with LM Studio first.
  assert.deepEqual(ids.slice(6, 16), ["deepseek", "mistral", "groq", "perplexity", "moonshot", "zai", "alibaba", "minimax", "cohere", "cerebras"]);
  const firstLocal = named.findIndex((preset, index) => index >= 6 && preset.category === "local");
  assert.equal(named[firstLocal]?.id, "lm-studio");
  assert.ok(named.slice(firstLocal).every(({ category }) => category === "local"));
});

test("Perplexity, GitHub Models and Venice are verified OpenAI-compatible presets without invented model IDs", async (t) => {
  const expected: Array<Pick<ProviderPreset, "id" | "baseUrl" | "apiKeyEnv" | "modelDiscovery" | "category">> = [
    { id: "perplexity", baseUrl: "https://api.perplexity.ai", apiKeyEnv: "PERPLEXITY_API_KEY", modelDiscovery: "manual", category: "cloud" },
    { id: "github-models", baseUrl: "https://models.github.ai/inference", apiKeyEnv: "GITHUB_TOKEN", modelDiscovery: "manual", category: "gateway" },
    { id: "venice", baseUrl: "https://api.venice.ai/api/v1", apiKeyEnv: "VENICE_API_KEY", modelDiscovery: "auto", category: "cloud" },
  ];
  for (const { id, ...fields } of expected) {
    const preset = providerPreset(id);
    assert.ok(preset, id);
    assert.deepEqual({ baseUrl: preset.baseUrl, apiKeyEnv: preset.apiKeyEnv, modelDiscovery: preset.modelDiscovery, category: preset.category }, fields);
    assert.deepEqual([preset.kind, preset.keyRequired, preset.checked, preset.beta, preset.tier], ["openai-compatible", true, true, undefined, "extra"]);
    assert.ok(preset.docsUrl?.startsWith("https://"), id);
    assert.ok(preset.note, id);
  }

  const h = await startHarness(t);
  const served = await h.api<ProviderPreset[]>("GET", "/api/provider-presets");
  assert.deepEqual(served.map(({ id }) => id), PROVIDER_PRESETS.map(({ id }) => id));
  assert.equal(served.find(({ id }) => id === "anthropic")?.tier, "primary");
  assert.equal(served.find(({ id }) => id === "venice")?.tier, "extra");
});
