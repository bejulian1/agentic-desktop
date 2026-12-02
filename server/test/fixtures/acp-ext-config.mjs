import assert from "node:assert/strict";
import path from "node:path";

const configBySession = new Map();
const maxDiff = 64 * 1024;
const select = (id, category, currentValue, options) => ({ id, category, type: "select", currentValue, options });
const choice = (value, name = value) => ({ value, name });
const effort = (model) => select(model === "large" ? "thinking-level" : "initial-effort", "thought_level", "low",
  [choice("low", "Low"), choice("balanced", "Medium"), choice("HIGH", "High")]);

export function sessionNew({ sessionId }) {
  const configOptions = [
    select("workflow", "mode", "default", [choice("default"), choice("plan"), choice("yolo")]),
    select("model-id", "model", "small", [choice("small", "Small"), choice("large", "Large")]),
    effort("small"),
  ];
  configBySession.set(sessionId, configOptions);
  return { configOptions };
}

export function request({ id, method, params, send }) {
  if (method !== "session/set_config_option") return;
  const configOptions = configBySession.get(params.sessionId);
  const option = configOptions.find(({ id }) => id === params.configId);
  assert.ok(option?.options.some(({ value }) => value === params.value));
  if (option.category === "thought_level" && params.value === "balanced") {
    send({ id, error: { code: -32602, message: "Fixture refused this effort" } });
    return "async";
  }
  option.currentValue = params.value;
  if (option.category === "model") {
    configOptions[configOptions.findIndex(({ category }) => category === "thought_level")] = effort(params.value);
  }
  if (option.category === "mode") return {}; // Also exercise peers that only acknowledge the change.
  return { configOptions };
}

export async function prompt({ text, cwd, sessionId, callback, update }) {
  const options = [
    { optionId: "yes", kind: "allow_once", name: "Allow" },
    { optionId: "no", kind: "reject_once", name: "Deny" },
  ];
  let toolCall;
  if (text === "preview") {
    const token = process.env.MOCK_FIXTURE_TOKEN;
    assert.ok(token);
    const prefix = "o".repeat(maxDiff - 2);
    toolCall = {
      toolCallId: "patch", kind: "edit", title: `Apply change using ${token}`,
      locations: [
        { path: path.join(cwd, "src/example.txt"), line: 3 },
        { path: path.join(cwd, "../outside.txt") },
        ...Array.from({ length: 20 }, (_, index) => ({ path: `src/file-${index}` })),
      ],
      content: [
        { type: "diff", path: path.join(cwd, "src/example.txt"), oldText: prefix + "🌲ignored",
          newText: token + " " + "ñ".repeat(maxDiff) },
        { type: "diff", path: "second.txt", oldText: null, newText: "Second diff" },
      ],
      rawInput: { cwd: path.join(cwd, "src"), command: ["check", token, "x".repeat(2048)], ignored: "omitted payload" },
    };
    options.unshift({ optionId: "allow-persistent", kind: "allow_always", name: "Always allow".padEnd(82, "!") });
  } else if (text === "grant" || text === "same-grant") {
    toolCall = { toolCallId: "read", kind: "read", title: text === "grant" ? "Read note" : " READ   NOTE ",
      locations: [{ path: "note.txt" }] };
  } else return false;
  const result = await callback("session/request_permission", { toolCall, options });
  update(sessionId, "agent_message_chunk", { content: { type: "text", text: JSON.stringify(result) } });
  return true;
}
