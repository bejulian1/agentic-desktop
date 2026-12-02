import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";

// The Node test tsconfig has JSX disabled. Vite loads the component at runtime.
type BrandExports = {
  BRAND_ACCENT_COLORS: Record<string, string>;
  BRAND_NAMES: Record<string, () => string>;
  ProviderIcon: (props: { brand: string; size: number }) => unknown;
  brandFromDriver: (driver: { id?: string; name?: string; kind?: string } | string | undefined) => string | null;
};

const { module: { BRAND_ACCENT_COLORS, BRAND_NAMES, ProviderIcon, brandFromDriver } } =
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
] as const;

test("resolves all eight drivers by listing or case-insensitive engine ID", () => {
  for (const [id, name, kind, brand] of drivers) {
    assert.equal(brandFromDriver({ id, name, kind }), brand, id);
    assert.equal(brandFromDriver(id.toUpperCase()), brand, id);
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
