// Settings search lists its rows by hand. A hit must point at a row title that really is shown,
// and every label must be translated, or a search in another language finds nothing.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ui = fileURLToPath(new URL("../src/ui/", import.meta.url));
// Some rows show titles that the server sends, such as the harness rules.
const serverSources = ["../../server/src/", "../../shared/"].map((dir) => fileURLToPath(new URL(dir, import.meta.url)));
const locales = fileURLToPath(new URL("../src/locales/", import.meta.url));
const searchFile = path.join(ui, "settings/search.ts");

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? files(path.join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : []);
const unescape = (text: string) => JSON.parse(`"${text}"`) as string;

function searchLabels(): string[] {
  const source = readFileSync(searchFile, "utf8");
  return [...source.matchAll(/\bitem\(\s*(?:"[\w-]+"|\w+)\s*,\s*source\("((?:[^"\\]|\\.)*)"\)/g)].map((match) => unescape(match[1]));
}

function shownTexts(): Set<string> {
  const shown = new Set<string>();
  for (const file of [...files(ui), ...serverSources.flatMap(files)]) {
    if (file === searchFile) continue;
    for (const match of readFileSync(file, "utf8").matchAll(/\b(?:t|plural|sourceText)\(\s*"((?:[^"\\]|\\.)*)"/g)) shown.add(unescape(match[1]));
  }
  return shown;
}

test("settings search labels match row titles that the pages show", () => {
  const labels = searchLabels();
  assert.ok(labels.length > 100, `fant bare ${labels.length} søkerader`);
  const shown = shownTexts();
  const missing = labels.filter((label) => !shown.has(label));
  assert.deepEqual(missing, [], "hver søkerad peker på en tittel som står i grensesnittet");
});

test("settings search labels are translated in every locale", () => {
  const labels = new Set(searchLabels());
  for (const file of readdirSync(locales).filter((name) => name.endsWith(".json"))) {
    const catalog = JSON.parse(readFileSync(path.join(locales, file), "utf8")) as Record<string, string>;
    const untranslated = [...labels].filter((label) => !catalog[label]);
    assert.deepEqual(untranslated, [], `${file} mangler søketekster`);
  }
});
