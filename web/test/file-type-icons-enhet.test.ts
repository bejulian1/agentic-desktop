// v1.6: the file-type icons (ui/file-types.ts): which kind a file or a code fence is, and that every
// glyph colour, mixed with the theme's text colour as styles/markdown-extras.css does, keeps 3:1
// (WCAG 1.4.11, graphics) against the surfaces it stands on, in all 34 themes. No browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadThemes, ratio } from "../../scripts/kontrast.ts";
import { FILE_GLYPHS, FILE_ICON_SHARE, fileKindOf, langKind } from "../src/ui/file-types.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");

test("filtyper: navn og endelser gir riktig ikon", () => {
  const cases: Array<[string, string]> = [
    ["src/app.ts", "ts"], ["Composer.tsx", "react"], ["index.js", "js"], ["view.jsx", "react"], ["package.json", "json"],
    ["README.md", "md"], ["styles.css", "css"], ["index.html", "html"], ["logo.svg", "svg"], ["main.py", "py"],
    ["lib.rs", "rs"], ["main.go", "go"], ["install.sh", "sh"], ["schema.sql", "sql"], [".github/ci.yml", "yml"],
    ["compose.yaml", "yml"], ["Dockerfile", "docker"], ["docker/Dockerfile.dev", "docker"], ["web.dockerfile", "docker"],
    ["Makefile", "file"], ["notes.txt", "file"], ["", "file"], ["mappe/", "file"], ["SCRIPT.SH", "sh"],
  ];
  for (const [name, kind] of cases) assert.equal(fileKindOf(name), kind, name);
  assert.equal(langKind("typescript"), "ts");
  assert.equal(langKind("bash"), "sh");
  assert.equal(langKind("Python"), "py");
  assert.equal(langKind("dockerfile"), "docker");
  assert.equal(langKind("mermaid"), null);
  assert.equal(langKind(""), null);
});

test("filtyper: alle glyfer har farge for lys og mørk, og bare enkle former", () => {
  for (const [kind, glyph] of Object.entries(FILE_GLYPHS)) {
    assert.match(glyph.light, /^#[0-9a-f]{6}$/i, kind);
    assert.match(glyph.dark, /^#[0-9a-f]{6}$/i, kind);
    assert.ok(glyph.parts.length > 0, kind);
    for (const part of glyph.parts) {
      assert.ok(["path", "rect", "circle", "ellipse", "text"].includes(part.tag), `${kind}: ${part.tag}`);
      for (const name of Object.keys(part.attrs)) assert.ok(!/^on|href/i.test(name), `${kind}: ${name}`);
    }
  }
  // The stylesheet uses the same share as the test below.
  const css = readFileSync(path.join(ROOT, "web/src/styles/markdown-extras.css"), "utf8");
  const shares = [...css.matchAll(/var\(--ft-(?:light|dark)[^)]*\)\)\s*(\d+)%/g)].map((m) => Number(m[1]) / 100);
  assert.deepEqual(shares, [FILE_ICON_SHARE, FILE_ICON_SHARE]);
});

type Rgba = [number, number, number, number];
function color(value: string, tokens: Record<string, string>, depth = 0): Rgba {
  const v = value.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref && depth < 5) return color(tokens[ref[1]] ?? "#000000", tokens, depth + 1);
  let m = /^#([0-9a-f]{3})$/i.exec(v);
  if (m) return [...m[1].split("").map((c) => parseInt(c + c, 16)), 1] as Rgba;
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(v);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), m[2] ? parseInt(m[2], 16) / 255 : 1];
  m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(v);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  throw new Error(`ikke en farge: ${value}`);
}
const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba;
const mix = (a: Rgba, b: Rgba, share: number): Rgba => [0, 1, 2].map((i) => a[i] * share + b[i] * (1 - share)).concat(1) as Rgba;

test("filtyper: ikonfargene holder 3:1 mot flatene i alle temaer", () => {
  const themes = loadThemes(ROOT);
  assert.equal(themes.length, 34);
  const failures: string[] = [];
  for (const theme of themes) {
    const t = theme.tokens;
    const ground = color(t["--bg"], t);
    const text = over(color(t["--text"], t), ground);
    // The file tree and Diff stand in the panel; code blocks in answers on --bg and --surface. A
    // row under the pointer or selected gets --hover or --active over that.
    const surfaces: Array<[string, Rgba]> = [];
    for (const name of ["--bg", "--bg-panel", "--bg-sidebar", "--surface", "--surface-2"]) {
      const base = over(color(t[name], t), ground);
      surfaces.push([name, base]);
      for (const tint of ["--hover", "--active"]) surfaces.push([`${name}+${tint}`, over(color(t[tint], t), base)]);
    }
    for (const [kind, glyph] of Object.entries(FILE_GLYPHS)) {
      const icon = mix(color(theme.dark ? glyph.dark : glyph.light, t), text, FILE_ICON_SHARE);
      for (const [name, back] of surfaces) {
        const r = ratio(icon, back);
        if (r < 3) failures.push(`${theme.id} ${kind} på ${name}: ${r.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(failures, []);
});
