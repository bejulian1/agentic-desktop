import { isDeepStrictEqual } from "node:util";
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
    const base: AcpSessionState = prev ?? {
      threadId,
      engineId,
      phase: "idle",
      sessionId: null,
      resumed: false,
      modes: [],
      currentModeId: null,
      commands: [],
      context: null,
      updatedAt: 0,
    };
    const next = { ...base, ...update, engineId };
    if (prev && isDeepStrictEqual(next, prev)) return prev;
    next.updatedAt = Date.now();
    this.states.set(threadId, next);
    this.publish({ type: "acp.session", state: next });
    return next;
  }

  clear(threadId: string): void {
    if (!this.states.delete(threadId)) return;
    this.publish({ type: "acp.session.closed", threadId });
  }
}
