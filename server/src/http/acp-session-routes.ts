import type { AcpSessionState } from "../../../shared/acp-session.ts";
import { sourceText } from "../../../shared/i18n.ts";
import type { Thread } from "../../../shared/protocol.ts";
import type { AcpSessionPatch } from "../drivers/session-state.ts";
import type { AgentDriver } from "../drivers/types.ts";
import { HttpError } from "../errors.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;
type SessionDriver = AgentDriver & { closeSession?(threadId: string): Promise<void> };

function idleState(thread: Thread, engineId: string): AcpSessionState {
  return {
    threadId: thread.id, engineId, phase: "idle", sessionId: thread.externalSessionId ?? null,
    resumed: false, modes: [], currentModeId: null, commands: [], context: null, updatedAt: Date.now(),
  };
}

async function restart(driver: SessionDriver | undefined, threadId: string): Promise<void> {
  if (driver?.restartSession) await driver.restartSession(threadId);
  else await driver?.closeSession?.(threadId);
}

export function acpSessionRoutes(route: Route, deps: ApiDeps, thread: (id: string) => Thread): void {
  function session(id: string) {
    const owner = thread(id);
    const { engineId } = owner;
    if (!engineId || engineId === "direct") {
      throw new HttpError(404, sourceText("Tråden bruker ikke en ekstern agent"));
    }
    const driver: SessionDriver | undefined = deps.drivers.get(engineId);
    return { owner, engineId, driver };
  }

  function patchState(owner: Thread, engineId: string, patch: AcpSessionPatch): AcpSessionState {
    const cached = deps.acpSessions?.get(owner.id);
    const state = cached ?? idleState(owner, engineId);
    return deps.acpSessions?.patch(owner.id, engineId, { sessionId: state.sessionId, ...patch }) ??
      { ...state, ...patch, updatedAt: Date.now() };
  }

  function assertIdle(threadId: string): void {
    if (deps.runner.isRunning(threadId)) throw new HttpError(409, sourceText("Tråden kjører"));
  }

  route("GET", "/api/threads/:id/acp-session", ({ params }) => {
    const { owner, engineId, driver } = session(params.id);
    const state = deps.acpSessions?.get(owner.id) ?? idleState(owner, engineId);
    const live = driver?.sessionInfo?.(owner.id);
    return {
      ...state,
      ...(live?.busy && (state.phase === "idle" || state.phase === "closed") && { phase: "running" }),
      ...(live?.pid !== undefined && { pid: live.pid }),
      ...(live?.startedAt !== undefined && { startedAt: live.startedAt }),
    };
  });

  route("POST", "/api/threads/:id/acp-session/restart", async ({ params }) => {
    const { owner, engineId, driver } = session(params.id);
    assertIdle(owner.id);
    await restart(driver, owner.id);
    return patchState(owner, engineId, { phase: "closed", pid: undefined });
  });

  route("POST", "/api/threads/:id/acp-session/reset", async ({ params, body }) => {
    const { owner, engineId, driver } = session(params.id);
    assertIdle(owner.id);
    if (body?.confirm !== true) throw new HttpError(400, sourceText("Bekreft ny agentøkt"));
    deps.store.updateThread(owner.id, { externalSessionId: null });
    deps.threadChanged(owner.id);
    await restart(driver, owner.id);
    deps.acpSessions?.clear(owner.id);
    return patchState(owner, engineId, { phase: "closed", sessionId: null, resumed: false, pid: undefined });
  });

  route("POST", "/api/threads/:id/acp-session/mode", async ({ params, body }) => {
    const { owner, engineId, driver } = session(params.id);
    const modeId: unknown = body?.modeId;
    const modes = deps.acpSessions?.get(owner.id)?.modes ?? [];
    if (typeof modeId !== "string" || !modeId.trim() || (modes.length > 0 && !modes.some(({ id }) => id === modeId))) {
      throw new HttpError(400, sourceText("Ugyldig agentmodus"));
    }
    if (!driver?.setMode) throw new HttpError(400, sourceText("Agenten støtter ikke modusbytte"));
    await driver.setMode(owner.id, modeId, AbortSignal.timeout(10_000));
    return patchState(owner, engineId, { currentModeId: modeId });
  });
}
