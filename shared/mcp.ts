import { sourceText } from "./i18n.ts";

// MCP servers (Model Context Protocol): what the server and the web UI share. The server keeps the
// configuration and the connections (server/src/mcp/); the UI only ever sees the masked view below.
// Secret values (a GitHub token, an Authorization header) never appear here: a secret pair has an
// empty value and `set` says whether a value is stored in the keyring.

export type McpTransport = "stdio" | "http";
export type McpApproval = "ask" | "auto";
export type McpStatus = "disabled" | "connecting" | "connected" | "error";

// How many MCP tools one turn may be offered in total, across all servers. The app targets models
// with small context windows, and some servers (GitHub) expose far more tools than that.
export const MCP_TOOL_LIMIT = 60;

// One environment variable (stdio) or HTTP header (Streamable HTTP), as the UI sees it.
export interface McpPairView {
  name: string;
  secret: boolean;
  value: string; // always "" for a secret
  set: boolean; // a value is stored (for a secret: in the keyring)
}

// One environment variable or header as the UI sends it. A secret with an empty or missing value
// keeps the value already stored under that name.
export interface McpPairInput {
  name: string;
  secret: boolean;
  value?: string;
}

export interface McpToolView {
  name: string; // the server's own name for the tool
  exposed: string; // the name the model sees: mcp__<server>__<tool>
  title?: string;
  description: string;
  enabled: boolean; // the user's switch for this tool
  offered: { code: boolean; chat: boolean }; // enabled and within MCP_TOOL_LIMIT for that mode
}

export interface McpServerView {
  id: string;
  name: string;
  // The <server> part of the tool names (mcp__<slug>__<tool>), also what hook matchers use. Set
  // when the server is added or renamed; it never changes because other servers come and go.
  slug: string;
  transport: McpTransport;
  command: string;
  args: string[];
  env: McpPairView[];
  url: string;
  headers: McpPairView[];
  enabled: boolean;
  code: boolean; // offered in Kode
  chat: boolean; // offered in Chat
  approval: McpApproval;
  timeoutSeconds: number;
  disabledTools: string[];
  status: McpStatus;
  message: string; // a short Norwegian explanation of the status
  stderr: string; // the last lines a stdio server wrote to stderr, with secrets hidden
  tools: McpToolView[];
  serverName?: string; // serverInfo from initialize
  serverVersion?: string;
  protocolVersion?: string;
}

export interface McpState {
  servers: McpServerView[];
  limit: number;
  // How many MCP tools a turn is offered now, and whether the limit left any out.
  offered: { code: number; chat: number };
  capped: { code: boolean; chat: boolean };
}

export interface McpServerInput {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: McpPairInput[];
  url?: string;
  headers?: McpPairInput[];
  enabled?: boolean;
  code?: boolean;
  chat?: boolean;
  approval?: McpApproval;
  timeoutSeconds?: number;
  disabledTools?: string[];
}

// POST /api/mcp/test: a throwaway connection with the form's values (initialize + tools/list),
// before anything is saved. serverId: the server being edited, so a blank secret field uses the
// value already in the keyring; that value is never sent back. Errors and stderr are redacted.
export interface McpTestRequest extends McpServerInput {
  serverId?: string;
}

export interface McpTestResult {
  ok: boolean;
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  tools: Array<{ name: string; title?: string; description?: string }>;
  stderr?: string;
  error?: string;
  ms: number; // how long the test took
}

// What «Importer fra JSON» reads: an mcpServers map (.mcp.json, Claude Desktop, Cursor, VS Code's
// "servers"), a list, or a single server object. Names that look like secrets are marked secret.
export interface McpImportCandidate {
  input: McpServerInput;
  error?: string; // why this entry cannot be imported as it is
}

const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|PASSWD|AUTH|BEARER|CREDENTIAL|COOKIE|(?:^|[_-])PAT(?:$|[_-])/i;
export const looksSecret = (name: string): boolean => SECRET_NAME.test(name);

function importPairs(value: unknown): McpPairInput[] | string {
  if (value === undefined || value === null) return [];
  if (typeof value !== "object" || Array.isArray(value)) return sourceText("env/headers må være et objekt med navn og verdier.");
  return Object.entries(value as Record<string, unknown>).map(([name, raw]) => ({
    name,
    secret: looksSecret(name),
    value: typeof raw === "string" ? raw : raw === undefined || raw === null ? "" : String(raw),
  }));
}

function importOne(name: string, raw: unknown): McpImportCandidate {
  const base: McpServerInput = { name: name.trim().slice(0, 60), transport: "stdio", code: true, chat: false, approval: "ask" };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { input: base, error: sourceText("Forventer et objekt med command eller url.") };
  const entry = raw as Record<string, unknown>;
  const type = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
  const url = typeof entry.url === "string" ? entry.url : typeof entry.serverUrl === "string" ? entry.serverUrl : "";
  if (url || type === "http" || type === "streamable-http" || type === "streamablehttp" || type === "sse") {
    const headers = importPairs(entry.headers);
    if (typeof headers === "string") return { input: { ...base, transport: "http", url }, error: headers };
    const input: McpServerInput = { ...base, transport: "http", url, headers };
    if (type === "sse") return { input, error: sourceText("SSE-transporten (eldre MCP) støttes ikke. Bruk Streamable HTTP.") };
    if (!url) return { input, error: sourceText("Mangler url.") };
    return { input };
  }
  const command = typeof entry.command === "string" ? entry.command : "";
  const args = Array.isArray(entry.args) ? entry.args.map((a) => String(a)) : [];
  const env = importPairs(entry.env);
  if (typeof env === "string") return { input: { ...base, command, args }, error: env };
  const input: McpServerInput = { ...base, transport: "stdio", command, args, env };
  if (!command) return { input, error: sourceText("Mangler command eller url.") };
  if (entry.args !== undefined && !Array.isArray(entry.args)) return { input, error: sourceText("args må være en liste.") };
  return { input };
}

export function parseMcpImport(text: string): { servers: McpImportCandidate[]; error?: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { servers: [], error: sourceText("Teksten er ikke gyldig JSON.") };
  }
  if (!json || typeof json !== "object") return { servers: [], error: sourceText("Forventer et JSON-objekt.") };
  const root = json as Record<string, unknown>;
  const map = (root.mcpServers ?? root.servers ?? (root.mcp as Record<string, unknown> | undefined)?.servers) as unknown;
  let entries: Array<[string, unknown]>;
  if (map && typeof map === "object" && !Array.isArray(map)) entries = Object.entries(map as Record<string, unknown>);
  else if (Array.isArray(json)) entries = json.map((item, i) => [typeof (item as { name?: unknown })?.name === "string" ? (item as { name: string }).name : `server-${i + 1}`, item]);
  else if (typeof root.command === "string" || typeof root.url === "string") entries = [[typeof root.name === "string" ? root.name : "server", root]];
  else return { servers: [], error: sourceText("Fant ingen servere. Forventer «mcpServers», en liste eller ett serverobjekt.") };
  if (!entries.length) return { servers: [], error: sourceText("Fant ingen servere i JSON-en.") };
  return { servers: entries.slice(0, 30).map(([name, raw]) => importOne(name || "server", raw)) };
}

// Presets only fill in the form. Nothing connects until the user saves.
export interface McpPreset {
  id: "github" | "playwright" | "custom";
  label: string;
  hint: string;
  server: McpServerInput;
}

export const MCP_PRESETS: McpPreset[] = [
  {
    id: "github",
    label: "GitHub",
    hint: "GitHubs egen MCP-server på nett. Lim inn et personlig tilgangstoken (PAT) i Authorization. «Bearer » legges til hvis det mangler. Legg til readonly i adressen for bare lesing.",
    server: {
      name: "GitHub",
      transport: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: [{ name: "Authorization", secret: true }],
      code: true,
      chat: false,
      approval: "ask",
    },
  },
  {
    id: "playwright",
    label: "Playwright",
    hint: "Styrer en nettleser gjennom Playwright. Startes med npx, som laster ned pakken første gang.",
    server: {
      name: "Playwright",
      transport: "stdio",
      command: "npx",
      // Headless, so no window opens on the user's screen; isolated, so the profile stays in memory.
      args: ["-y", "@playwright/mcp@latest", "--headless", "--isolated"],
      code: true,
      chat: false,
      approval: "ask",
    },
  },
  {
    id: "custom",
    label: "Egen server",
    hint: "En kommando som snakker MCP over stdin og stdout, eller en adresse med Streamable HTTP.",
    server: { name: "", transport: "stdio", command: "", args: [], code: true, chat: false, approval: "ask" },
  },
];
