import assert from "node:assert/strict";
import test from "node:test";
import type { Thread } from "../../shared/protocol.ts";
import { cycleThread } from "../src/state/thread-cycle.ts";

function thread(id: string, updatedAt: number, overrides: Partial<Thread> = {}): Thread {
  return {
    id, updatedAt, projectId: "project", mode: "code", title: id, modelId: null,
    archived: false, createdAt: 0, running: false, parentThreadId: null, origin: "user",
    permissionCap: null, pendingApprovals: 0, goal: null, goalSetAt: null, goalResumedAt: null,
    goalPausedAt: null, goalElapsedMs: 0, chapters: [], planMode: false, plan: null,
    reasoning: null, personality: null, lastStatus: null, ...overrides,
  };
}

test("sykler begge veier i nyeste-først-rekkefølge og går rundt ved enden", () => {
  const newest = thread("newest", 30);
  const middle = thread("middle", 20);
  const oldest = thread("oldest", 10);
  const threads = Object.freeze([oldest, newest, middle]);

  assert.equal(cycleThread(threads, newest.id, 1), middle);
  assert.equal(cycleThread(threads, oldest.id, 1), newest);
  assert.equal(cycleThread(threads, middle.id, -1), newest);
  assert.equal(cycleThread(threads, newest.id, -1), oldest);
});

test("sorterer lik oppdateringstid etter tråd-ID", () => {
  const alpha = thread("a", 10);
  const beta = thread("b", 10);
  const gamma = thread("c", 10);

  assert.equal(cycleThread([gamma, beta, alpha], alpha.id, 1), beta);
  assert.equal(cycleThread([gamma, beta, alpha], alpha.id, -1), gamma);
});

test("holder seg til samme prosjekt og arbeidsflate", () => {
  const olderDirect = thread("legacy", 50);
  const direct = thread("direct", 20, { engineId: "direct" });
  const otherDirectProject = thread("other-direct", 30, { projectId: "another" });
  const acp = thread("agent", 40, { engineId: "acp-agent" });
  const pi = thread("pi", 10, { engineId: "pi" });
  const otherAcpProject = thread("other-acp", 25, { projectId: "another", engineId: "pi" });
  const threads = [olderDirect, direct, otherDirectProject, acp, pi, otherAcpProject];

  assert.equal(cycleThread(threads, direct.id, -1), olderDirect);
  assert.equal(cycleThread(threads, acp.id, 1), pi);
});

test("hopper over arkiverte, midlertidige og utsatte tråder", () => {
  const now = 100;
  const first = thread("first", 50);
  const awake = thread("awake", 10, { snoozedUntil: now });
  const threads = [
    first,
    thread("archived", 40, { archived: true }),
    thread("temporary", 30, { temporary: true }),
    thread("snoozed", 20, { snoozedUntil: now + 1 }),
    awake,
  ];

  assert.equal(cycleThread(threads, first.id, 1, now), awake);
  assert.equal(cycleThread(threads, awake.id, -1, now), first);
  assert.equal(cycleThread(threads, "snoozed", 1, now), undefined);
});

test("lar fokus stå når det bare finnes én kandidat eller ingen gjeldende tråd", () => {
  const only = thread("only", 10);

  assert.equal(cycleThread([only], only.id, 1), undefined);
  for (const currentId of [undefined, null, "missing"]) {
    assert.equal(cycleThread([only, thread("second", 5)], currentId, -1), undefined);
  }
});
