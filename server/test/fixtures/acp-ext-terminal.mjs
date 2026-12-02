import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const sources = {
  "terminal-stream": [
    "const { existsSync } = require('node:fs');",
    "console.log('first ' + 'x'.repeat(160));",
    "setTimeout(() => console.log('second'), 50);",
    "setTimeout(() => console.log('third'), 100);",
    "const gate = setInterval(() => { if (existsSync('terminal-may-exit')) clearInterval(gate); }, 25);",
  ].join("\n"),
  "terminal-late-link": "console.log('already finished');",
  "terminal-sleep": "console.log('sleeping'); setTimeout(() => {}, 60_000);",
};

export async function prompt({ text, sessionId, update, callback }) {
  let source = sources[text];
  if (text === "terminal-secret") {
    const secret = process.env.FIXTURE_API_TOKEN;
    assert.ok(secret);
    const midpoint = Math.floor(secret.length / 2);
    source = [
      "process.stdout.write('before: ' + " + JSON.stringify(secret.slice(0, midpoint)) + ");",
      "setTimeout(() => process.stdout.write(" + JSON.stringify(secret.slice(midpoint)) + " + '\\nafter\\n'), 150);",
    ].join("\n");
  }
  if (!source) return false;

  const { terminalId } = await callback("terminal/create", { command: process.execPath, args: ["-e", source] });
  const terminal = { terminalId };
  if (text === "terminal-stream") {
    // Wait for real pipe output so the first line has to be replayed when the card is linked.
    while (!(await callback("terminal/output", terminal)).output.startsWith("first ")) await delay(5);
  }
  if (text === "terminal-late-link") {
    await callback("terminal/wait_for_exit", terminal);
    await callback("terminal/release", terminal);
    update(sessionId, "tool_call", {
      toolCallId: "already-finished", kind: "execute", title: "Run fixture command", status: "completed",
      content: [{ type: "terminal", terminalId }],
    });
    update(sessionId, "tool_call", { toolCallId: "without-terminal", kind: "other", status: "completed" });
    return true;
  }
  const toolCallId = "agent-terminal";
  update(sessionId, "tool_call", {
    toolCallId, kind: "execute", title: "Run fixture command", status: "in_progress",
    content: [{ type: "terminal", terminalId }],
  });
  const complete = () => update(sessionId, "tool_call_update", { toolCallId, status: "completed" });
  if (text === "terminal-stream") complete();
  const exit = await callback("terminal/wait_for_exit", terminal);
  await callback("terminal/release", terminal);
  if (text !== "terminal-stream") complete();
  update(sessionId, "agent_message_chunk", { content: { type: "text", text: JSON.stringify(exit) } });
  return true;
}
