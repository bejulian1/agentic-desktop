import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

export async function prompt({ text, cwd, sessionId, update }) {
  if (text === "release-a") {
    writeFileSync(path.join(cwd, "hold-a.release"), "");
  } else if (text === "ignore-cancel" || text?.startsWith("hold-")) {
    writeFileSync(path.join(cwd, `${text}.started`), "");
    if (text === "ignore-cancel") return "async";

    const release = path.join(cwd, `${text}.release`);
    const deadline = Date.now() + 5000;
    while (!existsSync(release)) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting to release ${text}`);
      await setTimeout(5, undefined, { ref: false });
    }
  } else {
    return false;
  }
  update(sessionId, "agent_message_chunk", { content: { type: "text", text: "Finished " + text } });
  return true;
}
