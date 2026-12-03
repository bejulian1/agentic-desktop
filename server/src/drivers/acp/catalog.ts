import type { McpServerView } from "../../../../shared/mcp.ts";
import type { CustomAcpAgentConfig } from "../../../../shared/protocol.ts";
import type { EnvScrub } from "../../env.ts";
import { sanitizedChildEnv } from "../../rpc/jsonrpc-stdio.ts";
import type { DriverRegistry } from "../registry.ts";
import type { AcpMcpServer } from "./client.ts";
import { AcpAgentDriver, findExecutable, type AcpAdapter, type AcpDriverOptions } from "./driver.ts";

// Commands match the binaries in updates/harnesses.ts, so «Oppdater» updates what runs here.
export const BUILT_IN_ACP_ADAPTERS: readonly AcpAdapter[] = [
  {
    id: "acp:claude-code", name: "Claude Code", command: "claude-agent-acp", fallbackCommands: ["claude-code-acp"],
    authHint: "Sign in with Claude Code on this machine.",
  },
  {
    id: "acp:codex", name: "Codex", command: "codex-acp", authHint: "Sign in with Codex on this machine.",
    inputIncludesCache: true, cliPath: { binary: "codex", env: "CODEX_PATH" },
  },
  {
    id: "acp:gemini", name: "Gemini CLI", command: "gemini", args: ["--acp"], legacyArgs: ["--experimental-acp"], authHint: "Sign in with Gemini CLI on this machine.",
    inputIncludesCache: true, verifySession: false,
  },
  { id: "acp:opencode", name: "OpenCode", command: "opencode", args: ["acp"], authHint: "Configure a provider in OpenCode on this machine." },
  {
    id: "acp:cursor", name: "Cursor", command: "cursor-agent", fallbackCommands: ["agent"], args: ["acp"],
    authHint: "Sign in with Cursor CLI on this machine.", verifySession: false,
  },
  {
    id: "acp:copilot", name: "GitHub Copilot", command: "copilot", args: ["--acp"],
    authHint: "Sign in with GitHub Copilot CLI on this machine.", verifySession: false,
  },
  {
    id: "acp:kiro", name: "Kiro", command: "kiro-cli", args: ["acp"],
    authHint: "Sign in with Kiro CLI on this machine.", verifySession: false,
  },
  // Wave 5: Google's official Antigravity CLI and its own ACP mode, with its own sign-in.
  {
    id: "acp:antigravity", name: "Antigravity", command: "agy", args: ["acp"],
    authHint: "Sign in with Antigravity CLI on this machine.", verifySession: false,
  },
  // Wave 6: further agents from the official ACP Registry
  // (cdn.agentclientprotocol.com/registry/v1/latest/registry.json), each with its own sign-in.
  {
    id: "acp:goose", name: "Goose", command: "goose", args: ["acp"],
    authHint: "Configure a provider in Goose on this machine.", verifySession: false,
  },
  {
    id: "acp:qwen-code", name: "Qwen Code", command: "qwen", args: ["--acp"],
    authHint: "Sign in with Qwen Code on this machine.", verifySession: false,
  },
  {
    id: "acp:mistral-vibe", name: "Mistral Vibe", command: "vibe-acp",
    authHint: "Sign in with Mistral Vibe on this machine.", verifySession: false,
  },
  {
    id: "acp:auggie", name: "Auggie", command: "auggie", args: ["--acp"],
    authHint: "Sign in with Augment (Auggie) on this machine.", verifySession: false,
  },
  {
    id: "acp:cline", name: "Cline", command: "cline", args: ["--acp"],
    authHint: "Sign in with Cline CLI on this machine.", verifySession: false,
  },
  {
    id: "acp:kilo", name: "Kilo", command: "kilo", fallbackCommands: ["kilocode"], args: ["acp"],
    authHint: "Sign in with Kilo CLI on this machine.", verifySession: false,
  },
  {
    id: "acp:junie", name: "Junie", command: "junie", args: ["--acp=true"],
    authHint: "Sign in with JetBrains Junie on this machine.", verifySession: false,
  },
  {
    id: "acp:kimi-code", name: "Kimi Code", command: "kimi", args: ["acp"],
    authHint: "Sign in with Kimi Code on this machine.", verifySession: false,
  },
];

export class AcpCatalog {
  private configs = new Map<string, AcpAdapter>();
  private readonly entries = new Map<string, AcpAdapter>();
  private readonly retiring = new Set<Promise<unknown>>();
  private readonly registry: DriverRegistry;
  private readonly options: AcpDriverOptions;
  private dirty = false;

  constructor(registry: DriverRegistry, options: AcpDriverOptions) {
    this.registry = registry;
    this.options = options;
  }

  update(custom: readonly CustomAcpAgentConfig[] = []): boolean {
    const configs = new Map(BUILT_IN_ACP_ADAPTERS.map((adapter) => [adapter.id, adapter]));
    for (const config of custom) {
      const builtIn = configs.get(config.id);
      // Fallbacks belong to the built-in command; a different command replaces them.
      const fallbacks = builtIn && builtIn.command !== config.command ? { fallbackCommands: undefined } : {};
      configs.set(config.id, { ...builtIn, ...config, ...fallbacks });
    }
    if (JSON.stringify([...configs]) === JSON.stringify([...this.configs])) return false;
    this.configs = configs;
    this.dirty = true;
    return this.sync();
  }

  // Existing runs keep their adapter until Runner releases the registration.
  sync(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    let changed = false;
    for (const [id, old] of this.entries) {
      if (JSON.stringify(old) === JSON.stringify(this.configs.get(id))) continue;
      if (this.registry.activeRunsForDriver(id)) {
        this.dirty = true;
        continue;
      }
      this.entries.delete(id);
      const closing = this.registry.unregister(id).finally(() => this.retiring.delete(closing));
      this.retiring.add(closing);
      void closing.catch(() => undefined);
      changed = true;
    }
    for (const [id, config] of this.configs) {
      if (this.registry.get(id)) continue;
      this.registry.register(new AcpAgentDriver(config, this.options));
      this.entries.set(id, config);
      changed = true;
    }
    return changed;
  }

  async closeSession(threadId: string): Promise<void> {
    await Promise.all(this.registry.list().filter((driver) => driver instanceof AcpAgentDriver)
      .map((driver) => driver.closeSession(threadId)));
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.retiring);
  }
}

const SECRET_HEADER = /authorization|cookie|api.?key|access.?key|token|secret|password|credential/i;
const UNSAFE_ENV = /^(?:PATH$|AD_|AGENTIC_DESKTOP_|LD_|DYLD_|NODE_OPTIONS$|PYTHONPATH$|BASH_ENV$|ENV$)|api.?key|access.?key|token|secret|password|credential/i;

export async function forwardableMcp(servers: readonly McpServerView[], scrub: EnvScrub): Promise<AcpMcpServer[]> {
  const secrets = [...scrub.values].filter(Boolean);
  const containsSecret = (value: string) => secrets.some((secret) => value.includes(secret));
  const privateNames = new Set([...scrub.names].map((name) => name.toUpperCase()));
  const searchPath = sanitizedChildEnv({}, { names: privateNames, values: secrets }).PATH;
  const permitted: AcpMcpServer[] = [];
  for (const server of servers) {
    // The external peer has no way to enforce per-tool approval or allowlists for a forwarded server.
    if (!server.enabled || !server.code || server.approval !== "auto" || server.disabledTools.length) continue;
    const { slug: name } = server;
    if (server.transport === "http") {
      const url = URL.parse(server.url);
      if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        containsSecret(url.href)) continue;
      if (server.headers.some(({ name, value, secret }) => secret || SECRET_HEADER.test(name) || containsSecret(value))) continue;
      permitted.push({ type: "http", name, url: url.href, headers: server.headers.map(({ name, value }) => ({ name, value })) });
    } else {
      if ([server.command, ...server.args].some(containsSecret)) continue;
      if (server.env.some(({ name, value, secret }) => secret || containsSecret(value) || UNSAFE_ENV.test(name) ||
        privateNames.has(name.toUpperCase()))) continue;
      const command = await findExecutable(server.command, searchPath);
      if (command) permitted.push({ name, command, args: server.args, env: server.env.map(({ name, value }) => ({ name, value })) });
    }
  }
  return permitted;
}
