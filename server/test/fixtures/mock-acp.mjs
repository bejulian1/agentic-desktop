import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const [trace, behavior] = process.argv.slice(2);
const ext = process.env.MOCK_ACP_EXT ? await import(process.env.MOCK_ACP_EXT) : null;
const log = (method, params) => appendFileSync(trace, JSON.stringify({ method, params, pid: process.pid }) + "\n");
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const pending = new Map();
const prompts = new Map();
const sessions = new Map();
let nextId = 1;
let authenticated = behavior !== "auth";
let sessionCost = 0;
const menu = {
  modes: { currentModeId: "default", availableModes: ["default", "accept-edits", "plan", "yolo"].map((id) => ({ id, name: id })) },
  models: { currentModelId: "small", availableModels: [{ modelId: "small", name: "Small" }, { modelId: "large", name: "Large" }] },
};

function call(method, params) {
  const id = `callback-${nextId++}`;
  const promise = Promise.withResolvers();
  pending.set(id, promise);
  send({ method, id, params });
  return promise.promise;
}

function update(sessionId, sessionUpdate, content) {
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...content } } });
}

const chunk = (text) => ({ content: { type: "text", text } });

async function prompt(id, { sessionId, prompt }) {
  const cwd = sessions.get(sessionId);
  assert.equal(typeof cwd, "string");
  const callback = (method, params) => call(method, { sessionId, ...params });
  const text = prompt.filter((p) => p.type === "text").at(-1)?.text;
  if (ext?.prompt) {
    const handled = await ext.prompt({ id, text, prompt, sessionId, cwd, update, callback, send, log, prompts, sessions });
    if (handled === "async") return;
    if (handled) {
      send({ id, result: typeof handled === "object" ? handled : (ext.result ?? { stopReason: "end_turn" }) });
      return;
    }
  }
  if (text === "permission" || text === "capped") {
    const result = await callback("session/request_permission", {
      toolCall: { toolCallId: "exec", title: "Run local check", kind: "execute", rawInput: { command: "true" } },
      options: [
        { optionId: "allow-persistent", kind: "allow_always", name: "Always allow" },
        { optionId: "yes", kind: "allow_once", name: "Allow" },
        { optionId: "no", kind: "reject_once", name: "Deny" },
      ],
    });
    update(sessionId, "agent_message_chunk", chunk(JSON.stringify(result)));
  } else if (text === "files") {
    assert.deepEqual(await callback("fs/read_text_file", { path: path.join(cwd, "a.txt"), line: 2, limit: 1 }), { content: "second" });
    assert.deepEqual(await callback("fs/write_text_file", { path: path.join(cwd, "out.txt"), content: "written" }), {});
    assert.deepEqual(await callback("fs/read_text_file", { path: "out.txt" }), { content: "written" });
    assert.deepEqual(await callback("fs/write_text_file", { path: "new/nested/created.txt", content: "nested" }), {});
    assert.deepEqual(await callback("fs/read_text_file", { path: "new/nested/created.txt" }), { content: "nested" });
    await assert.rejects(callback("fs/read_text_file", { path: "missing/file.txt" }), { code: -32002 });
    for (const target of ["../outside.txt", "escape", ".env", "env-alias", "hardlink", ".git/hooks/pre-commit", "escape-dir/new/file.txt", ".env.d/new.txt"]) {
      await assert.rejects(callback("fs/read_text_file", { path: target }), { code: -32001 });
      await assert.rejects(callback("fs/write_text_file", { path: target, content: "blocked" }), { code: -32001 });
    }
    await assert.rejects(callback("fs/read_text_file", { path: "large.txt" }), { code: -32001 });
    await assert.rejects(callback("fs/write_text_file", { path: "big-out.txt", content: "x".repeat(1024 * 1024 + 1) }), { code: -32602 });
    await assert.rejects(call("fs/read_text_file", { sessionId: "another-thread", path: "a.txt" }), { code: -32002 });
    update(sessionId, "agent_message_chunk", chunk("File checks passed"));
  } else if (text === "terminal") {
    await assert.rejects(callback("terminal/create", { command: process.execPath, cwd: ".." }), { code: -32001 });
    const { terminalId } = await callback("terminal/create", {
      command: process.execPath, cwd, args: ["-e", "process.stdout.write('prefix🌲tail'); process.exitCode = 7"],
      outputByteLimit: 8,
    });
    const status = await callback("terminal/wait_for_exit", { terminalId });
    assert.deepEqual(status, { exitCode: 7, signal: null });
    assert.deepEqual(await callback("terminal/output", { terminalId }), { output: "🌲tail", truncated: true, exitStatus: status });
    assert.deepEqual(await callback("terminal/release", { terminalId }), {});
    await assert.rejects(callback("terminal/output", { terminalId }), { code: -32002 });
    const running = await callback("terminal/create", { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] });
    await callback("terminal/kill", running);
    assert.deepEqual(await callback("terminal/wait_for_exit", running), { exitCode: null, signal: "SIGTERM" });
    await callback("terminal/release", running);
    const orphan = await callback("terminal/create", { command: process.execPath, args: ["-e",
      "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }); console.log(c.pid); c.unref()"] });
    assert.deepEqual(await callback("terminal/wait_for_exit", orphan), { exitCode: 0, signal: null });
    log("orphan-pid", Number((await callback("terminal/output", orphan)).output));
    assert.deepEqual(await callback("terminal/release", orphan), {});
    update(sessionId, "agent_message_chunk", chunk("Terminal checks passed"));
  } else if (text === "capped-callbacks") {
    await assert.rejects(callback("fs/write_text_file", { path: "blocked.txt", content: "blocked" }), { code: -32001 });
    await assert.rejects(callback("terminal/create", { command: process.execPath, args: ["-e", "throw Error('must not run')"] }), { code: -32001 });
    update(sessionId, "agent_message_chunk", chunk("Restricted"));
  } else if (text === "late-permission") {
    prompts.set(sessionId, { id, latePermission: true });
    log("waiting", sessionId);
    return;
  } else if (text === "wait" || text === "ignore-cancel") {
    const { terminalId } = await callback("terminal/create", {
      command: process.execPath, args: ["-e", "console.log(process.pid); setInterval(() => {}, 1000)"],
    });
    let output;
    do {
      await new Promise((resolve) => setTimeout(resolve, 5));
      output = (await callback("terminal/output", { terminalId })).output;
    } while (!output.trim());
    log("terminal-pid", Number(output));
    prompts.set(sessionId, { id, ignore: text === "ignore-cancel" });
    return;
  } else if (text === "usage") {
    // OpenCode style: the running session cost arrives as usage_update, tokens with the result.
    sessionCost += 0.25;
    update(sessionId, "agent_message_chunk", chunk("Counted"));
    update(sessionId, "usage_update", { used: 170, size: 200000, cost: { amount: sessionCost, currency: "USD" } });
    send({ id, result: { stopReason: "end_turn", usage: {
      inputTokens: 100, outputTokens: 20, thoughtTokens: 5, cachedReadTokens: 40, cachedWriteTokens: 10, totalTokens: 175,
    } } });
    return;
  } else {
    update("unrelated", "agent_message_chunk", chunk("foreign session"));
    update(sessionId, "agent_thought_chunk", chunk("Considering the request"));
    update(sessionId, "plan", { entries: [
      { content: "Inspect", status: "completed", priority: "high" }, { content: "Report", status: "pending", priority: "low" },
    ] });
    update(sessionId, "tool_call", { toolCallId: "inspect", title: "Inspect files", kind: "read", status: "pending" });
    update(sessionId, "tool_call_update", { toolCallId: "inspect", status: "in_progress", rawOutput: "read" });
    update(sessionId, "tool_call_update", { toolCallId: "inspect", status: "completed", rawOutput: "read file" });
    update(sessionId, "future_update", { content: "ignored" });
    update(sessionId, "agent_message_chunk", chunk("ACP "));
    update(sessionId, "agent_message_chunk", chunk("answer"));
  }
  send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } } });
}

async function receive(message) {
  const { id, method, params } = message;
  if (!method) {
    const request = pending.get(id);
    pending.delete(id);
    if (message.error) request.reject(Object.assign(new Error(message.error.message), message.error));
    else request.resolve(message.result);
    return;
  }
  log(method, params);
  if (ext?.request) {
    const handled = await ext.request({ id, method, params, sessions, menu, update, callback: (m, p) => call(m, p), send, log });
    if (handled === "async") return;
    if (handled !== undefined) {
      send({ id, result: handled });
      return;
    }
  }
  let result = {};
  switch (method) {
    case "initialize":
      // A peer that never answers: setup's timeout must stop it.
      if (behavior === "hang") return;
      assert.equal(params.protocolVersion, 1);
      assert.deepEqual(params.clientCapabilities, { fs: { readTextFile: true, writeTextFile: true }, terminal: true });
      result = {
        protocolVersion: 1, agentInfo: { name: "mock-acp", version: "0.9.1" },
        agentCapabilities: { loadSession: behavior !== "no-load", promptCapabilities: { image: true }, mcpCapabilities: { http: true } },
        authMethods: [{ id: "test-auth", name: "Mock authentication" }],
      };
      break;
    case "authenticate":
      assert.equal(params.methodId, "test-auth");
      authenticated = true;
      break;
    case "session/new": {
      if (!authenticated) {
        send({ id, error: { code: -32000, message: "Authentication required" } });
        return;
      }
      const sessionId = `mock-${process.pid}-${sessions.size + 1}`;
      sessions.set(sessionId, params.cwd);
      const extra = ext?.sessionNew ? await ext.sessionNew({ sessionId, params, menu, update, log }) : null;
      result = { sessionId, ...menu, ...(extra && typeof extra === "object" ? extra : {}) };
      break;
    }
    case "session/load":
      if (behavior === "stale") {
        send({ id, error: { code: -32603, message: "Session not found" } });
        return;
      }
      sessions.set(params.sessionId, params.cwd);
      update(params.sessionId, "agent_message_chunk", chunk("old answer replay"));
      result = menu;
      break;
    case "session/set_mode":
      assert.ok(menu.modes.availableModes.some(({ id }) => id === params.modeId));
      break;
    case "session/set_model":
      assert.equal(params.modelId, "large");
      break;
    case "session/prompt":
      await prompt(id, params);
      return;
    case "session/cancel": {
      const active = prompts.get(params.sessionId);
      if (active?.latePermission) {
        const result = await call("session/request_permission", {
          sessionId: params.sessionId, toolCall: { toolCallId: "late", title: "Late check", kind: "execute" },
          options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Deny" }],
        }).catch((error) => ({ error: error.code }));
        log("late-permission", result);
      }
      if (active && !active.ignore) {
        prompts.delete(params.sessionId);
        send({ id: active.id, result: { stopReason: "cancelled" } });
      }
      return;
    }
    default:
      send({ id, error: { code: -32601, message: "Unknown method" } });
      return;
  }
  send({ id, result });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  void receive(message).catch((error) => {
    if (typeof message.id === "number") send({ id: message.id, error: { code: -32603, message: error.message } });
    else process.exitCode = 1;
  });
});
