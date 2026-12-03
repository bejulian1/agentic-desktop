// One source of truth for which Git host a project and a linked review belong to. The TopBar,
// the sidebar rows, the thread menu and the Git dialogs all read from here, so a project's remote
// is asked for once and refreshed when Git changes or the self-hosted instances are edited.
import { createEffect, createRoot, on as track } from "solid-js";
import { createStore } from "solid-js/store";
import {
  GIT_HOST_CATALOG, normalizeGitHostWebBase,
  type CustomGitHostConfig, type DetectedGitHost, type GitHostCatalogEntry, type GitHostId, type GitHostTier, type LinkedPr,
} from "../../../shared/git-hosts.ts";
import { get } from "../lib/api";
import { on } from "../lib/socket";
import { app } from "./app";

export type GitHostIconKey = "github" | "gitlab" | "bitbucket" | "codeberg" | "azure-devops" | "gitea" | "forgejo" | "gerrit";
export const GIT_HOST_ICON_KEYS: readonly GitHostIconKey[] = ["github", "gitlab", "bitbucket", "codeberg", "azure-devops", "gitea", "forgejo", "gerrit"];

/** An icon key from the catalog, a detected host or a host id. Unknown keys give null (the generic mark). */
export function gitHostIconKey(icon: string | null | undefined): GitHostIconKey | null {
  if (!icon) return null;
  if ((GIT_HOST_ICON_KEYS as readonly string[]).includes(icon)) return icon as GitHostIconKey;
  const entry = GIT_HOST_CATALOG.find(({ id }) => id === icon);
  return entry ? gitHostIconKey(entry.icon) : null;
}

export function gitHostEntry(hostId: GitHostId | string | null | undefined): GitHostCatalogEntry | undefined {
  return GIT_HOST_CATALOG.find(({ id }) => id === (hostId ?? "github"));
}

/** The configured self-hosted instance a review on `instance` belongs to, if any. */
export function customGitHostFor(
  hostId: GitHostId | undefined, instance: string | undefined, customHosts: readonly CustomGitHostConfig[] = [],
): CustomGitHostConfig | undefined {
  if (!hostId || !instance) return undefined;
  return customHosts.find((custom) => {
    if (custom.hostId !== hostId) return false;
    const base = normalizeGitHostWebBase(custom.webBaseUrl);
    return !!base && base.replace(/^https?:\/\//, "") === instance;
  });
}

/** The icon key for a linked review. Older links without a host are GitHub. */
export function linkedPrHostIcon(pr: LinkedPr | null | undefined, customHosts: readonly CustomGitHostConfig[] = []): GitHostIconKey | null {
  if (!pr) return null;
  const hostId = pr.hostId ?? "github";
  const custom = customGitHostFor(hostId, pr.instance, customHosts);
  return gitHostIconKey(custom?.iconVariant ?? gitHostEntry(hostId)?.icon);
}

/** "GitHub", "GitLab", or the name the user gave a self-hosted instance. */
export function linkedPrHostName(pr: LinkedPr, customHosts: readonly CustomGitHostConfig[] = []): string {
  const hostId = pr.hostId ?? "github";
  const custom = customGitHostFor(hostId, pr.instance, customHosts);
  if (custom?.name) return custom.name;
  if (custom?.iconVariant === "forgejo") return "Forgejo";
  return gitHostEntry(hostId)?.name ?? "GitHub";
}

/** "PR", "MR" or "CL", as the host calls its reviews. */
export function linkedPrShortLabel(pr: LinkedPr): string {
  return pr.label ?? gitHostEntry(pr.hostId)?.reviewShortLabel ?? "PR";
}

/** "GitLab MR #42", "Codeberg PR #7", "GitHub PR #12". */
export function linkedPrTitle(pr: LinkedPr, customHosts: readonly CustomGitHostConfig[] = []): string {
  return `${linkedPrHostName(pr, customHosts)} ${linkedPrShortLabel(pr)} #${pr.number}`;
}

export function splitGitHostTiers<T extends { tier: GitHostTier }>(hosts: readonly T[]): { primary: T[]; extra: T[] } {
  return { primary: hosts.filter(({ tier }) => tier === "primary"), extra: hosts.filter(({ tier }) => tier === "extra") };
}

// The cache. A project is only asked for when something shows it.
type CacheEntry = { host: DetectedGitHost | null };
const [cache, setCache] = createStore<Record<string, CacheEntry | undefined>>({});
const requested = new Set<string>();
const generation = new Map<string, number>();
let wired = false;

function wire(): void {
  if (wired) return;
  wired = true;
  on("git.changed", ({ projectId }) => invalidateGitHost(projectId));
  createRoot(() => createEffect(track(
    () => JSON.stringify(app.settings.customGitHosts ?? []),
    () => invalidateGitHost(),
    { defer: true },
  )));
}

function load(projectId: string): void {
  const run = (generation.get(projectId) ?? 0) + 1;
  generation.set(projectId, run);
  void get<{ host: DetectedGitHost | null }>(`/api/projects/${encodeURIComponent(projectId)}/git/host`)
    .then(({ host }) => { if (generation.get(projectId) === run) setCache(projectId, { host: host ?? null }); })
    .catch(() => { if (generation.get(projectId) === run) setCache(projectId, { host: null }); });
}

/** Ask again for one project, or for every project shown so far. */
export function invalidateGitHost(projectId?: string): void {
  for (const id of projectId ? [projectId] : [...requested]) if (requested.has(id)) load(id);
}

/** Store a host another request already returned, such as the Git workspace state. */
export function primeGitHost(projectId: string, host: DetectedGitHost | null | undefined): void {
  wire();
  requested.add(projectId);
  generation.set(projectId, (generation.get(projectId) ?? 0) + 1);
  setCache(projectId, { host: host ?? null });
}

/** The project's detected Git host, read reactively. Fetched the first time it is asked for. */
export function detectedGitHostFor(projectId: string | null | undefined): DetectedGitHost | null {
  if (!projectId) return null;
  if (!requested.has(projectId)) {
    wire();
    requested.add(projectId);
    // Not while a component reads: start the request after this render.
    queueMicrotask(() => load(projectId));
  }
  return cache[projectId]?.host ?? null;
}
