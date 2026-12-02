import { createEffect, createSignal, For, Show } from "solid-js";
import type { AcpSessionState } from "../../../shared/acp-session";
import { post } from "../lib/api";
import { t } from "../lib/i18n";
import { acpSession, setAcpSession } from "../state/acp-session";
import { report } from "../state/app";
import { IconCheck, IconChevronDown } from "./icons";
import { Popover } from "./Popover";
import "../styles/acp-composer.css";

export function AcpModeChip(props: { threadId: string; planMode: boolean }) {
  const state = () => acpSession(props.threadId);
  const modes = () => state()?.modes ?? [];
  const currentId = () => state()?.currentModeId;
  const current = () => modes().find(({ id }) => id === currentId());
  const [open, setOpen] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  let trigger!: HTMLButtonElement;

  createEffect(() => {
    if (props.planMode || modes().length < 2) setOpen(false);
  });

  const choose = async (modeId: string) => {
    if (props.planMode || saving()) return;
    setOpen(false);
    trigger.focus({ preventScroll: true });
    if (modeId === currentId()) return;
    setSaving(true);
    try {
      const saved = await post<AcpSessionState>(`/api/threads/${encodeURIComponent(props.threadId)}/acp-session/mode`, { modeId });
      if (saved.updatedAt >= (acpSession(saved.threadId)?.updatedAt ?? 0)) setAcpSession(saved);
    } catch (error) {
      report(error);
    } finally {
      setSaving(false);
    }
  };

  return <Show when={modes().length >= 2}>
    <Popover open={open() && !props.planMode} onClose={() => setOpen(false)} align="right" fixed portal returnFocus
      class="acp-mode-anchor" panelClass="acp-mode-popover" trigger={
        <button ref={trigger} type="button" class="foot-chip acp-mode-chip" disabled={props.planMode}
          title={props.planMode ? t("Planmodus styres av plan-knappen") : t("Velg agentmodus")}
          aria-haspopup="dialog" aria-expanded={open() && !props.planMode} aria-busy={saving()}
          onClick={() => { if (!saving()) setOpen(!open()); }}>
          <span>{props.planMode ? t("Plan") : current()?.name ?? t("Agentmodus")}</span>
          <Show when={!props.planMode}><IconChevronDown size={12} /></Show>
        </button>
      }>
      <div class="menu-list" role="dialog" aria-label={t("Velg agentmodus")} ref={(el) => {
        requestAnimationFrame(() => {
          const selected = el.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ?? el.querySelector("button");
          selected?.focus({ preventScroll: true });
        });
      }}>
        <For each={modes()}>{(item) => (
          <button type="button" class="menu-item menu-item-tall" aria-pressed={currentId() === item.id} onClick={() => void choose(item.id)}>
            <span class="menu-check" aria-hidden="true"><Show when={currentId() === item.id}><IconCheck size={13} /></Show></span>
            <span class="menu-stack">
              <span class="menu-name">{item.name}</span>
              <Show when={item.description}><span class="menu-desc">{item.description}</span></Show>
            </span>
          </button>
        )}</For>
      </div>
    </Popover>
  </Show>;
}
