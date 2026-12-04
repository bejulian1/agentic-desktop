// Regenerates web/src/ui/brand-icons.generated.ts from the official brand marks in
// @lobehub/icons-static-svg (MIT) and simple-icons (CC0-1.0). The marks are bundled, never fetched,
// so every surface works offline.
//
//   cd "$(mktemp -d)" && npm pack @lobehub/icons-static-svg simple-icons && for f in *.tgz; do mkdir "${f%.tgz}" && tar xzf "$f" -C "${f%.tgz}"; done
//   node scripts/brand-icons.ts <lobehub package dir> <simple-icons package dir>
//
// Each mark keeps its own viewBox and colours. Ids inside a mark get a __UID__ suffix that
// BrandSvg replaces per instance, so two copies of one gradient never share an id.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

type Source = { set: "lobe" | "si"; file: string; fill?: string };

// Brand → mark. «lobe» files are read from icons/<file>.svg; «si» files from icons/<file>.svg with
// `fill` as the colour (simple-icons ship one-colour paths; currentColor follows the theme).
const PROVIDERS: Record<string, Source> = {
  anthropic: { set: "lobe", file: "claude-color" },
  openai: { set: "lobe", file: "openai" },
  google: { set: "lobe", file: "gemini-color" },
  openrouter: { set: "lobe", file: "openrouter" },
  deepseek: { set: "lobe", file: "deepseek-color" },
  mistral: { set: "lobe", file: "mistral-color" },
  meta: { set: "lobe", file: "meta-color" },
  xai: { set: "lobe", file: "xai" },
  groq: { set: "lobe", file: "groq" },
  perplexity: { set: "lobe", file: "perplexity-color" },
  cohere: { set: "lobe", file: "cohere-color" },
  qwen: { set: "lobe", file: "qwen-color" },
  moonshot: { set: "lobe", file: "kimi-color" },
  zhipu: { set: "lobe", file: "zhipu-color" },
  zai: { set: "lobe", file: "zai" },
  minimax: { set: "lobe", file: "minimax-color" },
  stepfun: { set: "lobe", file: "stepfun-color" },
  xiaomi: { set: "lobe", file: "xiaomimimo" },
  reka: { set: "lobe", file: "reka" },
  nvidia: { set: "lobe", file: "nvidia-color" },
  huggingface: { set: "lobe", file: "huggingface-color" },
  together: { set: "lobe", file: "together-color" },
  fireworks: { set: "lobe", file: "fireworks-color" },
  venice: { set: "lobe", file: "venice-color" },
  cerebras: { set: "lobe", file: "cerebras-color" },
  sambanova: { set: "lobe", file: "sambanova-color" },
  deepinfra: { set: "lobe", file: "deepinfra-color" },
  baseten: { set: "lobe", file: "baseten" },
  novita: { set: "lobe", file: "novita-color" },
  siliconflow: { set: "lobe", file: "siliconcloud-color" },
  hyperbolic: { set: "lobe", file: "hyperbolic-color" },
  nebius: { set: "lobe", file: "nebius" },
  featherless: { set: "lobe", file: "featherless" },
  friendli: { set: "lobe", file: "friendli" },
  chutes: { set: "lobe", file: "chutes" },
  aimlapi: { set: "lobe", file: "aimlapi" },
  poe: { set: "lobe", file: "poe-color" },
  opencode: { set: "lobe", file: "opencode" },
  digitalocean: { set: "lobe", file: "digitalocean" },
  bedrock: { set: "lobe", file: "bedrock-color" },
  vertex: { set: "lobe", file: "vertexai-color" },
  azure: { set: "lobe", file: "azure-color" },
  cloudflare: { set: "lobe", file: "cloudflare-color" },
  vercel: { set: "lobe", file: "vercel" },
  github: { set: "lobe", file: "github" },
  ollama: { set: "lobe", file: "ollama" },
  lmstudio: { set: "lobe", file: "lmstudio" },
  vllm: { set: "lobe", file: "vllm-color" },
  xinference: { set: "lobe", file: "xinference-color" },
  docker: { set: "si", file: "docker", fill: "#2496ED" },
  vultr: { set: "si", file: "vultr", fill: "#007BFC" },
  clarifai: { set: "si", file: "clarifai", fill: "#1955FF" },
  scaleway: { set: "si", file: "scaleway", fill: "currentColor" },
  ovhcloud: { set: "si", file: "ovh", fill: "currentColor" },
  near: { set: "si", file: "near", fill: "currentColor" },
};

// Git hosts. Azure DevOps has no official mark in either set and keeps its drawing in GitHostIcon.
const GIT_HOSTS: Record<string, Source> = {
  github: { set: "si", file: "github", fill: "currentColor" },
  gitlab: { set: "si", file: "gitlab", fill: "#FC6D26" },
  bitbucket: { set: "si", file: "bitbucket", fill: "#2684FF" },
  codeberg: { set: "si", file: "codeberg", fill: "#2185D0" },
  gitea: { set: "si", file: "gitea", fill: "#609926" },
  forgejo: { set: "si", file: "forgejo", fill: "#FB923C" },
  gerrit: { set: "si", file: "gerrit", fill: "currentColor" },
};

const [lobeDir, siDir] = process.argv.slice(2);
if (!lobeDir || !siDir) {
  console.error("Usage: node scripts/brand-icons.ts <@lobehub/icons-static-svg dir> <simple-icons dir>");
  process.exit(1);
}
const version = (dir: string) => (JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version: string }).version;

function mark(source: Source): { viewBox: string; body: string } {
  const svg = readFileSync(path.join(source.set === "lobe" ? lobeDir : siDir, "icons", `${source.file}.svg`), "utf8").trim();
  const open = /^<svg\b([^>]*)>/.exec(svg);
  if (!open || !svg.endsWith("</svg>")) throw new Error(`${source.file}: not a single <svg> element`);
  const attrs = open[1];
  const viewBox = /viewBox="([^"]+)"/.exec(attrs)?.[1];
  if (!viewBox) throw new Error(`${source.file}: no viewBox`);
  let body = svg.slice(open[0].length, -"</svg>".length).replace(/<title>[^<]*<\/title>/g, "");
  if (/<script|on[a-z]+=|javascript:|<foreignObject|xlink:href="http|href="http/i.test(body)) throw new Error(`${source.file}: unexpected content`);
  // Root fill and fill-rule apply to the whole mark: carry them on a group.
  const inherited = ["fill", "fill-rule", "clip-rule"]
    .map((name) => [name, new RegExp(`\\s${name}="([^"]+)"`).exec(attrs)?.[1]] as const)
    .filter(([, value]) => value);
  if (source.set === "si") body = body.replace(/<path /g, `<path fill="${source.fill ?? "currentColor"}" `);
  else if (inherited.length) body = `<g ${inherited.map(([name, value]) => `${name}="${value}"`).join(" ")}>${body}</g>`;
  // Per-instance ids.
  const ids = [...body.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  for (const id of ids) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    body = body
      .replace(new RegExp(`\\bid="${escaped}"`, "g"), `id="${id}__UID__"`)
      .replace(new RegExp(`url\\(#${escaped}\\)`, "g"), `url(#${id}__UID__)`)
      .replace(new RegExp(`href="#${escaped}"`, "g"), `href="#${id}__UID__"`);
  }
  return { viewBox, body };
}

const table = (entries: Record<string, Source>) => Object.entries(entries)
  .map(([key, source]) => {
    const { viewBox, body } = mark(source);
    return `  ${JSON.stringify(key)}: { viewBox: ${JSON.stringify(viewBox)}, body: ${JSON.stringify(body)} },`;
  })
  .join("\n");

const output = `// Generated by scripts/brand-icons.ts. Do not edit by hand.
// Official brand marks from @lobehub/icons-static-svg ${version(lobeDir)} (MIT, © LobeHub) and
// simple-icons ${version(siDir)} (CC0-1.0). The marks themselves are trademarks of their owners.
// Ids end in __UID__, which BrandSvg and GitHostIcon replace per instance.

export interface BrandMark { viewBox: string; body: string }

export const PROVIDER_MARKS: Record<string, BrandMark> = {
${table(PROVIDERS)}
};

export const GIT_HOST_MARKS: Record<string, BrandMark> = {
${table(GIT_HOSTS)}
};
`;
const target = path.join(import.meta.dirname, "../web/src/ui/brand-icons.generated.ts");
writeFileSync(target, output);
console.log(`${Object.keys(PROVIDERS).length} provider marks and ${Object.keys(GIT_HOSTS).length} Git host marks → ${path.relative(process.cwd(), target)}`);
