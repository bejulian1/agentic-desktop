import type { CustomAcpAgentConfig, Settings, Thread } from "../../../shared/protocol.ts";
import { listCheckpoints } from "../agent/checkpoints.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";
import { HttpError } from "../errors.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

export function driverRoutes(route: Route, { drivers, store, runner, publish }: ApiDeps, thread: (id: string) => Thread): void {
  route("GET", "/api/drivers", () => drivers.listings());
  route("POST", "/api/drivers/discover", async () => {
    const available = await drivers.discoverAll({ force: true });
    publish({ type: "drivers.changed", drivers: available });
    return available;
  });
  route("GET", "/api/threads/:id/checkpoints", ({ params }) => listCheckpoints(store, thread(params.id).id));
  route("POST", "/api/threads/:id/checkpoints/:turnId/rewind", ({ params }) => runner.rewindCheckpoint(thread(params.id), params.turnId));
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string" && !value.includes("\0");
const id = (value: unknown): value is string => string(value) && /^[a-zA-Z0-9][a-zA-Z0-9_:.-]{0,127}$/.test(value);
const list = (value: unknown): value is string[] => Array.isArray(value) && value.every(string);

export function workspaceSettings(body: Record<string, unknown>): Partial<Settings> {
  const patch: Partial<Settings> = {};
  if (body.workspaceKind !== undefined) {
    if (body.workspaceKind !== "api" && body.workspaceKind !== "acp" && body.workspaceKind !== null) throw new HttpError(400, "Ugyldig modus");
    patch.workspaceKind = body.workspaceKind ?? "api";
  }
  for (const field of ["workspaceChosen", "showStartScreenOnLaunch"] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "boolean") throw new HttpError(400, "Bruk true/false.");
    patch[field] = body[field];
  }
  if (body.enabledExternalDrivers !== undefined) {
    if (!Array.isArray(body.enabledExternalDrivers) || !body.enabledExternalDrivers.every(id)) throw new HttpError(400, "Ugyldig verdi.");
    patch.enabledExternalDrivers = [...new Set(body.enabledExternalDrivers)];
  }
  if (body.customAcpAgents !== undefined) {
    if (!Array.isArray(body.customAcpAgents)) throw new HttpError(400, "Ugyldig verdi.");
    const ids = new Set<string>();
    patch.customAcpAgents = body.customAcpAgents.map((agent): CustomAcpAgentConfig => {
      if (!record(agent)) throw new HttpError(400, "Ugyldig verdi.");
      const { id: agentId, name, command, args, env, icon } = agent;
      if (!id(agentId) || ids.has(agentId) || !string(name) || !name.trim() || !string(command) || !command.trim() ||
        (args !== undefined && !list(args)) || (icon !== undefined && !string(icon)) ||
        (env !== undefined && (!record(env) || Object.entries(env).some(([key, value]) => !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) || !string(value))))) {
        throw new HttpError(400, "Ugyldig verdi.");
      }
      ids.add(agentId);
      return {
        id: agentId, name: name.trim(), command: command.trim(),
        ...(args !== undefined && { args }),
        ...(env !== undefined && { env: env as Record<string, string> }),
        ...(icon !== undefined && { icon }),
      };
    });
  }
  return patch;
}
