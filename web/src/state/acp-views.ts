import { createSignal } from "solid-js";
import type { DriverListing } from "../../../shared/protocol.ts";
import { ApiError, post } from "../lib/api.ts";
import { driverReadiness } from "./acp-setup-state";
import { app, setApp } from "./app";
import { activateDriver, discoverDrivers, driverError, drivers, refreshDrivers } from "./workspace-kind";

export * from "./acp-setup-state";

export interface AutoDetectSummary {
  drivers: DriverListing[];
  detectedIds: string[];
  readyIds: string[];
  needsAuthIds: string[];
  missingIds: string[];
  enabledIds: string[];
}

const [autoDetecting, setAutoDetecting] = createSignal(false);
const [lastAutoDetect, setLastAutoDetect] = createSignal<AutoDetectSummary | null>(null);
const [autoDetectError, setAutoDetectError] = createSignal("");
export { autoDetecting, lastAutoDetect, autoDetectError };

async function detect(autoEnable: boolean): Promise<AutoDetectSummary> {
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
