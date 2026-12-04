import { BRAND_ACCENT_COLORS, type ProviderBrand } from "./provider-brands.ts";

export interface ApiProviderShare {
  family: ProviderBrand;
  label: string;
  tokens: number;
  share: number;
  color: string;
  models: number;
}

export function apiProviderColor(family: ProviderBrand): string {
  return (BRAND_ACCENT_COLORS as Record<string, string>)[family] ?? "#64748B";
}

type ProfileModel = { modelId: string; name: string };
type ResolvedProvider = { family: ProviderBrand; label: string };

export function aggregateProviderShares(
  byModel: readonly (ProfileModel & { tokens: number })[],
  resolveFamily: (entry: ProfileModel) => ResolvedProvider,
): ApiProviderShare[] {
  const grouped = new Map<ProviderBrand, Omit<ApiProviderShare, "share">>();
  for (const model of byModel) {
    const { family, label } = resolveFamily(model);
    const group = grouped.get(family);
    if (group) {
      group.tokens += model.tokens;
      group.models++;
    } else {
      grouped.set(family, { family, label, tokens: model.tokens, models: 1, color: apiProviderColor(family) });
    }
  }

  const active = [...grouped.values()].filter((group) => group.tokens > 0);
  const totalTokens = Math.max(1, active.reduce((sum, group) => sum + group.tokens, 0));
  return active.sort((a, b) => b.tokens - a.tokens).map((group) => ({ ...group, share: group.tokens / totalTokens }));
}
