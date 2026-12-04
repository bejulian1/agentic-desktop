// The companies and services Agentic Desktop has a mark for, with the accent each one uses in
// usage analytics. Plain TypeScript so Node can read it without the JSX in ProviderIcon.
export const BRAND_ACCENT_COLORS = {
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
  zai: "#5B6CFF",
  minimax: "#E8365D",
  stepfun: "#0160FF",
  xiaomi: "#FF6900",
  reka: "#7C3AED",
  nvidia: "#76B900",
  huggingface: "#FFD21E",
  together: "#0F6FFF",
  fireworks: "#6720FF",
  venice: "#C8102E",
  cerebras: "#F15A29",
  sambanova: "#EE7624",
  deepinfra: "#5699DB",
  baseten: "#14B8A6",
  novita: "#23D57C",
  siliconflow: "#6E29F6",
  hyperbolic: "#594CE9",
  nebius: "#A3E635",
  featherless: "#EAB308",
  friendli: "#3B82F6",
  chutes: "#64748B",
  aimlapi: "#0EA5E9",
  poe: "#8364FF",
  opencode: "#52525B",
  digitalocean: "#0080FF",
  bedrock: "#6350FB",
  vertex: "#669DF6",
  azure: "#2892DF",
  cloudflare: "#F38020",
  vercel: "#52525B",
  github: "#24292F",
  ollama: "#737373",
  lmstudio: "#4F46E5",
  vllm: "#30A2FF",
  xinference: "#AA66F1",
  docker: "#2496ED",
  vultr: "#007BFC",
  clarifai: "#1955FF",
  scaleway: "#4F0599",
  ovhcloud: "#123F6D",
  near: "#00EC97",
  local: "#16A34A",
  demo: "#F59E0B",
  api: "#0EA5E9",
} as const satisfies Record<string, `#${string}`>;

export type ProviderBrand = keyof typeof BRAND_ACCENT_COLORS;

// Each swatch has at least 4.5:1 contrast with white lettering, independent of the app theme.
const MONOGRAM_COLORS = ["#345682", "#684589", "#21695C", "#88425E", "#805127", "#365E78", "#585291", "#426531"];

export function providerHost(baseUrl?: string): string {
  if (!baseUrl) return "";
  try {
    return new URL(baseUrl).host.toLowerCase();
  } catch {
    return "";
  }
}

export function providerIdentityName(name: string): string {
  return name.replace(/openai[-\s]+(?:compatible|kompatibel\w*)/gi, "").trim();
}

export function providerMonogram(name: string, host = "") {
  const providerName = providerIdentityName(name);
  const hostName = host.replace(/^(?:(?:api|www|llm)\.)+/, "").split(/[.:]/)[0];
  const genericName = /^(?:(?:custom|egendefinert)\s*)?(?:api|endpoint|provider|leverandør)?(?:\s*\d+)?$/i.test(providerName);
  const label = genericName
    ? hostName || providerName || "API"
    : providerName;
  // Domain labels read as one name (abliteration.ai → AB), named services use their initials.
  const words = (label.includes(".") ? label.split(".")[0] : label).toUpperCase().match(/[\p{L}\p{N}]+/gu) ?? ["API"];
  const first = [...words[0]];
  const letters = first[0] + (words[1] ? [...words[1]][0] : first[1] ?? first[0]);
  let hash = 0;
  for (const char of name.trim().toLowerCase() + host) {
    hash = (Math.imul(31, hash) + char.codePointAt(0)!) >>> 0;
  }
  return { letters, color: MONOGRAM_COLORS[hash % MONOGRAM_COLORS.length] };
}
