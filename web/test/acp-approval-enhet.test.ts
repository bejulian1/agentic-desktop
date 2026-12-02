import assert from "node:assert/strict";
import { test } from "node:test";
import type { AcpToolKind, ApprovalPreview } from "../../shared/acp-session.ts";
import { approvalButtons, approvalHeadline, shouldHandleApprovalShortcut } from "../src/state/acp-approval.ts";

function preview(toolKind: AcpToolKind, fields: Partial<Omit<ApprovalPreview, "toolKind">> = {}): ApprovalPreview {
  return { toolKind, locations: [], options: [], ...fields };
}

test("Godkjenningsknappene viser bare tilgjengelige valg i fast rekkefølge", () => {
  assert.deepEqual(approvalButtons(undefined, false), [
    { decision: "deny", label: "Avvis", key: "Esc", title: undefined },
    { decision: "allow", label: "Tillat én gang", key: "Enter", title: undefined, primary: true },
  ]);
  const withoutAlways = preview("read", {
    options: [{ kind: "reject_always", id: "never", label: "Avvis alltid" }],
  });
  assert.deepEqual(approvalButtons(withoutAlways, false).map((button) => button.decision), ["deny", "allow"]);
  assert.deepEqual(approvalButtons(withoutAlways, true)[1], {
    decision: "allow-always", label: "Tillat alltid i denne økten", key: "A", title: undefined,
  });
});

test("Agentens valg gir verktøytips og kan tilby varig tillatelse i økten", () => {
  const ask = preview("execute", {
    options: [
      { kind: "allow_once", id: "yes", label: "Kjør denne kommandoen" },
      { kind: "reject_always", id: "never", label: "Avvis alltid" },
      { kind: "allow_always", id: "always", label: "Kjør denne typen kommandoer" },
      { kind: "reject_once", id: "no", label: "Hopp over denne kommandoen" },
    ],
  });
  const expected = [
    { decision: "deny", label: "Avvis", key: "Esc", title: "Hopp over denne kommandoen" },
    { decision: "allow-always", label: "Tillat alltid i denne økten", key: "A", title: "Kjør denne typen kommandoer" },
    { decision: "allow", label: "Tillat én gang", key: "Enter", title: "Kjør denne kommandoen", primary: true },
  ];
  assert.deepEqual(approvalButtons(ask, false), expected);
  assert.deepEqual(approvalButtons(ask, true), expected);
});

test("Overskriften bruker handlingen og første berørte fil, eller kommandoen", () => {
  const locations = [{ path: "src/app.ts" }, { path: "src/ny.ts" }];
  for (const [toolKind, verb] of [
    ["read", "Vil lese {target}"],
    ["edit", "Vil redigere {target}"],
    ["move", "Vil redigere {target}"],
    ["delete", "Vil slette {target}"],
    ["fetch", "Vil hente {target}"],
  ] as const) {
    assert.deepEqual(approvalHeadline(preview(toolKind, { locations })), { kind: toolKind, verb, target: "src/app.ts" });
  }
  assert.deepEqual(approvalHeadline(preview("execute", { locations, command: "npm run typecheck" })), {
    kind: "execute", verb: "Vil kjøre {target}", target: "npm run typecheck",
  });
  assert.deepEqual(approvalHeadline(preview("fetch", { command: "https://example.org" })), {
    kind: "fetch", verb: "Vil hente {target}", target: "https://example.org",
  });
});

test("Overskriften skiller nye filer fra redigeringer og kan bruke filstien fra diffen", () => {
  const diff = { path: "src/app.ts", oldText: null, newText: "nytt innhold" };
  assert.deepEqual(approvalHeadline(preview("edit", { diff })), {
    kind: "edit", verb: "Vil opprette {target}", target: diff.path,
  });
  assert.deepEqual(approvalHeadline(preview("edit", { diff: { ...diff, oldText: "" } })), {
    kind: "edit", verb: "Vil redigere {target}", target: diff.path,
  });
});

test("Overskriften har en generell tekst for andre verktøy og manglende mål", () => {
  for (const kind of ["search", "think", "switch_mode", "other"] as const) {
    assert.deepEqual(approvalHeadline(preview(kind, { locations: [{ path: "src" }] })), { kind, verb: "Vil bruke et verktøy" });
  }
  assert.deepEqual(approvalHeadline(preview("delete")), { kind: "delete", verb: "Vil bruke et verktøy" });
  assert.deepEqual(approvalHeadline(undefined), { kind: "other", verb: "Vil bruke et verktøy" });
});

test("Snarveiene gjelder kortet med fokus eller siste kort når meldingsfeltet er tomt", () => {
  for (const [key, decision] of [["Enter", "allow"], ["Escape", "deny"], ["a", "allow-always"], ["A", "allow-always"]] as const) {
    assert.equal(shouldHandleApprovalShortcut({ key }, { cardFocused: true, textareaHasText: true, isNewestPending: false }), decision);
    assert.equal(shouldHandleApprovalShortcut({ key }, { cardFocused: false, textareaHasText: false, isNewestPending: true }), decision);
    assert.equal(shouldHandleApprovalShortcut({ key }, { cardFocused: false, textareaHasText: true, isNewestPending: true }), null);
    assert.equal(shouldHandleApprovalShortcut({ key }, { cardFocused: false, textareaHasText: false, isNewestPending: false }), null);
  }
});

test("Snarveiene lar modifikatortaster og andre taster passere", () => {
  const focused = { cardFocused: true, textareaHasText: false, isNewestPending: true };
  for (const modifier of ["ctrlKey", "metaKey", "altKey"] as const) {
    for (const key of ["Enter", "Escape", "A"]) {
      assert.equal(shouldHandleApprovalShortcut({ key, [modifier]: true }, focused), null);
    }
  }
  assert.equal(shouldHandleApprovalShortcut({ key: "Tab" }, focused), null);
});
