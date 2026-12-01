import type { ServerResponse } from "node:http";
import type { Project } from "../../../shared/protocol.ts";
import { HttpError } from "../errors.ts";
import { GitCommitFlow } from "../git-commit-flow.ts";
import type { GitWorkspace } from "../git-workspace.ts";
import { GitHubError } from "../github.ts";
import { isInside } from "../paths.ts";
import { apiKeyFor, createProvider } from "../providers/index.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

function requestSignal(res: ServerResponse, timeout = 35_000): AbortSignal {
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  return AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
}

async function githubRequest<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GitHubError) throw new HttpError(error.status, error.message, { code: error.code, resetAt: error.resetAt });
    if (error instanceof DOMException && ["AbortError", "TimeoutError"].includes(error.name)) {
      throw new HttpError(504, "GitHub brukte for lang tid. Prøv igjen.");
    }
    throw error;
  }
}

export function gitCommitRoutes(route: Route, deps: ApiDeps, git: GitWorkspace, project: (id: string) => Project, invalidate: (id: string) => void): void {
  const { store, secrets, runner, github } = deps;
  const flow = new GitCommitFlow(git, deps.dataDir, () => [
    deps.security.token, ...secrets.values(), ...store.providers().flatMap(provider => apiKeyFor(provider, secrets) ?? []),
  ]);
  const prefix = "/api/projects/:id/git";
  const resolve = (id: string, threadId: unknown) => {
    const source = project(id);
    if (threadId === undefined) return { source, workspace: source };
    const thread = typeof threadId === "string" && store.thread(threadId);
    if (!thread || thread.projectId !== id) throw new HttpError(404, "Fant ikke tråden");
    const workspace = runner.projectOf(thread);
    if (!workspace || workspace.folderMissing) throw new HttpError(404, "Prosjektmappen finnes ikke");
    return { source, workspace, thread };
  };
  const changed = (workspace: Project, root = workspace.path) => {
    for (const entry of store.projects()) {
      if (entry.id !== workspace.id && !isInside(root, entry.path) && !isInside(entry.path, root)) continue;
      invalidate(entry.id);
      deps.publish({ type: "git.changed", projectId: entry.id });
      deps.publish({ type: "project.files-changed", projectId: entry.id, paths: ["."] });
    }
  };
  const mutate = async <T>(workspace: Project, run: () => Promise<T>) => {
    try { return await run(); }
    finally { changed(workspace); }
  };

  route("GET", `${prefix}/status`, ({ params, query }) =>
    flow.status(resolve(params.id, query.get("threadId") ?? undefined).workspace));

  for (const action of ["stage", "unstage", "discard", "commit", "push"] as const) {
    route("POST", `${prefix}/${action}`, ({ params, body }) => {
      const { workspace } = resolve(params.id, body.threadId);
      return mutate(workspace, async () => {
        switch (action) {
          case "stage":
          case "unstage": return flow.index(workspace, action, body);
          case "discard": return flow.discard(workspace, body.path);
          case "commit": return flow.commit(workspace, body);
          case "push": return flow.push(workspace, body.head);
        }
      });
    });
  }

  route("POST", `${prefix}/branch`, async ({ params, body }) => {
    const { workspace } = resolve(params.id, body.threadId);
    // The project environment dialog still consumes the legacy GitWorkspaceState.
    if (body.action === undefined && body.branch !== undefined) {
      const state = await git.switchBranch(workspace, { branch: body.branch, create: body.create === true, base: body.base });
      changed(workspace, state.root);
      return state;
    }
    const { root, ...result } = await flow.branch(workspace, body.action, body.name);
    for (const id of store.updateWorktreeBranch(workspace.path, result.branch)) deps.threadChanged(id);
    changed(workspace, root);
    return result;
  });

  route("POST", `${prefix}/commit-message`, ({ params, body, res }) => {
    const { source, workspace, thread } = resolve(params.id, body.threadId);
    if (body.modelId !== undefined && (typeof body.modelId !== "string" || !body.modelId)) throw new HttpError(400, "Fant ikke modellen");
    const modelIds = body.modelId !== undefined ? [body.modelId] : [thread?.modelId, source.defaultModelId, store.settings().defaultModelId];
    for (const id of modelIds) {
      const model = id ? store.model(id) : undefined;
      const config = model && store.provider(model.providerId);
      if (model && config && config.kind !== "mock") {
        return flow.commitMessage(workspace, model, createProvider(config, deps), requestSignal(res));
      }
    }
    throw new HttpError(409, "Velg en API-modell i Innstillinger for å lage en commitmelding.");
  });

  route("GET", `${prefix}/pr-draft`, ({ params, query, res }) => {
    const { workspace } = resolve(params.id, query.get("threadId") ?? undefined);
    return githubRequest(() => flow.prDraft(workspace, github, requestSignal(res)));
  });

  for (const action of ["pr-draft", "open-pr"] as const) {
    route("POST", `${prefix}/${action}`, async ({ params, body, res }) => {
      const { workspace, thread } = resolve(params.id, body.threadId);
      if (thread?.temporary) throw new HttpError(400, "Midlertidige chatter kan ikke knyttes til en PR");
      const signal = requestSignal(res, 55_000);
      const pull = await mutate(workspace, () => githubRequest(() =>
        flow.openPr(workspace, github, { ...body, draft: action === "pr-draft" ? true : body.draft }, signal)));
      const current = thread && store.thread(thread.id);
      if (current && current.projectId === workspace.id && !current.temporary) {
        store.updateThread(current.id, { linkedPr: { repo: pull.repo, number: pull.number, url: pull.url } });
        deps.threadChanged(current.id);
        if (store.settings().autoSettleOnPrClose) void deps.threadInbox.checkThreadPull(current.id);
      }
      return pull;
    });
  }
}
