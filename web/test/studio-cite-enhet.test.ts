// Kode Studio's code citations: a `path:lines` label and a fenced block that always closes, sent
// as it is (not quoted line by line), while plain answer excerpts keep their > quotes.
import assert from "node:assert/strict";
import test from "node:test";
import { formatCodeCitation, parseCodeCitation, withCitations } from "../src/state/composer-delivery.ts";

test("formatCodeCitation: etikett med linjeområde, språk fra filendelsen og et gjerde som alltid lukker", () => {
  assert.equal(formatCodeCitation("src/app.ts", 12, 24, "const a = 1;\n"), "`src/app.ts:12–24`\n```ts\nconst a = 1;\n```");
  assert.equal(formatCodeCitation("lib/x.py", 3, 3, "print(1)"), "`lib/x.py:3`\n```python\nprint(1)\n```");
  assert.equal(formatCodeCitation("Makefile", 1, 2, "all:\r\n\techo"), "`Makefile:1–2`\n```\nall:\n\techo\n```");
  // Code with its own fences gets a longer fence, so the citation cannot end early.
  const nested = formatCodeCitation("docs/guide.md", 1, 3, "```js\nx()\n```");
  assert.equal(nested, "`docs/guide.md:1–3`\n````markdown\n```js\nx()\n```\n````");
  assert.deepEqual(parseCodeCitation(nested), { label: "docs/guide.md:1–3", language: "markdown", code: "```js\nx()\n```" });
});

test("parseCodeCitation kjenner bare igjen kodesitater, og withCitations sender dem uten >", () => {
  const code = formatCodeCitation("src/a.ts", 5, 5, "export const total = 1;");
  assert.deepEqual(parseCodeCitation(code), { label: "src/a.ts:5", language: "ts", code: "export const total = 1;" });
  assert.equal(parseCodeCitation("Et vanlig utdrag\nmed to linjer"), null);
  assert.equal(parseCodeCitation("`ikke:en etikett`\nbare tekst"), null);
  assert.equal(withCitations([code], "Hva gjør denne koden?", "Kode fra prosjektet:"), "Kode fra prosjektet:\n\n`src/a.ts:5`\n```ts\nexport const total = 1;\n```\n\nHva gjør denne koden?");
  assert.equal(withCitations([code, "linje en\nlinje to"], "", "Utdrag:"), `Utdrag:\n\n${code}\n\n> linje en\n> linje to`);
});
