// Repository grouping metadata for Git worktrees sharing a common Git directory.

export interface RepoGroupMember {
  projectId: string;
  branch: string | null;
  isMain: boolean;
}

export interface RepoGroup {
  key: string;
  label: string;
  mainProjectId: string | null;
  members: RepoGroupMember[];
}
