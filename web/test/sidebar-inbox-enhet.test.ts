import assert from "node:assert/strict";
import { test } from "node:test";
import type { Thread } from "../../shared/protocol.ts";
import { isWorking, matchesProjectFilter, splitT3Inbox } from "../src/state/sidebar-inbox.ts";

let made = 0;
const thread = (fields: Partial<Thread> = {}): Thread => ({
  id: `t${++made}`, projectId: null, mode: "code", title: "Tråd", modelId: null, archived: false,
  createdAt: 1, updatedAt: made, running: false, parentThreadId: null, origin: "user", permissionCap: null,
  pendingApprovals: 0, goal: null, goalSetAt: null, goalResumedAt: null, goalPausedAt: null, goalElapsedMs: 0,
  chapters: [], planMode: false, plan: null, reasoning: null, personality: null, lastStatus: null,
  ...fields,
});

test("Inbox: a running thread with nothing waiting works on its own", () => {
  assert.equal(isWorking(thread({ running: true })), true);
  assert.equal(isWorking(thread({ running: true, pendingApprovals: 1 })), false, "waits for an approval");
  assert.equal(isWorking(thread({ running: true, pendingQuestions: 1 })), false, "waits for an answer");
  assert.equal(isWorking(thread({ running: true, lastStatus: "error" })), false);
  assert.equal(isWorking(thread()), false);
});

test("Inbox: archived threads go to Ferdig, newest first, and running ones to Arbeider when chosen", () => {
  const idle = thread();
  const running = thread({ running: true });
  const waiting = thread({ running: true, pendingApprovals: 2 });
  const old = thread({ archived: true, updatedAt: 10 });
  const recent = thread({ archived: true, updatedAt: 20 });
  const all = [idle, running, waiting, old, recent];

  const separate = splitT3Inbox(all, true);
  assert.deepEqual(separate.list.map((t) => t.id), [idle.id, waiting.id]);
  assert.deepEqual(separate.working.map((t) => t.id), [running.id]);
  assert.deepEqual(separate.settled.map((t) => t.id), [recent.id, old.id]);

  const inPlace = splitT3Inbox(all, false);
  assert.deepEqual(inPlace.list.map((t) => t.id), [idle.id, running.id, waiting.id], "running threads stay where they are");
  assert.deepEqual(inPlace.working, []);
});

test("Inbox: the project filter follows the mode's own kind of project", () => {
  const code = thread({ projectId: "p1" });
  const local = thread();
  const chat = thread({ mode: "chat", chatProjectId: "c1" });
  const loose = thread({ mode: "chat" });
  assert.equal(matchesProjectFilter(code, "all"), true);
  assert.equal(matchesProjectFilter(code, "project:p1"), true);
  assert.equal(matchesProjectFilter(code, "project:p2"), false);
  assert.equal(matchesProjectFilter(local, "none"), true);
  assert.equal(matchesProjectFilter(code, "none"), false);
  assert.equal(matchesProjectFilter(chat, "project:c1"), true);
  assert.equal(matchesProjectFilter(loose, "none"), true);
  assert.equal(matchesProjectFilter(chat, "none"), false);
});
