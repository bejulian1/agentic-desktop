import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pullWatchVersion } from "../../shared/linked-pr.ts";
import type { Bootstrap, PullWatchStatus, Settings, Thread } from "../../shared/protocol.ts";
import { Store } from "../src/db.ts";
import { GitHubError } from "../src/github.ts";
import { ThreadInbox } from "../src/thread-inbox.ts";
import { GOOD_TOKEN, startFakeGitHub } from "./fake-github.ts";
import { openaiText, openaiToolCall, sse, startFakeLlm } from "./fake-llm.ts";
import { ofType, startHarness, tempDir, until } from "./helpers.ts";

const HOUR = 3_600_000;
const future = () => Date.now() + HOUR;
const repo = "acme/rakett";
const threadUrl = (thread: Thread) => `/api/threads/${thread.id}`;

function ageThreads(dataDir: string, threads: Thread[]): void {
  using db = new DatabaseSync(path.join(dataDir, "agentic-desktop.db"));
  const update = db.prepare("UPDATE threads SET updated_at = ? WHERE id = ?");
  for (const thread of threads) update.run(Date.now() - 48 * HOUR, thread.id);
}

test("startup and settings changes settle inactive threads while protecting active, waiting, pinned, snoozed and temporary threads", async (t) => {
  const dataDir = tempDir(t);
  let startup: Thread;
  const seeded = new Store(dataDir);
  try {
    startup = seeded.createThread(null, "chat", null, { title: "Oppstart" });
    seeded.updateSettings({ autoSettleAfterHours: 24 });
    ageThreads(dataDir, [startup]);
  } finally {
    seeded.close();
  }
  const h = await startHarness(t, { dataDir });
  const store = h.app.store;
  assert.equal(store.thread(startup.id)?.archived, true);
  await h.api("PATCH", "/api/settings", { autoSettleAfterHours: null });
  const [old, recent, pinned, running, approving, answering, snoozed, temporary, archived] =
    await Promise.all(Array.from({ length: 9 }, () => h.thread(null)));
  store.isRunning = (id) => id === running.id;
  store.pendingApprovals = (id) => Number(id === approving.id);
  store.pendingQuestions = (id) => Number(id === answering.id);
  store.markTemporary(temporary.id);
  store.updateThread(archived.id, { archived: true });
  await h.api("PATCH", threadUrl(pinned), { pinned: true });
  await h.api("PATCH", threadUrl(snoozed), { snoozedUntil: future() });
  ageThreads(dataDir, [old, pinned, running, approving, answering, snoozed, temporary, archived]);

  const socket = await h.socket();
  await h.api("PATCH", "/api/settings", { autoSettleAfterHours: 24 });
  await socket.waitFor((message) => message.type === "thread.changed" && message.thread.id === old.id && message.thread.archived);
  for (const thread of [recent, pinned, running, approving, answering, snoozed, temporary]) {
    assert.equal(store.thread(thread.id)?.archived, false, thread.id);
  }
  assert.equal(store.thread(archived.id)?.archived, true);
  assert.ok(!socket.received.some((message) => message.type === "thread.changed" && message.thread.id === archived.id));
});

test("linked merged and closed PRs settle eligible threads with mocked GitHub status", async (t) => {
  const github = await startFakeGitHub();
  const previousApi = process.env.AD_GITHUB_API;
  process.env.AD_GITHUB_API = github.url;
  t.after(async () => {
    if (previousApi === undefined) delete process.env.AD_GITHUB_API;
    else process.env.AD_GITHUB_API = previousApi;
    await github.close();
  });
  const h = await startHarness(t);
  await h.api("PUT", "/api/github/token", { token: GOOD_TOKEN });
  github.setPullState(41, "MERGED");
  github.setPullState(42, "CLOSED");
  github.setPullState(45, "OPEN");
  const [merged, closed, open, pinned, running, waiting, snoozed, unlinked] = await Promise.all(Array.from({ length: 8 }, () => h.thread(null)));
  h.app.store.isRunning = (id) => id === running.id;
  h.app.store.pendingQuestions = (id) => Number(id === waiting.id);
  for (const [thread, number] of [[merged, 41], [closed, 42], [open, 45], [pinned, 42], [running, 42], [waiting, 42], [snoozed, 42]] as const) {
    await h.api("PATCH", threadUrl(thread), { linkedPr: { repo, number } });
  }
  await h.api("PATCH", threadUrl(pinned), { pinned: true });
  await h.api("PATCH", threadUrl(snoozed), { snoozedUntil: future() });
  assert.equal(github.requests.filter((request) => request.path === "/graphql").length, 0);
  const socket = await h.socket();
  await h.api("PATCH", "/api/settings", { autoSettleOnPrClose: true });
  for (const thread of [merged, closed]) {
    await socket.waitFor((message) => message.type === "thread.changed" && message.thread.id === thread.id && message.thread.archived);
  }
  for (const thread of [open, pinned, running, waiting, snoozed, unlinked]) {
    assert.equal(h.app.store.thread(thread.id)?.archived, false, thread.id);
  }

  const watch = { threadId: open.id, repo, number: "46" };
  github.setPullState(46, "OPEN");
  const status = await h.api<PullWatchStatus>("POST", "/api/github/pull-watch", { ...watch, link: true });
  assert.deepEqual(h.app.store.thread(open.id)?.linkedPr, { repo, number: 46, url: `https://github.com/${repo}/pull/46` });
  await h.api("PATCH", threadUrl(open), { snoozedUntil: future() });
  await h.api("POST", "/api/github/pull-watch", { ...watch, previous: pullWatchVersion(status) });
  assert.ok(h.app.store.thread(open.id)?.snoozedUntil, "samme status holder tråden utsatt");
  github.setPullState(46, "MERGED");
  await h.api("POST", "/api/github/pull-watch", { ...watch, previous: pullWatchVersion(status) });
  assert.equal(h.app.store.thread(open.id)?.snoozedUntil, null, "oppfølgingen vekker en utsatt tråd");
  assert.equal(h.app.store.thread(open.id)?.archived, false, "tråden var utsatt da PR-en ble sjekket");
  await h.api("POST", "/api/github/pull-watch", watch);
  assert.equal(h.app.store.thread(open.id)?.archived, true);
});

test("a pending PR check revalidates thread state and its linked PR before settling", async (t) => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  store.updateSettings({ autoSettleOnPrClose: true });
  const pull = { repo, number: 42 };
  const [pinned, running, relinked, snoozed, eligible] = Array.from({ length: 5 }, () => {
    const thread = store.createThread(null, "chat", null);
    store.updateThread(thread.id, { linkedPr: pull });
    return thread;
  });
  const pending = Promise.withResolvers<PullWatchStatus>();
  const changed: string[] = [];
  let reads = 0;
  const inbox = new ThreadInbox(store, (id) => changed.push(id), () => {
    reads++;
    return pending.promise;
  });
  const checking = inbox.checkPulls();
  store.isRunning = (id) => id === running.id;
  store.updateThread(pinned.id, { pinned: true });
  store.updateThread(relinked.id, { linkedPr: { repo, number: 43 } });
  store.updateThread(snoozed.id, { snoozedUntil: future() });
  pending.resolve({ ...pull, title: "PR", url: `https://github.com/${repo}/pull/42`, state: "MERGED",
    head: "mock", draft: false, checks: null, review: null });
  await checking;
  assert.equal(reads, 1, "the same PR is checked once per sweep");
  assert.deepEqual(changed, [eligible.id]);
  assert.equal(store.thread(eligible.id)?.archived, true);
});

test("activity clears snooze on messages, completion and requests for approval or input", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Local", baseUrl: llm.url });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Local", model: "test", contextWindow: 64_000 });
  const chat = await h.thread(null, "chat", model.id);
  const socket = await h.socket();
  const response = Promise.withResolvers<void>();
  t.after(() => response.resolve());
  llm.reply(async (req, res) => {
    await response.promise;
    await sse(openaiText("Ferdig"))(req, res);
  });
  await h.api("PATCH", threadUrl(chat), { snoozedUntil: future() });
  await h.api("POST", `${threadUrl(chat)}/messages`, { text: "Vekk tråden" });
  await socket.waitFor((message) => message.type === "thread.changed" && message.thread.id === chat.id && message.thread.snoozedUntil === null);
  await h.api("PATCH", threadUrl(chat), { snoozedUntil: future() });
  response.resolve();
  await h.finished(chat.id);
  assert.equal(h.app.store.thread(chat.id)?.snoozedUntil, null);

  const project = await h.project(undefined, { permissionMode: "ask" });
  const code = await h.thread(project.id, "code", model.id);
  const approve = Promise.withResolvers<void>();
  const input = Promise.withResolvers<void>();
  t.after(() => { approve.resolve(); input.resolve(); });
  llm.reply(async (req, res) => {
    await approve.promise;
    await sse(openaiToolCall("run_command", { command: "echo test" }, "approval"))(req, res);
  });
  llm.reply(async (req, res) => {
    await input.promise;
    await sse(openaiToolCall("ask_user", { questions: [{ id: "test", question: "Fortsette?" }] }, "question"))(req, res);
  });
  await h.api("POST", `${threadUrl(code)}/messages`, { text: "Be om tillatelse" });
  await h.api("PATCH", threadUrl(code), { snoozedUntil: future() });
  approve.resolve();
  await socket.waitFor((message) => message.type === "thread.changed" && message.thread.id === code.id &&
    message.thread.pendingApprovals === 1 && message.thread.snoozedUntil === null);
  const approval = ofType((await h.events(code.id)).map(({ event }) => event), "approval.requested")[0];
  await h.api("POST", `/api/approvals/${approval.approvalId}`, { decision: "deny" });
  await h.api("PATCH", threadUrl(code), { snoozedUntil: future() });
  input.resolve();
  await socket.waitFor((message) => message.type === "thread.changed" && message.thread.id === code.id &&
    message.thread.pendingQuestions === 1 && message.thread.snoozedUntil === null);
  await h.api("POST", `${threadUrl(code)}/stop`);
  await h.finished(code.id);

  await h.api("PATCH", "/api/settings", { snoozeWakeOnActivity: false });
  const untilWake = future();
  await h.api("PATCH", threadUrl(chat), { snoozedUntil: untilWake });
  llm.reply(sse(openaiText("Ferdig mens tråden er utsatt")));
  await h.api("POST", `${threadUrl(chat)}/messages`, { text: "Behold utsettelsen" });
  await h.finished(chat.id, 2);
  assert.equal(h.app.store.thread(chat.id)?.snoozedUntil, untilWake);
});

test("sidebar settings default for legacy databases and persist partial PATCH updates", async (t) => {
  const dataDir = tempDir(t);
  new Store(dataDir).close();
  {
    using db = new DatabaseSync(path.join(dataDir, "agentic-desktop.db"));
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('settings', ?)").run(JSON.stringify({ theme: "dark" }));
  }

  const sidebarSettings = ({ sidebarGroupByProject, sidebarSeparateWorking }: Settings) => ({ sidebarGroupByProject, sidebarSeparateWorking });
  const defaults = { sidebarGroupByProject: false, sidebarSeparateWorking: true };
  const updated = { sidebarGroupByProject: true, sidebarSeparateWorking: false };

  await t.test("read defaults and update through the API", async (t) => {
    const h = await startHarness(t, { dataDir });
    const getSettings = () => h.api<Settings>("GET", "/api/settings");
    const patchSettings = (patch: unknown) => h.api<Settings>("PATCH", "/api/settings", patch);

    assert.deepEqual(sidebarSettings(await getSettings()), defaults);
    assert.deepEqual(sidebarSettings((await h.api<Bootstrap>("GET", "/api/bootstrap")).settings), defaults);
    assert.deepEqual(sidebarSettings(await patchSettings({ sidebarGroupByProject: true })), { ...defaults, sidebarGroupByProject: true });
    assert.deepEqual(sidebarSettings(await patchSettings({ sidebarSeparateWorking: false })), updated);
    await assert.rejects(patchSettings({ sidebarGroupByProject: "false" }), { status: 400 });
    await assert.rejects(patchSettings({ sidebarGroupByProject: false, sidebarSeparateWorking: null }), { status: 400 });
    assert.deepEqual(sidebarSettings(await getSettings()), updated);
  });

  const reopened = new Store(dataDir);
  try {
    const settings = reopened.settings();
    assert.deepEqual(sidebarSettings(settings), updated);
    assert.equal(settings.theme, "dark");
  } finally {
    reopened.close();
  }
});

test("inbox settings and thread snooze/PR links validate and persist", async (t) => {
  const h = await startHarness(t);
  const thread = await h.thread(null);
  const defaults = { autoSettleAfterHours: null, autoSettleOnPrClose: false, snoozeWakeOnActivity: true, hideWorkingThreads: false, sidebarGroupBy: "project" };
  const read = async () => (await h.api("GET", "/api/bootstrap")).settings;
  const pick = (settings: Record<string, unknown>) => Object.fromEntries(Object.keys(defaults).map((key) => [key, settings[key]]));
  assert.deepEqual(pick(await read()), defaults);
  const changed = { ...defaults, autoSettleAfterHours: 168, snoozeWakeOnActivity: false, hideWorkingThreads: true, sidebarGroupBy: "inbox" };
  await h.api("PATCH", "/api/settings", changed);
  assert.deepEqual(pick(await read()), changed);
  for (const patch of [{ autoSettleAfterHours: 48 }, { autoSettleAfterHours: "24" }, { autoSettleOnPrClose: "true" },
    { hideWorkingThreads: 1 }, { snoozeWakeOnActivity: null }, { sidebarGroupBy: "custom" }]) {
    await assert.rejects(h.api("PATCH", "/api/settings", patch), /400/);
  }
  const linkedPr = { repo, number: 42, url: `https://github.com/${repo}/pull/42` };
  const snoozedUntil = future();
  const patched = await h.api("PATCH", threadUrl(thread), { linkedPr: { ...linkedPr, url: `${linkedPr.url}?tab=files` }, snoozedUntil });
  assert.deepEqual(patched.linkedPr, linkedPr);
  assert.equal(h.app.store.thread(thread.id)?.snoozedUntil, snoozedUntil);
  for (const bad of [{ repo: "acme/..", number: 42 }, { repo, number: 0 }, { repo, number: 42.5 }, { repo, number: 2_147_483_648 },
    { ...linkedPr, url: "https://example.com/acme/rakett/pull/42" }, { ...linkedPr, url: `${linkedPr.url}0` }]) {
    await assert.rejects(h.api("PATCH", threadUrl(thread), { linkedPr: bad }), /400/);
  }
  for (const bad of ["tomorrow", Date.now() - HOUR, future() + 0.5, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(h.api("PATCH", threadUrl(thread), { snoozedUntil: bad }), /400/);
  }
  const reset = await h.api("PATCH", threadUrl(thread), { snoozedUntil: null, linkedPr: null });
  assert.deepEqual([reset.snoozedUntil, reset.linkedPr], [null, null]);
  await h.api("PATCH", "/api/settings", { shortcuts: { "thread.snooze": "Mod+Alt+Z" } });
  await until(async () => (await read()).shortcuts["thread.snooze"] === "Mod+Alt+Z", "hurtigtasten er lagret");
});

test("restored threads, expired snoozes, parent wake chains, preview counts, dead PRs, rate limits and close() behave safely", async (t) => {
  const dataDir = tempDir(t);
  const h = await startHarness(t, { dataDir });
  const store = h.app.store;

  // 1. Restore after auto-settle touches updated_at so the next sweep does not re-archive it.
  const old = await h.thread(null);
  ageThreads(dataDir, [old]);
  const preview = await h.api<{ ids: string[]; count: number }>("GET", "/api/threads/inbox-preview?hours=24");
  assert.deepEqual(preview, { ids: [old.id], count: 1 });
  await h.api("PATCH", "/api/settings", { autoSettleAfterHours: 24 });
  assert.equal(store.thread(old.id)?.archived, true);
  await h.api("POST", "/api/threads/archive", { ids: [old.id], archived: false });
  await h.api("PATCH", "/api/settings", { autoSettleAfterHours: 24 });
  assert.equal(store.thread(old.id)?.archived, false, "restored thread must stay unarchived on next sweep");

  // 2. Expired snooze on an old thread does not immediately auto-settle.
  const snoozedOld = await h.thread(null);
  ageThreads(dataDir, [snoozedOld]);
  {
    using db = new DatabaseSync(path.join(dataDir, "agentic-desktop.db"));
    db.prepare("UPDATE threads SET snoozed_until = ? WHERE id = ?").run(Date.now() - 1000, snoozedOld.id);
  }
  await h.api("PATCH", "/api/settings", { autoSettleAfterHours: 24 });
  assert.equal(store.thread(snoozedOld.id)?.archived, false, "recently expired snooze must not settle right away");

  // 3. Corrupt linked_pr JSON in SQLite does not break thread loading.
  {
    using db = new DatabaseSync(path.join(dataDir, "agentic-desktop.db"));
    db.prepare("UPDATE threads SET linked_pr = ? WHERE id = ?").run("{bad-json", snoozedOld.id);
  }
  assert.equal(store.thread(snoozedOld.id)?.linkedPr, null);

  // 4. Subagent approval/question events wake snoozed parent & grandparent chains.
  const grandparent = store.createThread(null, "code", null, { title: "Besteforelder" });
  const parent = store.createThread(null, "code", null, { title: "Forelder", parentThreadId: grandparent.id });
  const child = store.createThread(null, "code", null, { title: "Underagent", parentThreadId: parent.id });
  const eventInbox = new ThreadInbox(store, () => {}, async () => { throw new Error("unused"); });
  store.updateThread(grandparent.id, { snoozedUntil: future() });
  store.updateThread(parent.id, { snoozedUntil: future() });
  eventInbox.onEvent({ threadId: child.id, seq: 1, at: Date.now(), event: { type: "approval.requested", approvalId: "a1", callId: "c1", title: "Kjør kommando", detail: "echo", canAllowAlways: false, runId: "r1" } });
  assert.equal(store.thread(parent.id)?.snoozedUntil, null);
  assert.equal(store.thread(grandparent.id)?.snoozedUntil, null);

  store.updateThread(parent.id, { snoozedUntil: future() });
  eventInbox.onEvent({ threadId: child.id, seq: 2, at: Date.now(), event: { type: "question.requested", threadId: child.id, callId: "c2", requestId: "q1", runId: "r1", questions: [] } });
  assert.equal(store.thread(parent.id)?.snoozedUntil, null);

  // 5. Dead (not-found) PR links are not polled repeatedly, rate-limit backs off, and close() stops sweeps.
  const unitDir = tempDir(t);
  const unitStore = new Store(unitDir);
  t.after(() => unitStore.close());
  unitStore.updateSettings({ autoSettleOnPrClose: true, autoSettleAfterHours: 24 });
  const missing = unitStore.createThread(null, "chat", null);
  const limited = unitStore.createThread(null, "chat", null);
  unitStore.updateThread(missing.id, { linkedPr: { repo, number: 404 } });
  unitStore.updateThread(limited.id, { linkedPr: { repo, number: 429 } });
  const calls: number[] = [];
  const now = Date.now();
  const minute = 60_000;
  let generation = 0;
  let mode: "not-found" | "rate-limit" = "not-found";
  let resetAt = now + 40 * minute;
  const inbox = new ThreadInbox(unitStore, () => {}, async (pull) => {
    calls.push(pull.number);
    if (pull.number === 404 && mode === "not-found") throw new GitHubError("not-found", "Fant ikke PR", 404);
    if (pull.number === 429 && mode === "rate-limit") throw new GitHubError("rate-limit", "Grense nådd", 403, resetAt);
    return { repo: pull.repo, number: pull.number, title: "PR", url: `https://github.com/${pull.repo}/pull/${pull.number}`, state: "OPEN", head: "h", draft: false, checks: null, review: null };
  }, () => generation);
  await inbox.checkPulls(now);
  assert.deepEqual(calls, [404, 429]);
  calls.length = 0;
  mode = "rate-limit";
  await inbox.checkPulls(now + 5 * minute);
  assert.deepEqual(calls, [429], "404 dead PR must not be polled again");
  calls.length = 0;
  await inbox.checkPulls(resetAt - 1);
  await inbox.checkThreadPull(limited.id, resetAt - 1);
  assert.deepEqual(calls, [], "both check paths wait for GitHub's reset");
  mode = "not-found";
  await inbox.checkThreadPull(limited.id, resetAt);
  assert.deepEqual(calls, [429], "the reported reset ends backoff");
  calls.length = 0;
  mode = "rate-limit";
  resetAt = now + 200 * minute;
  await inbox.checkThreadPull(limited.id, now + 40 * minute);
  assert.deepEqual(calls, [429]);
  calls.length = 0;
  await inbox.checkPulls(now + 100 * minute - 1);
  assert.deepEqual(calls, []);
  mode = "not-found";
  await inbox.checkPulls(now + 100 * minute);
  assert.deepEqual(calls, [404, 429], "backoff is capped at one hour");
  calls.length = 0;
  generation++;
  await inbox.checkPulls(now + 101 * minute);
  assert.deepEqual(calls, [404, 429], "changing accounts clears both negative entries and backoff");
  calls.length = 0;
  await inbox.checkThreadPull(missing.id, now + 131 * minute - 1);
  assert.deepEqual(calls, [], "negative entries survive multiple sweeps");
  await inbox.checkPulls(now + 131 * minute);
  assert.deepEqual(calls, [404, 429], "negative entries expire after 30 minutes");
  inbox.close();
  const staleAfterClose = unitStore.createThread(null, "chat", null);
  ageThreads(unitDir, [staleAfterClose]);
  inbox.sweep();
  assert.equal(unitStore.thread(staleAfterClose.id)?.archived, false, "close() stops sweeps");
});
