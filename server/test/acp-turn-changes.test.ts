import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Thread, TurnCheckpoint, TurnDiff } from "../../shared/protocol.ts";
import { captureCheckpoint, git } from "../src/agent/checkpoints.ts";
import { blobAt, changedBetween } from "../src/drivers/checkpoint-changes.ts";
import { ofType, startHarness, tempDir } from "./helpers.ts";

const ENGINE = "acp:mock-edits";
const MOCK = fileURLToPath(new URL("./fixtures/mock-acp.mjs", import.meta.url));
const EXT = new URL("./fixtures/acp-ext-edits.mjs", import.meta.url).href;

async function setup(t: TestContext) {
  const temp = tempDir(t);
  const repo = path.join(temp, "repo");
  const cwd = path.join(repo, "project[1]");
  const trace = path.join(temp, "rpc.jsonl");
  mkdirSync(cwd, { recursive: true });
  await git(repo, ["init", "-q"]);
  const h = await startHarness(t);
  await h.api("PATCH", "/api/settings", { customAcpAgents: [{
    id: ENGINE, name: "Mock ACP edits", command: process.execPath, args: [MOCK, trace], env: { MOCK_ACP_EXT: EXT },
  }] });
  const project = await h.project(cwd, { permissionMode: "full" });
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code", engineId: ENGINE });
  const endpoint = `/api/threads/${thread.id}`;
  return {
    cwd, repo, trace, h, thread, endpoint,
    file: (name: string) => path.join(cwd, name),
    send: (text: string) => h.api<{ messageId: string }>("POST", `${endpoint}/messages`, { text }),
  };
}

test("ACP disk edits emit turn changes and can be diffed and undone with conflict detection", async (t) => {
  const { h, thread, file, send } = await setup(t);
  const before = "first\nsecond\n";
  const after = "first\nthird\nfourth\n";
  writeFileSync(file("a.txt"), before);
  await send("edit workspace");
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  const [turn] = ofType(events, "turn.changes");
  assert.ok(turn);
  const modified = { path: "a.txt", change: "modified", additions: 2, deletions: 1, binary: false, countsExact: true };
  const added = { path: "b.txt", change: "added", additions: 1, deletions: 0, binary: false, countsExact: true };
  assert.deepEqual(turn.files, [modified, added]);

  const endpoint = `/api/turns/${turn.turnId}`;
  assert.deepEqual(await h.api<TurnDiff>("GET", `${endpoint}/diff`), {
    turnId: turn.turnId,
    files: [{ ...modified, before, after }, { ...added, before: null, after: "created\n" }],
  });

  writeFileSync(file("a.txt"), "later edit\n");
  const conflict = await h.raw("POST", `${endpoint}/revert`);
  assert.equal(conflict.status, 409);
  assert.deepEqual(JSON.parse(conflict.body).conflicts, ["a.txt"]);
  assert.equal(readFileSync(file("a.txt"), "utf8"), "later edit\n");
  assert.equal(readFileSync(file("b.txt"), "utf8"), "created\n");

  writeFileSync(file("a.txt"), after);
  await h.api("POST", `${endpoint}/revert`);
  assert.equal(readFileSync(file("a.txt"), "utf8"), before);
  assert.equal(existsSync(file("b.txt")), false);
});

test("undo refuses files replaced by links after a checkpoint, including forced undo", async (t) => {
  const { h, thread, file, send } = await setup(t);
  writeFileSync(file("a.txt"), "first\nsecond\n");
  await send("edit workspace");
  const [turn] = ofType(await h.finished(thread.id), "turn.changes");
  const after = readFileSync(file("a.txt"));
  writeFileSync(file(".env.fixture"), after);
  for (const create of [symlinkSync, linkSync]) {
    unlinkSync(file("a.txt"));
    create(file(".env.fixture"), file("a.txt"));
    await assert.rejects(h.api("POST", `/api/turns/${turn.turnId}/revert`, { force: true }), { status: 409 });
    assert.deepEqual(readFileSync(file(".env.fixture")), after);
    assert.equal(existsSync(file("b.txt")), true);
  }
});

test("ACP turn changes preserve binary bytes and skip oversized, protected, and symlink entries", async (t) => {
  const { h, thread, cwd, repo, file, send, endpoint } = await setup(t);
  const binaryBefore = Buffer.from([0, 128, 13, 10]);
  writeFileSync(file("bytes.bin"), binaryBefore);
  writeFileSync(file("deleted\tæ.txt"), "deleted\r\n");
  writeFileSync(file(".env.local"), "fixture initial\n");
  symlinkSync("bytes.bin", file("old-link"));
  await git(repo, ["add", "-f", "--", "project[1]/.env.local"]);

  await send("edit edge cases");
  const [turn] = ofType(await h.finished(thread.id), "turn.changes");
  assert.ok(turn);
  assert.deepEqual(turn.files, [
    { path: "bytes.bin", change: "modified", additions: 0, deletions: 0, binary: true, countsExact: false },
    { path: "deleted\tæ.txt", change: "deleted", additions: 0, deletions: 1, binary: false, countsExact: true },
  ]);
  const [{ ref }] = await h.api<TurnCheckpoint[]>("GET", `${endpoint}/checkpoints`);
  const after = `${ref}-after`;
  assert.deepEqual(await changedBetween(cwd, ref, after), [
    { path: ".env.local", status: "M" },
    { path: "bytes.bin", status: "M" },
    { path: "deleted\tæ.txt", status: "D" },
    { path: "large.txt", status: "A" },
    { path: "old-link", status: "M" },
  ]);
  assert.equal(await blobAt(repo, after, "project[1]/large.txt", 2 * 1024 * 1024), "too-large");
  assert.equal(await blobAt(repo, after, "project[1]/deleted\tæ.txt", 2 * 1024 * 1024), null);

  await h.api("POST", `/api/turns/${turn.turnId}/revert`);
  assert.deepEqual(readFileSync(file("bytes.bin")), binaryBefore);
  assert.equal(readFileSync(file("deleted\tæ.txt"), "utf8"), "deleted\r\n");
  assert.equal(readFileSync(file(".env.local"), "utf8"), "fixture updated\n");
  assert.equal(readFileSync(file("old-link"), "utf8"), "replaced symlink\n");
  assert.equal(existsSync(file("large.txt")), true);
});

test("checkpoint deltas stay in the requested folder and stop at 500 files", async (t) => {
  const repo = tempDir(t);
  const cwd = path.join(repo, "sub[1]");
  mkdirSync(cwd);
  await git(repo, ["init", "-q"]);
  const before = await captureCheckpoint(repo, "thread", "turn");
  assert.ok(before);
  writeFileSync(path.join(repo, "outside.txt"), "outside");
  for (let i = 0; i < 501; i++) writeFileSync(path.join(cwd, `file-${String(i).padStart(3, "0")}.txt`), "inside");
  const after = await captureCheckpoint(repo, "thread", "turn", undefined, "after");
  assert.ok(after);
  const files = await changedBetween(cwd, before.ref, after.ref);
  assert.equal(files.length, 500);
  assert.ok(files.every(({ path, status }, i) => path === `file-${String(i).padStart(3, "0")}.txt` && status === "A"));
});

interface RpcTrace {
  method: string;
  params: { sessionId?: string; prompt?: Array<{ type: string; text?: string }> };
}

test("rewinding an ACP thread starts a fresh session with the retained history", async (t) => {
  const { h, thread, endpoint, trace, send } = await setup(t);
  await send("keep this question");
  await h.finished(thread.id);
  const { messageId } = await send("forget this question");
  await h.finished(thread.id, 2);
  await send("forget this later question too");
  await h.finished(thread.id, 3);
  const staleId = h.app.store.thread(thread.id)?.externalSessionId;
  assert.ok(staleId);

  const socket = await h.socket();
  await h.api("POST", `${endpoint}/rewind`, { messageId, text: "replacement question", keepFiles: true });
  const reset = await socket.waitFor((message) => message.type === "thread.reset" && message.threadId === thread.id);
  assert.deepEqual(reset, { type: "thread.reset", threadId: thread.id, historyRevision: 1 });
  await socket.waitFor((message) => message.type === "thread.changed" && message.thread.id === thread.id && message.thread.externalSessionId === null);
  const events = await h.finished(thread.id, 2);
  assert.deepEqual(ofType(events, "user.message").map(({ text }) => text), ["keep this question", "replacement question"]);
  assert.equal(ofType(events, "run.finished").at(-1)?.status, "done");

  const requests: RpcTrace[] = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const prompts = requests.filter(({ method }) => method === "session/prompt");
  const sessions = requests.filter(({ method }) => method === "session/new");
  assert.equal(prompts.length, 4);
  assert.deepEqual(prompts.slice(0, 3).map(({ params }) => params.sessionId), [staleId, staleId, staleId]);
  assert.equal(sessions.length, 2);
  assert.equal(requests.some(({ method }) => method === "session/load"), false);
  assert.ok(requests.indexOf(sessions[1]) < requests.indexOf(prompts[3]));
  const replacement = prompts[3].params;
  assert.ok(replacement.sessionId);
  assert.notEqual(replacement.sessionId, staleId);
  assert.equal(h.app.store.thread(thread.id)?.externalSessionId, replacement.sessionId);
  assert.deepEqual(replacement.prompt, [
    { type: "text", text: "Previous conversation for context:\n\nBruker: keep this question\nAssistent: Reply to keep this question" },
    { type: "text", text: "replacement question" },
  ]);
});
