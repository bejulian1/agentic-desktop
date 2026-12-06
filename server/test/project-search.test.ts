// Kode Studio's project-wide search: GET /api/projects/:id/search. Literal and case-insensitive,
// bounded, and never in .env*, .git, node_modules, binary or oversized files, or through symlinks.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ProjectSearchResult } from "../../shared/protocol.ts";
import { SEARCH_MAX_FILES, SEARCH_MAX_MATCHES, searchProject } from "../src/project-search.ts";
import { startHarness, tempDir } from "./helpers.ts";

// A project with hits in ordinary files and in every place the search must leave out.
function fixture(dir: string, outside: string): void {
  mkdirSync(path.join(dir, "src/lib"), { recursive: true });
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  mkdirSync(path.join(dir, ".git"), { recursive: true });
  mkdirSync(path.join(dir, "node_modules/pakke"), { recursive: true });
  mkdirSync(path.join(dir, "build"), { recursive: true });
  writeFileSync(path.join(dir, "src/app.ts"), "import { x } from './lib/util';\nexport const Stjerne = 1;\n  // en stjerne til\n");
  writeFileSync(path.join(dir, "src/lib/util.ts"), "export const x = 'STJERNESKUDD';\n");
  writeFileSync(path.join(dir, "docs/guide.md"), "# Guide\n\nIngen treff her.\n");
  writeFileSync(path.join(dir, ".env"), "STJERNE_NOKKEL=hemmelig\n");
  writeFileSync(path.join(dir, ".env.local"), "stjerne=1\n");
  writeFileSync(path.join(dir, ".git/config"), "[stjerne]\n");
  writeFileSync(path.join(dir, "node_modules/pakke/index.js"), "module.exports = 'stjerne';\n");
  writeFileSync(path.join(dir, ".gitignore"), "build/\n");
  writeFileSync(path.join(dir, "build/out.js"), "var stjerne = 1;\n");
  writeFileSync(path.join(dir, "bilde.bin"), Buffer.from("stjerne\0\x01\x02binær"));
  writeFileSync(path.join(dir, "stor.txt"), `${"x".repeat(1024 * 1024 + 10)}\nstjerne\n`);
  writeFileSync(path.join(outside, "hemmelig.txt"), "stjerne utenfor\n");
  mkdirSync(path.join(outside, "mappe"), { recursive: true });
  writeFileSync(path.join(outside, "mappe/fil.txt"), "stjerne i mappe utenfor\n");
  symlinkSync(path.join(outside, "hemmelig.txt"), path.join(dir, "lenke.txt"));
  symlinkSync(path.join(outside, "mappe"), path.join(dir, "lenkemappe"));
}

function checkFixture(result: ProjectSearchResult): void {
  assert.equal(result.truncated, false);
  assert.deepEqual(result.matches, [
    { path: "src/app.ts", line: 2, column: 14, preview: "export const Stjerne = 1;" },
    { path: "src/app.ts", line: 3, column: 9, preview: "// en stjerne til" },
    { path: "src/lib/util.ts", line: 1, column: 19, preview: "export const x = 'STJERNESKUDD';" },
  ]);
}

test("GET /api/projects/:id/search finner bokstavelig tekst uten store/små bokstaver, og hopper over .env, .git, node_modules, binærfiler, store filer og symlenker", async (t) => {
  const h = await startHarness(t);
  const dir = tempDir(t);
  const outside = tempDir(t);
  fixture(dir, outside);
  const project = await h.project(dir);

  const result = await h.api<ProjectSearchResult>("GET", `/api/projects/${project.id}/search?q=${encodeURIComponent("stjerne")}`);
  checkFixture(result);
  for (const hidden of [".env", ".env.local", ".git/config", "node_modules/pakke/index.js", "build/out.js", "bilde.bin", "stor.txt", "lenke.txt", "lenkemappe/fil.txt"]) {
    assert.ok(!result.matches.some((match) => match.path === hidden), `${hidden} er ikke med`);
  }
  assert.ok(!JSON.stringify(result).includes("hemmelig"), "ingen tekst fra .env eller fra utenfor prosjektet");

  // Regex characters are plain text.
  writeFileSync(path.join(dir, "src/regex.ts"), "const mønster = /a.*b/;\nconst annet = 'aXXb';\n");
  const literal = await h.api<ProjectSearchResult>("GET", `/api/projects/${project.id}/search?q=${encodeURIComponent("a.*b")}`);
  assert.deepEqual(literal.matches.map((m) => [m.path, m.line, m.column]), [["src/regex.ts", 1, 18]]);
});

test("GET /api/projects/:id/search tolker aldri søket som flagg, og avviser for korte, for lange og ukjente prosjekt", async (t) => {
  const h = await startHarness(t);
  const dir = tempDir(t);
  writeFileSync(path.join(dir, "flagg.sh"), "rg --files --version\necho -e hei\n");
  const project = await h.project(dir);

  for (const [query, line, column] of [["--files", 1, 4], ["--version", 1, 12], ["-e hei", 2, 6]] as const) {
    const result = await h.api<ProjectSearchResult>("GET", `/api/projects/${project.id}/search?q=${encodeURIComponent(query)}`);
    assert.deepEqual(result.matches.map((m) => [m.path, m.line, m.column]), [["flagg.sh", line, column]], query);
  }
  const none = await h.api<ProjectSearchResult>("GET", `/api/projects/${project.id}/search?q=${encodeURIComponent("--no-config")}`);
  assert.deepEqual(none, { matches: [], truncated: false });

  const status = async (url: string) => (await h.raw("GET", url, { headers: { cookie: h.cookie, origin: h.origin } })).status;
  assert.equal(await status(`/api/projects/${project.id}/search?q=a`), 400);
  assert.equal(await status(`/api/projects/${project.id}/search?q=${"x".repeat(201)}`), 400);
  assert.equal(await status(`/api/projects/${project.id}/search?q=${encodeURIComponent("to\nlinjer")}`), 400);
  assert.equal(await status(`/api/projects/finnes-ikke/search?q=hei`), 404);
});

test("GET /api/projects/:id/search stopper ved 200 treff og 60 filer og sier at svaret er avkortet", async (t) => {
  const h = await startHarness(t);
  const dir = tempDir(t);
  for (let i = 0; i < 70; i++) writeFileSync(path.join(dir, `fil-${String(i).padStart(2, "0")}.txt`), "nål\n");
  const project = await h.project(dir);
  const many = await h.api<ProjectSearchResult>("GET", `/api/projects/${project.id}/search?q=${encodeURIComponent("nål")}`);
  assert.equal(many.truncated, true);
  assert.equal(new Set(many.matches.map((m) => m.path)).size, SEARCH_MAX_FILES);
  assert.equal(many.matches[0].path, "fil-00.txt", "sortert etter sti");

  const big = tempDir(t);
  for (let i = 0; i < 6; i++) writeFileSync(path.join(big, `del-${i}.txt`), "nål i høystakken\n".repeat(60));
  const bigProject = await h.project(big);
  const capped = await h.api<ProjectSearchResult>("GET", `/api/projects/${bigProject.id}/search?q=${encodeURIComponent("NÅL")}`);
  assert.equal(capped.truncated, true);
  assert.equal(capped.matches.length, SEARCH_MAX_MATCHES);
  assert.ok(capped.matches.every((m) => m.column === 1 && m.preview === "nål i høystakken"));
});

test("Uten ripgrep gir Node-søket samme treff og de samme unntakene", async (t) => {
  const dataDir = tempDir(t);
  const dir = tempDir(t);
  const outside = tempDir(t);
  fixture(dir, outside);
  const result = await searchProject(dir, "stjerne", { dataDir, ripgrep: "rg-finnes-ikke-i-testen" });
  checkFixture(result);

  for (let i = 0; i < 70; i++) writeFileSync(path.join(dir, `ekstra-${String(i).padStart(2, "0")}.txt`), "stjerne\n");
  const capped = await searchProject(dir, "STJERNE", { dataDir, ripgrep: "rg-finnes-ikke-i-testen" });
  assert.equal(capped.truncated, true);
  assert.equal(new Set(capped.matches.map((m) => m.path)).size, SEARCH_MAX_FILES);
  await assert.rejects(searchProject(path.join(dir, "mangler"), "stjerne", { dataDir }), /Prosjektmappen mangler/);
});
