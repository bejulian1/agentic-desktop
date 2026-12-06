// v1.4.0, Innstillinger → Utseende → Arbeidsflate: how much chrome the window shows. Rolig
// (the default) keeps the top bar and the message field calm and tucks the extra buttons into ⋯,
// menus and shortcuts; Enkel (Kode-fokus) is the T3-like look; Full shows every button. Each part is
// its own setting, so these read them with the defaults filled in. The same Sidebar, TopBar and
// Composer are used either way; the settings only gate their extra buttons.
import { createSignal } from "solid-js";
import { FULL_WORKSPACE, isCalmWorkspace, isFullWorkspace, isSimpleWorkspace, SIMPLE_WORKSPACE, WORKSPACE_KEYS, type Settings, type WorkspaceKey, type WorkspaceSettings } from "../../../shared/protocol";
import { patch } from "../lib/api";
import { app, mode, setApp, setMode } from "./app";

export const topbarMinimal = () => app.settings.topbarLayout === "minimal";
export const topbarPanes = () => app.settings.topbarShowPanes === true;
export const topbarExtras = () => app.settings.topbarShowExtras === true;
export const sidebarSimple = () => app.settings.sidebarSimple === true;
export const composerSimple = () => app.settings.composerSimple === true;
export const composerTriggers = () => app.settings.composerShowTriggers === true;
// v1.4.1: Meldingsfelt-stil Romslig (T3-stil): a taller field with a paperclip and one model menu.
export const composerLarge = () => app.settings.composerStyle === "large";

export type WorkspacePreset = "calm" | "simple" | "full" | "custom";
export function workspacePreset(): WorkspacePreset {
  const s = app.settings;
  return isCalmWorkspace(s) ? "calm" : isSimpleWorkspace(s) ? "simple" : isFullWorkspace(s) ? "full" : "custom";
}

const PRESETS: Record<Exclude<WorkspacePreset, "custom">, WorkspaceSettings> = { calm: {}, simple: SIMPLE_WORKSPACE, full: FULL_WORKSPACE };

// A preset sets its own parts and clears the rest: left out means the default, and null clears a key
// on the server. Enkel also goes to Kode, which is what the look is made for.
export async function applyWorkspacePreset(preset: Exclude<WorkspacePreset, "custom">): Promise<void> {
  const values = PRESETS[preset] as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  for (const key of WORKSPACE_KEYS as readonly WorkspaceKey[]) {
    body[key] = values[key] ?? null;
    setApp("settings", key, (values[key] ?? undefined) as Settings[WorkspaceKey]);
  }
  await patch("/api/settings", body);
  if (preset === "simple" && mode() === "chat") setMode("code");
}

// Where the sidebar's search, notifications and ⋯ go in the top bar while the sidebar is open in a
// wide window: the top bar sets it, the sidebar renders into it.
export const [sidebarToolsSlot, setSidebarToolsSlot] = createSignal<HTMLElement | null>(null);
