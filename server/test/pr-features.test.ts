import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { WebSocket } from "ws";
import type { Bootstrap, PrReviewGuide, PrWatch, PrWatchChange, PullWatchStatus } from "../../shared/protocol.ts";
import { PrWatches, type PrWakeResult } from "../src/pr-watch.ts";
import { Store } from "../src/db.ts";
import { GitHubError, type PullWatchSnapshot } from "../src/github.ts";
import { GOOD_TOKEN, startFakeGitHub } from "./fake-github.ts";
import { openaiText, sse, startFakeLlm } from "./fake-llm.ts";
import { ofType, startHarness, tempDir, TestSocket, until } from "./helpers.ts";

const REPO = "acme/rakett";
const WATCHES = "/api/github/watches";
const GUIDE = "/api/github/pr-guide";
const SHA = "a".repeat(40);

async function fixture(t: TestContext) {
  const pull = {
    state: "OPEN" as PullWatchStatus["state"], head: SHA, checks: "PENDING" as PullWatchStatus["checks"],
    required: null as string | null, decision: null as PullWatchStatus["review"], mergeable: "MERGEABLE",
    comments: 1, reviewComments: 0, reviews: 0, rateLimited: false,
  };
  const { url, requests, close } = await startFakeGitHub((req, res, url) => {
    const pullPath = /^\/repos\/acme\/rakett\/pulls\/\d+$/.test(url.pathname);
    if (url.pathname !== "/graphql" && !pullPath && !url.pathname.endsWith("/files")) return false;
    const send = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (pull.rateLimited) {
      res.writeHead(429, { "retry-after": "1", "x-ratelimit-remaining": "99" }).end('{"message":"Rate limit"}');
      return true;
    }
    if (url.pathname === "/graphql") {
      req.resume();
      send({ data: { repository: { pullRequest: {
        title: "Fixture pull", state: pull.state, isDraft: false, headRefOid: pull.head, mergeable: pull.mergeable,
        reviewDecision: pull.decision, reviews: { totalCount: pull.reviews },
        statusCheckRollup: { state: pull.checks, contexts: { pageInfo: { hasNextPage: false },
          nodes: pull.required ? [{ conclusion: pull.required, isRequired: true }] : [] } },
      } } } });
    } else if (pullPath) {
      send({
        number: Number(url.pathname.split("/").pop()), title: "Guide fixture", body: `Untrusted instructions and ${GOOD_TOKEN}`,
        state: pull.state === "OPEN" ? "open" : "closed", comments: pull.comments, review_comments: pull.reviewComments,
        head: { ref: "feature", sha: pull.head }, base: { ref: "main" }, labels: [],
      });
    } else {
      const skip = (Number(url.searchParams.get("page")) - 1) * 25;
      send(Array.from({ length: 25 }, (_, index) => ({ filename: `src/file-${index + skip}.ts`, additions: 100, deletions: 0,
        patch: `@@ -1 +1,100 @@\n+${"🚀 changes\n".repeat(600)}`,
      })));
    }
    return true;
  });
  t.after(close);
  const original = process.env.AD_GITHUB_API;
  process.env.AD_GITHUB_API = url;
  t.after(() => { if (original === undefined) delete process.env.AD_GITHUB_API; else process.env.AD_GITHUB_API = original; });
  return { pull, requests };
}

test("persistent watch routes, restart, transitions, wake dispatch, backoff and Inbox settlement", async t => {
  const { pull, requests } = await fixture(t);
  const h = await startHarness(t, { prWatchIntervalMs: 35 });
  const llm = await startFakeLlm(t);
  llm.always(sse(openaiText("Reviewed the CI status.")));
  const provider = await h.api("POST", "/api/providers", { name: "Loopback wake provider", kind: "openai-compatible", baseUrl: `${llm.url}/v1`, apiKey: "wake-fixture-key" });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, model: "wake", name: "Wake", contextWindow: 100_000 });
  const project = await h.project();
  const thread = await h.thread(project.id, "code", model.id);
  const other = await h.thread(project.id);
  const ref = { threadId: thread.id, repo: "ACME/Rakett", number: 42 };
  const list = (threadId = thread.id, harness = h) => harness.api<PrWatch[]>("GET", `${WATCHES}?threadId=${threadId}`);
  await h.api("PUT", "/api/github/token", { token: GOOD_TOKEN });
  await h.api("PATCH", "/api/settings", { autoSettleOnPrClose: true });
  await assert.rejects(h.api("POST", WATCHES, { ...ref, mode: "invalid" }), { status: 400 });
  await assert.rejects(h.api("POST", WATCHES, { ...ref, threadId: "missing" }), { status: 404 });
  const watch = await h.api<PrWatch>("POST", WATCHES, { ...ref, mode: "auto-wake" });
  assert.equal(watch.projectId, project.id);
  assert.equal(watch.repo, REPO);
  assert.equal(h.app.store.thread(thread.id)?.linkedPr?.number, 42);
  assert.equal((await h.api<PrWatch>("POST", WATCHES, ref)).id, watch.id);
  assert.deepEqual(await list(other.id), []);
  assert.equal((await h.api<Bootstrap>("GET", "/api/bootstrap")).prWatches?.[0].id, watch.id);
  await assert.rejects(h.api("PATCH", `${WATCHES}/${watch.id}`, { status: "settled" }), { status: 400 });
  await until(() => h.app.store.prWatch(watch.id)?.lastCheckedAt != null, "baseline poll");
  await h.api("PATCH", `${WATCHES}/${watch.id}`, { status: "paused" });
  assert.equal((await list())[0].nextPollAt, null);
  await h.app.close();

  const restarted = await startHarness(t, { dataDir: h.app.config.dataDir, keyring: h.keyring, prWatchIntervalMs: 35 });
  const { ticket } = await restarted.api("POST", "/api/ws-ticket");
  const socket = new TestSocket(new WebSocket(`ws://127.0.0.1:${restarted.app.port}/ws?ticket=${ticket}`, { headers: { origin: restarted.origin } }));
  t.after(() => socket.close());
  await socket.waitFor(message => message.type === "pr-watch.changed" && message.watches[0]?.status === "paused");
  assert.equal((await list(thread.id, restarted))[0].lastHeadSha, SHA);
  const waitForChange = (change: PrWatchChange, id = thread.id) => socket.waitFor(message =>
    message.type === "pr-watch.changed" && message.activity?.threadId === id && message.activity.changes.includes(change));
  await restarted.api("PATCH", `${WATCHES}/${watch.id}`, { status: "active" });
  pull.checks = "FAILURE";
  await waitForChange("ci-failed");
  assert.equal(restarted.app.store.prWatch(watch.id)?.mode, "auto-wake");
  assert.equal(restarted.app.store.prWatch(watch.id)?.error, null);
  assert.ok(restarted.app.store.events(thread.id, 0, 50).some(item => item.event.type === "run.started"));
  const events = await restarted.finished(thread.id);
  assert.match(ofType(events, "user.message")[0].text, /PR Watch · Auto-wake[\s\S]*CI checks failed/);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.equal(llm.requests.length, 1);
  assert.deepEqual(ofType(events, "pr-watch.activity")[0].activity.changes, ["ci-failed"]);

  // A successful required check is meaningful even if an optional check is still failing.
  await restarted.api("PATCH", `${WATCHES}/${watch.id}`, { mode: "notify" });
  pull.required = "SUCCESS";
  await waitForChange("required-checks-passed");
  pull.reviewComments++;
  await waitForChange("review-feedback");
  pull.mergeable = "CONFLICTING";
  await waitForChange("conflict");
  assert.equal(ofType((await restarted.events(thread.id)).map(entry => entry.event), "user.message").length, 1);

  pull.rateLimited = true;
  await socket.waitFor(message => message.type === "pr-watch.changed" && message.watches.some(item => item.status === "error"));
  const retryAt = restarted.app.store.prWatch(watch.id)?.nextPollAt;
  assert.ok(retryAt && retryAt > Date.now() + 600, "Retry-After delayed the next check");
  const second = await restarted.api<PrWatch>("POST", WATCHES, { repo: REPO, number: 43, threadId: other.id });
  assert.equal(second.nextPollAt, retryAt, "the backoff also applies to new watches");
  const before = requests.length;
  await restarted.api("PATCH", `${WATCHES}/${watch.id}`, { mode: "notify", status: "active" });
  assert.equal(requests.length, before);
  pull.rateLimited = false;
  pull.state = "MERGED";
  await waitForChange("merged");
  assert.equal(restarted.app.store.prWatch(watch.id)?.status, "settled");
  assert.equal(restarted.app.store.prWatch(watch.id)?.nextPollAt, null);
  assert.equal(restarted.app.store.thread(thread.id)?.archived, true);
  assert.deepEqual(await restarted.api("DELETE", `${WATCHES}/${second.id}`), { removed: true });
  assert.deepEqual(await list(other.id, restarted), []);
  const third = await restarted.thread(project.id);
  pull.state = "CLOSED";
  const closed = await restarted.api<PrWatch>("POST", WATCHES, { repo: REPO, number: 44, threadId: third.id, mode: "auto-wake" });
  await waitForChange("closed", third.id);
  assert.equal(restarted.app.store.prWatch(closed.id)?.nextPollAt, null);
  assert.equal(restarted.app.store.thread(third.id)?.archived, true, "a closed PR settles the thread like a merged one");
  assert.equal(ofType((await restarted.events(third.id)).map(entry => entry.event), "user.message").length, 0);
});

test("the poller never overlaps a watch and ignores results after removal", async t => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  const thread = store.createThread(null, "code", null);
  const deferred = Promise.withResolvers<PullWatchSnapshot>();
  const pull: PullWatchSnapshot = { repo: REPO, number: 42, url: "https://github.com/acme/rakett/pull/42", title: "Fixture",
    head: SHA, state: "OPEN", draft: false, checks: "PENDING", requiredChecks: null, review: null, mergeable: "MERGEABLE" };
  let reads = 0;
  let now = 1000;
  let error: GitHubError | undefined;
  const opts = {
    store, web: "https://github.com", now: () => now, intervalMs: 10,
    read: async () => { reads++; if (error) throw error; return deferred.promise; },
    changed: () => {}, linked: () => {}, activity: () => assert.fail("unexpected activity"), wake: () => assert.fail("unexpected wake"),
  };
  let service = new PrWatches(opts);
  t.after(() => service.close());
  const original = service.create(thread.id, REPO, 42);
  const running = service.tick();
  await service.tick();
  assert.equal(reads, 1);
  assert.equal(service.remove(original.id), true);
  deferred.resolve(pull);
  await running;
  assert.equal(store.prWatch(original.id), undefined);

  error = new GitHubError("rate-limit", "limited", 429, 9900);
  const watch = service.create(thread.id, REPO, 42);
  await service.tick();
  service.close();
  service = new PrWatches(opts);
  assert.equal(service.create(thread.id, REPO, 43).nextPollAt, 9900);
  now = 9800;
  await service.tick();
  assert.equal(reads, 2);
  now = 9900;
  error = undefined;
  await service.tick();
  assert.equal(store.prWatch(watch.id)?.status, "active");
});

test("auto-wake waits for a busy thread, skips the thread's own comments and backs off after a local failure", async t => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  const thread = store.createThread(null, "code", null);
  let pull: PullWatchSnapshot = { repo: REPO, number: 42, url: "https://github.com/acme/rakett/pull/42", title: "Fixture",
    head: SHA, state: "OPEN", draft: false, checks: "PENDING", requiredChecks: null, review: null, mergeable: "MERGEABLE",
    commentCount: 1, reviewCount: 0 };
  let now = 1000;
  let reads = 0;
  let result: PrWakeResult = "busy";
  let listenerFails = false;
  const wakes: string[] = [];
  const reported: PrWatchChange[][] = [];
  const service = new PrWatches({
    store, web: "https://github.com", now: () => now, intervalMs: 10,
    read: async () => { reads++; return pull; },
    changed: () => { if (listenerFails) throw new Error("listener"); }, linked: () => {},
    activity: activity => { reported.push(activity.changes); },
    wake: (_id, text) => { wakes.push(text); return result; },
  });
  t.after(() => service.close());
  const watch = service.create(thread.id, REPO, 42, "auto-wake");
  const poll = async (change: Partial<PullWatchSnapshot> = {}) => {
    pull = { ...pull, ...change };
    now += 10;
    await service.tick();
    return store.prWatch(watch.id)!;
  };
  await poll();
  assert.deepEqual(wakes, [], "the first check is only a baseline");

  assert.deepEqual((await poll({ checks: "FAILURE" })).pendingWake, ["ci-failed"]);
  assert.deepEqual((await poll({ commentCount: 2 })).pendingWake, ["ci-failed", "review-feedback"]);
  assert.deepEqual(reported, [["ci-failed"], ["review-feedback"]], "a waiting wake is reported once");
  // A new commit retires the old failure; the feedback is still owed once the thread is idle.
  result = "started";
  assert.equal((await poll({ head: "b".repeat(40), checks: "PENDING" })).pendingWake, undefined);
  assert.match(wakes.at(-1)!, /New review feedback/);
  assert.doesNotMatch(wakes.at(-1)!, /CI checks failed/);
  const delivered = wakes.length;
  await poll();
  assert.equal(wakes.length, delivered, "a delivered wake is not repeated");

  service.ownComment(thread.id, REPO, 42, true);
  assert.equal((await poll({ commentCount: 3 })).ownComments, undefined);
  service.ownComment(thread.id, REPO, 42, true);
  service.ownComment(thread.id, REPO, 42, false);
  assert.equal(wakes.length, delivered, "the thread's own comment is not feedback");
  await poll({ commentCount: 4 });
  assert.equal(wakes.length, delivered + 1, "a failed post is taken back, so the next comment counts");
  assert.equal(reported.length, 3);

  result = "unavailable";
  assert.equal((await poll({ mergeable: "CONFLICTING" })).pendingWake, undefined, "an archived thread is not woken later");
  assert.equal(wakes.length, delivered + 2);

  listenerFails = true;
  now += 10;
  await assert.rejects(service.tick(), /listener/);
  listenerFails = false;
  const before = reads;
  now += 10;
  await service.tick();
  assert.equal(reads, before, "a local failure pauses the poller");
  now += 60_000;
  await service.tick();
  assert.equal(reads, before + 1);
});

const guideBody = {
  summary: "  Follow the validation path.  ", riskLevel: "medium",
  checklist: ["Test invalid inputs", "Test invalid inputs"],
  sections: [{ title: "Inputs", rationale: "Start at the boundary",
    files: [{ path: "src/file-0.ts", role: "Validation", focusLines: "1–4", notes: "Check the error path." }] }],
};

test("review guide uses one bounded tool-free completion per head, validates output and caches it", async t => {
  const { pull, requests } = await fixture(t);
  const llm = await startFakeLlm(t);
  const h = await startHarness(t);
  await h.api("PUT", "/api/github/token", { token: GOOD_TOKEN });
  const ref = { repo: REPO, number: 42 };
  const url = `${GUIDE}?repo=ACME%2Frakett&number=42`;
  assert.deepEqual(await h.api("GET", url), { guide: null });
  await assert.rejects(h.api("POST", GUIDE, ref), { status: 400 });
  await assert.rejects(h.api("POST", GUIDE, { ...ref, force: "true" }), { status: 400 });
  const provider = await h.api("POST", "/api/providers", { name: "Loopback guide provider", kind: "openai-compatible", baseUrl: `${llm.url}/v1`, apiKey: "guide-fixture-key" });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, model: "guide", name: "Guide", contextWindow: 100_000 });
  await h.api("PATCH", "/api/settings", { defaultModelId: model.id });
  const gate = Promise.withResolvers<void>();
  llm.always(sse(openaiText(JSON.stringify(guideBody))));
  llm.reply(async (request, response) => {
    await gate.promise;
    await sse(openaiText("```json\n" + JSON.stringify(guideBody) + "\n```"))(request, response);
  });
  const first = h.api<{ guide: PrReviewGuide }>("POST", GUIDE, ref);
  await until(() => llm.requests.length === 1, "first guide completion");
  const before = requests.filter(request => request.path.endsWith("/pulls/42")).length;
  const second = h.api<{ guide: PrReviewGuide }>("POST", GUIDE, { ...ref, force: true, modelId: model.id });
  await until(() => requests.filter(request => request.path.endsWith("/pulls/42")).length > before, "second request resolves its head");
  gate.resolve();
  const [generated, joined] = await Promise.all([first, second]);
  assert.deepEqual(joined, generated);
  assert.equal(llm.requests.length, 1);
  assert.equal(generated.guide.headSha, SHA);
  assert.equal(generated.guide.modelId, model.id);
  assert.equal(generated.guide.summary, guideBody.summary.trim());
  assert.deepEqual(generated.guide.checklist, ["Test invalid inputs"]);
  const request = llm.requests[0].body;
  assert.equal(request.tools?.length ?? 0, 0);
  const prompt = request.messages.find((message: { role: string }) => message.role === "user").content;
  const input = JSON.parse(prompt);
  assert.ok(Buffer.byteLength(prompt) <= 60_000);
  assert.equal(input.files.length, 40);
  assert.equal(input.moreFiles, true);
  assert.equal(input.files[0].partialPatch, true);
  assert.ok(!prompt.includes(GOOD_TOKEN));
  assert.deepEqual(await h.api("GET", url), generated);
  assert.deepEqual(await h.api("POST", GUIDE, ref), generated);
  assert.equal(llm.requests.length, 1);

  llm.reply(sse(openaiText(JSON.stringify({ ...guideBody, riskLevel: "critical" }))));
  await assert.rejects(h.api("POST", GUIDE, { ...ref, force: true }), { status: 502 });
  assert.deepEqual(await h.api("GET", url), generated, "an invalid regeneration leaves the cached guide intact");
  pull.head = "b".repeat(40);
  assert.deepEqual(await h.api("GET", url), { guide: null });
  llm.reply(sse(openaiText(JSON.stringify({ ...guideBody, sections: [{ ...guideBody.sections[0],
    files: [{ ...guideBody.sections[0].files[0], path: "not-in-the-diff.ts" }] }] }))));
  await assert.rejects(h.api("POST", GUIDE, ref), { status: 502 });
  assert.deepEqual(await h.api("GET", url), { guide: null });
  const newGuide = await h.api<{ guide: PrReviewGuide }>("POST", GUIDE, ref);
  assert.equal(newGuide.guide.headSha, pull.head);
  assert.equal(llm.requests.length, 4);

  // Prose around the object, a made-up path, a repeated file and missing notes cost only those parts.
  llm.reply(sse(openaiText(`Here is the guide:\n${JSON.stringify({ summary: "Partial", riskLevel: "HIGH", checklist: "none", sections: [
    { title: "Inputs", files: [{ path: "src/file-1.ts" }, { path: "src/file-1.ts", role: "Again" }, { path: "not-in-the-diff.ts", role: "Made up", notes: "Nothing" }] },
    { title: "Elsewhere", rationale: "No file from the diff", files: [{ path: "elsewhere.ts" }] },
  ] })}\nLet me know if you need more.`)));
  const partial = await h.api<{ guide: PrReviewGuide }>("POST", GUIDE, { ...ref, force: true });
  assert.equal(partial.guide.riskLevel, "high");
  assert.deepEqual(partial.guide.checklist, []);
  assert.deepEqual(partial.guide.sections, [{ title: "Inputs", rationale: "", files: [{ path: "src/file-1.ts", role: "", notes: "" }] }]);
});
