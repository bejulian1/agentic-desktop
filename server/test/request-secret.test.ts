import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { MAX_SECRET_FIELD_LENGTH, type Bootstrap } from "../../shared/protocol.ts";
import { RunRedaction } from "../src/agent/redact.ts";
import { recoverSecretRoot, RunSecrets } from "../src/agent/secret-input.ts";
import { hang, httpError, openaiText, openaiToolCall, sse, startFakeLlm } from "./fake-llm.ts";
import { ofType, rawRequest, startHarness, tempDir, until, type Harness } from "./helpers.ts";

const prompt = { label: "Testnøkkel", reason: "Koble til en lokal testtjeneste" };
const value = "test_sec" + "_98 +%@/6543210";

test("redaction handles six maximum-length values and encoded output across chunks", () => {
  const redact = new RunRedaction();
  const values = Array.from({ length: 6 }, (_, index) => String.fromCharCode(0x2000 + index).repeat(MAX_SECRET_FIELD_LENGTH));
  for (const item of values) redact.add(item);
  assert.equal(redact.text(values.join("")), "[skjult]".repeat(values.length));
  const stream = redact.stream();
  const encoded = encodeURIComponent(values[0]);
  assert.equal(stream(encoded.slice(0, 10)), "");
  assert.equal(stream(encoded.slice(10)) + stream("", true), "[skjult]");
});

test("a redacted stream passes text on at once and waits only for what may be the start of a secret", () => {
  const redact = new RunRedaction();
  const secret = "hemmelig-verdi-0123456789";
  redact.add(secret);
  const stream = redact.stream();
  assert.equal(stream("Jobber med saken."), "Jobber med saken.", "nothing here can begin the secret");
  // The end of a chunk that may be the secret's beginning waits; the rest of the chunk does not.
  assert.equal(stream(" Nøkkel: hemmelig-"), " Nøkkel: ");
  assert.equal(stream("verdi-01234"), "");
  assert.equal(stream("56789 ferdig"), "[skjult] ferdig");
  // A false start is passed on as soon as it can no longer be the secret.
  assert.equal(stream("hem"), "");
  assert.equal(stream("melig, sa hun"), "hemmelig, sa hun");
  assert.equal(stream("hemmelig-verdi"), "");
  assert.equal(stream("", true), "hemmelig-verdi", "the end of the stream lets a false start out");
  // The encoded forms of a value are watched for in the same way.
  const encoded = Buffer.from(secret).toString("base64");
  assert.equal(stream(`x ${encoded.slice(0, 7)}`), "x ");
  assert.equal(stream(encoded.slice(7)) + stream("!", true), "[skjult]!");
});

async function setup(t: TestContext, mode: "ask" | "accept-edits" | "full" = "ask") {
  const dataDir = tempDir(t);
  const h = await startHarness(t, { dataDir, homeDir: tempDir(t) });
  const llm = await startFakeLlm(t);
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Lokal test", baseUrl: `${llm.url}/v1`, apiKey: "test" });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Lokal test", model: "fake", contextWindow: 100_000 });
  const project = await h.project(undefined, { permissionMode: mode });
  const thread = await h.thread(project.id, "code", model.id);
  return { h, llm, thread, dataDir, base: `/api/threads/${thread.id}` };
}

async function pending(h: Harness, threadId: string) {
  let request: NonNullable<Bootstrap["secretRequests"]>[number] | undefined;
  await until(async () => !!(request = (await h.api<Bootstrap>("GET", "/api/bootstrap")).secretRequests?.find((r) => r.threadId === threadId)), "hemmelig forespørsel");
  return request!;
}

test("private multi-field delivery and split shell output stay out of SQLite, WebSocket and model input", async (t) => {
  const { h, llm, thread, dataDir, base } = await setup(t, "full");
  const ws = await h.socket();
  ws.send({ type: "thread.subscribe", threadId: thread.id, after: 0 });
  const fields = [{ name: "login", label: "Brukernavn", secret: false }, { name: "token", label: "Nøkkel" }];
  llm.reply(sse(openaiToolCall("request_secret", { ...prompt, url: "https://example.test/setup", fields }, "secret")));
  let files!: Record<string, string>;
  let toolResult: unknown;
  llm.reply((req, res) => {
    const message = req.body.messages.find((m: { tool_call_id?: string }) => m.tool_call_id === "secret");
    const result = JSON.parse(message.content);
    toolResult = result;
    files = result.files;
    const command = [
      `file='${files.token}'`,
      'head -c 10 "$file"; sleep 0.1; tail -c +11 "$file"',
      'printf "\\n"; cat "$file" >&2',
      'base64 -w0 "$file"',
      `node -e 'process.stdout.write(encodeURIComponent(require("fs").readFileSync(process.argv[1], "utf8")))' "$file"`,
    ].join("; ");
    return sse(openaiToolCall("run_command", { command }, "command"))(req, res);
  });
  llm.reply(hang());

  await h.api("POST", `${base}/messages`, { text: "Koble til testtjenesten" });
  const request = await pending(h, thread.id);
  await ws.waitFor((m) => m.type === "secret.requests" && m.requests.some((item) => item.id === request.id));
  assert.deepEqual(request.fields, fields);
  assert.equal(request.url, "https://example.test/setup");
  const endpoint = `${base}/secret/${request.id}`;
  const values = { login: "test@example.test", token: value };
  assert.equal((await rawRequest(h.app.port, "POST", endpoint, { headers: { origin: h.origin } })).status, 401);
  const other = await h.thread(null, "chat");
  await assert.rejects(h.api("POST", `/api/threads/${other.id}/secret/${request.id}`, { values }), { status: 404 });
  await assert.rejects(h.api("POST", endpoint, { values: { token: value } }), { status: 400 });
  await h.api("POST", endpoint, { values });
  await assert.rejects(h.api("POST", endpoint, { values }), { status: 404 });
  await until(() => llm.requests.length >= 3, "redigert kommandoutdata hos testmodellen");
  assert.deepEqual(Object.keys(toolResult as object).sort(), ["files", "hint", "ok"]);
  assert.notEqual(files.login, files.token);
  for (const [name, file] of Object.entries(files)) {
    assert.ok(path.isAbsolute(file));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, "utf8"), values[name as keyof typeof values]);
  }
  const dir = path.dirname(files.token);
  assert.equal(path.dirname(files.login), dir);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const commandOutput = llm.requests[2].body.messages.find((m: { tool_call_id?: string }) => m.tool_call_id === "command").content;
  assert.equal(commandOutput.match(/\[skjult\]/g)?.length, 4);
  await h.api("POST", `${base}/stop`);
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "stopped");
  assert.equal(existsSync(dir), false);
  const streamed = ofType(events, "tool.output").map((event) => event.text).join("");
  assert.equal(streamed.match(/\[skjult\]/g)?.length, 4);
  await ws.waitFor((m) => m.type === "thread.event" && m.envelope.threadId === thread.id && m.envelope.event.type === "run.finished");
  for (const hidden of [value, value.slice(0, 10), value.slice(10), encodeURIComponent(value), Buffer.from(value).toString("base64"), values.login]) {
    for (const surface of [llm.requests, events, h.app.store.messages(thread.id), ws.received]) {
      assert.ok(!JSON.stringify(surface).includes(hidden), "verdien skal ikke registreres");
    }
    for (const entry of readdirSync(dataDir).filter((name) => name.startsWith("agentic-desktop.db"))) {
      assert.ok(!readFileSync(path.join(dataDir, entry)).includes(hidden), "verdien skal ikke skrives til SQLite");
    }
  }
});

test("rejects unsafe URLs and duplicate field names, then cleans a single-field file after success in Plan mode", async (t) => {
  const { h, llm, thread, base } = await setup(t);
  await h.api("PATCH", base, { planMode: true });
  llm.reply(sse(openaiToolCall("request_secret", { ...prompt, url: "javascript:alert(1)" }, "script")));
  llm.reply(sse(openaiToolCall("request_secret", { ...prompt, url: "file:///tmp/example" }, "file-url")));
  llm.reply(sse(openaiToolCall("request_secret", { ...prompt, fields: [{ name: "dup", label: "Én" }, { name: "dup", label: "To" }] }, "duplicate")));
  llm.reply(sse(openaiToolCall("request_secret", prompt, "valid")));
  llm.reply(sse(openaiText("Ferdig.")));
  await h.api("POST", `${base}/messages`, { text: "Test privat forespørsel" });
  const request = await pending(h, thread.id);
  assert.equal(request.url, undefined);
  await h.api("POST", `${base}/secret/${request.id}`, { values: { value } });
  const events = await h.finished(thread.id);
  assert.equal(ofType(events, "run.finished")[0].status, "done");
  assert.equal(ofType(events, "approval.requested").length, 0);
  const results = ofType(events, "tool.finished");
  assert.deepEqual(results.map((result) => result.status), ["error", "error", "error", "done"]);
  assert.match(results[0].result ?? "", /http-/);
  assert.match(results[1].result ?? "", /http-/);
  assert.match(results[2].result ?? "", /unikt feltnavn/);
  const result = JSON.parse(results[3].result!);
  assert.deepEqual(Object.keys(result).sort(), ["file", "hint", "ok"]);
  assert.ok(path.isAbsolute(result.file));
  assert.equal(existsSync(path.dirname(result.file)), false);
});

test("a pending request marks the thread as waiting, and declining produces a clean cancellation in Accept edits", async (t) => {
  const { h, llm, thread, base } = await setup(t, "accept-edits");
  llm.reply(sse(openaiToolCall("request_secret", prompt, "secret")));
  llm.reply(sse(openaiText("Avbrutt.")));
  await h.api("POST", `${base}/messages`, { text: "Be om nøkkel" });
  const request = await pending(h, thread.id);
  const waiting = async () => (await h.api<Bootstrap>("GET", "/api/bootstrap")).threads.find(({ id }) => id === thread.id)?.pendingQuestions;
  assert.equal(await waiting(), 1, "a private card counts as waiting for the user");
  await h.api("POST", `${base}/secret/${request.id}`, { cancelled: true });
  const events = await h.finished(thread.id);
  assert.equal(await waiting(), undefined);
  assert.equal(ofType(events, "approval.requested").length, 0);
  assert.deepEqual(JSON.parse(ofType(events, "tool.finished")[0].result!), { ok: false, cancelled: true });
  assert.deepEqual((await h.api<Bootstrap>("GET", "/api/bootstrap")).secretRequests, []);
});

test("server shutdown removes delivered files and closes a later pending request", async (t) => {
  const { h, llm, thread, base } = await setup(t);
  const ws = await h.socket();
  llm.reply(sse(openaiToolCall("request_secret", prompt, "first")));
  llm.reply(sse(openaiToolCall("request_secret", { ...prompt, label: "Neste felt" }, "second")));
  await h.api("POST", `${base}/messages`, { text: "Be om to verdier" });
  const first = await pending(h, thread.id);
  await h.api("POST", `${base}/secret/${first.id}`, { values: { value } });
  const second = await pending(h, thread.id);
  assert.notEqual(second.id, first.id);
  const events = (await h.events(thread.id)).map(({ event }) => event);
  const file = JSON.parse(ofType(events, "tool.finished")[0].result!).file;
  assert.equal(readFileSync(file, "utf8"), value);
  await h.app.close();
  assert.equal(existsSync(path.dirname(file)), false);
  const updates = ws.received.filter((message) => message.type === "secret.requests");
  assert.deepEqual(updates.at(-1)?.requests, []);
});

test("a failed run redacts its error and removes the temporary files", async (t) => {
  const { h, llm, thread, base } = await setup(t);
  llm.reply(sse(openaiToolCall("request_secret", prompt, "secret")));
  llm.reply(httpError(400, { error: { message: `Uventet felt ${value}` } }));
  await h.api("POST", `${base}/messages`, { text: "Be om nøkkel" });
  const request = await pending(h, thread.id);
  await h.api("POST", `${base}/secret/${request.id}`, { values: { value } });
  const events = await h.finished(thread.id);
  const finished = ofType(events, "run.finished")[0];
  assert.equal(finished.status, "error");
  assert.match(finished.error ?? "", /Uventet felt \[skjult\]/);
  assert.ok(!JSON.stringify(events).includes(value));
  const delivered = JSON.parse(ofType(events, "tool.finished")[0].result!);
  assert.equal(existsSync(path.dirname(delivered.file)), false);
});

test("startup reclaims abandoned private input only for its locked data directory", async t => {
  const dataDir = tempDir(t);
  const abandoned = new RunSecrets(recoverSecretRoot(dataDir));
  const { secret } = abandoned.deliver([{ name: "secret", label: "Test" }], { secret: "synth-abandoned-value" });
  const root = path.dirname(path.dirname(secret));
  assert.equal(statSync(root).mode & 0o777, 0o700);
  await startHarness(t);
  assert.ok(existsSync(secret));
  const recovered = await startHarness(t, { dataDir });
  assert.ok(!existsSync(secret));
  await recovered.app.close();
});

test("private delivery recreates an idle runtime root and rejects an unsafe replacement", async t => {
  const runtime = tempDir(t);
  const env = process.env;
  process.env = { ...env, XDG_RUNTIME_DIR: runtime };
  t.after(() => { process.env = env; });
  const dataDir = tempDir(t);
  const h = await startHarness(t, { dataDir });
  const root = recoverSecretRoot(dataDir);
  assert.equal(path.dirname(root), runtime);
  const fields = [{ name: "secret", label: "Fixture" }];
  const files = new RunSecrets(root);
  rmdirSync(root);
  const { secret } = files.deliver(fields, { secret: value });
  assert.equal(readFileSync(secret, "utf8"), value);
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.ok(files.cleanup());
  chmodSync(root, 0o755);
  assert.throws(() => files.deliver(fields, { secret: value }), /midlertidige filene/);
  rmdirSync(root);
  await h.app.close();

  chmodSync(runtime, 0o755);
  const fallbackDir = tempDir(t);
  const fallback = await startHarness(t, { dataDir: fallbackDir });
  const fallbackRoot = recoverSecretRoot(fallbackDir);
  assert.equal(path.dirname(fallbackRoot), fallbackDir);
  writeFileSync(path.join(fallbackRoot, "fixture"), "harmless");
  await fallback.app.close();
});

test("a persistence failure during run finalization closes the run, redacts the error and drains the queue", async t => {
  const { h, llm, thread, base } = await setup(t);
  llm.reply(sse(openaiToolCall("request_secret", prompt, "secret")));
  llm.reply(sse(openaiText("First answer")));
  llm.reply(sse(openaiText("Queued answer")));
  const consoleError = t.mock.method(console, "error", () => {});
  const finish = h.app.store.finishRun.bind(h.app.store);
  let failure = true;
  t.mock.method(h.app.store, "finishRun", (...args: Parameters<typeof finish>) => {
    if (failure) {
      failure = false;
      throw new Error(`synthetic storage failure: ${value}`);
    }
    return finish(...args);
  });
  await h.api("POST", `${base}/messages`, { text: "Ask for private input" });
  const request = await pending(h, thread.id);
  await h.api("POST", `${base}/messages`, { text: "Queued work" });
  assert.equal(h.app.store.queuedJobs(thread.id).length, 1);
  await h.api("POST", `${base}/secret/${request.id}`, { values: { value } });
  const events = await h.finished(thread.id, 2);
  const completed = ofType(events, "run.finished");
  assert.deepEqual(completed.map(event => event.status), ["error", "done"]);
  assert.equal(completed[0].error, "synthetic storage failure: [skjult]");
  assert.equal(h.app.store.runWatchStatus(thread.id, completed[0].runId)?.status, "error");
  assert.deepEqual(h.app.store.activeRuns(), []);
  assert.deepEqual(h.app.store.queuedJobs(thread.id), []);
  assert.ok(ofType(events, "text.delta").some(event => event.text === "Queued answer"));
  assert.match(JSON.stringify(consoleError.mock.calls.map(call => call.arguments)), /synthetic storage failure: \[skjult\]/);
  assert.ok(!JSON.stringify(consoleError.mock.calls.map(call => call.arguments)).includes(value));
  await h.app.close();
});
