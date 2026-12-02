import { createSignal } from "solid-js";
import type { DriverListing } from "../../../shared/protocol.ts";
import { t } from "../lib/i18n.ts";

export function branchSlug(text: string): string {
  const prefix = "ad/";
  const slug = text.toLowerCase()
    .normalize("NFD").replace(/\p{M}/gu, "")
    .replaceAll("æ", "ae").replaceAll("ø", "o")
    .trim().replace(/[./-]+$/, "").replace(/(?:\.lock)+$/, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    .split("-").slice(0, 6).join("-")
    .slice(0, 48 - prefix.length).replace(/-$/, "");
  return prefix + (slug || "ny-oppgave");
}

export type DraftReadiness = { tone: "ready" | "warn" | "error"; label: string; action: "login" | "setup" | null };

export function readinessOf(listing: Pick<DriverListing, "availability" | "setup"> | undefined, enabled: boolean): DraftReadiness {
  const availability = listing?.availability;
  const step = (listing?.setup ?? availability?.setup)?.nextStep;
  if (!availability?.installed || step === 1 || availability.authState === "not-installed") {
    return { tone: "error", label: t("Ikke installert"), action: "setup" };
  }
  if (step === 2 || availability.authState === "needs-auth") {
    return { tone: "warn", label: t("Krever innlogging"), action: "login" };
  }
  if (step === 3 || !enabled || availability.authState !== "ready") {
    return { tone: "warn", label: t("Ikke aktivert"), action: "setup" };
  }
  return { tone: "ready", label: t("Klar"), action: null };
}

export type DraftEnvironment = "local" | { worktree: string };

const [environments, setEnvironments] = createSignal(new Map<string, DraftEnvironment>());

export function draftEnvironment(paneKey: string): DraftEnvironment {
  return environments().get(paneKey) ?? "local";
}

export function setDraftEnvironment(paneKey: string, environment: DraftEnvironment): void {
  if (environment === "local") return clearDraftEnvironment(paneKey);
  setEnvironments((current) => new Map(current).set(paneKey, environment));
}

export function clearDraftEnvironment(paneKey: string): void {
  setEnvironments((current) => {
    if (!current.has(paneKey)) return current;
    const next = new Map(current);
    next.delete(paneKey);
    return next;
  });
}

// A retry after thread creation fails can use the worktree that Git already made.
const worktreeProjects = new WeakMap<{ worktree: string }, Promise<string>>();

export function prepareDraftWorktree(environment: { worktree: string }, create: () => Promise<string>): Promise<string> {
  let project = worktreeProjects.get(environment);
  if (!project) {
    project = create().catch((error) => {
      worktreeProjects.delete(environment);
      throw error;
    });
    worktreeProjects.set(environment, project);
  }
  return project;
}
