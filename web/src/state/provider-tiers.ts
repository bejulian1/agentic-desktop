import { PRIMARY_ACP_DRIVER_IDS, type DriverListing, type ProviderPreset } from "../../../shared/protocol.ts";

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

const primaryAcpIds = new Set<string>(PRIMARY_ACP_DRIVER_IDS);

export function splitAcpDrivers(drivers: readonly DriverListing[], promotedIds: ReadonlySet<string>) {
  const primary: DriverListing[] = [];
  const extra: DriverListing[] = [];
  const seen = new Set<string>();

  for (const driver of drivers) {
    if (seen.has(driver.id)) continue;
    seen.add(driver.id);
    const availability = driver.availability;
    const setup = driver.setup ?? availability?.setup;
    if (primaryAcpIds.has(driver.id) || promotedIds.has(driver.id) || availability?.installed
      || availability?.authState === "ready" || setup?.cli.ok) primary.push(driver);
    else extra.push(driver);
  }
  return { primary, extra };
}
