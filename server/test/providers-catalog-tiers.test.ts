// Wave 6: six primary Direct API presets ahead of the extras, three new verified presets, and the
// built-in ACP agents from the official ACP Registry with a setup plan each.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PRIMARY_ACP_DRIVER_IDS, type DriverListing, type ProviderPreset } from "../../shared/protocol.ts";
import { BUILT_IN_ACP_ADAPTERS } from "../src/drivers/acp/catalog.ts";
import { installCommand, SETUP_PLANS } from "../src/drivers/setup.ts";
import { PRIMARY_PROVIDER_PRESET_IDS, PROVIDER_PRESETS, providerPreset } from "../src/providers/presets.ts";
import { startHarness, tempDir } from "./helpers.ts";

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

test("all sixteen ACP adapters and Pi have a setup plan, and the six primary ACP agents are built in", async (t) => {
  const ids = BUILT_IN_ACP_ADAPTERS.map(({ id }) => id);
  assert.equal(ids.length, 16);
  assert.equal(new Set(ids).size, ids.length, "no duplicate adapter IDs");
  assert.deepEqual(ids.slice(8), [
    "acp:goose", "acp:qwen-code", "acp:mistral-vibe", "acp:auggie", "acp:cline", "acp:kilo", "acp:junie", "acp:kimi-code",
  ]);
  assert.deepEqual(Object.keys(SETUP_PLANS).sort(), [...ids, "pi"].sort());
  for (const [id, plan] of Object.entries(SETUP_PLANS)) {
    assert.equal(plan.id, id);
    // A managed install is found under the prefix named after the command the driver starts.
    const adapter = BUILT_IN_ACP_ADAPTERS.find((entry) => entry.id === id);
    if (adapter && plan.packages.length && !plan.adapter) assert.equal(plan.prefix, adapter.command, id);
  }

  assert.equal(PRIMARY_ACP_DRIVER_IDS.length, 6);
  assert.ok(PRIMARY_ACP_DRIVER_IDS.every((id) => ids.includes(id)));
  assert.deepEqual(ids.slice(0, 6), [...PRIMARY_ACP_DRIVER_IDS]);

  const adapter = (id: string) => BUILT_IN_ACP_ADAPTERS.find((entry) => entry.id === id)!;
  assert.deepEqual([adapter("acp:kilo").command, adapter("acp:kilo").fallbackCommands, adapter("acp:kilo").args], ["kilo", ["kilocode"], ["acp"]]);
  assert.deepEqual([adapter("acp:mistral-vibe").command, adapter("acp:mistral-vibe").args], ["vibe-acp", undefined]);
  assert.deepEqual(adapter("acp:junie").args, ["--acp=true"]);
  assert.ok(ids.slice(8).every((id) => adapter(id).verifySession === false && adapter(id).authHint));

  // npm packages install into the app's prefix; native installers are only displayed.
  assert.equal(installCommand(SETUP_PLANS["acp:qwen-code"]), "npm install -g @qwen-code/qwen-code");
  assert.equal(installCommand(SETUP_PLANS["acp:kimi-code"]), "npm install -g @moonshot-ai/kimi-code");
  for (const id of ["acp:goose", "acp:mistral-vibe", "acp:junie", "acp:antigravity", "acp:cursor", "acp:kiro"]) {
    assert.deepEqual(SETUP_PLANS[id].packages, [], id);
    assert.ok(SETUP_PLANS[id].customInstallCommand, id);
  }

  const h = await startHarness(t, { driverSetupEnv: () => ({ HOME: tempDir(t), PATH: tempDir(t) }) });
  const listed = await h.api<DriverListing[]>("GET", "/api/drivers");
  for (const id of [...ids, "pi"]) assert.ok(listed.some((driver) => driver.id === id), id);
  assert.equal(listed.find(({ id }) => id === "acp:qwen-code")?.name, "Qwen Code");
});
