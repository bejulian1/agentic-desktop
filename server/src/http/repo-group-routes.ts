import type { ApiDeps, RouteHandler } from "./api.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

export function repoGroupRoutes(_route: Route, _deps: ApiDeps): void {
  // Implemented in T12.
}
