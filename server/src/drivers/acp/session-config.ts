import { lowerMode } from "../../agent/permissions.ts";
import { JsonRpcError, type JsonRpcStdioTransport } from "../../rpc/jsonrpc-stdio.ts";
import type { DriverModelInfo, PermissionMode } from "../../../../shared/protocol.ts";
import type { DriverTurnRequest } from "../types.ts";
import { list, record } from "./callbacks.ts";

export const modeIds: Record<PermissionMode | "plan", string[]> = {
  plan: ["plan", "plan-mode", "readonly", "read-only"],
  ask: ["default", "ask", "approve", "manual", "approval-required", "suggest", "code"],
  "accept-edits": ["accept-edits", "acceptedits", "auto-edit", "autoedit", "workspace-write"],
  full: ["full", "full-access", "danger-full-access", "bypass-permissions", "bypasspermissions", "yolo"],
};

export interface AcpSession {
  id: string;
  mcpKey: string;
  modes: Record<string, unknown>;
  models: Record<string, unknown>;
  configOptions: unknown[];
  /** The session's running cost from usage_update, in USD. */
  costUsd?: number;
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function selections(values: unknown, idKey: string): DriverModelInfo[] {
  return list(values).slice(0, 256).flatMap((value) => {
    const entry = record(value);
    const id = text(entry[idKey]);
    if (!id || id.length > 500 || id.includes("\0")) return [];
    return [{ id, name: text(entry.name)?.slice(0, 500) || id, description: text(entry.description)?.slice(0, 1000) }];
  });
}

export function configOption(session: AcpSession, category: string) {
  return session.configOptions.map(record).find((option) =>
    option.category === category && (option.type === "select" || option.type === undefined) && typeof option.id === "string");
}

export function configSelections(option: Record<string, unknown>): DriverModelInfo[] {
  return selections(list(option.options).flatMap((value) => record(value).options ?? value), "value");
}

export function sessionInfo(id: string, mcpKey: string, value: unknown): AcpSession {
  const result = record(value);
  return { id, mcpKey, modes: record(result.modes), models: record(result.models), configOptions: list(result.configOptions) };
}

export async function applySessionConfig(
  rpc: JsonRpcStdioTransport,
  session: AcpSession,
  request: DriverTurnRequest,
  cap: PermissionMode | null,
  signal: AbortSignal,
): Promise<void> {
  const { id: sessionId } = session;
  const setConfig = async (option: Record<string, unknown>, value: string) => {
    const result = record(await rpc.request("session/set_config_option", { sessionId, configId: option.id, value }, { signal }));
    if (Array.isArray(result.configOptions)) session.configOptions = result.configOptions;
  };
  const mode = configOption(session, "mode");
  const modes = mode ? configSelections(mode) : selections(session.modes.availableModes, "id");
  const currentMode = text(mode?.currentValue ?? session.modes.currentModeId);
  const effective = cap ? lowerMode(request.permissionMode, cap) : request.permissionMode;
  const desired = request.planMode ? "plan" : effective;
  const pick = (pref: string[]) => pref.map((id) => modes.find((choice) => choice.id.toLowerCase() === id)).find(Boolean)?.id;
  const safeFallback = desired === "full" || desired === "accept-edits" ? modeIds.ask
    : desired === "ask" ? modeIds.plan : [];
  const nextMode = pick(modeIds[desired]) ?? pick(safeFallback);
  if (nextMode && nextMode !== currentMode) {
    if (mode) await setConfig(mode, nextMode);
    else {
      await rpc.request("session/set_mode", { sessionId, modeId: nextMode }, { signal });
      session.modes.currentModeId = nextMode;
    }
  } else if (!nextMode && currentMode) {
    const unsafeModes = desired === "full" ? [] : desired === "accept-edits" ? modeIds.full
      : [...modeIds["accept-edits"], ...modeIds.full];
    if (unsafeModes.includes(currentMode.toLowerCase())) throw new Error("The ACP agent has no mode compatible with this thread’s permissions");
  }

  if (!request.modelId) return;
  const model = configOption(session, "model");
  if (model) {
    if (model.currentValue !== request.modelId && configSelections(model).some(({ id }) => id === request.modelId)) {
      await setConfig(model, request.modelId);
    }
  } else if (session.models.currentModelId !== request.modelId &&
    selections(session.models.availableModels, "modelId").some(({ id }) => id === request.modelId)) {
    try {
      await rpc.request("session/set_model", { sessionId, modelId: request.modelId }, { signal });
    } catch (error) {
      // Older ACP adapters use the experimental wire name for the same method.
      if (!(error instanceof JsonRpcError) || error.code !== -32601) throw error;
      await rpc.request("unstable_set_session_model", { sessionId, modelId: request.modelId }, { signal });
    }
    session.models.currentModelId = request.modelId;
  }
}
