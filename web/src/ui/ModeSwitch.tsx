import { batch } from "solid-js";
import type { Mode } from "../../../shared/protocol";
import { t } from "../lib/i18n";
import { currentProject, mode, refreshProject, setMode } from "../state/app";
import { studioOpen, setStudioOpen } from "../state/studio";
import { IconChat, IconStudio } from "./icons";

// Menu and rail actions can still navigate to an existing chat or coding scope.
export function enterMode(next: Mode): void {
  batch(() => {
    setStudioOpen(false);
    setMode(next);
  });
}

function enterStudio(): void {
  batch(() => {
    setMode(mode()); // Leave any open room without replacing the conversation.
    setStudioOpen(true);
  });
  const project = currentProject();
  if (mode() === "code" && project) void refreshProject(project.id);
}

export function toggleCodeWorkspace(): void {
  if (studioOpen()) enterMode(mode());
  else enterStudio();
}

export function ModeSwitch(props: { class?: string }) {
  return (
    <div class={`mode-switch ${props.class ?? ""}`} role="group" aria-label={t("Arbeidsflate")}>
      <button type="button" class="mode-button" aria-label={t("Chat & Kode")} title={t("Chat & Kode")} aria-pressed={!studioOpen()} onClick={() => enterMode(mode())}>
        <IconChat size={15} /><span class="mode-label">{t("Chat & Kode")}</span>
      </button>
      <button type="button" class="mode-button" aria-label={t("Studio")} title={t("Studio")} aria-pressed={studioOpen()} onClick={enterStudio}>
        <IconStudio size={15} /><span class="mode-label">{t("Studio")}</span>
      </button>
    </div>
  );
}
