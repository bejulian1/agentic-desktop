import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const [traceFile, ...args] = process.argv.slice(2);
const trace = (entry) => appendFileSync(traceFile, JSON.stringify({ ...entry, pid: process.pid }) + "\n");
const initial = { id: "default", provider: "fixture", name: "Default" };
const selected = { id: "selected", provider: "fixture", name: "Selected" };
const models = [initial, selected];

if (args.includes("--version")) {
  console.log("1.7.0");
  process.exit(0);
}
if (args.includes("--list-models")) {
  assert.ok(args.includes("--offline") && args.includes("--no-extensions"));
  const config = path.join(process.env.PI_CODING_AGENT_DIR, "models.json");
  assert.equal(readFileSync(config, "utf8"), "{}");
  writeFileSync(config, '{"changed":true}');
  if (process.env.FIXTURE_NO_AUTH) console.log("No models available. Run /login.");
  else {
    console.log("provider  model     context  max-out  thinking  images");
    for (const { provider, id } of models) console.log(`${provider}  ${id}  200K  16K  yes  yes`);
  }
  process.exit(0);
}

assert.deepEqual(args.slice(0, 2), ["--mode", "rpc"]);
const sessionId = String(process.pid);
const resumed = args[2] === "--session" ? args[3] : undefined;
const sessionFile = resumed ?? path.join(path.dirname(traceFile), sessionId + ".jsonl");
if (!resumed) writeFileSync(sessionFile, JSON.stringify({ type: "session", id: sessionId, cwd: process.cwd() }) + "\n");
trace({ type: "spawn", cwd: process.cwd(), resumed, scrubbed: !process.env.FIXTURE_APP_CREDENTIAL });
process.stderr.write("Pi diagnostic\nAuthorization: Bearer fixture-private\n");

let model = initial;
let thinkingLevel = "off";
let sequence = 0;
let dialogIndex = 0;
let preflight;
let descendant;
let lateSteer = false;
let queued = 0;
const send = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const respond = ({ id, type: command }, data) => send({ id, command, type: "response", success: true, data });
const delta = (type, text) => send({ type: "message_update", assistantMessageEvent: { type, delta: text } });
const textResult = (text) => ({ content: [{ type: "text", text }] });
const assistantEnd = (stopReason = "stop") => {
  const message = { role: "assistant", stopReason, usage: { input: 10, output: 3, cacheRead: 2, cacheWrite: 1, totalTokens: 16, cost: { total: 0.01 } } };
  send({ type: "turn_end", message });
  send({ type: "agent_end", messages: [message], willRetry: false });
};
const settle = (aborted = false) => send({ type: "agent_settled", aborted });
const finish = () => { assistantEnd(); settle(); };
const request = (method, fields = {}) => send({ type: "extension_ui_request", method, id: "dialog-" + dialogIndex++, ...fields });
const dialogs = [
  ["select", { title: "Pick a color", options: ["blue", "green"] }],
  ["confirm", { title: "Confirm?", message: "Continue with green?" }],
  ["input", { title: "Name", placeholder: "A short name" }],
  ["editor", { title: "Edit", prefill: "Original" }],
  ["confirm", { title: "Delete?", message: "Delete the fixture file?", destructive: true }],
];

// readline, like older Pi releases, also splits on U+2028/U+2029: the driver must escape them.
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const command = JSON.parse(line);
  trace(command);
  if (command.type === "extension_ui_response") {
    if (command.cancelled) {
      if (command.id === "timed" && preflight) {
        respond(preflight, { disposition: "started" });
        preflight = undefined;
        finish();
      }
      return;
    }
    const nextDialog = dialogs[dialogIndex];
    if (nextDialog && preflight) request(...nextDialog);
    else if (preflight) {
      respond(preflight, { disposition: "started" });
      preflight = undefined;
      delta("text_delta", "dialog responses received");
      finish();
    }
    return;
  }
  assert.equal(command.id, String(++sequence));
  switch (command.type) {
    case "get_state":
      send({ type: "response", id: command.id, command: "wrong_command", success: true });
      respond(command, { sessionId, sessionFile, model, thinkingLevel, isStreaming: false, pendingMessageCount: queued, contextUsage: { tokens: 7 } });
      break;
    case "get_available_models":
      respond(command, { models });
      break;
    case "get_commands":
      if (process.env.FIXTURE_PI_BROKEN_GET_COMMANDS && !existsSync(`${traceFile}.commands-ok`)) {
        writeFileSync(`${traceFile}.commands-ok`, "");
        send({ id: command.id, command: command.type, type: "response", success: false, error: "Fixture command registry failed" });
      } else if (process.env.FIXTURE_PI_NO_GET_COMMANDS) {
        send({ id: command.id, command: command.type, type: "response", success: false, error: "Unknown command type: get_commands" });
      } else {
        respond(command, { commands: [
          { name: "fixture:review-changes", description: "Review recent changes", source: "extension" },
          { name: "notes", description: "n".repeat(320), source: "prompt" },
          { name: "quick_check", source: "skill" },
          { name: "/invalid", description: "This name is invalid" },
          { name: "a".repeat(65), description: "This name is too long" },
          null,
          ...(process.env.FIXTURE_PI_LISTS_COMPACT ? [{ name: "compact", description: "Already listed by Pi" }] : []),
        ] });
      }
      break;
    case "get_session_stats":
      respond(command, { sessionId, sessionFile, contextUsage: { tokens: 19 } });
      break;
    case "set_model":
      model = models.find(({ id, provider }) => id === command.modelId && provider === command.provider);
      assert.ok(model);
      respond(command, model);
      break;
    case "set_thinking_level":
      thinkingLevel = command.level;
      respond(command);
      break;
    case "prompt": {
      if (command.message === "dialogs") {
        preflight = command;
        dialogIndex = 0;
        request(...dialogs[0]);
        send({ type: "extension_ui_request", id: "notify", method: "notify", message: "notify event" });
        send({ type: "extension_ui_request", id: "status", method: "setStatus", statusKey: "status", statusText: "status event" });
        send({ type: "extension_ui_request", id: "widget", method: "setWidget", widgetKey: "widget", widgetLines: ["widget event", "second line"] });
        break;
      }
      if (command.message === "timed dialog") {
        preflight = command;
        send({ type: "extension_ui_request", id: "timed", method: "input", title: "Timed", timeout: 50 });
        break;
      }
      if (command.message === "abort dialog") {
        dialogIndex = 9;
        request("input", { title: "Waiting to be cancelled" });
        break;
      }
      respond(command, { disposition: "started" });
      if (command.message === "orphan dialog") {
        finish();
        setTimeout(() => send({ type: "extension_ui_request", id: "orphan", method: "confirm", title: "After settle" }), 20);
        break;
      }
      if (command.message === "crash") {
        process.stderr.write("fatal: fixture crash\n", () => setTimeout(() => process.exit(3), 50));
        break;
      }
      if (command.message === "steer late") {
        lateSteer = true;
        delta("text_delta", "ready for late steering");
        break;
      }
      if (command.message === "steer me") {
        delta("text_delta", "ready for steering");
        break;
      }
      if (command.message === "start child") {
        descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
        trace({ type: "descendant", childPid: descendant.pid });
        descendant.on("exit", () => process.exit(0));
        process.on("SIGTERM", () => descendant.kill());
        finish();
        break;
      }
      if (command.message === "standalone error") {
        send({ type: "error", error: "fixture error" });
        break;
      }
      process.stdout.write("not JSON\n");
      send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: 1 } });
      delta("thinking_delta", "thinking");
      const unicode = Buffer.from(JSON.stringify({ type: "text_delta", delta: "alpha\u2028beta\u2029gamma" }) + "\n");
      const split = unicode.indexOf(Buffer.from("\u2028")) + 1;
      process.stdout.write(unicode.subarray(0, split));
      process.stdout.write(unicode.subarray(split));
      send({ type: "tool_execution_start", toolCallId: "tool", toolName: "read", args: { path: "note.txt" } });
      for (const text of ["first", "first second"]) {
        send({ type: "tool_execution_update", toolCallId: "tool", partialResult: textResult(text) });
      }
      send({ type: "tool_execution_end", toolCallId: "tool", result: textResult("tool result"), isError: false });
      assistantEnd();
      setTimeout(() => {
        send({ type: "auto_compaction_start" });
        send({ type: "auto_compaction_end", aborted: false });
        delta("text_delta", "settled");
        settle();
      }, 30);
      break;
    }
    case "steer":
      if (lateSteer) {
        // Settle first, so the message waits in Pi's queue for the next prompt.
        lateSteer = false;
        finish();
        queued++;
        respond(command, { disposition: "queued" });
        break;
      }
      respond(command, { disposition: "queued" });
      setTimeout(() => { delta("text_delta", command.message); finish(); }, 20);
      break;
    case "abort":
      assert.ok(command.id);
      respond(command);
      settle(true);
      break;
    case "follow_up":
      if (command.message !== "hold") respond(command, { disposition: "queued" });
      break;
    case "clear_queue":
      queued = 0;
      respond(command, { steering: [], followUp: [] });
      break;
    case "compact":
      if (command.customInstructions === "fixture rejection") {
        send({ type: "response", id: command.id, command: "compact", success: false, error: "Fixture compact failed" });
        break;
      }
      if (command.customInstructions === "fixture event failure") {
        send({ type: "compaction_end", errorMessage: "Fixture compaction ended early" });
        break;
      }
      assert.ok(command.customInstructions === undefined || typeof command.customInstructions === "string");
      respond(command, { summary: "fixture summary" });
      break;
    default:
      throw new Error("Unexpected mock command " + command.type);
  }
});
lines.on("close", () => { if (!descendant) process.exit(0); });
