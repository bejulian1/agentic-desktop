// Wave 5: the MCP server an ACP agent starts for Agentic Desktop's own thread tools. It speaks MCP
// (JSON-RPC 2.0, one JSON message per line) on stdin/stdout and passes tools/list and tools/call on
// to the app's loopback server, with the thread's own token (AD_BRIDGE_URL, AD_BRIDGE_TOKEN). The
// app decides everything; this process only carries messages.
//
// runMcpBridgeStdio() uses nothing from outside its own body, so mcp-bridge.ts can also start it
// with `node -e` from its source text where this file is not next to the server (the bundled app).
import path from "node:path";
import { fileURLToPath } from "node:url";

export async function runMcpBridgeStdio(): Promise<void> {
  const url = process.env.AD_BRIDGE_URL ?? "";
  const token = process.env.AD_BRIDGE_TOKEN ?? "";
  const write = (message: unknown) => { process.stdout.write(`${JSON.stringify(message)}\n`); };
  const reply = (id: unknown, result: unknown) => write({ jsonrpc: "2.0", id, result });
  const failure = (id: unknown, code: number, message: string) => write({ jsonrpc: "2.0", id, error: { code, message } });
  const forward = async (method: string, params: unknown): Promise<{ ok: boolean; body: any }> => {
    if (!url || !token) return { ok: false, body: { error: "Agentic Desktop bridge is not configured." } };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ method, params: params ?? {} }),
      });
      const body = await response.json().catch(() => ({}));
      return { ok: response.ok, body };
    } catch {
      return { ok: false, body: { error: "Agentic Desktop is not reachable." } };
    }
  };
  const handle = async (message: any) => {
    if (!message || typeof message !== "object" || Array.isArray(message)) return;
    const { id, method, params } = message;
    const request = id !== undefined && id !== null;
    if (typeof method !== "string") {
      if (request) failure(id, -32600, "Invalid request");
      return;
    }
    if (method.startsWith("notifications/")) return;
    if (!request) return;
    if (method === "initialize") {
      const version = typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18";
      return reply(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "agentic-desktop", version: "1.0.0" },
        instructions: "Agentic Desktop thread tools: list, search, read, message, start and organize the app's threads.",
      });
    }
    if (method === "ping") return reply(id, {});
    if (method === "tools/list") {
      const { ok, body } = await forward("tools/list", params);
      return ok && Array.isArray(body?.tools) ? reply(id, { tools: body.tools }) : failure(id, -32603, String(body?.error ?? "Bridge error"));
    }
    if (method === "tools/call") {
      const { ok, body } = await forward("tools/call", params);
      if (ok && Array.isArray(body?.content)) return reply(id, body);
      return reply(id, { content: [{ type: "text", text: String(body?.error ?? "Bridge error") }], isError: true });
    }
    failure(id, -32601, `Method not found: ${method}`);
  };
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 8 * 1024 * 1024) buffer = "";
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        continue;
      }
      for (const item of Array.isArray(message) ? message : [message]) {
        void handle(item).catch((error: unknown) => {
          const id = (item as { id?: unknown })?.id;
          if (id !== undefined && id !== null) failure(id, -32603, String((error as Error)?.message ?? error));
        });
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

// Started as a file (`node mcp-bridge-stdio.ts`), never when the server itself loads this module.
const self = fileURLToPath(import.meta.url);
if (process.env.AD_BRIDGE_TOKEN && process.argv[1] && path.resolve(process.argv[1]) === self) void runMcpBridgeStdio();
