import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";
import { apiProviderColor, type ApiProviderShare } from "../src/state/api-profile-usage.ts";

// The Node test tsconfig has JSX disabled. Vite loads the component at runtime.
type BrandExports = {
  BRAND_ACCENT_COLORS: Record<string, string>;
  BRAND_NAMES: Record<string, () => string>;
  ProviderIcon: (props: { brand: string; size: number }) => unknown;
  brandFromDriver: (driver: { id?: string; name?: string; kind?: string } | string | undefined) => string | null;
  providerBrand: (provider: { kind: "openai-compatible"; name: string; presetId?: string; baseUrl?: string }) => string;
};

const { module: { BRAND_ACCENT_COLORS, BRAND_NAMES, ProviderIcon, brandFromDriver, providerBrand } } =
  await runnerImport<BrandExports>(
    fileURLToPath(new URL("../src/ui/ProviderIcon.tsx", import.meta.url)),
    { root: fileURLToPath(new URL("../", import.meta.url)), plugins: [solid({ ssr: true })] },
  );

const drivers = [
  ["acp:claude-code", "Claude Code", "acp", "anthropic"],
  ["acp:codex", "Codex", "acp", "openai"],
  ["acp:gemini", "Gemini CLI", "acp", "google"],
  ["acp:opencode", "OpenCode", "acp", "opencode"],
  ["pi", "Pi", "pi", "pi"],
  ["acp:cursor", "Cursor", "acp", "cursor"],
  ["acp:copilot", "GitHub Copilot", "acp", "copilot"],
  ["acp:kiro", "Kiro", "acp", "kiro"],
  ["acp:antigravity", "Antigravity", "acp", "antigravity"],
  ["acp:goose", "Goose", "acp", "goose"],
  ["acp:qwen-code", "Qwen Code", "acp", "qwen"],
  ["acp:mistral-vibe", "Mistral Vibe", "acp", "mistral"],
  ["acp:auggie", "Auggie", "acp", "auggie"],
  ["acp:cline", "Cline", "acp", "cline"],
  ["acp:kilo", "Kilo", "acp", "kilo"],
  ["acp:junie", "Junie", "acp", "junie"],
  ["acp:kimi-code", "Kimi Code", "acp", "moonshot"],
] as const satisfies readonly [string, string, string, ApiProviderShare["family"]][];

test("resolves all 17 built-in drivers by listing or case-insensitive engine ID", () => {
  for (const [id, name, kind, brand] of drivers) {
    assert.equal(brandFromDriver({ id, name, kind }), brand, id);
    assert.equal(brandFromDriver(id.toUpperCase()), brand, id);
  }
});

test("renders a dedicated mark for every built-in driver and keeps its usage accents in sync", () => {
  const usageMeter = readFileSync(new URL("../src/state/acp-usage-meter.ts", import.meta.url), "utf8");
  for (const [id, , , brand] of drivers) {
    const svg = renderToString(() => ProviderIcon({ brand, size: 16 }));
    assert.ok(svg.includes(`aria-label="${BRAND_NAMES[brand]()}"`), id);
    assert.ok(svg.includes(`data-brand="${brand}"`), id);
    assert.doesNotMatch(svg, /fill="#0EA5E9"/, id);
    assert.equal(apiProviderColor(brand), BRAND_ACCENT_COLORS[brand], id);
    assert.ok(usageMeter.includes(`["${id}", "${BRAND_ACCENT_COLORS[brand]}"]`), id);
  }
  assert.equal(BRAND_NAMES.moonshot(), "Kimi / Moonshot");
});

test("resolves Perplexity, GitHub Models and Venice by preset ID or address", () => {
  const providers = [
    ["perplexity", "https://api.perplexity.ai", "perplexity"],
    ["github-models", "https://models.github.ai/inference", "github"],
    ["venice", "https://api.venice.ai/api/v1", "venice"],
  ] as const;
  for (const [presetId, baseUrl, brand] of providers) {
    assert.equal(providerBrand({ kind: "openai-compatible", name: "API", presetId }), brand);
    assert.equal(providerBrand({ kind: "openai-compatible", name: "API", baseUrl }), brand);
    const svg = renderToString(() => ProviderIcon({ brand, size: 16 }));
    assert.ok(svg.includes(`data-brand="${brand}"`), svg);
    assert.doesNotMatch(svg, /fill="#0EA5E9"/);
  }
});

test("uses adapter IDs before display names and preserves model-family fallbacks", () => {
  assert.equal(brandFromDriver({ id: "acp:copilot-claude", name: "Gemini" }), "copilot");
  assert.equal(brandFromDriver({ id: "vendor/shell-openai", name: "Claude Code" }), "openai");
  assert.equal(brandFromDriver({ id: "vendor/runner", kind: "pi" }), "pi");
  assert.equal(brandFromDriver({ id: "acp:custom", name: "Mistral" }), "mistral");
  assert.equal(brandFromDriver({ name: "Claude Code" }), "anthropic");
  assert.equal(brandFromDriver("vendor/qwen3"), "qwen");
});

test("uses the ACP mark for custom adapters and returns null for unknown drivers", () => {
  assert.equal(brandFromDriver({ id: "team/assistant", name: "Team assistant", kind: "ACP" }), "acp");
  assert.equal(brandFromDriver("ACP:team-assistant"), "acp");
  assert.equal(brandFromDriver("pipeline"), null);
  assert.equal(brandFromDriver({ name: "Unknown agent" }), null);
  assert.equal(brandFromDriver(undefined), null);
});

test("defines a hex accent for each provider brand", () => {
  assert.deepEqual(Object.keys(BRAND_ACCENT_COLORS).sort(), Object.keys(BRAND_NAMES).sort());
  for (const accent of Object.values(BRAND_ACCENT_COLORS)) assert.match(accent, /^#[0-9a-f]{6}$/i);
});

test("renders the six labeled 16 px marks with their own badge colors", () => {
  const badges = {
    opencode: ["OpenCode", "#18181B"],
    pi: ["Pi", "#7C3AED"],
    cursor: ["Cursor", "#111318"],
    copilot: ["GitHub Copilot", "#1F2328"],
    kiro: ["Kiro", "#6D28D9"],
    acp: ["ACP", "#0F766E"],
  };

  for (const [brand, [label, color]] of Object.entries(badges)) {
    const svg = renderToString(() => ProviderIcon({ brand, size: 16 }));
    assert.ok(svg.includes(`data-brand="${brand}"`), svg);
    assert.ok(svg.includes(`aria-label="${label}"`), svg);
    assert.ok(svg.includes('width="16" height="16" viewBox="0 0 16 16"'), svg);
    assert.ok(svg.includes(`fill="${color}"`), svg);
  }
});
