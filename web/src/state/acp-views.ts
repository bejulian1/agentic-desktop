import { createSignal } from "solid-js";
import type { DriverListing } from "../../../shared/protocol.ts";
import { ApiError, post } from "../lib/api.ts";

export type AcpWorkspaceView = "usage" | "setup" | null;

const [workspaceView, setWorkspaceView] = createSignal<{ view: AcpWorkspaceView; focusDriver?: string }>({ view: null });
export const acpView = () => workspaceView().view;
export const acpSetupFocusDriver = () => workspaceView().focusDriver;
export const openAcpUsage = () => { setWorkspaceView({ view: "usage" }); };
export const openAcpSetup = (focusDriverId?: string) => { setWorkspaceView({ view: "setup", focusDriver: focusDriverId }); };
export const closeAcpView = () => { setWorkspaceView({ view: null }); };

export interface AutoDetectSummary {
  drivers: DriverListing[];
  detectedIds: string[];
  readyIds: string[];
  needsAuthIds: string[];
  missingIds: string[];
  enabledIds: string[];
}

export function driverReadiness(driver: DriverListing, enabled: boolean) {
  const availability = driver.availability;
  const setup = driver.setup ?? availability?.setup;
  const step = setup?.nextStep;
  if (!availability?.installed || availability.authState === "not-installed" || step === 1) return "missing";
  if (availability.authState === "needs-auth" || setup?.auth.state === "needs-auth" || step === 2) return "needs-auth";
  if (availability.authState !== "ready" || (enabled && step === 3)
    || (!enabled && setup?.auth.state === "unknown" && !setup.probe.ok)) return "unverified";
  return enabled ? "ready" : "available";
}

export function summarizeDriverReadiness(list: readonly DriverListing[], enabledIds: readonly string[]) {
  const counts = { total: 0, installed: 0, ready: 0, needsAuth: 0, missing: 0, readyNotEnabled: 0 };
  const enabled = new Set(enabledIds);
  for (const driver of list) {
    if (driver.kind === "direct") continue;
    counts.total++;
    const readiness = driverReadiness(driver, enabled.has(driver.id));
    if (readiness === "missing") {
      counts.missing++;
      continue;
    }
    counts.installed++;
    if (readiness === "needs-auth") counts.needsAuth++;
    if (readiness === "ready" || readiness === "available") counts.ready++;
    if (readiness === "available") counts.readyNotEnabled++;
  }
  return counts;
}

export function recommendedWizardStep(list: readonly DriverListing[], enabledIds: readonly string[], projectCount: number): 1 | 2 | 3 {
  const { installed, ready, readyNotEnabled } = summarizeDriverReadiness(list, enabledIds);
  if (installed === 0) return 1;
  if (ready !== installed || readyNotEnabled > 0) return 2;
  return projectCount === 0 ? 3 : 1;
}

const [autoDetecting, setAutoDetecting] = createSignal(false);
const [lastAutoDetect, setLastAutoDetect] = createSignal<AutoDetectSummary | null>(null);
const [autoDetectError, setAutoDetectError] = createSignal("");
export { autoDetecting, lastAutoDetect, autoDetectError };

async function detect(autoEnable: boolean): Promise<AutoDetectSummary> {
  // Workspace view state and readiness helpers can also be used without booting the app.
  const [{ app, setApp }, { activateDriver, discoverDrivers, driverError, drivers, refreshDrivers }] = await Promise.all([
    import("./app"), import("./workspace-kind"),
  ]);
  const enabled = () => app.settings.enabledExternalDrivers ?? [];
  const applyEnabled = (enabledIds: string[]) => {
    const previous = enabled();
    if (previous.length !== enabledIds.length || enabledIds.some((id) => !previous.includes(id))) {
      setApp("settings", "enabledExternalDrivers", enabledIds);
    }
  };
  try {
    const summary = await post<AutoDetectSummary>("/api/drivers/auto-detect", { autoEnable });
    applyEnabled(summary.enabledIds);
    await refreshDrivers();
    return summary;
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 0 && error.status !== 404)) throw error;
  }
  await discoverDrivers();
  if (driverError()) throw new Error(driverError());
  await refreshDrivers();

  if (autoEnable) {
    for (const driver of drivers()) {
      if (driverReadiness(driver, enabled().includes(driver.id)) !== "available") continue;
      try {
        await activateDriver(driver.id);
        if (!enabled().includes(driver.id)) applyEnabled([...enabled(), driver.id]);
      } catch (failure) {
        setAutoDetectError((failure as Error).message);
      }
    }
  }
  const summary: AutoDetectSummary = {
    drivers: drivers(), detectedIds: [], readyIds: [], needsAuthIds: [], missingIds: [], enabledIds: [...enabled()],
  };
  const enabledSet = new Set(summary.enabledIds);
  for (const driver of summary.drivers) {
    const state = driverReadiness(driver, enabledSet.has(driver.id));
    if (state === "missing") summary.missingIds.push(driver.id);
    else summary.detectedIds.push(driver.id);
    if (state === "ready" || state === "available") summary.readyIds.push(driver.id);
    if (state === "needs-auth") summary.needsAuthIds.push(driver.id);
  }
  return summary;
}

let pending: { autoEnable: boolean; promise: Promise<AutoDetectSummary | null> } | undefined;

export function runAutoDetect(autoEnable = false): Promise<AutoDetectSummary | null> {
  if (pending) {
    return autoEnable && !pending.autoEnable ? pending.promise.then(() => runAutoDetect(true)) : pending.promise;
  }
  const promise = detect(autoEnable).then((result) => {
    setLastAutoDetect(result);
    return result;
  }).catch((error: Error) => {
    setAutoDetectError(error.message);
    return null;
  }).finally(() => {
    pending = undefined;
    setAutoDetecting(false);
  });
  pending = { autoEnable, promise };
  setAutoDetecting(true);
  setAutoDetectError("");
  return promise;
}

export { runAutoDetect as autoDetectDrivers };
