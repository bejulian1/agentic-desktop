// The reserve agent an ACP thread switches to once when its agent fails before the answer has
// started: none, the Direct API default model, or another ACP/Pi agent. A project can also follow
// the app's choice. Kept free of app state so the names and choices can be tested on their own;
// AcpFallbackPicker (settings/project-parts.tsx) feeds it the agents the app knows.
import { DIRECT_API_FALLBACK_ENGINE, NO_FALLBACK_MODEL, type DriverListing } from "../../../shared/protocol.ts";
import { t } from "../lib/i18n.ts";

export type FallbackDriver = Pick<DriverListing, "id" | "name">;

/** inherit: the project follows the app. missing: an agent id the app no longer lists. */
export type AcpFallbackKind = "inherit" | "none" | "direct" | "driver" | "missing";

export interface AcpFallbackOption<D extends FallbackDriver = FallbackDriver> {
  value: string | null;
  kind: AcpFallbackKind;
  label: string;
  chosen: boolean;
  /** The agent behind a driver option, for its icon. */
  driver?: D;
}

/**
 * What a stored value means. Without inherit (the app's own setting) an empty value is no reserve
 * agent; with inherit (a project) it follows the app, and only NO_FALLBACK_MODEL turns it off.
 */
export function acpFallbackKind(engineId: string | null | undefined, drivers: readonly FallbackDriver[], inherit = false): AcpFallbackKind {
  if (!engineId) return inherit ? "inherit" : "none";
  if (engineId === NO_FALLBACK_MODEL) return "none";
  if (engineId === DIRECT_API_FALLBACK_ENGINE) return "direct";
  return drivers.some((driver) => driver.id === engineId) ? "driver" : "missing";
}

/** The name shown on the chip and in hints, e.g. «Ingen», «Direct API (standardmodell)» or «Codex». */
export function acpFallbackDisplayName(engineId: string | null | undefined, drivers: readonly FallbackDriver[], inherit = false): string {
  switch (acpFallbackKind(engineId, drivers, inherit)) {
    case "inherit": return t("Appens standard");
    case "none": return t("Ingen");
    case "direct": return t("Direct API (standardmodell)");
    case "driver": return drivers.find((driver) => driver.id === engineId)!.name;
    case "missing": return t("{name} (finnes ikke lenger)", { name: engineId! });
  }
}

/**
 * The menu's choices, in order: Appens standard (projects only), Ingen, Direct API, every agent, and
 * last an agent that is chosen but no longer listed, so the choice can still be seen and changed.
 */
export function acpFallbackOptions<D extends FallbackDriver>(engineId: string | null | undefined, drivers: readonly D[], inherit = false): AcpFallbackOption<D>[] {
  const kind = acpFallbackKind(engineId, drivers, inherit);
  const options: AcpFallbackOption<D>[] = [];
  if (inherit) {
    options.push({ value: null, kind: "inherit", label: t("Appens standard"), chosen: kind === "inherit" });
    options.push({ value: NO_FALLBACK_MODEL, kind: "none", label: t("Ingen"), chosen: kind === "none" });
  } else {
    options.push({ value: null, kind: "none", label: t("Ingen"), chosen: kind === "none" });
  }
  options.push({ value: DIRECT_API_FALLBACK_ENGINE, kind: "direct", label: t("Direct API (standardmodell)"), chosen: kind === "direct" });
  for (const driver of drivers) {
    options.push({ value: driver.id, kind: "driver", label: driver.name, chosen: driver.id === engineId, driver });
  }
  if (kind === "missing") {
    options.push({ value: engineId!, kind: "missing", label: acpFallbackDisplayName(engineId, drivers, inherit), chosen: true });
  }
  return options;
}

/** The Direct API models a "direct" reserve can answer with, from the project and the app. */
export interface DirectFallbackModels {
  projectFallback?: string | null;
  appFallback?: string | null;
  projectDefault?: string | null;
  appDefault?: string | null;
}

/**
 * The model a "direct" reserve answers with, in the server's own order (runner.ts,
 * directFallbackModel): the project's fallback model, the app's, the project's own model, and last
 * the app's default model. Only the last may be the demo model; real says which models are not.
 */
export function directFallbackModelId(models: DirectFallbackModels, real: (id: string) => boolean): string | null {
  for (const id of [models.projectFallback, models.appFallback, models.projectDefault]) {
    if (id && id !== NO_FALLBACK_MODEL && real(id)) return id;
  }
  return models.appDefault ?? null;
}
