import assert from "node:assert/strict";
import { test } from "node:test";
import type { AcpToolDetail, AcpToolKind } from "../../shared/protocol.ts";
import { applyToolDetail } from "../src/state/acp-tool-detail.ts";
import { ACP_KINDS, acpStepKind, acpStepWords, isAcpTool } from "../src/ui/acp-tool-words.ts";
import { describeStep, exploreKind, exploreLabel, stepKind, stepSentence, type StepKind } from "../src/ui/step-words.ts";

const detail = (kind: AcpToolKind, fields: Partial<AcpToolDetail> = {}): AcpToolDetail => ({
  kind, locations: [], diffs: [], terminalIds: [], ...fields,
});

const cases = {
  read: ["read", "Leste"],
  edit: ["edit", "Redigerte"],
  delete: ["delete", "Slettet"],
  move: ["edit", "Flyttet"],
  search: ["search", "Søkte"],
  execute: ["command", "Kjørte"],
  think: ["plan", "Tenkte"],
  fetch: ["web", "Hentet"],
  switch_mode: ["other", "Byttet modus"],
  other: ["other", "Brukte verktøy"],
} satisfies Record<AcpToolKind, [StepKind, string]>;

test("ACP-verktøy får riktig trinntype og verb", () => {
  assert.deepEqual([...ACP_KINDS], Object.keys(cases));
  for (const kind of ACP_KINDS) {
    const [expectedKind, verb] = cases[kind];
    const tool = `acp.${kind}`;
    const facts = { tool, summary: "agentens tittel" };
    assert.equal(isAcpTool(tool), true, tool);
    assert.equal(stepKind(facts), expectedKind, tool);
    assert.equal(stepSentence(facts), `${verb} agentens tittel`, tool);
    assert.equal(describeStep({ tool, summary: "" }).phrase, verb, tool);
  }
  assert.equal(acpStepWords({ tool: "acp.ukjent", summary: "" }).phrase, "Brukte verktøy");
});

test("eldre ACP-navn og innebygde verktøy beholder riktig visning", () => {
  for (const tool of ACP_KINDS.filter(kind => kind !== "other")) {
    assert.equal(isAcpTool(tool), true, tool);
    assert.equal(stepKind({ tool, summary: "" }), cases[tool][0], tool);
    assert.equal(stepSentence({ tool, summary: "" }), cases[tool][1], tool);
  }
  for (const tool of ["other", "read_file", "edit_file", "run_command", "acp.ukjent", "toString"]) {
    assert.equal(isAcpTool(tool), false, tool);
  }
  const search = { tool: "search", summary: "export", input: { pattern: "export" }, result: "main.ts:1:export {}", status: "done" };
  assert.equal(stepSentence(search), "Søkte etter export");
  assert.equal(describeStep(search).result, "1 treff");
  assert.equal(describeStep({ ...search, acp: detail("search") }).phrase, "Søkte {target}");
});

test("en redigering er en opprettelse bare når alle filer mangler gammel tekst", () => {
  const facts = { tool: "acp.edit", summary: "" };
  const created = { path: "ny.txt", oldText: null, newText: "ny\n" };
  const edited = { path: "fantes.txt", oldText: "", newText: "ny\n" };
  assert.equal(acpStepKind(facts, detail("edit")), "edit");
  assert.equal(acpStepKind(facts, detail("edit", { diffs: [created, edited] })), "edit");
  const acp = detail("edit", { diffs: [created, { ...created, path: "ny2.txt" }] });
  assert.equal(stepKind({ ...facts, acp }), "create");
  assert.equal(describeStep({ ...facts, acp }).phrase, "Opprettet");
  assert.equal(describeStep({ ...facts, acp }).result, "+2 −0");
});

test("ordene bruker sti, kommando eller tittel og viser et kort resultat", () => {
  const facts = { tool: "acp.execute", summary: "Sjekk prosjektet" };
  assert.deepEqual(acpStepWords(facts), { phrase: "Kjørte {target}", target: facts.summary, mono: false, result: "" });
  const command = detail("execute", { command: "npm test", exitCode: 7 });
  assert.deepEqual(acpStepWords(facts, command), { phrase: "Kjørte {target}", target: "npm test", mono: true, result: "kode 7" });
  for (const exitCode of [undefined, null, 0]) {
    assert.equal(acpStepWords(facts, { ...command, exitCode }).result, "");
  }
  const locations = [{ path: "a.txt" }, { path: "b.txt" }];
  assert.deepEqual(acpStepWords(facts, { ...command, exitCode: 0, locations }), {
    phrase: "Kjørte {target}", target: "a.txt", mono: true, result: "2 filer",
  });
  const diffs = [
    { path: "a.txt", oldText: "behold\ngammel\n", newText: "behold\nny\n" },
    { path: "b.txt", oldText: "en\nto\n", newText: "tre\n" },
  ];
  assert.equal(acpStepWords(facts, { ...command, locations, diffs }).result, "+2 −3");
});

test("en detaljoppdatering når trinnet via den eksisterende input-projeksjonen", () => {
  const base = { tool: "acp.edit", summary: "Opprinnelig tittel", input: { path: "fil.txt" } };
  let revisions = 0;
  const row = {
    ...base, acp: undefined as AcpToolDetail | undefined,
    touch: () => { revisions += 1; }, rev: () => revisions,
  };
  const acp = detail("edit", { locations: [{ path: "fil.txt" }], diffs: [{ path: "fil.txt", oldText: null, newText: "ny\n" }] });
  applyToolDetail(row, { title: "  ", detail: acp });
  assert.equal(row.summary, base.summary);
  assert.equal(row.acp, acp);
  assert.equal(JSON.stringify(row.input), JSON.stringify(base.input));
  const projected = { ...base, input: row.input };
  assert.equal(stepKind(projected), "create");
  assert.equal(stepSentence(projected), "Opprettet fil.txt");
  assert.equal(stepKind(base), "edit");
  applyToolDetail(row, { title: "Oppdatert tittel", detail: detail("edit") });
  assert.equal(row.summary, "Oppdatert tittel");
  assert.equal(stepKind(projected), "edit");
  assert.equal(row.rev(), 2);

  for (const input of [undefined, null, "tekst", ["fil.txt"]]) {
    const otherRow = { ...row, input };
    applyToolDetail(otherRow, { detail: acp });
    assert.equal(JSON.stringify(otherRow.input), JSON.stringify(input));
    assert.equal(stepKind({ ...base, input: otherRow.input }), "create");
  }
});

test("ACP-lesing, søk og oppslag inngår i den samme utforskingen", () => {
  for (const prefix of ["", "acp."]) {
    assert.equal(exploreKind(`${prefix}read`), "file");
    assert.equal(exploreKind(`${prefix}search`), "search");
    assert.equal(exploreKind(`${prefix}fetch`), "web-page");
    assert.equal(exploreKind(`${prefix}edit`), null);
  }
  const items = ["acp.read", "search", "acp.read", "fetch"].map(tool => ({ tool, summary: "" }));
  const label = exploreLabel(items, false);
  assert.equal(label.lead, "Utforsket");
  assert.match(label.parts, /^leste 2 filer.*søkte 1 gang.*leste 1 nettside$/);
});
