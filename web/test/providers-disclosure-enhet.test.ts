import assert from "node:assert/strict";
import { test } from "node:test";
import { PRIMARY_ACP_DRIVER_IDS, type DriverAuthState, type DriverListing, type ProviderPreset } from "../../shared/protocol.ts";
import { splitAcpDrivers, splitDirectPresets } from "../src/state/provider-tiers.ts";

const ids = (entries: readonly { id: string }[]) => entries.map(({ id }) => id);

function preset(id: string, tier?: ProviderPreset["tier"]): ProviderPreset {
  return { id, name: id, tier, kind: "openai-compatible", baseUrl: "", keyRequired: false, checked: true };
}

test("Direct API shows the six primaries before connected and detected presets", () => {
  const primaryIds = ["anthropic", "openai", "gemini", "openrouter", "xai", "ollama"];
  const primaryPresets = primaryIds.map((id) => preset(id, "primary"));
  const connected = preset("groq", "extra");
  const detected = preset("vllm", "extra");
  const custom = preset("custom");
  const { primary, extra, custom: customPreset } = splitDirectPresets([
    connected, preset("perplexity", "extra"), custom, ...primaryPresets, detected, preset("legacy"),
    primaryPresets[0], connected, preset("perplexity", "extra"), custom,
  ], new Set(["groq", "vllm", "openai", "custom", "unknown"]));

  assert.deepEqual(ids(primary), [...primaryIds, "groq", "vllm"]);
  assert.deepEqual(ids(extra), ["perplexity", "legacy"]);
  assert.equal(customPreset, custom);
});

test("Direct API accepts an empty catalog without a custom preset", () => {
  assert.deepEqual(splitDirectPresets([], new Set()), { primary: [], extra: [], custom: undefined });
});

function driver(id: string, authState?: DriverAuthState, installed = false): DriverListing {
  const listing = {
    id,
    name: id,
    kind: id === "pi" ? "pi" as const : "acp" as const,
    capabilities: { streaming: true, thinking: false, planMode: false, steer: false, resumeSession: false, mcpForwarding: false, multiModel: false },
  };
  return { ...listing, availability: authState ? { ...listing, installed, authState, models: [], checkedAt: 0 } : null };
}

test("ACP lists the six official primaries and promotes ready, installed, enabled and focused agents", () => {
  const official = PRIMARY_ACP_DRIVER_IDS.map((id) => driver(id, "not-installed"));
  const ready = driver("acp:goose", "ready");
  const installed = driver("acp:qwen-code", "needs-auth", true);
  const enabled = driver("acp:mistral-vibe", "not-installed");
  const focused = driver("acp:kimi-code");
  const extraAgent = driver("acp:kilo", "not-installed");
  const { primary, extra } = splitAcpDrivers([
    extraAgent, ...official, ready, installed, enabled, focused, driver("pi"), official[0], extraAgent,
  ], new Set([enabled.id, focused.id, official[1].id, "acp:unknown"]));

  assert.deepEqual(ids(primary), [...PRIMARY_ACP_DRIVER_IDS, ready.id, installed.id, enabled.id, focused.id]);
  assert.deepEqual(ids(extra), [extraAgent.id, "pi"]);
});
