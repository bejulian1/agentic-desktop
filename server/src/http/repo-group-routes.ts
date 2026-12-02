import { RepoGroupCache } from "../repo-groups.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

export function repoGroupRoutes(route: Route, deps: ApiDeps): void {
  const cache = new RepoGroupCache();
  route("GET", "/api/projects/repo-groups", () => cache.get(deps.store.projects()));
}
