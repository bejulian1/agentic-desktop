import assert from "node:assert/strict";
import { test } from "node:test";
import type { DriverFailure } from "../../shared/protocol.ts";
import { formatShortElapsed, rowMeta } from "../src/state/acp-row-meta.ts";

const thread: Parameters<typeof rowMeta>[0] = {
  engineId: "test-agent",
  modelId: null,
  running: false,
  lastStatus: null,
  pendingApprovals: 0,
};
const listing = { id: "test-agent", name: "Testagent" };

test("Arbeidsgren vinner over prosjektgren, også uten prosjekt", () => {
  const worktree = { ...thread, worktreeBranch: "oppgave" };
  assert.equal(rowMeta(worktree, listing, "main", undefined, 0).branch, "oppgave");
  assert.equal(rowMeta(worktree, listing, null, undefined, 0).branch, "oppgave");
  assert.equal(rowMeta(thread, listing, "main", undefined, 0).branch, "main");
  assert.equal(rowMeta({ ...thread, worktreeBranch: "" }, listing, "main", undefined, 0).branch, "main");
  assert.equal(rowMeta(thread, listing, null, undefined, 0).branch, null);
});

test("Agentnavn hentes fra listen og faller tilbake til motor-ID", () => {
  const listed = rowMeta(thread, listing, null, undefined, 0);
  assert.equal(listed.agentName, "Testagent");
  assert.equal(listed.agentId, "test-agent");

  const unlisted = rowMeta(thread, undefined, null, undefined, 0);
  assert.equal(unlisted.agentName, "test-agent");
  assert.equal(unlisted.agentId, "test-agent");

  const unknown = rowMeta({ ...thread, engineId: undefined }, undefined, null, undefined, 0);
  assert.equal(unknown.agentName, "Agent");
  assert.equal(unknown.agentId, "acp");
});

test("Jobbstatus bruker tid siden starten når den er kjent", () => {
  const running = { ...thread, running: true, lastStatus: "error" } as const;
  assert.deepEqual(rowMeta(running, listing, null, 0, 72_999).status, { kind: "running", text: "Jobber · 1:12" });
  assert.deepEqual(rowMeta(running, listing, null, undefined, 72_999).status, { kind: "running", text: "Jobber…" });
});

test("Både godkjenninger og spørsmål gir ventestatus foran jobbstatus", () => {
  const running = { ...thread, running: true };
  const waiting = { kind: "waiting", text: "Venter på deg" };
  assert.deepEqual(rowMeta({ ...running, pendingApprovals: 1 }, listing, null, 0, 4000).status, waiting);
  assert.deepEqual(rowMeta({ ...running, pendingQuestions: 1 }, listing, null, 0, 4000).status, waiting);
});

test("Feilstatus viser feildetaljen som tittel når den er tilgjengelig", () => {
  const failed = { ...thread, lastStatus: "error" } as const;
  const failure: DriverFailure = { kind: "timeout", message: "Agenten svarte ikke i tide.", retryable: true };
  assert.deepEqual(rowMeta(failed, listing, null, undefined, 0, failure).status, {
    kind: "error",
    text: "Feilet",
    title: failure.message,
  });
  assert.equal(rowMeta(failed, listing, null, undefined, 0).status.title, undefined);
});

test("Stoppet har statustekst, mens ferdig og inaktiv har tom tekst", () => {
  assert.deepEqual(rowMeta({ ...thread, lastStatus: "stopped" }, listing, null, undefined, 0).status, { kind: "stopped", text: "Stoppet" });
  assert.deepEqual(rowMeta({ ...thread, lastStatus: "done" }, listing, null, undefined, 0).status, { kind: "done", text: "" });
  assert.deepEqual(rowMeta(thread, listing, null, undefined, 0).status, { kind: "idle", text: "" });
});

test("Tidtaking bruker hele minutter og tosifrede sekunder", () => {
  assert.equal(formatShortElapsed(-1000), "0:00");
  assert.equal(formatShortElapsed(999), "0:00");
  assert.equal(formatShortElapsed(4_999), "0:04");
  assert.equal(formatShortElapsed(60_000), "1:00");
  assert.equal(formatShortElapsed(72_000), "1:12");
  assert.equal(formatShortElapsed(3_600_000), "60:00");
});
