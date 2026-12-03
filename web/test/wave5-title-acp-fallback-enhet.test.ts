import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { renderToString } from "solid-js/web";
import { runnerImport } from "vite";
import solid from "vite-plugin-solid";
import { DIRECT_API_FALLBACK_ENGINE, NO_FALLBACK_MODEL } from "../../shared/protocol.ts";
import { acpFallbackDisplayName, acpFallbackKind, acpFallbackOptions, directFallbackModelId } from "../src/state/acp-fallback.ts";
import { apiProviderColor } from "../src/state/api-profile-usage.ts";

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
  { id: "acp:codex", name: "Codex" },
  { id: "acp:antigravity", name: "Antigravity" },
  { id: "pi", name: "Pi" },
];

test("acp:antigravity får sitt eget merke, ikke ACP-pluggen eller det generiske ikonet", () => {
  assert.equal(brandFromDriver({ id: "acp:antigravity", name: "Antigravity", kind: "acp" }), "antigravity");
  assert.equal(brandFromDriver("acp:antigravity"), "antigravity");
  assert.equal(brandFromDriver("ACP:ANTIGRAVITY"), "antigravity");
  assert.equal(BRAND_NAMES.antigravity(), "Antigravity");
  assert.match(BRAND_ACCENT_COLORS.antigravity, /^#[0-9a-f]{6}$/i);
  // The palettes Node reads without JSX follow the icon's accent.
  assert.equal(apiProviderColor("antigravity"), BRAND_ACCENT_COLORS.antigravity);
  // acp-usage-meter.ts loads the browser API client, so its driver colours are read as text.
  const meter = readFileSync(new URL("../src/state/acp-usage-meter.ts", import.meta.url), "utf8");
  assert.ok(meter.includes(`["acp:antigravity", "${BRAND_ACCENT_COLORS.antigravity}"]`));
});

test("Antigravity-merket tegnes med eget motiv i 16 px", () => {
  const svg = renderToString(() => ProviderIcon({ brand: "antigravity", size: 16 }));
  assert.ok(svg.includes('data-brand="antigravity"'), svg);
  assert.ok(svg.includes('aria-label="Antigravity"'), svg);
  assert.ok(svg.includes('width="16" height="16" viewBox="0 0 16 16"'), svg);
  assert.ok(svg.includes('fill="#0B1020"'), svg);
  assert.match(svg, /stroke="url\(#agy-/);
  // The generic fallback is a sky-blue badge with code brackets.
  assert.ok(!svg.includes('fill="#0EA5E9"'), svg);
  const acp = renderToString(() => ProviderIcon({ brand: "acp", size: 16 }));
  assert.notEqual(svg.replace(/data-brand="[^"]+"|aria-label="[^"]+"/g, ""), acp.replace(/data-brand="[^"]+"|aria-label="[^"]+"/g, ""));
});

test("appens reserveagent: tom verdi og «none» er ingen, «direct» er Direct API", () => {
  assert.equal(acpFallbackKind(null, drivers), "none");
  assert.equal(acpFallbackKind(undefined, drivers), "none");
  assert.equal(acpFallbackKind(NO_FALLBACK_MODEL, drivers), "none");
  assert.equal(acpFallbackKind(DIRECT_API_FALLBACK_ENGINE, drivers), "direct");
  assert.equal(acpFallbackDisplayName(null, drivers), "Ingen");
  assert.equal(acpFallbackDisplayName(DIRECT_API_FALLBACK_ENGINE, drivers), "Direct API (standardmodell)");
  assert.equal(acpFallbackDisplayName("acp:antigravity", drivers), "Antigravity");

  const options = acpFallbackOptions(null, drivers);
  assert.deepEqual(options.map((o) => [o.value, o.kind, o.chosen]), [
    [null, "none", true],
    [DIRECT_API_FALLBACK_ENGINE, "direct", false],
    ["acp:codex", "driver", false],
    ["acp:antigravity", "driver", false],
    ["pi", "driver", false],
  ]);
});

test("prosjektet arver appens valg som standard, og «none» slår reserveagenten av", () => {
  assert.equal(acpFallbackKind(null, drivers, true), "inherit");
  assert.equal(acpFallbackDisplayName(undefined, drivers, true), "Appens standard");
  assert.equal(acpFallbackKind(NO_FALLBACK_MODEL, drivers, true), "none");

  const inherited = acpFallbackOptions(null, drivers, true);
  assert.deepEqual(inherited.slice(0, 3).map((o) => [o.value, o.kind, o.chosen]), [
    [null, "inherit", true],
    [NO_FALLBACK_MODEL, "none", false],
    [DIRECT_API_FALLBACK_ENGINE, "direct", false],
  ]);
  assert.equal(inherited.filter((o) => o.chosen).length, 1);

  const off = acpFallbackOptions(NO_FALLBACK_MODEL, drivers, true);
  assert.deepEqual(off.filter((o) => o.chosen).map((o) => o.kind), ["none"]);

  const direct = acpFallbackOptions(DIRECT_API_FALLBACK_ENGINE, drivers, true);
  assert.deepEqual(direct.filter((o) => o.chosen).map((o) => o.value), [DIRECT_API_FALLBACK_ENGINE]);
});

test("en navngitt agent velges med sin oppføring", () => {
  const options = acpFallbackOptions("acp:antigravity", drivers, true);
  const chosen = options.filter((o) => o.chosen);
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].kind, "driver");
  assert.equal(chosen[0].driver?.id, "acp:antigravity");
  assert.equal(chosen[0].label, "Antigravity");
});

test("en slettet eller manglende agent vises fortsatt som valgt, så valget kan endres", () => {
  assert.equal(acpFallbackKind("acp:removed", drivers), "missing");
  assert.equal(acpFallbackKind("acp:removed", drivers, true), "missing");
  assert.equal(acpFallbackDisplayName("acp:removed", drivers), "acp:removed (finnes ikke lenger)");

  const options = acpFallbackOptions("acp:removed", drivers, true);
  const last = options.at(-1)!;
  assert.deepEqual([last.value, last.kind, last.chosen], ["acp:removed", "missing", true]);
  assert.equal(options.filter((o) => o.chosen).length, 1);
  // With no agents listed at all, the app still offers none and Direct API.
  assert.deepEqual(acpFallbackOptions(null, []).map((o) => o.kind), ["none", "direct"]);
});

test("directFallbackModelId: en reservemodell svarer før en standardmodell, og bare appens standard kan være demomodellen", () => {
  const real = (id: string) => id !== "mock-demo" && id !== "gone";
  assert.equal(directFallbackModelId({ appDefault: "main" }, real), "main");
  assert.equal(directFallbackModelId({ appFallback: "reserve", appDefault: "main" }, real), "reserve");
  assert.equal(directFallbackModelId({ projectFallback: "own", appFallback: "reserve", projectDefault: "project", appDefault: "main" }, real), "own");
  // "Ingen" as the project's reserve model, a removed model and the demo model are passed over.
  assert.equal(directFallbackModelId({ projectFallback: NO_FALLBACK_MODEL, appFallback: "gone", projectDefault: "project", appDefault: "main" }, real), "project");
  assert.equal(directFallbackModelId({ appFallback: "mock-demo", projectDefault: "mock-demo", appDefault: "mock-demo" }, real), "mock-demo");
  assert.equal(directFallbackModelId({}, real), null);
});
