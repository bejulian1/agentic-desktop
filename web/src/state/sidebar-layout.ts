// The two sidebar choices in Innstillinger → Utseende → Innboks og rydding:
//   sidebarGroupByProject (default false): the calm Inbox list across projects; on, the classic
//     sidebar grouped by project.
//   sidebarSeparateWorking (default true): threads that are running move to «Arbeider» at the
//     bottom of the Inbox; off, they stay in place with a live «Jobber» mark.
// Both are Settings fields served by PATCH /api/settings. A server that does not know them yet
// drops them, so the last choice is also kept in this browser and used until the server answers
// with its own value. The fields are read through a local type so this file builds against both.
import type { Settings, Thread } from "../../../shared/protocol";
import { t } from "../lib/i18n";
import { app, report, saveSettings } from "./app";
export { isWorking, matchesProjectFilter, splitT3Inbox, type ProjectFilter } from "./sidebar-inbox.ts";

export type SidebarLayoutSettings = { sidebarGroupByProject?: boolean; sidebarSeparateWorking?: boolean };
type Key = keyof SidebarLayoutSettings;

const DEFAULTS: Required<SidebarLayoutSettings> = { sidebarGroupByProject: false, sidebarSeparateWorking: true };
const STORAGE_KEY = "ad-sidebar-layout";

function stored(): SidebarLayoutSettings {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as SidebarLayoutSettings | null;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function remember(patch: SidebarLayoutSettings): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...stored(), ...patch })); } catch { /* private window */ }
}

function read(key: Key): boolean {
  const server = (app.settings as Settings & SidebarLayoutSettings)[key];
  if (typeof server === "boolean") return server;
  const local = stored()[key];
  return typeof local === "boolean" ? local : DEFAULTS[key];
}

export const sidebarGroupByProject = (): boolean => read("sidebarGroupByProject");
export const sidebarSeparateWorking = (): boolean => read("sidebarSeparateWorking");

// Shown at once (saveSettings writes the store first), then saved.
export function saveSidebarLayout(patch: SidebarLayoutSettings): void {
  remember(patch);
  void saveSettings(patch as Partial<Settings>).catch(report);
}

// When each running thread was first seen running here, for «Jobber 12s». A thread that was
// already running when the page loaded counts from its last update.
const runningSince = new Map<string, number>();
export function workingSince(thread: Thread, now = Date.now()): number {
  if (!thread.running) {
    runningSince.delete(thread.id);
    return now;
  }
  let since = runningSince.get(thread.id);
  if (since === undefined) {
    since = Math.min(now, thread.updatedAt || now);
    runningSince.set(thread.id, since);
  }
  return since;
}

export function shortDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return t("{hours}t", { hours: Math.floor(minutes / 60) });
}
