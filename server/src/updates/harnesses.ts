import { BinaryHarnessUpdateProvider } from "./binary-harness.ts";
import type { HarnessEnvironment } from "./harness-process.ts";
import { NpmHarnessUpdateProvider, type NpmHarness } from "./npm-harness.ts";
import type { UpdateRegistry } from "./registry.ts";

export const npmHarnesses: readonly NpmHarness[] = [
  // The Claude adapter moved from @zed-industries/claude-code-acp (binary claude-code-acp). Keep
  // the binaries in step with BUILT_IN_ACP_ADAPTERS, which runs what this list updates.
  {
    id: "acp:claude-code", kind: "acp", name: "Claude Code", packageName: "@agentclientprotocol/claude-agent-acp",
    formerPackageNames: ["@zed-industries/claude-code-acp"], binary: "claude-agent-acp", formerBinaries: ["claude-code-acp"],
  },
  { id: "acp:codex", kind: "acp", name: "Codex", packageName: "@agentclientprotocol/codex-acp", binary: "codex-acp" },
  { id: "acp:gemini", kind: "acp", name: "Gemini CLI", packageName: "@google/gemini-cli", binary: "gemini" },
  // Pi moved from @mariozechner/pi-coding-agent, which is deprecated and no longer gets releases.
  {
    id: "pi", kind: "pi", name: "Pi", packageName: "@earendil-works/pi-coding-agent",
    formerPackageNames: ["@mariozechner/pi-coding-agent"], binary: "pi",
  },
];

export function registerHarnessUpdates(registry: UpdateRegistry, context: HarnessEnvironment): void {
  for (const harness of npmHarnesses) registry.register(new NpmHarnessUpdateProvider(harness, context));
  registry.register(new BinaryHarnessUpdateProvider(context));
}
