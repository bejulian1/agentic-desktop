import assert from "node:assert/strict";
import { test } from "node:test";
import type { DriverAvailability, DriverListing, DriverSetupStatus } from "../../shared/protocol.ts";
import { branchSlug, clearDraftEnvironment, draftEnvironment, prepareDraftWorktree, readinessOf, setDraftEnvironment } from "../src/state/acp-draft.ts";

test("grennavn normaliserer norsk tekst og andre diakritiske tegn", () => {
  assert.equal(branchSlug("Ærlig Øvelse Å prøve café"), "ad/aerlig-ovelse-a-prove-cafe");
});

test("grennavn fjerner Git-spesialtegn og avsluttende .lock", () => {
  assert.equal(branchSlug(" /.-Fiks..@{meny}/-./.lock "), "ad/fiks-meny");
  assert.equal(branchSlug("Oppgave.LOCK"), "ad/oppgave");
  assert.equal(branchSlug("Oppgave.lock/-"), "ad/oppgave");
  assert.equal(branchSlug(".lock"), "ad/ny-oppgave");
});

test("grennavn bruker høyst seks ord og 48 tegn med prefikset", () => {
  assert.equal(branchSlug("en to tre fire fem seks sju åtte"), "ad/en-to-tre-fire-fem-seks");
  assert.equal(branchSlug("x".repeat(100)), `ad/${"x".repeat(45)}`);
  assert.equal(branchSlug(`${"x".repeat(44)} videre`), `ad/${"x".repeat(44)}`);
});

test("tom tekst, mellomrom og tegn gir standardnavnet", () => {
  for (const input of ["", " \n\t ", " /..@{-- }!", "⭐"]) {
    assert.equal(branchSlug(input), "ad/ny-oppgave");
  }
});

const availability: DriverAvailability = {
  id: "test",
  kind: "acp",
  name: "Testagent",
  installed: true,
  authState: "ready",
  models: [],
  capabilities: {
    streaming: true, thinking: false, planMode: false, steer: false,
    resumeSession: false, mcpForwarding: false, multiModel: false,
  },
  checkedAt: 0,
};

function setup(nextStep: DriverSetupStatus["nextStep"]): DriverSetupStatus {
  return {
    guided: true,
    cli: { ok: nextStep !== 1, binaries: [], installCommand: "", canManagedInstall: false },
    auth: { state: nextStep === 2 ? "needs-auth" : "authenticated", loginCommand: "" },
    probe: { ok: nextStep === null, modelCount: 0 },
    nextStep,
  };
}

test("agentstatus viser første nødvendige oppsettstrinn", () => {
  const listing: Pick<DriverListing, "availability" | "setup"> = { availability };
  const missing = { tone: "error", label: "Ikke installert", action: "setup" };
  const login = { tone: "warn", label: "Krever innlogging", action: "login" };
  const inactive = { tone: "warn", label: "Ikke aktivert", action: "setup" };
  const ready = { tone: "ready", label: "Klar", action: null };

  assert.deepEqual(readinessOf(undefined, true), missing);
  assert.deepEqual(readinessOf({ availability: null }, false), missing);
  assert.deepEqual(readinessOf({ availability: { ...availability, installed: false } }, true), missing);
  assert.deepEqual(readinessOf({ ...listing, setup: setup(1) }, true), missing);
  assert.deepEqual(readinessOf({ ...listing, setup: setup(2) }, false), login);
  assert.deepEqual(readinessOf({ availability: { ...availability, authState: "needs-auth" } }, false), login);
  assert.deepEqual(readinessOf({ availability: { ...availability, setup: setup(3) } }, true), inactive);
  assert.deepEqual(readinessOf({ availability: { ...availability, authState: "error" } }, true), inactive);
  assert.deepEqual(readinessOf(listing, false), inactive);
  assert.deepEqual(readinessOf(listing, true), ready);
  assert.deepEqual(readinessOf({ ...listing, setup: setup(null) }, true), ready);
});

test("hver rute velger, endrer og nullstiller miljø uavhengig", () => {
  assert.equal(draftEnvironment("rute-a"), "local");
  setDraftEnvironment("rute-a", { worktree: "ad/ny-oppgave" });
  assert.deepEqual(draftEnvironment("rute-a"), { worktree: "ad/ny-oppgave" });
  assert.equal(draftEnvironment("rute-b"), "local");
  setDraftEnvironment("rute-a", { worktree: "ad/oppdatert" });
  setDraftEnvironment("rute-b", { worktree: "ad/annen" });
  assert.deepEqual(draftEnvironment("rute-a"), { worktree: "ad/oppdatert" });
  setDraftEnvironment("rute-a", "local");
  assert.equal(draftEnvironment("rute-a"), "local");
  assert.deepEqual(draftEnvironment("rute-b"), { worktree: "ad/annen" });
  clearDraftEnvironment("rute-b");
  assert.equal(draftEnvironment("rute-b"), "local");
});

test("nytt forsøk gjenbruker opprettet arbeidstre for samme miljøvalg", async () => {
  const environment = { worktree: "ad/oppgave" };
  const unavailable = new Error("Git-handlingen pågår");
  await assert.rejects(prepareDraftWorktree(environment, async () => { throw unavailable; }), unavailable);
  const created = prepareDraftWorktree(environment, async () => "prosjekt-id");
  const reuse = () => prepareDraftWorktree(environment, async () => {
    assert.fail("Arbeidstreet skal gjenbrukes");
  });
  assert.equal(reuse(), created);
  assert.equal(await created, "prosjekt-id");
  assert.equal(await reuse(), "prosjekt-id");
});
