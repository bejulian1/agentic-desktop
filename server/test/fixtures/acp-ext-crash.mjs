import { existsSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

export function request({ method }) {
  if (method === "initialize" && process.env.MOCK_ACP_CRASH_ON_INIT) {
    writeSync(2, `Startup fixture: ${process.env.MOCK_ACP_SECRET}\n`);
    process.exit(3);
  }
}

export async function prompt({ text, cwd, sessionId, update, callback }) {
  const answer = (content) => update(sessionId, "agent_message_chunk", { content: { type: "text", text: content } });
  const crash = () => {
    writeSync(2, `ACP crash marker: ${process.env.MOCK_ACP_SECRET}\n`);
    process.exit(3);
  };

  switch (text) {
    case "crash-once": {
      const flag = process.env.MOCK_ACP_CRASH_FLAG;
      if (!existsSync(flag)) {
        writeFileSync(flag, "");
        crash();
      }
      answer("Recovered answer");
      return { stopReason: "end_turn" };
    }
    case "crash-always":
      crash();
      break;
    case "crash-after-output":
      answer("Partial answer");
      // Wait for a reply so the client observes the chunk before this process exits.
      await callback("fs/read_text_file", { path: path.join(cwd, "absent.txt") }).catch(() => undefined);
      crash();
      break;
    case "echo-credential": {
      // The adapter's own tools see its environment; the client never runs them.
      const secret = process.env.MOCK_ACP_SECRET;
      const half = secret.length >> 1;
      answer(`Message ${secret.slice(0, half)}`);
      answer(`${secret.slice(half)} end`);
      update(sessionId, "tool_call", {
        toolCallId: "env", kind: "execute", title: `Run env ${secret}`, status: "pending",
        rawInput: { command: ["printenv", secret] },
        content: [{ type: "diff", path: path.join(cwd, "env.txt"), oldText: null, newText: `KEY=${secret}\n` }],
      });
      update(sessionId, "tool_call_update", { toolCallId: "env", rawOutput: `KEY=${secret.slice(0, half)}` });
      update(sessionId, "tool_call_update", { toolCallId: "env", status: "completed", rawOutput: `KEY=${secret}\nDONE` });
      update(sessionId, "plan", { entries: [{ content: `Rotate ${secret}`, status: "pending" }] });
      return { stopReason: "end_turn" };
    }
    case "refusal":
    case "cancelled":
      return { stopReason: text };
    case "max_tokens":
    case "max_turn_requests":
      answer("Truncated answer");
      return { stopReason: text };
  }
}
