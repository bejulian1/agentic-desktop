import { createSignal } from "solid-js";
import type { DriverListing } from "../../../shared/protocol.ts";

export type AcpWorkspaceView = "usage" | "setup" | null;

const [workspaceView, setWorkspaceView] = createSignal<{ view: AcpWorkspaceView; focusDriver?: string }>({ view: null });
export const acpView = () => workspaceView().view;
export const acpSetupFocusDriver = () => workspaceView().focusDriver;
export const openAcpUsage = () => { setWorkspaceView({ view: "usage" }); };
export const openAcpSetup = (focusDriverId?: string) => { setWorkspaceView({ view: "setup", focusDriver: focusDriverId }); };
export const closeAcpView = () => { setWorkspaceView({ view: null }); };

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
