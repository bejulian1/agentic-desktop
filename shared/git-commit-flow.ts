import type { LinkedPr } from "./protocol.ts";

export interface GitFileStatus {
  path: string;
  oldPath?: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  /** The two porcelain status characters, for the index and worktree respectively. */
  status: string;
}

export interface GitCommitStatus {
  isGitRepo: boolean;
  branch: string | null;
  detached: boolean;
  hasCommits: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  branches: string[];
  hasOrigin: boolean;
  hasGitHub: boolean;
  files: GitFileStatus[];
}

export interface GitCommitResult {
  ok: true;
  sha: string;
  branch: string | null;
  pushed: boolean;
  pushError?: string;
}

export interface GitPrDraft {
  head: string;
  base: string;
  title: string;
  body: string;
}

export interface GitPrResult extends LinkedPr {
  url: string;
  draft: boolean;
}
