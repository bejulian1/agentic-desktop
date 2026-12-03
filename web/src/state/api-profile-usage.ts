// Keep the ProviderIcon palette available to Node without loading its JSX.
const BRAND_ACCENT_COLORS = {
  anthropic: "#D97757",
  openai: "#10A37F",
  google: "#4285F4",
  openrouter: "#6366F1",
  deepseek: "#4D6BFE",
  mistral: "#FF8205",
  meta: "#0064E0",
  xai: "#71717A",
  groq: "#F55036",
  perplexity: "#20808D",
  cohere: "#39594D",
  qwen: "#615CED",
  moonshot: "#1783FF",
  zhipu: "#3859FF",
  minimax: "#E8365D",
  nvidia: "#76B900",
  huggingface: "#FFD21E",
  together: "#0F6FFF",
  fireworks: "#6720FF",
  venice: "#C8102E",
  cerebras: "#F15A29",
  github: "#24292F",
  opencode: "#06B6D4",
  pi: "#8B5CF6",
  cursor: "#64748B",
  copilot: "#3B82F6",
  kiro: "#7C3AED",
  antigravity: "#1A73E8",
  goose: "#2563EB",
  auggie: "#7351D8",
  cline: "#1286A8",
  kilo: "#C69800",
  junie: "#249E3C",
  acp: "#14B8A6",
  local: "#16A34A",
  demo: "#F59E0B",
  api: "#0EA5E9",
};

type ProviderBrand = keyof typeof BRAND_ACCENT_COLORS;

export interface ApiProviderShare {
  family: ProviderBrand;
  label: string;
  tokens: number;
  share: number;
  color: string;
  models: number;
}

export function apiProviderColor(family: ProviderBrand): string {
  return BRAND_ACCENT_COLORS[family] ?? "#64748B";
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
