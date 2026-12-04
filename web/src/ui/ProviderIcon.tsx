import { t } from "../lib/i18n";
// The official brand marks of AI providers and model families, used in the model picker, model
// chip, sidebar rows, hover cards, Tråddetaljer, subagent cards and provider list. The marks are
// bundled from @lobehub/icons-static-svg and simple-icons (brand-icons.generated.ts), so nothing is
// fetched at run time. One-colour marks follow the text colour and read in every theme.
import { createMemo, createUniqueId, Match, Show, Switch } from "solid-js";
import type { ProviderConfig } from "../../../shared/protocol";
import { BRAND_ACCENT_COLORS, providerHost, providerIdentityName, providerMonogram, type ProviderBrand } from "../state/provider-brands";
import { PROVIDER_MARKS } from "./brand-icons.generated";

export { BRAND_ACCENT_COLORS, type ProviderBrand };

export type BrandSource = Pick<ProviderConfig, "kind" | "name"> & Partial<Pick<ProviderConfig, "presetId" | "baseUrl">> & { localKind?: unknown };
export type BrandModel = { model?: string; name?: string };

// The family of a model from its id: «claude-…», «openai/gpt-…», «Qwen/Qwen3-…», «accounts/fireworks/models/llama-…».
function brandFromModelId(id: string): ProviderBrand | null {
  const lower = id.toLowerCase();
  if (!lower) return null;
  if (/(?:^|\/)claude/.test(lower) || /^anthropic\//.test(lower)) return "anthropic";
  if (/(?:^|\/)(?:gpt|o[0-9]+(?![a-z0-9])|chatgpt|codex)/.test(lower) || /^openai\//.test(lower)) return "openai";
  if (/(?:^|\/)(?:gemini|gemma)/.test(lower) || /^google\//.test(lower)) return "google";
  if (/(?:^|\/)deepseek/.test(lower)) return "deepseek";
  if (/(?:^|\/)(?:mistral|mixtral|codestral|pixtral|ministral|devstral|magistral)/.test(lower) || /^mistralai\//.test(lower)) return "mistral";
  if (/(?:^|\/)(?:llama|meta-llama)/.test(lower) || /^meta\//.test(lower)) return "meta";
  if (/(?:^|\/)grok/.test(lower) || /^x-?ai\//.test(lower)) return "xai";
  if (/(?:^|\/)(?:sonar|pplx)/.test(lower) || /^perplexity\//.test(lower)) return "perplexity";
  if (/(?:^|\/)command/.test(lower) || /^cohere\//.test(lower)) return "cohere";
  if (/(?:^|\/)(?:qwen|qwq|qvq)/.test(lower) || /^(?:alibaba|aliyun)\//.test(lower)) return "qwen";
  if (/(?:^|\/)(?:kimi|moonshot)/.test(lower)) return "moonshot";
  if (/(?:^|\/)(?:glm|chatglm|codegeex|cogview)/.test(lower) || /^(?:z-ai|zai-org|thudm|zhipuai?)\//.test(lower)) return "zhipu";
  if (/(?:^|\/)(?:minimax|abab)/.test(lower)) return "minimax";
  if (/(?:^|\/)step-\d/.test(lower) || /^stepfun(?:-ai)?\//.test(lower)) return "stepfun";
  if (/(?:^|\/)mimo/.test(lower) || /^xiaomimimo\//.test(lower)) return "xiaomi";
  if (/(?:^|\/)reka-/.test(lower)) return "reka";
  if (/(?:^|\/)(?:nemotron|nvidia)/.test(lower)) return "nvidia";
  return null;
}

// The family from a display name such as «Anthropic: Claude Opus 5» or «Qwen3 Coder». Whole words
// only, so a name never borrows a brand from a word that merely contains it.
function brandFromName(name: string): ProviderBrand | null {
  const lower = name.toLowerCase();
  if (!lower) return null;
  const word = (pattern: string) => new RegExp(`(?:^|[^a-z0-9])(?:${pattern})`).test(lower);
  if (word("claude|anthropic")) return "anthropic";
  if (word("chatgpt|gpt|openai|codex|o[0-9]+(?![a-z0-9])")) return "openai";
  if (word("gemini|gemma|google")) return "google";
  if (word("deepseek")) return "deepseek";
  if (word("mistral|mixtral|codestral|pixtral|ministral|devstral|magistral")) return "mistral";
  if (word("llama|meta:")) return "meta";
  if (word("grok|xai")) return "xai";
  if (word("sonar|perplexity")) return "perplexity";
  if (word("command-|cohere")) return "cohere";
  if (word("qwen|qwq|qvq")) return "qwen";
  if (word("kimi|moonshot")) return "moonshot";
  if (word("glm|chatglm|zhipu")) return "zhipu";
  if (word("minimax")) return "minimax";
  if (word("stepfun|step-\\d")) return "stepfun";
  if (word("mimo")) return "xiaomi";
  if (word("nemotron|nvidia")) return "nvidia";
  return null;
}

// The id says the most; a generic id («default», «abliterated-model») falls back to the display name.
export function brandFromModel(model: BrandModel | undefined): ProviderBrand | null {
  if (!model) return null;
  return brandFromModelId(model.model ?? "") ?? brandFromName(model.name ?? "");
}

// Catalog presets (server/src/providers/presets.ts and catalog.ts) with a mark of their own.
const PRESET_BRANDS: Record<string, ProviderBrand> = {
  anthropic: "anthropic", openai: "openai", "azure-openai": "azure", gemini: "google", openrouter: "openrouter",
  xai: "xai", ollama: "ollama", aimlapi: "aimlapi", alibaba: "qwen", bedrock: "bedrock", baseten: "baseten",
  cerebras: "cerebras", chutes: "chutes", clarifai: "clarifai", cloudflare: "cloudflare", cohere: "cohere",
  deepinfra: "deepinfra", deepseek: "deepseek", digitalocean: "digitalocean", "docker-model-runner": "docker",
  featherless: "featherless", fireworks: "fireworks", friendli: "friendli", "github-models": "github", groq: "groq",
  huggingface: "huggingface", hyperbolic: "hyperbolic", "lm-studio": "lmstudio", minimax: "minimax", mistral: "mistral",
  moonshot: "moonshot", "near-ai": "near", nebius: "nebius", novita: "novita", nvidia: "nvidia", opencode: "opencode",
  ovhcloud: "ovhcloud", perplexity: "perplexity", poe: "poe", reka: "reka", sambanova: "sambanova", scaleway: "scaleway",
  siliconflow: "siliconflow", stepfun: "stepfun", together: "together", venice: "venice", vercel: "vercel", vllm: "vllm",
  vultr: "vultr", "xiaomi-mimo": "xiaomi", xinference: "xinference", zai: "zai",
};

// A first-party API that only serves its own models, read from the address and name.
// OpenAI and Google come last: their words also turn up in the names of other services.
function hostBrand(text: string): ProviderBrand | null {
  if (/anthropic|claude/.test(text)) return "anthropic";
  if (/deepseek/.test(text)) return "deepseek";
  if (/mistral/.test(text)) return "mistral";
  if (/(?:^|[^a-z])x\.ai|xai|grok/.test(text)) return "xai";
  if (/groq/.test(text)) return "groq";
  if (/perplexity/.test(text)) return "perplexity";
  if (/cohere/.test(text)) return "cohere";
  if (/github|models\.inference\.ai/.test(text)) return "github";
  if (/dashscope|aliyun|alibaba|qwen/.test(text)) return "qwen";
  if (/moonshot|kimi/.test(text)) return "moonshot";
  if (/(?:^|[^a-z])z\.ai/.test(text)) return "zai";
  if (/bigmodel\.cn|zhipu/.test(text)) return "zhipu";
  if (/minimax/.test(text)) return "minimax";
  if (/stepfun/.test(text)) return "stepfun";
  if (/xiaomimimo|xiaomi/.test(text)) return "xiaomi";
  if (/(?:^|[^a-z])reka/.test(text)) return "reka";
  if (/openai\.com|(?:^|\s)openai(?:\s|$)/.test(text)) return "openai";
  if (/generativelanguage|gemini/.test(text)) return "google";
  return null;
}
const FIRST_PARTY = new Set<ProviderBrand>([
  "anthropic", "openai", "google", "deepseek", "mistral", "xai", "perplexity", "cohere",
  "qwen", "moonshot", "zai", "zhipu", "minimax", "stepfun", "xiaomi", "reka",
]);

// A service that hosts models from many families: its own mark only when the model's is unknown.
function gatewayBrand(text: string): ProviderBrand | null {
  if (/openrouter/.test(text)) return "openrouter";
  if (/huggingface|(?:^|[^a-z])hf\.co/.test(text)) return "huggingface";
  if (/together/.test(text)) return "together";
  if (/fireworks/.test(text)) return "fireworks";
  if (/venice/.test(text)) return "venice";
  if (/cerebras/.test(text)) return "cerebras";
  if (/sambanova/.test(text)) return "sambanova";
  if (/deepinfra/.test(text)) return "deepinfra";
  if (/baseten/.test(text)) return "baseten";
  if (/novita/.test(text)) return "novita";
  if (/siliconflow|siliconcloud/.test(text)) return "siliconflow";
  if (/hyperbolic/.test(text)) return "hyperbolic";
  if (/nebius/.test(text)) return "nebius";
  if (/featherless/.test(text)) return "featherless";
  if (/friendli/.test(text)) return "friendli";
  if (/chutes/.test(text)) return "chutes";
  if (/aimlapi/.test(text)) return "aimlapi";
  if (/(?:^|[^a-z])poe\.com/.test(text)) return "poe";
  if (/opencode\.ai/.test(text)) return "opencode";
  if (/digitalocean|do-ai\.run/.test(text)) return "digitalocean";
  if (/bedrock|amazonaws/.test(text)) return "bedrock";
  if (/vertex|aiplatform\.googleapis/.test(text)) return "vertex";
  if (/azure/.test(text)) return "azure";
  if (/cloudflare/.test(text)) return "cloudflare";
  if (/vercel/.test(text)) return "vercel";
  if (/vultr/.test(text)) return "vultr";
  if (/clarifai/.test(text)) return "clarifai";
  if (/scaleway/.test(text)) return "scaleway";
  if (/ovh/.test(text)) return "ovhcloud";
  if (/near\.ai/.test(text)) return "near";
  if (/nvidia/.test(text)) return "nvidia";
  return null;
}

// Local model servers with a mark of their own. Port numbers are the servers' defaults.
function localBrand(text: string): ProviderBrand | null {
  if (/ollama|:11434/.test(text)) return "ollama";
  if (/lm-?studio|:1234\b/.test(text)) return "lmstudio";
  if (/vllm/.test(text)) return "vllm";
  if (/xinference|:9997\b/.test(text)) return "xinference";
  if (/docker|:12434\b/.test(text)) return "docker";
  return null;
}

export function providerBrand(provider: BrandSource | undefined, model?: BrandModel): ProviderBrand {
  if (!provider) return brandFromModel(model) ?? "api";
  if (provider.kind === "mock") return "demo";
  if (provider.kind === "anthropic") return "anthropic";
  const name = providerIdentityName(provider.name);
  const text = [provider.presetId, providerHost(provider.baseUrl), name].filter(Boolean).join(" ").toLowerCase();
  const preset = provider.presetId ? PRESET_BRANDS[provider.presetId] : undefined;
  const gateway = gatewayBrand(text);
  const own = preset ?? (gateway ? null : hostBrand(text)) ?? gateway ?? localBrand(text);
  // A first-party API keeps its mark; anywhere else the model's own family says the most.
  if (own && FIRST_PARTY.has(own)) return own;
  const fromModel = brandFromModel(model);
  if (fromModel) return fromModel;
  if (own) return own;
  if (/meta|llama/.test(text) && !provider.localKind && !/ollama|lm-?studio|localhost|127\.0\.0\.1/.test(text)) return "meta";
  if (provider.localKind || /ollama|lm-?studio|llama\.cpp|vllm|localhost|127\.0\.0\.1|\[::1\]|custom-local/.test(text)) return "local";
  return "api";
}

export const BRAND_NAMES: Record<ProviderBrand, () => string> = {
  anthropic: () => "Anthropic",
  openai: () => "OpenAI",
  google: () => "Google",
  openrouter: () => "OpenRouter",
  deepseek: () => "DeepSeek",
  mistral: () => "Mistral",
  meta: () => "Meta",
  xai: () => "xAI",
  groq: () => "Groq",
  perplexity: () => "Perplexity",
  cohere: () => "Cohere",
  qwen: () => "Qwen",
  moonshot: () => "Kimi / Moonshot",
  zhipu: () => "Zhipu AI",
  zai: () => "Z.ai",
  minimax: () => "MiniMax",
  stepfun: () => "StepFun",
  xiaomi: () => "Xiaomi MiMo",
  reka: () => "Reka",
  nvidia: () => "NVIDIA",
  huggingface: () => "Hugging Face",
  together: () => "Together AI",
  fireworks: () => "Fireworks AI",
  venice: () => "Venice",
  cerebras: () => "Cerebras",
  sambanova: () => "SambaNova",
  deepinfra: () => "DeepInfra",
  baseten: () => "Baseten",
  novita: () => "Novita AI",
  siliconflow: () => "SiliconFlow",
  hyperbolic: () => "Hyperbolic",
  nebius: () => "Nebius",
  featherless: () => "Featherless",
  friendli: () => "FriendliAI",
  chutes: () => "Chutes",
  aimlapi: () => "AI/ML API",
  poe: () => "Poe",
  opencode: () => "OpenCode",
  digitalocean: () => "DigitalOcean",
  bedrock: () => "Amazon Bedrock",
  vertex: () => "Vertex AI",
  azure: () => "Azure",
  cloudflare: () => "Cloudflare",
  vercel: () => "Vercel",
  github: () => "GitHub",
  ollama: () => "Ollama",
  lmstudio: () => "LM Studio",
  vllm: () => "vLLM",
  xinference: () => "Xinference",
  docker: () => "Docker",
  vultr: () => "Vultr",
  clarifai: () => "Clarifai",
  scaleway: () => "Scaleway",
  ovhcloud: () => "OVHcloud",
  near: () => "NEAR AI",
  local: () => t("Lokal modellserver"),
  demo: () => t("Demo-modell"),
  api: () => t("API"),
};

export function BrandSvg(props: {
  brand: ProviderBrand;
  size?: number;
  class: string;
  dataBrand?: boolean;
  dataProvider?: boolean;
  provider?: BrandSource;
  ariaLabel?: string;
  ariaHidden?: boolean;
}) {
  const size = () => props.size ?? 14;
  const uid = createUniqueId();
  const mark = () => PROVIDER_MARKS[props.brand];
  const badge = () => providerMonogram(props.provider?.name ?? props.ariaLabel ?? "API", providerHost(props.provider?.baseUrl));
  // Shared attributes; the official mark is set as markup because it is static, bundled art.
  const common = () => ({
    class: props.class,
    "data-brand": props.dataBrand ? props.brand : undefined,
    "data-provider": props.dataProvider ? props.brand : undefined,
    width: size(),
    height: size(),
    role: props.ariaLabel ? ("img" as const) : undefined,
    "aria-label": props.ariaLabel,
    "aria-hidden": props.ariaHidden ? ("true" as const) : undefined,
    focusable: "false" as const,
  });
  return (
    <Show
      when={mark()}
      fallback={
        <svg {...common()} viewBox="0 0 16 16" fill="none">
          <Switch
            fallback={
              <g>
                <rect width="16" height="16" rx="4" fill={badge().color} />
                <text x="8" y="8.4" text-anchor="middle" dominant-baseline="central" font-family="system-ui, sans-serif" font-size="8.5" font-weight="700" fill="#fff">{badge().letters}</text>
              </g>
            }
          >
            {/* A local model server without a mark of its own (llama.cpp, Jan, LocalAI …): a server */}
            <Match when={props.brand === "local" && !props.provider}>
              <g stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2.25" y="2.25" width="11.5" height="4.5" rx="1.25" />
                <rect x="2.25" y="9.25" width="11.5" height="4.5" rx="1.25" />
                <path d="M4.75 4.5h.01M4.75 11.5h.01" stroke-width="1.9" />
              </g>
            </Match>
            {/* Built-in demo model: amber sparkles */}
            <Match when={props.brand === "demo"}>
              <path d="M6.4 1.8c.45 2.4 1.8 3.75 4.2 4.2-2.4.45-3.75 1.8-4.2 4.2-.45-2.4-1.8-3.75-4.2-4.2 2.4-.45 3.75-1.8 4.2-4.2Z" fill="#F59E0B" />
              <path d="M11.8 8.7c.3 1.45 1.05 2.2 2.5 2.5-1.45.3-2.2 1.05-2.5 2.5-.3-1.45-1.05-2.2-2.5-2.5 1.45-.3 2.2-1.05 2.5-2.5Z" fill="#FBBF24" />
            </Match>
          </Switch>
        </svg>
      }
    >
      {(art) => <svg {...common()} viewBox={art().viewBox} innerHTML={art().body.replaceAll("__UID__", `-${uid}`)} />}
    </Show>
  );
}

export function ProviderIcon(props: {
  brand?: ProviderBrand;
  provider?: BrandSource;
  model?: BrandModel;
  size?: number;
  decorative?: boolean;
}) {
  const brand = createMemo(() => props.brand ?? providerBrand(props.provider, props.model));
  const custom = () => props.provider && (brand() === "api" || brand() === "local");
  return (
    <BrandSvg
      brand={brand()}
      provider={props.provider}
      size={props.size}
      class="provider-icon"
      dataBrand
      ariaLabel={props.decorative ? undefined : custom() ? props.provider!.name : BRAND_NAMES[brand()]()}
      ariaHidden={props.decorative}
    />
  );
}
