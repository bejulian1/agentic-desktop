import { createSignal } from "solid-js";
import type { ProviderConfig, ProviderPreset } from "../../../shared/protocol";
import { get } from "../lib/api";

// Older connections have no saved preset ID. Prefer the provider's name when multiple
// installations share a URL (common with local servers), otherwise match only a unique URL.
export function savedPreset(provider: ProviderConfig, presets: readonly ProviderPreset[]): ProviderPreset | undefined {
  if (provider.presetId) return presets.find((preset) => preset.id === provider.presetId);
  const candidates = presets.filter((preset) => preset.id !== "custom" && preset.kind === provider.kind);
  const named = candidates.find((preset) => preset.name === provider.name);
  if (named) return named;
  const matches = candidates.filter((preset) => !!preset.baseUrl && preset.baseUrl === provider.baseUrl);
  return matches.length === 1 ? matches[0] : undefined;
}

// The catalogue, fetched once the first time something needs to know which providers need a key.
const [presets, setPresets] = createSignal<readonly ProviderPreset[] | null>(null);
let loading: Promise<void> | null = null;
export function loadProviderPresets(): void {
  loading ??= get<ProviderPreset[]>("/api/provider-presets").then((list) => { setPresets(list); }, () => { loading = null; });
}

// True when the provider cannot answer without a key and has none: no saved key and no key in
// its environment variable. Local servers and the demo model never need one; a custom
// OpenAI-compatible server may well run without one, so only what is known is marked.
export function providerNeedsKey(provider: ProviderConfig | undefined, list: readonly ProviderPreset[] | null = presets()): boolean {
  if (!provider || provider.kind === "mock" || provider.localKind || provider.hasKey) return false;
  const preset = list ? savedPreset(provider, list) : undefined;
  if (preset) return preset.keyRequired && !preset.local && preset.category !== "local";
  return provider.kind === "anthropic";
}
