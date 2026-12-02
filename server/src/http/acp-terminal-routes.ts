import { sourceText } from "../../../shared/i18n.ts";
import type { Thread } from "../../../shared/protocol.ts";
import { agentTerminalHub } from "../drivers/acp/terminal-hub.ts";
import { HttpError } from "../errors.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

export function acpTerminalRoutes(route: Route, _deps: ApiDeps, thread: (id: string) => Thread): void {
  route("GET", "/api/threads/:id/agent-terminals", ({ params }) => agentTerminalHub.list(thread(params.id).id));
  route("POST", "/api/threads/:id/agent-terminals/:tid/kill", ({ params }) => {
    const { id } = thread(params.id);
    if (!agentTerminalHub.kill(id, params.tid)) throw new HttpError(404, sourceText("Fant ikke terminalen"));
    return { ok: true };
  });
}
