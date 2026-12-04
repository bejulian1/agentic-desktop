import { type ProviderPreset } from "../../../shared/protocol.ts";

export function splitDirectPresets(presets: readonly ProviderPreset[], promotedIds: ReadonlySet<string>) {
  const primary: ProviderPreset[] = [];
  const promoted: ProviderPreset[] = [];
  const extra: ProviderPreset[] = [];
  const seen = new Set<string>();
  let custom: ProviderPreset | undefined;

  for (const preset of presets) {
    if (seen.has(preset.id)) continue;
    seen.add(preset.id);
    if (preset.id === "custom") custom = preset;
    else if (preset.tier === "primary") primary.push(preset);
    else if (promotedIds.has(preset.id)) promoted.push(preset);
    else extra.push(preset);
  }
  return { primary: [...primary, ...promoted], extra, custom };
}
