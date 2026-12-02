import type { Thread } from "../../../shared/protocol.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

export function acpTerminalRoutes(_route: Route, _deps: ApiDeps, _thread: (id: string) => Thread): void {
  // Implemented in T15.
}
