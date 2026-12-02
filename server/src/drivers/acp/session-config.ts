import { lowerMode } from "../../agent/permissions.ts";
import { JsonRpcError, type JsonRpcStdioTransport } from "../../rpc/jsonrpc-stdio.ts";
import type { AcpSessionMode } from "../../../../shared/acp-session.ts";
import { EFFORT_STEPS, type DriverModelInfo, type PermissionMode, type ReasoningEffort } from "../../../../shared/protocol.ts";
import type { DriverTurnRequest } from "../types.ts";
import { list, record } from "./callbacks.ts";

export const modeIds: Record<PermissionMode | "plan", string[]> = {
  plan: ["plan", "plan-mode", "readonly", "read-only"],
  ask: ["default", "ask", "approve", "manual", "approval-required", "suggest", "code"],
  "accept-edits": ["accept-edits", "acceptedits", "auto-edit", "autoedit", "workspace-write"],
  full: ["full", "full-access", "danger-full-access", "bypass-permissions", "bypasspermissions", "yolo"],
};

export function modeAllowed(id: string, cap: PermissionMode | "plan" | null | undefined): boolean {
  if (!cap || cap === "full") return true;
  const mode = id.toLowerCase();
  return modeIds.plan.includes(mode) || (cap !== "plan" && modeIds.ask.includes(mode)) ||
    (cap === "accept-edits" && modeIds["accept-edits"].includes(mode));
}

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

function selectOptions(options: unknown[]): Record<string, unknown>[] {
  return list(options).map(record).filter((option) =>
    (option.type === "select" || option.type === undefined) && typeof option.id === "string");
}

export function configOption(session: AcpSession, category: string) {
  return selectOptions(session.configOptions).find((option) => option.category === category);
}

export function configSelections(option: Record<string, unknown>): DriverModelInfo[] {
  return selections(list(option.options).flatMap((value) => record(value).options ?? value), "value");
}

const effortNames: Record<ReasoningEffort, string[]> = {
  none: ["none", "off", "disabled"],
  low: ["low", "minimal"],
  medium: ["medium"],
  high: ["high"],
  xhigh: ["xhigh", "x-high", "extra high", "extra-high", "very high"],
  max: ["max", "maximum"],
};

function effortOption(configOptions: unknown[]): Record<string, unknown> | undefined {
  const options = selectOptions(configOptions);
  const isEffort = (value: unknown) => typeof value === "string" && /effort|reasoning|thinking/i.test(value);
  return options.find(({ category }) => category === "thought_level")
    ?? options.find(({ id, name }) => isEffort(id) || isEffort(name));
}

function effortValue(choices: DriverModelInfo[], names: string[]): string | undefined {
  for (const name of names) {
    const match = choices.find(({ id }) => id.trim().toLowerCase() === name)
      ?? choices.find((choice) => choice.name.trim().toLowerCase() === name);
    if (match) return match.id;
  }
}

export function resolveEffort(reasoning: ReasoningEffort | null | undefined, configOptions: unknown[]):
  { option: Record<string, unknown>; value: string } | undefined {
  if (!reasoning || !Object.hasOwn(effortNames, reasoning)) return undefined;
  const option = effortOption(configOptions);
  if (!option) return undefined;
  const choices = configSelections(option);
  const fallbacks = reasoning === "max" ? [...effortNames.xhigh, ...effortNames.high]
    : reasoning === "xhigh" ? effortNames.high
    : reasoning === "none" ? ["minimal", "low"] : [];
  const value = effortValue(choices, [...effortNames[reasoning], ...fallbacks]);
  if (value !== undefined) return { option, value };
}

export function reasoningStepsFor(configOptions: unknown[]): ReasoningEffort[] {
  const option = effortOption(configOptions);
  if (!option) return [];
  const choices = configSelections(option);
  return EFFORT_STEPS.filter((step) => effortValue(choices, effortNames[step]) !== undefined);
}

export function availableModesOf(session: AcpSession): { modes: AcpSessionMode[]; currentModeId: string | null } {
  const option = configOption(session, "mode");
  return {
    modes: option ? configSelections(option) : selections(session.modes.availableModes, "id"),
    currentModeId: text(option?.currentValue ?? session.modes.currentModeId) ?? null,
  };
}

export function sessionInfo(id: string, mcpKey: string, value: unknown): AcpSession {
  const result = record(value);
  return { id, mcpKey, modes: record(result.modes), models: record(result.models), configOptions: list(result.configOptions) };
}

async function setConfig(rpc: JsonRpcStdioTransport, session: AcpSession, option: Record<string, unknown>, value: string,
  signal: AbortSignal): Promise<void> {
  const result = record(await rpc.request("session/set_config_option",
    { sessionId: session.id, configId: option.id, value }, { signal }));
  session.configOptions = Array.isArray(result.configOptions) ? result.configOptions
    : session.configOptions.map((entry) => {
      const config = record(entry);
      return config.id === option.id ? { ...config, currentValue: value } : entry;
    });
}

export async function setLiveMode(rpc: JsonRpcStdioTransport, session: AcpSession, modeId: string,
  signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const option = configOption(session, "mode");
  if (option) await setConfig(rpc, session, option, modeId, signal);
  else {
    await rpc.request("session/set_mode", { sessionId: session.id, modeId }, { signal });
    session.modes.currentModeId = modeId;
  }
}

export async function applySessionConfig(
  rpc: JsonRpcStdioTransport,
  session: AcpSession,
  request: DriverTurnRequest,
  cap: PermissionMode | null,
  signal: AbortSignal,
): Promise<void> {
  const { id: sessionId } = session;
  const { modes, currentModeId: currentMode } = availableModesOf(session);
  const effective = cap ? lowerMode(request.permissionMode, cap) : request.permissionMode;
  const desired = request.planMode ? "plan" : effective;
  const pick = (pref: string[]) => pref.map((id) => modes.find((choice) => choice.id.toLowerCase() === id)).find(Boolean)?.id;
  const safeFallback = desired === "full" || desired === "accept-edits" ? modeIds.ask
    : desired === "ask" ? modeIds.plan : [];
  const nextMode = pick(modeIds[desired]) ?? pick(safeFallback);
  if (nextMode && nextMode !== currentMode) {
    await setLiveMode(rpc, session, nextMode, signal);
  } else if (!nextMode && currentMode) {
    const unsafeModes = desired === "full" ? [] : desired === "accept-edits" ? modeIds.full
      : [...modeIds["accept-edits"], ...modeIds.full];
    if (unsafeModes.includes(currentMode.toLowerCase())) throw new Error("The ACP agent has no mode compatible with this thread’s permissions");
  }

  const { modelId } = request;
  if (modelId) {
    const model = configOption(session, "model");
    if (model) {
      if (model.currentValue !== modelId && configSelections(model).some(({ id }) => id === modelId)) {
        await setConfig(rpc, session, model, modelId, signal);
      }
    } else if (session.models.currentModelId !== modelId &&
      selections(session.models.availableModels, "modelId").some(({ id }) => id === modelId)) {
      try {
        await rpc.request("session/set_model", { sessionId, modelId }, { signal });
      } catch (error) {
        // Older ACP adapters use the experimental wire name for the same method.
        if (!(error instanceof JsonRpcError) || error.code !== -32601) throw error;
        await rpc.request("unstable_set_session_model", { sessionId, modelId }, { signal });
      }
      session.models.currentModelId = modelId;
    }
  }

  const effort = resolveEffort(request.reasoning, session.configOptions);
  if (effort && effort.option.currentValue !== effort.value) {
    try {
      await setConfig(rpc, session, effort.option, effort.value, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof JsonRpcError) && !(error instanceof DOMException && error.name === "TimeoutError")) throw error;
    }
  }
}
