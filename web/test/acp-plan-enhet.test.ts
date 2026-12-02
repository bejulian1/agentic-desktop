import assert from "node:assert/strict";
import { test } from "node:test";
import type { AcpPlanEntry, Thread } from "../../shared/protocol.ts";
import { handoffAvailable, planAsPlainText, planProgress, shouldAutoCollapse } from "../src/state/acp-plan-logic.ts";

const pending = { content: "Skriv notater", status: "pending" } satisfies AcpPlanEntry;
const inProgress = { content: "Oppdater visningen", status: "in_progress" } satisfies AcpPlanEntry;
const completed = { content: "Les prosjektet", status: "completed" } satisfies AcpPlanEntry;

test("fremdrift teller ferdige trinn og velger første pågående trinn", () => {
  const secondActive = { ...inProgress, content: "Dokumenter endringen" };
  const result = planProgress([pending, completed, inProgress, secondActive]);
  assert.deepEqual(result, { done: 1, total: 4, percent: 25, current: inProgress });
  assert.equal(planProgress([completed, pending, { ...pending }]).current, pending);
  assert.equal(planProgress([completed, pending, inProgress]).percent, 33);
  assert.deepEqual(planProgress([completed]), { done: 1, total: 1, percent: 100, current: undefined });
});

test("sjekklisten lukkes automatisk fire sekunder etter at alle trinn er ferdige", () => {
  const completedAt = 1000;
  assert.equal(shouldAutoCollapse([completed], completedAt, 4999), false);
  assert.equal(shouldAutoCollapse([completed], completedAt, 5000), true);
  assert.equal(shouldAutoCollapse([completed, completed], completedAt, 8000), true);
  assert.equal(shouldAutoCollapse([completed, inProgress], completedAt, 8000), false);
  assert.equal(shouldAutoCollapse([completed, pending], completedAt, 8000), false);
  assert.equal(shouldAutoCollapse([completed], null, 8000), false);
});

test("gjennomføring krever en avsluttet kjøring i planmodus med sjekkliste eller svar", () => {
  const thread = { planMode: true, running: false, lastStatus: "done" } satisfies
    Pick<Thread, "planMode" | "running" | "lastStatus">;
  assert.equal(handoffAvailable(thread, [pending], false), true);
  assert.equal(handoffAvailable(thread, undefined, true), true);
  assert.equal(handoffAvailable(thread, [], false), false);
  assert.equal(handoffAvailable(undefined, [pending], true), false);
  assert.equal(handoffAvailable({ ...thread, planMode: false }, [pending], true), false);
  assert.equal(handoffAvailable({ ...thread, running: true }, [pending], true), false);
  for (const lastStatus of [null, "running", "error", "stopped", "interrupted"] as const) {
    assert.equal(handoffAvailable({ ...thread, lastStatus }, [pending], true), false);
  }
});

test("kopiering bevarer rekkefølgen og markerer status for hvert trinn", () => {
  const multiline = { ...pending, content: " Skriv notater\r\nOppsummer valgene " };
  assert.equal(
    planAsPlainText([completed, inProgress, multiline], "Tidligere plan"),
    "- [x] Les prosjektet\n- [~] Oppdater visningen\n- [ ] Skriv notater\n  Oppsummer valgene",
  );
});

test("null, udefinerte og tomme planer kan bruke Markdown fra tråden", () => {
  const fallback = "## Plan\n\n- Les prosjektet\n";
  for (const entries of [null, undefined, []]) {
    assert.deepEqual(planProgress(entries), { done: 0, total: 0, percent: 0, current: undefined });
    assert.equal(shouldAutoCollapse(entries, 0, 4000), false);
    assert.equal(planAsPlainText(entries, fallback), fallback);
    assert.equal(planAsPlainText(entries, null), "");
    assert.equal(planAsPlainText(entries), "");
  }
});
