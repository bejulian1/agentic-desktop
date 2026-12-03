import type { Project } from "../../../shared/protocol.ts";
import { gitHostOverview } from "../git-hosts.ts";
import type { GitWorkspace } from "../git-workspace.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";

export function gitHostRoutes(
  route: (method: string, spec: string, handler: RouteHandler) => void,
  { store, env }: Pick<ApiDeps, "store" | "env">,
  git: GitWorkspace,
  project: (id: string) => Project,
): void {
  route("GET", "/api/git-hosts", async () => {
    const customHosts = store.settings().customGitHosts ?? [];
    return { hosts: await gitHostOverview(customHosts, env().PATH), customHosts };
  });
  route("GET", "/api/projects/:id/git/host", async ({ params }) => ({ host: await git.gitHost(project(params.id)) }));
}
