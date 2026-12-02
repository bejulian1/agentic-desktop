import type { AcpDriverOverride, CustomAcpAgentConfig, DriverListing, DriverSetupStage, ExternalUsageRange, Settings, Thread } from "../../../shared/protocol.ts";
import { listCheckpoints } from "../agent/checkpoints.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";
import { HttpError } from "../errors.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

const STAGES: readonly DriverSetupStage[] = ["cli", "auth", "ready"];
const RANGES: readonly ExternalUsageRange[] = ["today", "7d", "30d", "all"];

export function driverRoutes(route: Route, { drivers, driverSetup, store, runner, publish, settingsChanged }: ApiDeps & { settingsChanged: () => void }, thread: (id: string) => Thread): void {
  drivers.configureRuntimeSettings(() => store.settings());
  route("POST", "/api/drivers/close-idle", async () => ({ closed: await drivers.closeIdleProcesses() }));
  route("GET", "/api/drivers", () => drivers.listings());
  route("POST", "/api/drivers/discover", async () => {
    const available = await drivers.discoverAll({ force: true });
    publish({ type: "drivers.changed", drivers: available });
    return available;
  });
  route("GET", "/api/drivers/usage", ({ query }) => {
    const range = query.get("range") ?? "7d";
    if (!RANGES.includes(range as ExternalUsageRange)) throw new HttpError(400, "Ugyldig periode");
    const report = store.externalUsage(range as ExternalUsageRange);
    const names = new Map(drivers.listings().map(({ id, name }) => [id, name]));
    for (const group of report.byDriver) group.name = names.get(group.key) ?? group.key;
    return report;
  });

  const setup = () => {
    if (!driverSetup) throw new HttpError(503, "Oppsett er ikke tilgjengelig.");
    return driverSetup;
  };
  const listing = (id: string): DriverListing => {
    const found = drivers.listings().find((driver) => driver.id === id);
    if (!found || found.kind === "direct") throw new HttpError(404, "Fant ikke agenten");
    return found;
  };
  route("POST", "/api/drivers/:id/probe", async ({ params, body }) => {
    listing(params.id);
    const stage = body?.stage ?? "ready";
    if (!STAGES.includes(stage)) throw new HttpError(400, "Ugyldig steg");
    await setup().probe(params.id, stage);
    return listing(params.id);
  });
  route("POST", "/api/drivers/:id/install", async ({ params }) => {
    listing(params.id);
    const result = await setup().install(params.id);
    return { ...result, driver: listing(params.id) };
  });
  route("POST", "/api/drivers/:id/setup-terminal", async ({ params, body }) => {
    listing(params.id);
    const action = body?.action ?? "login";
    if (action !== "login" && action !== "install") throw new HttpError(400, "Ugyldig handling");
    return setup().terminal(params.id, action);
  });
  route("POST", "/api/drivers/:id/activate", async ({ params }) => {
    listing(params.id);
    await setup().activate(params.id);
    const enabled = store.settings().enabledExternalDrivers ?? [];
    if (!enabled.includes(params.id)) {
      store.updateSettings({ enabledExternalDrivers: [...enabled, params.id] });
      settingsChanged();
    }
    publish({ type: "drivers.changed", drivers: drivers.available() });
    runner.resumeDriver(params.id);
    return listing(params.id);
  });
  route("GET", "/api/threads/:id/checkpoints", ({ params }) => listCheckpoints(store, thread(params.id).id));
  route("POST", "/api/threads/:id/checkpoints/:turnId/rewind", ({ params }) => runner.rewindCheckpoint(thread(params.id), params.turnId));
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
// Settings are saved whole on every change, so bound what a client can put in them.
const MAX_AGENTS = 64;
const MAX_ITEMS = 256;
const string = (value: unknown, max = 4096): value is string => typeof value === "string" && value.length <= max && !value.includes("\0");
const id = (value: unknown): value is string => string(value) && /^[a-zA-Z0-9][a-zA-Z0-9_:.-]{0,127}$/.test(value);
const list = (value: unknown): value is string[] => Array.isArray(value) && value.length <= MAX_ITEMS && value.every((item) => string(item));

export function workspaceSettings(body: Record<string, unknown>): Partial<Settings> {
  const patch: Partial<Settings> = {};
  if (body.workspaceKind !== undefined) {
    if (body.workspaceKind !== "api" && body.workspaceKind !== "acp" && body.workspaceKind !== null) throw new HttpError(400, "Ugyldig modus");
    patch.workspaceKind = body.workspaceKind ?? "api";
  }
  for (const field of ["workspaceChosen", "showStartScreenOnLaunch", "acpAutoResumeSessions", "acpCaptureCheckpoints", "acpForwardMcpDefault", "acpKeepAwakeWhileRunning", "acpDisableHarnessTelemetry"] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "boolean") throw new HttpError(400, "Bruk true/false.");
    patch[field] = body[field];
  }
  if (body.acpDefaultDriverId !== undefined) {
    if (body.acpDefaultDriverId !== null && (!id(body.acpDefaultDriverId) || body.acpDefaultDriverId === "direct")) throw new HttpError(400, "Ugyldig standardagent.");
    patch.acpDefaultDriverId = body.acpDefaultDriverId as string | null;
  }
  if (body.acpDriverOverrides !== undefined) {
    if (!record(body.acpDriverOverrides) || Object.keys(body.acpDriverOverrides).length > MAX_AGENTS) throw new HttpError(400, "Ugyldige agentoverstyringer.");
    const overrides: Record<string, AcpDriverOverride> = {};
    for (const [driverId, value] of Object.entries(body.acpDriverOverrides)) {
      if (!id(driverId) || driverId === "direct" || !record(value)) throw new HttpError(400, "Ugyldig agentoverstyring.");
      const { command, extraArgs, extraEnv, defaultModel, idleTimeoutMin, forwardMcp } = value;
      if ((command !== undefined && (!string(command, 4096) || !command.trim())) ||
        (defaultModel !== undefined && (!string(defaultModel, 512) || !defaultModel.trim())) ||
        (extraArgs !== undefined && (!Array.isArray(extraArgs) || extraArgs.length > 20 || !extraArgs.every((arg) => string(arg, 4096)))) ||
        (extraEnv !== undefined && (!record(extraEnv) || Object.keys(extraEnv).length > 20 || Object.entries(extraEnv).some(([key, val]) =>
          !/^[a-zA-Z_][a-zA-Z0-9_]{0,255}$/.test(key) || !string(val, 32_768)))) ||
        (idleTimeoutMin !== undefined && (typeof idleTimeoutMin !== "number" || !Number.isFinite(idleTimeoutMin))) ||
        (forwardMcp !== undefined && typeof forwardMcp !== "boolean")) throw new HttpError(400, "Ugyldig agentoverstyring.");
      // Keep driver IDs as own properties, including names inherited by ordinary objects.
      Object.defineProperty(overrides, driverId, { enumerable: true, configurable: true, writable: true, value: {
        ...(command !== undefined && { command: command.trim() }),
        ...(defaultModel !== undefined && { defaultModel: defaultModel.trim() }),
        ...(extraArgs !== undefined && { extraArgs: [...extraArgs as string[]] }),
        ...(extraEnv !== undefined && { extraEnv: { ...extraEnv as Record<string, string> } }),
        ...(idleTimeoutMin !== undefined && { idleTimeoutMin: Math.max(1, Math.min(120, idleTimeoutMin as number)) }),
        ...(forwardMcp !== undefined && { forwardMcp }),
      } });
    }
    patch.acpDriverOverrides = overrides;
  }
  if (body.enabledExternalDrivers !== undefined) {
    if (!Array.isArray(body.enabledExternalDrivers) || body.enabledExternalDrivers.length > MAX_ITEMS || !body.enabledExternalDrivers.every(id)) throw new HttpError(400, "Ugyldig verdi.");
    patch.enabledExternalDrivers = [...new Set(body.enabledExternalDrivers)];
  }
  if (body.customAcpAgents !== undefined) {
    if (!Array.isArray(body.customAcpAgents) || body.customAcpAgents.length > MAX_AGENTS) throw new HttpError(400, "Ugyldig verdi.");
    const ids = new Set<string>();
    patch.customAcpAgents = body.customAcpAgents.map((agent): CustomAcpAgentConfig => {
      if (!record(agent)) throw new HttpError(400, "Ugyldig verdi.");
      const { id: agentId, name, command, args, env, icon } = agent;
      if (!id(agentId) || ids.has(agentId) || !string(name, 200) || !name.trim() || !string(command) || !command.trim() ||
        (args !== undefined && !list(args)) || (icon !== undefined && !string(icon, 65_536)) ||
        (env !== undefined && (!record(env) || Object.keys(env).length > MAX_ITEMS ||
          Object.entries(env).some(([key, value]) => !/^[a-zA-Z_][a-zA-Z0-9_]{0,255}$/.test(key) || !string(value, 32_768))))) {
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
