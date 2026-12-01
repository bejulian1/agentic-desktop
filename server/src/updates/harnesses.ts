import { BinaryHarnessUpdateProvider } from "./binary-harness.ts";
import type { HarnessEnvironment } from "./harness-process.ts";
import { NpmHarnessUpdateProvider, type NpmHarness } from "./npm-harness.ts";
import type { UpdateRegistry } from "./registry.ts";

const npmHarnesses: NpmHarness[] = [
  { id: "acp:claude-code", kind: "acp", name: "Claude Code", packageName: "@zed-industries/claude-code-acp", binary: "claude-code-acp" },
  { id: "acp:codex", kind: "acp", name: "Codex", packageName: "@agentclientprotocol/codex-acp", binary: "codex-acp" },
  { id: "acp:gemini", kind: "acp", name: "Gemini CLI", packageName: "@google/gemini-cli", binary: "gemini" },
  { id: "pi", kind: "pi", name: "Pi", packageName: "@mariozechner/pi-coding-agent", binary: "pi" },
];

export function registerHarnessUpdates(registry: UpdateRegistry, context: HarnessEnvironment): void {
  for (const harness of npmHarnesses) registry.register(new NpmHarnessUpdateProvider(harness, context));
  registry.register(new BinaryHarnessUpdateProvider(context));
}
