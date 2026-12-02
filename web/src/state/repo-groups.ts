import { createMemo, createSignal } from "solid-js";
import type { RepoGroup } from "../../../shared/repo-groups";
import { get } from "../lib/api";
import { on, onOpen } from "../lib/socket";

const REFRESH_MS = 30_000;
const [repoGroups, setRepoGroups] = createSignal<RepoGroup[]>([]);
export { repoGroups };

export const groupByProjectId = createMemo(() => {
  const byProject = new Map<string, RepoGroup>();
  for (const group of repoGroups()) {
    for (const member of group.members) byProject.set(member.projectId, group);
  }
  return byProject;
});

let lastRequest = -Infinity;
let revision = 0;

export async function refreshRepoGroups(force = false): Promise<void> {
  const now = performance.now();
  if (!force && now - lastRequest < REFRESH_MS) return;
  lastRequest = now;
  const request = ++revision;
  try {
    const groups = await get<RepoGroup[]>("/api/projects/repo-groups");
    if (request === revision && Array.isArray(groups)) setRepoGroups(groups);
  } catch {
    // Keep the last successful result until the next refresh.
  }
}

export function wireRepoGroups(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = () => {
    clearTimeout(timer);
    const wait = REFRESH_MS - (performance.now() - lastRequest);
    if (wait <= 0) void refreshRepoGroups();
    else timer = setTimeout(scheduleRefresh, Math.ceil(wait));
  };
  const onFocus = () => void refreshRepoGroups();
  const stop = [
    on("project.changed", scheduleRefresh),
    on("project.deleted", scheduleRefresh),
    onOpen(scheduleRefresh),
  ];
  window.addEventListener("focus", onFocus);
  void refreshRepoGroups();
  return () => {
    clearTimeout(timer);
    window.removeEventListener("focus", onFocus);
    for (const unsubscribe of stop) unsubscribe();
  };
}
