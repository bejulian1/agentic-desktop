import path from "node:path";

const plan = [
  { content: "Inspect the project", status: "completed", priority: "high" },
  { content: "Review the change", status: "in_progress", priority: "medium" },
];
const chunk = (text) => ({ content: { type: "text", text } });
const command = (name, description) => ({ name, description, input: { hint: "file" } });

export function sessionNew({ sessionId, update }) {
  update(sessionId, "session_info_update", { title: "New session" });
}

export function request({ method, params, sessions, menu, update }) {
  if (method !== "session/load") return;
  const { sessionId, cwd } = params;
  sessions.set(sessionId, cwd);
  update(sessionId, "agent_message_chunk", chunk("Historical text"));
  update(sessionId, "agent_thought_chunk", chunk("Historical thought"));
  update(sessionId, "tool_call", { toolCallId: "historical", kind: "read", status: "completed" });
  update(sessionId, "plan", { entries: [{ content: "Historical plan" }] });
  update(sessionId, "available_commands_update", { availableCommands: [command("resume", "Resume here")] });
  update(sessionId, "session_info_update", { title: "Loaded session" });
  update(sessionId, "usage_update", { used: 240, size: 2000, cost: { amount: 77, currency: "USD" } });
  return menu;
}

export function prompt({ text, sessionId, cwd, update }) {
  if (text === "after replay") {
    update(sessionId, "agent_message_chunk", chunk("Resumed"));
    return { stopReason: "end_turn" };
  }
  if (text !== "rich turn") return;

  const send = (type, fields) => update(sessionId, type, fields);
  const file = path.join(cwd, "src", "change.txt");
  send("available_commands_update", { availableCommands: [command("review", "Review a file")] });
  send("config_option_update", { configOptions: [{
    id: "mode", category: "mode", type: "select", currentValue: "default",
    options: [{ value: "default", name: "Default" }, { value: "review", name: "Review" }],
  }] });
  send("current_mode_update", { currentModeId: "review" });
  send("session_info_update", { title: "Review session" });
  send("usage_update", { used: 120, size: 2000, cost: { amount: 0.25, currency: "USD" } });
  send("plan", { entries: plan });
  send("tool_call", {
    toolCallId: "change", kind: "edit", title: "Edit file", status: "pending",
    locations: [{ path: file, line: 3 }], rawInput: { path: file, command: ["review", "change.txt"] },
    content: [
      { type: "diff", path: file, oldText: "before\n", newText: "after\n" },
      { type: "terminal", terminalId: "fixture-terminal" },
    ],
  });
  send("tool_call_update", { toolCallId: "change", title: "Review edit", rawOutput: "step one" });
  send("tool_call_update", {
    toolCallId: "change", status: "completed",
    rawOutput: { output: "step one\nstep two", exitStatus: { exitCode: 0 } },
  });
  send("agent_message_chunk", chunk("Reviewed"));
  return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } };
}
