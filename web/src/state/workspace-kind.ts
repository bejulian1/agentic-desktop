import type { Thread } from "../../../shared/protocol.ts";

// Old installations can still have threads created by a separate engine.
export const isDirectThread = (thread: Partial<Pick<Thread, "engineId">>): boolean =>
  !thread.engineId || thread.engineId === "direct";
