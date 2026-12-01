import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JsonLinesStdio, JsonRpcError, JsonRpcStdioTransport, MAX_LINE, sanitizedChildEnv } from "../src/rpc/jsonrpc-stdio.ts";

const peer = String.raw`
const send = (payload) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n");
let input = "";
let original;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
  let end;
  while ((end = input.indexOf("\n")) !== -1) {
    const msg = JSON.parse(input.slice(0, end));
    input = input.slice(end + 1);
    if (msg.method === "echo") {
      const reply = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: [msg.id, msg.params] }) + "\n");
      const cut = reply.indexOf(Buffer.from("\u2028")) + 1;
      process.stdout.write(reply.subarray(0, cut));
      setTimeout(() => process.stdout.write(reply.subarray(cut)), 5);
    } else if (msg.method === "ask") {
      original = msg.id;
      send({ id: "agent-request", method: "approval", params: { text: "a\u2028b\u2029c" } });
    } else if (msg.method === "askMissing") {
      original = msg.id;
      send({ id: null, method: "unknown" });
    } else if (msg.id === "agent-request" || msg.id === null) {
      send({ id: original, ...(msg.error ? { error: msg.error } : { result: msg.result }) });
    } else if (msg.method === "notify") {
      send({ method: "notification", params: msg.params });
    } else if (msg.method === "exit") {
      process.exit(17);
    }
  }
});
`;

test("stdio supports bidirectional JSON-RPC, byte framing, request errors and notifications", async (t) => {
  const transport = new JsonRpcStdioTransport({ command: process.execPath, args: ["-e", peer] });
  t.after(() => transport.close());
  const separators = "a\u2028b\u2029c";
  const remove = transport.onRequest("approval", (params, { id, signal }) => {
    assert.equal(signal.aborted, false);
    assert.equal(id, "agent-request");
    assert.deepEqual(params, { text: separators });
    return { approved: true };
  });
  const notification = new Promise<unknown>((resolve) => transport.onNotification("notification", resolve));
  await transport.start();
  assert.deepEqual(await transport.request("echo", [separators, "😀"]), [1, [separators, "😀"]]);
  assert.deepEqual(await transport.request("ask"), { approved: true });
  remove();
  await assert.rejects(transport.request("ask"), (error) => error instanceof JsonRpcError && error.code === -32601);
  await assert.rejects(transport.request("askMissing"), (error) => error instanceof JsonRpcError && error.code === -32601);
  await transport.notify("notify", { text: separators });
  assert.deepEqual(await notification, { text: separators });
  await assert.rejects(transport.request("slow", undefined, { timeoutMs: 30 }), { name: "TimeoutError" });
  const controller = new AbortController();
  const aborted = transport.request("slow", undefined, { signal: controller.signal });
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  await assert.rejects(transport.request("slow", undefined, { signal: controller.signal }), { name: "AbortError" });
  const hanging = transport.request("slow");
  const exiting = transport.request("exit");
  await Promise.all([assert.rejects(hanging, /exited|EPIPE/), assert.rejects(exiting, /exited|EPIPE/)]);
});

test("stdio bounds runaway output and redacts the stderr tail and private environment", async (t) => {
  const secret = "test-value-redaction";
  const scrub = { names: ["PRIVATE_ALIAS"], values: [secret] };
  const env = { AD_INTERNAL: "internal", AGENTIC_DESKTOP_AUTH: "internal", PRIVATE_ALIAS: "internal", MOCK_TOKEN: secret + "-override", SAFE: "yes" };
  assert.equal(sanitizedChildEnv(env, scrub).AD_INTERNAL, undefined);
  assert.equal(sanitizedChildEnv(env, scrub).AGENTIC_DESKTOP_AUTH, undefined);
  assert.equal(sanitizedChildEnv(env, scrub).PRIVATE_ALIAS, undefined);
  assert.equal(sanitizedChildEnv(env, scrub).SAFE, "yes");
  const script = `
    process.stderr.write("x".repeat(20000) + "\\nrecovered\\n");
    process.stderr.write(process.env.MOCK_TOKEN + "\\n");
    process.stdin.once("data", () => process.stdout.write("x".repeat(${MAX_LINE + 1})));
  `;
  const transport = new JsonRpcStdioTransport({ command: process.execPath, args: ["-e", script], env, scrub });
  t.after(() => transport.close());
  await transport.start();
  await assert.rejects(transport.request("overflow"), /size limit/);
  await transport.close();
  assert.equal(transport.tail(), "recovered\n[skjult]\n");
});

test("stdio shuts down the detached process group after EOF and TERM are ignored", { skip: process.platform !== "linux", timeout: 10_000 }, async (t) => {
  const script = String.raw`
    const child = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
      { stdio: "ignore" });
    process.on("SIGTERM", () => {});
    process.stdin.resume();
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "ready", params: { pid: child.pid } }) + "\n");
    setInterval(() => {}, 1000);
  `;
  const transport = new JsonRpcStdioTransport({ command: process.execPath, args: ["-e", script] });
  t.after(() => transport.close());
  const ready = new Promise<number>((resolve) => transport.onNotification("ready", (params) => resolve((params as { pid: number }).pid)));
  await transport.start();
  const descendant = await ready;
  await transport.close();
  for (const pid of [transport.pid!, descendant]) {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        if (/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))) break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
        throw error;
      }
      assert.ok(attempt < 99, `test process ${pid} still running`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
});

test("JSON lines stdio frames non-JSON-RPC peers and reports invalid lines", async (t) => {
  const script = String.raw`
    process.stdin.setEncoding("utf8");
    let input = "";
    process.stdin.on("data", (chunk) => {
      input += chunk;
      let end;
      while ((end = input.indexOf("\n")) !== -1) {
        const command = JSON.parse(input.slice(0, end));
        input = input.slice(end + 1);
        process.stdout.write("not json\n\n");
        process.stdout.write(JSON.stringify({ type: "response", command: command.type, text: "a b" }).slice(0, 10));
        setTimeout(() => process.stdout.write(JSON.stringify({ type: "response", command: command.type, text: "a b" }).slice(10) + "\n"), 5);
      }
    });
  `;
  const messages: unknown[] = [];
  let invalid = 0;
  const received = Promise.withResolvers<void>();
  const io = new JsonLinesStdio({
    command: process.execPath, args: ["-e", script],
    onMessage: (message) => { messages.push(message); received.resolve(); },
    onParseError: () => { invalid++; },
  });
  t.after(() => io.close());
  await io.start();
  await io.send({ type: "prompt", message: "hi" });
  await received.promise;
  assert.deepEqual(messages, [{ type: "response", command: "prompt", text: "a b" }]);
  assert.equal(invalid, 1);
  await io.close();
  assert.equal(io.signal.aborted, true);
  await assert.rejects(io.send({ type: "late" }));
});

test("JSON-RPC callback failures stay local and close rejects pending requests", async (t) => {
  const script = String.raw`
    process.stdin.setEncoding("utf8");
    let input = "";
    process.stdin.on("data", (chunk) => {
      input += chunk;
      let end;
      while ((end = input.indexOf("\n")) !== -1) {
        const msg = JSON.parse(input.slice(0, end));
        input = input.slice(end + 1);
        if (msg.method === "start") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "fs/read", params: {} }) + "\n");
        else if (msg.id === 7) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "reply", params: msg }) + "\n");
      }
    });
  `;
  let closedWith: Error | undefined;
  const transport = new JsonRpcStdioTransport({ command: process.execPath, args: ["-e", script], onClose: (error) => { closedWith = error; } });
  t.after(() => transport.close());
  transport.onRequest("fs/read", () => { throw new Error("private path /home/user/secret"); });
  const reply = new Promise<unknown>((resolve) => transport.onNotification("reply", resolve));
  await transport.start();
  await transport.notify("start");
  assert.deepEqual(await reply, { jsonrpc: "2.0", id: 7, error: { code: -32603, message: "Internal error" } });
  const pending = transport.request("never");
  const closing = transport.close();
  await assert.rejects(pending, /closed/);
  await closing;
  assert.match(closedWith?.message ?? "", /closed/);
  assert.equal(transport.signal.aborted, true);
});
