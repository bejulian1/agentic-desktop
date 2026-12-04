import assert from "node:assert/strict";
import { test } from "node:test";
import { type ProviderPreset } from "../../shared/protocol.ts";
import { splitDirectPresets } from "../src/state/provider-tiers.ts";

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
