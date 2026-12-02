import type { AcpSessionState, ServerMessage } from "../../../shared/protocol.ts";

export type AcpSessionPatch = Partial<Omit<AcpSessionState, "threadId" | "engineId" | "updatedAt">>;

export class AcpSessionStore {
  private readonly states = new Map<string, AcpSessionState>();
  private readonly publish: (message: ServerMessage) => void;

  constructor(publish: (message: ServerMessage) => void) {
    this.publish = publish;
  }

  get(threadId: string): AcpSessionState | undefined {
    return this.states.get(threadId);
  }

  patch(threadId: string, engineId: string, update: AcpSessionPatch): AcpSessionState {
    const prev = this.states.get(threadId);
    const next: AcpSessionState = {
      threadId,
      engineId,
      phase: prev?.phase ?? "idle",
      sessionId: prev?.sessionId ?? null,
      resumed: prev?.resumed ?? false,
      modes: prev?.modes ?? [],
      currentModeId: prev?.currentModeId ?? null,
      commands: prev?.commands ?? [],
      context: prev?.context ?? null,
      ...(prev?.title !== undefined && { title: prev.title }),
      ...(prev?.pid !== undefined && { pid: prev.pid }),
      ...(prev?.startedAt !== undefined && { startedAt: prev.startedAt }),
      ...update,
      updatedAt: Date.now(),
    };
    this.states.set(threadId, next);
    this.publish({ type: "acp.session", state: next });
    return next;
  }

  clear(threadId: string): void {
    if (!this.states.delete(threadId)) return;
    this.publish({ type: "acp.session.closed", threadId });
  }
}
