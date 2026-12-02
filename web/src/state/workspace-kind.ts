import { createMemo, createSignal } from "solid-js";
import type { DriverAvailability, DriverListing, DriverSetupStage, DriverSetupStep, Settings, Thread, WorkspaceKind } from "../../../shared/protocol";
import { get, patch, post } from "../lib/api";
import { t } from "../lib/i18n";
import { on, onOpen } from "../lib/socket";
import { app, mode, setApp, setMode, setSettingsOpen } from "./app";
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
  const first = readyDrivers().find(driver => driver.id === app.settings.acpDefaultDriverId) ?? readyDrivers()[0];
  return first ? { engineId: first.id, modelId: null } : undefined;
});

export function externalModelLabel(engineId: string | undefined, modelId: string | null): string {
  const driver = driverFor(engineId);
  return driver?.availability?.models.find((model) => model.id === modelId)?.name ?? modelId ?? driver?.name ?? engineId ?? t("Velg agent");
}

// The server sends the built-in sign-in hints in English. They are matched here so they follow the
// app language; a hint from a custom agent or a newer server is shown as it came.
export function authHintText(hint: string): string {
  const cli = /^Sign in with (Claude Code|Codex|Gemini CLI) on this machine\.$/.exec(hint)?.[1];
  if (cli) return t("Logg inn med {name} på denne maskinen.", { name: cli });
  switch (hint) {
    case "Sign in to a model provider in Pi.": return t("Logg inn hos en modelleverandør i Pi.");
    case "Configure a provider in OpenCode on this machine.": return t("Sett opp en leverandør i OpenCode på denne maskinen.");
    case "Sign in with the configured agent CLI on this machine.": return t("Logg inn med agentens CLI på denne maskinen.");
    default: return hint;
  }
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
