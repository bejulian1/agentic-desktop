import type { Thread } from "../../../shared/protocol";

// Old installations can still have threads created by a separate engine.
export const isDirectThread = (thread: Pick<Thread, "engineId">): boolean =>
  !thread.engineId || thread.engineId === "direct";
