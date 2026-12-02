import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AcpAgentDriver, type AcpDriverOptions } from "../src/drivers/acp/driver.ts";
import type { DriverEventSink, DriverTurnRequest } from "../src/drivers/types.ts";

const mock = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const extension = fileURLToPath(new URL("./fixtures/acp-ext-pool.mjs", import.meta.url));
const waitNotice = "Venter på en ledig agentprosess…";

async function until(check: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for " + description);
    await setTimeout(5);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

async function fixture(t: TestContext, options: Pick<AcpDriverOptions, "maxLive" | "idleTtlMs"> = {}) {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "ad-acp-pool-")));
  const trace = path.join(cwd, "rpc.jsonl");
  const driver = new AcpAgentDriver({
    id: "acp:pool-test", name: "Pool Test", command: process.execPath, args: [mock, trace],
    legacyArgs: [mock, trace, "no-load"], env: { MOCK_ACP_EXT: extension },
  }, {
    ...options, dataDir: path.join(cwd, "private"), commandTimeoutMs: 1000,
    scrub: () => ({ names: [], values: [] }),
  });
  t.after(async () => {
    try {
      await driver.closeAll();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  const sessions = new Map<string, string | null>();
  function start(threadId: string, text = "reply") {
    const response: string[] = [];
    const notices: string[] = [];
    const states: Parameters<NonNullable<DriverEventSink["onSessionState"]>>[0][] = [];
    const request: DriverTurnRequest = {
      threadId, cwd, text, messageId: "message", turnId: "turn", runId: "run", projectId: null,
      modelId: null, reasoning: null, planMode: false, permissionMode: "full",
      externalSessionId: sessions.get(threadId) ?? null, history: [],
    };
    const work = driver.startTurn(request, {
      onTextDelta(text) { response.push(text); },
      onNotice(text) { notices.push(text); },
      onSessionState(state) { states.push(state); },
      onExternalSessionId(id) { sessions.set(threadId, id); },
      onThinkingDelta() {}, onToolStart() {}, onToolOutput() {}, onToolFinish() {},
      onUsage() {}, onPlanUpdate() {}, onError() {},
      async onRequestApproval() { return "deny"; },
      async onRequestUserInput() { return { cancelled: true, answers: [] }; },
      async onRequestSecret() { return { ok: false, cancelled: true }; },
    }, t.signal);
    void work.catch(() => undefined);
    return { work, response, notices, states };
  }

  function info(threadId: string) {
    const session = driver.sessionInfo(threadId);
    assert.ok(session?.pid, `Expected a live process for ${threadId}`);
    return { ...session, pid: session.pid };
  }

  return {
    driver, start, info,
    waitForPrompt: (text: string) => until(() => existsSync(path.join(cwd, `${text}.started`)), text),
    releasePrompt: (text: string) => writeFile(path.join(cwd, `${text}.release`), ""),
  };
}

test("ACP threads in one workspace can run at the same time", async (t) => {
  const { start, info, waitForPrompt } = await fixture(t);
  const a = start("a", "hold-a");
  await waitForPrompt("hold-a");
  assert.equal(info("a").busy, true);
  const b = start("b", "release-a");
  await Promise.all([a.work, b.work]);
  assert.equal(a.response.join(""), "Finished hold-a");
  assert.equal(b.response.join(""), "Finished release-a");
  assert.notEqual(info("a").pid, info("b").pid);
  assert.deepEqual(a.states.flatMap(({ phase }) => phase ?? []), ["starting", "running", "idle"]);
  assert.ok(a.states.some(({ pid, startedAt }) => pid === info("a").pid && startedAt === info("a").startedAt));
});

test("Cancelling an unresponsive ACP thread reaps only its own process", async (t) => {
  const { driver, start, info, waitForPrompt, releasePrompt } = await fixture(t);
  const a = start("a", "ignore-cancel");
  const b = start("b", "hold-b");
  await Promise.all([waitForPrompt("ignore-cancel"), waitForPrompt("hold-b")]);
  const aPid = info("a").pid;
  const bPid = info("b").pid;
  await driver.cancel("a");
  await assert.rejects(a.work);
  assert.equal(driver.sessionInfo("a"), undefined);
  assert.equal(alive(aPid), false);
  assert.equal(alive(bPid), true);
  assert.equal(info("b").busy, true);
  await releasePrompt("hold-b");
  await b.work;
  assert.equal(b.response.join(""), "Finished hold-b");
  assert.equal(info("b").pid, bPid);
});

test("ACP evicts the least recently used idle process at capacity", async (t) => {
  const { driver, start, info } = await fixture(t, { maxLive: 2 });
  await start("a").work;
  await start("b").work;
  const aPid = info("a").pid;
  const bPid = info("b").pid;
  await start("a").work;
  await start("c").work;
  assert.equal(info("a").pid, aPid);
  assert.equal(alive(aPid), true);
  assert.equal(driver.sessionInfo("b"), undefined);
  assert.equal(alive(bPid), false);
  assert.notEqual(info("c").pid, bPid);
});

test("ACP idle TTL closes the runtime", async (t) => {
  const { driver, start, info } = await fixture(t, { idleTtlMs: 100 });
  await start("a").work;
  const { pid, busy } = info("a");
  assert.equal(busy, false);
  await until(() => driver.sessionInfo("a") === undefined && !alive(pid), "idle ACP process to exit");
});

test("ACP restart evicts the process and the next turn uses a new PID", async (t) => {
  const { driver, start, info } = await fixture(t);
  await start("a").work;
  const { pid } = info("a");
  await driver.restartSession("a");
  assert.equal(driver.sessionInfo("a"), undefined);
  assert.equal(alive(pid), false);
  const resumed = start("a");
  await resumed.work;
  assert.deepEqual(resumed.states.flatMap(({ phase }) => phase ?? []), ["starting", "loading", "running", "idle"]);
  assert.equal(resumed.states.find(({ phase }) => phase === "running")?.resumed, true);
  assert.notEqual(info("a").pid, pid);
});

test("ACP concurrent idle cleanup waits for the process to exit", async (t) => {
  const { driver, start, info } = await fixture(t);
  await start("a").work;
  const { pid } = info("a");
  await Promise.all([driver.closeIdleSessions(), driver.closeIdleSessions()].map(async (closing) => {
    await closing;
    assert.equal(alive(pid), false);
  }));
});

test("restarting an active or queued ACP turn suppresses crash recovery", async (t) => {
  const { driver, start, info, waitForPrompt } = await fixture(t, { maxLive: 1 });
  const active = start("a", "ignore-cancel");
  await waitForPrompt("ignore-cancel");
  const queued = start("b");
  await until(() => queued.notices.includes(waitNotice), "queued turn");
  await driver.restartSession("b");
  await assert.rejects(queued.work, { name: "AbortError" });
  const { pid } = info("a");
  await Promise.all([driver.restartSession("a"), driver.closeSession("a")]);
  await assert.rejects(active.work);
  assert.deepEqual(active.notices, []);
  assert.equal(driver.sessionInfo("a"), undefined);
  assert.equal(alive(pid), false);
});

test("ACP admits queued turns in order and removes a cancelled waiter", async (t) => {
  const { driver, start, waitForPrompt, releasePrompt } = await fixture(t, { maxLive: 1 });
  const a = start("a", "hold-a");
  await waitForPrompt("hold-a");
  await assert.rejects(start("a").work, /har allerede en aktiv kjøring/);
  const cancelled = start("cancelled");
  await until(() => cancelled.notices.includes(waitNotice), "cancelled turn to queue");
  const b = start("b", "hold-b");
  await until(() => b.notices.includes(waitNotice), "thread B to queue");
  const c = start("c");
  await until(() => c.notices.includes(waitNotice), "thread C to queue");
  await driver.cancel("cancelled");
  await assert.rejects(cancelled.work, { name: "AbortError" });
  await releasePrompt("hold-a");
  await a.work;
  await waitForPrompt("hold-b");
  assert.deepEqual(c.states, [{ phase: "starting" }]);
  await releasePrompt("hold-b");
  await Promise.all([b.work, c.work]);
  assert.equal(c.response.join(""), "ACP answer");
});

test("ACP replaces a warm process when legacy arguments are selected", async (t) => {
  const { driver, start, info } = await fixture(t);
  await start("a").work;
  const { pid } = info("a");
  driver.useLegacyArgs(true);
  await start("a").work;
  assert.equal(alive(pid), false);
  assert.notEqual(info("a").pid, pid);
});
