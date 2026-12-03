import { parseGitReviewUrl, resolveGitReviewReference, validGitHubRepo, validGitReviewNumber, type CustomGitHostConfig, type LinkedPr } from "./git-hosts.ts";
import type { PullWatchStatus } from "./protocol.ts";
export type { LinkedPr } from "./git-hosts.ts";

export function validPullReference(repo: unknown, number: unknown): boolean {
  return validGitHubRepo(repo) && validGitReviewNumber(number);
}

export function isGitHubLinkedPr(pr: LinkedPr | null | undefined): pr is LinkedPr & { hostId?: "github" } {
  return !!pr && (!pr.hostId || pr.hostId === "github");
}

export function pullUrl(pull: LinkedPr, customHosts: readonly CustomGitHostConfig[] = []): string {
  const { repo, number, hostId, instance, url } = pull;
  if (!hostId || hostId === "github") return `https://github.com/${repo}/pull/${number}`;
  return url ?? resolveGitReviewReference(hostId, instance, repo, number, customHosts)?.url ?? "";
}

export function parsePullUrl(value: string): LinkedPr | null {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d{0,9})\/?(?:[?#][^\s]*)?$/i.exec(value.trim());
  if (!match || !validPullReference(match[1], Number(match[2]))) return null;
  const pull = { repo: match[1], number: Number(match[2]) };
  return { ...pull, url: pullUrl(pull) };
}

export function parseLinkedPr(value: string, customHosts: readonly CustomGitHostConfig[] = []): LinkedPr | null {
  const legacy = parsePullUrl(value);
  if (legacy) return legacy;
  const parsed = parseGitReviewUrl(value, customHosts);
  if (!parsed || parsed.hostId !== "github") return parsed;
  const { repo, number, url } = parsed;
  return { repo, number, url };
}

export function pullKey({ repo, number, hostId, instance }: LinkedPr): string {
  const ref = `${repo.toLowerCase()}#${number}`;
  return !hostId || hostId === "github" ? ref : `${hostId}:${instance}:${ref}`;
}

export function pullWatchVersion(pull: PullWatchStatus): string {
  return JSON.stringify([pull.head, pull.state, pull.checks, pull.review, pull.draft]);
}
