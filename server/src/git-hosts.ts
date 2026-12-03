import { execFile } from "node:child_process";
import {
  detectGitRemote, GIT_HOST_CATALOG, normalizeGitHostSshHost, normalizeGitHostWebBase,
  type CustomGitHostConfig, type DetectedGitHost, type GitHostCli,
} from "../../shared/git-hosts.ts";
import { HttpError } from "./errors.ts";
import type { GitWorkspace } from "./git-workspace.ts";
import { cleanName } from "./names.ts";

const CLI_CACHE_MS = 5 * 60_000;
const cliCache = new Map<GitHostCli, { path: string | undefined; expiresAt: number; result: Promise<boolean> }>();

function cliAvailable(command: GitHostCli | null, path: string | undefined): Promise<boolean | null> {
  if (!command) return Promise.resolve(null);
  const now = Date.now();
  const cached = cliCache.get(command);
  if (cached && cached.path === path && cached.expiresAt > now) return cached.result;
  const result = new Promise<boolean>((resolve) => {
    const { HOME, XDG_CONFIG_HOME, XDG_DATA_HOME } = process.env;
    const env = { PATH: path, HOME, XDG_CONFIG_HOME, XDG_DATA_HOME };
    execFile(command, ["--version"], { env, timeout: 1500, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
      (error) => resolve(!error));
  });
  cliCache.set(command, { path, expiresAt: now + CLI_CACHE_MS, result });
  return result;
}

export function gitHostOverview(customHosts: readonly CustomGitHostConfig[], path = process.env.PATH) {
  return Promise.all(GIT_HOST_CATALOG.map(async (host) => ({
    ...host,
    cliAvailable: await cliAvailable(host.cliCommand, path),
    configuredInstances: customHosts.filter(({ hostId }) => hostId === host.id),
  })));
}

export async function readGitHost(
  runner: Pick<GitWorkspace, "git">, root: string,
  customHosts: readonly CustomGitHostConfig[], path: string | undefined,
): Promise<DetectedGitHost | null> {
  const remote = await runner.git(root, ["remote", "get-url", "origin"], true);
  const host = remote && detectGitRemote(remote, customHosts);
  return host ? { ...host, cliAvailable: await cliAvailable(host.cliCommand ?? null, path) } : null;
}

export function customGitHostsPatch(value: unknown): CustomGitHostConfig[] {
  const invalid = () => new HttpError(400, "Ugyldig oppsett for selvdriftet Git-vert.");
  if (!Array.isArray(value) || value.length > 20) throw new HttpError(400, "Legg til opptil 20 selvdriftede Git-verter.");
  const ids = new Set<string>();
  const instances = new Set<string>();
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw invalid();
    const { id, hostId, name, webBaseUrl, sshHost, iconVariant } = item as Record<string, unknown>;
    if (hostId !== "gitea" && hostId !== "github-enterprise" && hostId !== "gitlab-self-managed" && hostId !== "gerrit") throw invalid();
    if (typeof id !== "string" || !id.trim() || id.length > 100 || /[\x00-\x1f\x7f]/u.test(id.trim()) || ids.has(id.trim())) throw invalid();
    const webBase = typeof webBaseUrl === "string" && webBaseUrl.length <= 2048 && normalizeGitHostWebBase(webBaseUrl);
    if (!webBase) throw invalid();
    const instance = webBase.replace(/^https?:\/\//, "");
    if (instances.has(instance)) throw invalid();
    if (name !== undefined && (typeof name !== "string" || name.length > 120 || /[\x00-\x1f\x7f]/u.test(name.trim()))) throw invalid();
    const alias = typeof sshHost === "string" && normalizeGitHostSshHost(sshHost);
    if (sshHost !== undefined && (typeof sshHost !== "string" || sshHost.length > 260 || (sshHost.trim() && !alias))) throw invalid();
    if (iconVariant !== undefined && (hostId !== "gitea" || (iconVariant !== "gitea" && iconVariant !== "forgejo"))) throw invalid();
    const displayName = typeof name === "string" && cleanName(name);
    ids.add(id.trim());
    instances.add(instance);
    return { id: id.trim(), hostId, webBaseUrl: webBase, ...(displayName ? { name: displayName } : {}),
      ...(alias ? { sshHost: alias } : {}), ...(iconVariant ? { iconVariant } : {}) };
  });
}
