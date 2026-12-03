import { HttpError } from "../errors.ts";
import type { GitWorkspace } from "../git-workspace.ts";
import { cleanName } from "../names.ts";
import type { ApiDeps } from "./api.ts";

type Route = (method: string, path: string, handler: (ctx: { params: Record<string, string>; body: Record<string, unknown> }) => unknown) => void;

export function handoffWorktreeRoute(route: Route, deps: ApiDeps, git: GitWorkspace): void {
  const { store, projectScripts } = deps;
  route("POST", "/api/threads/:id/handoff-worktree", async ({ params, body }) => {
    const thread = store.thread(params.id);
    if (!thread) throw new HttpError(404, "Fant ikke tråden");
    if (thread.running || thread.worktreePath) throw new HttpError(409, "Tråden kjører eller ligger allerede i et arbeidstre");
    const source = thread.projectId && store.project(thread.projectId);
    if (!source || thread.mode !== "code") throw new HttpError(409, "Velg en tråd i et Git-prosjekt");
    const { branch, baseRef, carryChanges, runSetupScripts } = body;
    if (typeof branch !== "string" || [carryChanges, runSetupScripts].some(flag => flag !== undefined && typeof flag !== "boolean"))
      throw new HttpError(400, "Ugyldige valg for arbeidstreet");

    const project = await git.handoffWorktree(source, branch, baseRef, carryChanges === true, folder => store.transaction(() => {
      const live = store.thread(thread.id);
      const current = store.project(source.id);
      if (!live || live.running || live.projectId !== source.id || current?.path !== source.path)
        throw new HttpError(409, "Tråden eller prosjektet er endret. Prøv igjen.");
      const target = store.createProject(cleanName(`${current.name} · ${branch}`), folder, current.permissionMode);
      store.updateProject(target.id, {
        color: current.color, icon: current.icon?.startsWith("file:") ? null : current.icon,
        actions: current.actions, defaultModelId: current.defaultModelId,
        defaultReasoningEffort: current.defaultReasoningEffort, agentBrowserAccess: current.agentBrowserAccess,
        fallbackModelId: current.fallbackModelId ?? null, defaultAcpEngineId: current.defaultAcpEngineId ?? null,
        defaultAcpModelId: current.defaultAcpModelId ?? null, fallbackAcpEngineId: current.fallbackAcpEngineId ?? null,
      });
      const created = projectScripts.copyToWorktree(current, store.project(target.id)!);
      store.moveCodeThread(thread.id, target.id);
      return created;
    }));
    deps.publish({ type: "project.changed", project });
    deps.publish({ type: "git.changed", projectId: source.id });
    deps.threadChanged(thread.id);
    if (runSetupScripts === true) projectScripts.runWorktreeSetup(project);
    return { project, thread: store.thread(thread.id)! };
  });
}
