import { createMemo, createSignal } from "solid-js";
import type { DriverAvailability, DriverListing, DriverSetupStage, DriverSetupStep, Project, Settings, Thread, WorkspaceKind } from "../../../shared/protocol";
import { get, patch, post } from "../lib/api";
import { t } from "../lib/i18n";
import { on, onOpen } from "../lib/socket";
import { app, mode, setApp, setMode, setSettingsOpen } from "./app";
import { projectExternalDefault, type ExternalSelection } from "./acp-project-defaults";
import { closeWelcome, openWelcome, welcomeView } from "./welcome";

export const workspaceKind = (): WorkspaceKind => app.settings.workspaceKind ?? "api";
export const isAcpWorkspace = () => workspaceKind() === "acp";
export const showStartScreen = () => welcomeView() === "workspace" || welcomeView() === "onboarding";
export const openWorkspaceStart = (button?: HTMLButtonElement) => openWelcome("workspace", button);
export const threadWorkspaceKind = (thread: Pick<Thread, "engineId">): WorkspaceKind =>
  thread.engineId && thread.engineId !== "direct" ? "acp" : "api";
export const threadInWorkspace = (thread: Pick<Thread, "engineId">) => threadWorkspaceKind(thread) === workspaceKind();

type WorkspaceSettings = Pick<Settings, "workspaceKind" | "workspaceChosen" | "showStartScreenOnLaunch" | "enabledExternalDrivers" | "customAcpAgents" | "welcomeDone">;

export async function saveWorkspaceSettings<K extends keyof WorkspaceSettings>(changes: Pick<WorkspaceSettings, K>): Promise<void> {
  const saved = await patch<Settings>("/api/settings", changes);
  const applied = Object.fromEntries(Object.keys(changes).map((key) => [key, saved[key as K]]));
  setApp("settings", applied);
}

const [switchingWorkspace, setSwitchingWorkspace] = createSignal(false);
export { switchingWorkspace };

export async function chooseWorkspace(kind: WorkspaceKind, launch?: boolean): Promise<boolean> {
  if (switchingWorkspace()) return false;
  setSwitchingWorkspace(true);
  try {
    await saveWorkspaceSettings({
      workspaceKind: kind,
      workspaceChosen: true,
      welcomeDone: true,
      ...(launch === undefined ? {} : { showStartScreenOnLaunch: launch }),
    });
    setMode(mode());
    setSettingsOpen(null);
    if (showStartScreen()) closeWelcome();
    return true;
  } finally {
    setSwitchingWorkspace(false);
  }
}

const [listings, setListings] = createSignal<DriverListing[]>([]);
const [driverError, setDriverError] = createSignal("");
const [discovering, setDiscovering] = createSignal(false);
export { driverError, discovering };

export const drivers = createMemo(() => listings().filter((driver) => driver.kind !== "direct"));
export const driverFor = (id: string | undefined) => drivers().find((driver) => driver.id === id);
export const driverEnabled = (id: string) => app.settings.enabledExternalDrivers?.includes(id) ?? false;
export const driverReady = (driver: DriverListing | undefined) =>
  driver?.availability?.installed === true && driver.availability.authState === "ready";

/** The first setup step an agent has not passed (1 Installer CLI, 2 Logg inn, 3 Test og aktiver), or null. */
export function setupStep(driver: DriverListing | undefined): DriverSetupStep | null {
  if (!driver) return 1;
  const setup = driver.setup ?? driver.availability?.setup;
  if (setup) return setup.nextStep;
  if (!driver.availability?.installed) return 1;
  if (driver.availability.authState === "needs-auth") return 2;
  return driverEnabled(driver.id) ? null : 3;
}

/** Set up, activated and ready: the only agents a new turn may start on. */
export const driverUsable = (driver: DriverListing | undefined) =>
  !!driver && driverEnabled(driver.id) && driverReady(driver) && setupStep(driver) === null;
export const readyDrivers = createMemo(() => drivers().filter(driverUsable));

// Innstillinger → Agenter & motorer opens this agent's setup at the step it needs.
const [setupRequest, setSetupRequest] = createSignal<{ id: string; step: DriverSetupStep | null; at: number }>();
export { setupRequest };
/** The settings page took the request; a later visit opens the page as it was. */
export const clearSetupRequest = () => setSetupRequest(undefined);

export function openDriverSetup(id: string, step?: DriverSetupStep | null): void {
  setSetupRequest({ id, step: step === undefined ? setupStep(driverFor(id)) : step, at: Date.now() });
  setSettingsOpen("drivers");
}

const driverUrl = (id: string, action: string) => `/api/drivers/${encodeURIComponent(id)}/${action}`;

function applyListing(listing: DriverListing): DriverListing {
  revision++;
  setListings((list) => list.some((driver) => driver.id === listing.id)
    ? list.map((driver) => driver.id === listing.id ? listing : driver)
    : [...list, listing]);
  return listing;
}

export const probeDriver = async (id: string, stage: DriverSetupStage) =>
  applyListing(await post<DriverListing>(driverUrl(id, "probe"), { stage }));

export const activateDriver = async (id: string) => applyListing(await post<DriverListing>(driverUrl(id, "activate")));

export async function installDriver(id: string): Promise<{ ok: boolean; logs: string[]; error?: string }> {
  const { driver, ...result } = await post<{ ok: boolean; logs: string[]; error?: string; driver: DriverListing }>(driverUrl(id, "install"));
  applyListing(driver);
  return result;
}

export const openSetupTerminal = (id: string, action: "login" | "install") =>
  post<{ terminalId: string; projectId: string }>(driverUrl(id, "setup-terminal"), { action });

const [externalSelection, selectExternal] = createSignal<{ engineId: string; modelId: string | null }>();
export { selectExternal };

export const preferredExternal = createMemo(() => {
  const saved = externalSelection();
  if (saved && readyDrivers().some((driver) => driver.id === saved.engineId)) return saved;
  const first = readyDrivers()[0];
  return first ? { engineId: first.id, modelId: null } : undefined;
});

/** A new ACP thread in this project: the project's own agent and model when usable, else preferredExternal(). */
export const preferredExternalForProject = (project?: Pick<Project, "defaultAcpEngineId" | "defaultAcpModelId"> | null): ExternalSelection | undefined =>
  projectExternalDefault(project, readyDrivers(), preferredExternal());

// What the user picked by hand for a draft pane, and for which project. A pick for another project
// is ignored, so switching the draft's project brings that project's own default back.
const [draftPicks, setDraftPicks] = createSignal<ReadonlyMap<string, ExternalSelection & { projectId: string | null }>>(new Map());

/** The user chose an agent or model for this draft (the hero's agent chips or the model menu). */
export function selectDraftExternal(paneKey: string, projectId: string | null | undefined, selection: ExternalSelection): void {
  selectExternal(selection);
  setDraftPicks((picks) => new Map(picks).set(paneKey, { ...selection, projectId: projectId ?? null }));
}

export function clearDraftExternal(paneKey: string): void {
  if (!draftPicks().has(paneKey)) return;
  setDraftPicks((picks) => {
    const next = new Map(picks);
    next.delete(paneKey);
    return next;
  });
}

/** The agent and model a draft pane starts with: the user's pick for this project, else the project default. */
export function draftExternalFor(paneKey: string, project?: Pick<Project, "id" | "defaultAcpEngineId" | "defaultAcpModelId"> | null): ExternalSelection | undefined {
  const pick = draftPicks().get(paneKey);
  if (pick && pick.projectId === (project?.id ?? null) && readyDrivers().some((driver) => driver.id === pick.engineId)) {
    return { engineId: pick.engineId, modelId: pick.modelId };
  }
  return preferredExternalForProject(project);
}

export function externalModelLabel(engineId: string | undefined, modelId: string | null): string {
  const driver = driverFor(engineId);
  return driver?.availability?.models.find((model) => model.id === modelId)?.name ?? modelId ?? driver?.name ?? engineId ?? t("Velg agent");
}

export function driverStatus(driver?: DriverListing): string {
  switch (driver?.availability?.authState) {
    case "ready": return t("Klar");
    case "needs-auth": return t("Krever innlogging");
    case "not-installed": return t("Ikke installert");
    case "error": return t("Feil");
    default: return t("Status ukjent");
  }
}

const asListings = (available: DriverAvailability[]): DriverListing[] =>
  available.map((availability) => ({
    id: availability.id,
    kind: availability.kind,
    name: availability.name,
    description: availability.description,
    capabilities: availability.capabilities,
    availability,
  }));

let revision = 0;

export async function refreshDrivers(): Promise<void> {
  const request = ++revision;
  try {
    const found = await get<DriverListing[]>("/api/drivers");
    if (request === revision) {
      setListings(found);
      setDriverError("");
    }
  } catch (error) {
    if (request === revision) setDriverError((error as Error).message);
  }
}

export async function discoverDrivers(): Promise<void> {
  if (discovering()) return;
  setDiscovering(true);
  setDriverError("");
  const request = ++revision;
  try {
    const found = await post<DriverAvailability[]>("/api/drivers/discover");
    if (request === revision) setListings(asListings(found));
  } catch (error) {
    setDriverError((error as Error).message);
  } finally {
    setDiscovering(false);
  }
}

export function wireDrivers(): void {
  on("drivers.changed", ({ drivers }) => {
    revision++;
    setListings(asListings(drivers));
    setDriverError("");
  });
  onOpen(() => void refreshDrivers());
}
