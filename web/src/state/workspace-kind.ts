import { createMemo, createSignal } from "solid-js";
import type { DriverAvailability, DriverListing, Settings, Thread, WorkspaceKind } from "../../../shared/protocol";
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
export const readyDrivers = createMemo(() => drivers().filter((driver) => driverEnabled(driver.id) && driverReady(driver)));

const [externalSelection, selectExternal] = createSignal<{ engineId: string; modelId: string | null }>();
export { selectExternal };

export const preferredExternal = createMemo(() => {
  const saved = externalSelection();
  if (saved && readyDrivers().some((driver) => driver.id === saved.engineId)) return saved;
  const first = readyDrivers()[0];
  return first ? { engineId: first.id, modelId: null } : undefined;
});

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
