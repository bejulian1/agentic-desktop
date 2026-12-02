import assert from "node:assert/strict";
import test from "node:test";
import type { AcpSlashCommand } from "../../shared/acp-session.ts";
import { rankAgentCommands } from "../src/ui/acp-commands.ts";

const command = (name: string, description = ""): AcpSlashCommand => ({ name, description, source: "agent" });

test("ACP slash commands only appear at the start of the prompt", () => {
  assert.deepEqual(rankAgentCommands([command("review")], "rev", false), []);
});

test("ACP slash commands rank exact, prefix, boundary, substring and description matches", () => {
  const entries = [
    command("notes", "Keep REVIEW notes"),
    command("unreviewed"),
    command("z:review"),
    command("m_review"),
    command("a-review"),
    command("reviews"),
    command("Review"),
    command("unrelated"),
  ];
  assert.deepEqual(rankAgentCommands(entries, "rEVIEW", true).map(({ name }) => name), [
    "Review", "reviews", "a-review", "m_review", "z:review", "unreviewed", "notes",
  ]);
});

test("ACP slash commands sort ties alphabetically and return at most 12 results", () => {
  const names = Array.from({ length: 15 }, (_, index) => `command-${String(index).padStart(2, "0")}`);
  const entries = [...names].reverse().map((name) => command(name));
  assert.deepEqual(rankAgentCommands(entries, "", true).map(({ name }) => name), names.slice(0, 12));
  assert.equal(entries[0].name, names.at(-1));
});
