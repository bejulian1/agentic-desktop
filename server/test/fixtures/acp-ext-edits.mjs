import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export function prompt({ text, cwd, sessionId, update }) {
  const file = (name) => path.join(cwd, name);
  if (text === "edit workspace") {
    writeFileSync(file("a.txt"), "first\nthird\nfourth\n");
    writeFileSync(file("b.txt"), "created\n");
  } else if (text === "edit edge cases") {
    rmSync(file("deleted\tæ.txt"));
    writeFileSync(file("bytes.bin"), Buffer.from([0, 255, 13, 10]));
    writeFileSync(file("large.txt"), "x".repeat(2 * 1024 * 1024 + 1));
    writeFileSync(file(".env.local"), "fixture updated\n");
    rmSync(file("old-link"));
    writeFileSync(file("old-link"), "replaced symlink\n");
  }
  update(sessionId, "agent_message_chunk", { content: { type: "text", text: `Reply to ${text}` } });
  return true;
}
