import type { DriverAvailability, EngineKind } from "../../../shared/protocol.ts";
import type { Store } from "../db.ts";
import type { AgentDriver, DriverTurnResult } from "./types.ts";

/** Registry entry for the existing in-process harness. Runner owns its execution and lifecycle. */
export class DirectApiDriver implements AgentDriver {
  readonly id = "direct";
  readonly kind: EngineKind = "direct";
  readonly name = "Direct API";
  readonly capabilities = {
    streaming: true, thinking: true, planMode: true, steer: true,
    resumeSession: true, mcpForwarding: false, multiModel: true,
  };
  private readonly store: Store;

  constructor(store: Store) { this.store = store; }

  async discover(): Promise<DriverAvailability> {
    const { id, kind, name, capabilities, store } = this;
    return {
      id, kind, name, capabilities, installed: true, authState: "ready", checkedAt: Date.now(),
      models: store.models().map(({ id, name }) => ({ id, name })),
    };
  }

  async startTurn(): Promise<DriverTurnResult> {
    throw new Error("Direct API turns execute in the built-in Runner");
  }

  close(): void {}
}
