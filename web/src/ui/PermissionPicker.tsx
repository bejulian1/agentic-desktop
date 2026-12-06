import { t } from "../lib/i18n";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { reconcile } from "solid-js/store";
import type { PermissionMode, Project } from "../../../shared/protocol";
import { patch } from "../lib/api";
import { app, report, setApp } from "../state/app";
import { permissionScope } from "./permission-copy";
import { IconLock, IconPencil, IconShieldCheck, IconShieldOff } from "./icons";

const MODES: PermissionMode[] = ["ask", "accept-edits", "full"];
const LABELS: Record<PermissionMode, string> = {
  get ask() { return t("Be om godkjenning"); },
  get "accept-edits"() { return t("Godkjenn for meg"); },
  get full() { return t("Full tilgang"); },
};
const DESCRIPTIONS: Record<PermissionMode, string> = {
  get ask() { return t("Spør før filendringer, kommandoer og bruk av nettleseren. Lesing er tillatt."); },
  get "accept-edits"() { return t("Endrer prosjektfiler automatisk. Spør før kommandoer og bruk av nettleseren."); },
  get full() { return t("Godkjenner vanlige verktøyhandlinger i prosjektet automatisk. Beskyttede filer spør fortsatt."); },
};
const LOCAL_DESCRIPTIONS: Record<PermissionMode, string> = {
  get ask() { return t("Spør før filendringer og kommandoer i hjemmemappen. Lesing er normalt tillatt."); },
  get "accept-edits"() { return t("Endrer filer i hjemmemappen automatisk. Spør før kommandoer."); },
  get full() { return t("Lar agenten endre filer og kjøre kommandoer i hjemmemappen uten å spørre. Beskyttede filer krever fortsatt godkjenning."); },
};
// One line under the bold name in the compact popover; the full text is the segment's description.
const SHORT: Record<PermissionMode | "plan", string> = {
  get ask() { return t("Spør før endringer, kommandoer og nettleseren."); },
  get "accept-edits"() { return t("Endrer filer selv. Spør før kommandoer."); },
  get full() { return t("Tillater kommandoer og endringer uten å spørre."); },
  get plan() { return t("Lager en plan først og endrer ingenting ennå."); },
};
export const permissionLabel = (mode: PermissionMode): string => LABELS[mode];
const ICONS = { ask: IconLock, "accept-edits": IconShieldCheck, full: IconShieldOff };
export const permissionIcon = (mode: PermissionMode) => ICONS[mode];
// Visual order of the segments: Lock, Pencil (Planmodus), ShieldCheck, ShieldOff.
const ORDER: Record<PermissionMode | "plan", number> = { ask: 1, plan: 2, "accept-edits": 3, full: 4 };

// The compact Tillatelser popover (T3): a segmented bar of four icons, the chosen mode's name in
// bold and one line about it. Saves the mode for the project, or the default for local threads.
export function PermissionChoices(props: { project?: Project; cap?: PermissionMode | null; plan: boolean; planDisabled: boolean; onPlan: (value: boolean) => void }) {
  const id = createUniqueId();
  const [saving, setSaving] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  const [error, setError] = createSignal("");
  const [preview, setPreview] = createSignal<PermissionMode | "plan" | null>(null);
  const selected = () => props.project?.permissionMode ?? app.settings.defaultPermissionMode;
  const aboveCap = (value: PermissionMode) => !!props.cap && MODES.indexOf(value) > MODES.indexOf(props.cap);
  const effective = () => aboveCap(selected()) ? props.cap! : selected();
  const shown = () => preview() ?? (props.plan ? "plan" : effective());
  const long = (value: PermissionMode) => aboveCapText(aboveCap(value)) ?? (props.project ? DESCRIPTIONS : LOCAL_DESCRIPTIONS)[value];
  const choose = async (value: PermissionMode) => {
    const project = props.project;
    if (saving() || aboveCap(value)) return;
    if (value === selected()) return;
    setSaving(true);
    setError("");
    try {
      if (!project) {
        await patch("/api/settings", { defaultPermissionMode: value });
        setApp("settings", "defaultPermissionMode", value);
        return;
      }
      const saved = await patch<Project>(`/api/projects/${project.id}`, { permissionMode: value });
      // The socket also delivers this update. Reconcile the response so the chip stays accurate
      // when the HTTP response arrives first or the connection is temporarily unavailable.
      if (saved?.id === project.id && app.projects[project.id]) setApp("projects", saved.id, reconcile(saved));
    } catch (err) {
      setError(t("Kunne ikke lagre tillatelsene. Prøv igjen."));
      report(err);
    } finally {
      setSaving(false);
    }
  };
  // Arrow keys move along the bar in its visual order.
  let bar!: HTMLDivElement;
  const navigate = (event: KeyboardEvent) => {
    const segments = Array.from(bar.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
      .sort((a, b) => Number(a.style.order) - Number(b.style.order));
    const index = segments.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % segments.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + segments.length) % segments.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = segments.length - 1;
    else return;
    event.preventDefault();
    segments[next]?.focus();
  };
  const hover = (value: PermissionMode | "plan") => ({
    onPointerEnter: () => setPreview(value),
    onPointerLeave: () => setPreview(null),
    onFocus: () => setPreview(value),
    onBlur: () => setPreview(null),
  });

  return <div class="permission-popover permission-choices" role="dialog" aria-labelledby={id} data-testid="model-permissions">
    <div class="permission-head">
      <span id={id}>{t("Tillatelser")}</span>
      <button type="button" class="permission-more" aria-expanded={expanded()} aria-controls={`${id}-help`} onClick={() => setExpanded(!expanded())}>{t("Les mer")}</button>
    </div>
    <div class="permission-segments" ref={(el) => { bar = el; requestAnimationFrame(() => { if (!el.closest(".permission-popover")?.contains(document.activeElement)) el.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true }); }); }} role="group" aria-labelledby={id} aria-busy={saving()} onKeyDown={navigate}>
      <div class="permission-modes" role="radiogroup" aria-labelledby={id}>
        <For each={MODES}>{(value) => {
          const Icon = ICONS[value];
          return <button
            type="button"
            role="radio"
            class="permission-segment permission-row"
            style={{ order: ORDER[value] }}
            data-mode={value}
            aria-checked={effective() === value}
            aria-label={LABELS[value]}
            disabled={saving() || aboveCap(value)}
            aria-description={long(value)}
            title={LABELS[value]}
            onClick={() => void choose(value)}
            {...hover(value)}
          ><Icon size={15} /></button>;
        }}</For>
      </div>
      <button type="button" class="permission-segment model-plan" style={{ order: ORDER.plan }} aria-label={t("Planmodus")} aria-pressed={props.plan}
        aria-description={SHORT.plan} title={t("Planmodus")} disabled={props.planDisabled} onClick={() => props.onPlan(!props.plan)} {...hover("plan")}>
        <IconPencil size={15} />
      </button>
    </div>
    <div class="permission-current" data-mode={shown()}>
      <strong class="permission-current-name">{shown() === "plan" ? t("Planmodus") : LABELS[shown() as PermissionMode]}</strong>
      <span class="permission-current-text">{SHORT[shown()]}</span>
    </div>
    <Show when={props.cap}>{(cap) => <p class="permission-note">{t("Denne tråden er begrenset til {label}.", { label: LABELS[cap()] })}</p>}</Show>
    <Show when={expanded()}>
      <p class="permission-note" id={`${id}-help`}>
        {props.project ? t("Valget gjelder hele prosjektet.") : permissionScope()}{" "}
        {t("Tråder med en egen grense får aldri høyere tilgang. Lesing er normalt tillatt. Lagrede godkjenninger kan også tillate handlinger. Beskyttede filer som .env, .git/hooks og filer i .ssh krever fortsatt godkjenning.")}
      </p>
    </Show>
    <Show when={error()}><p class="permission-error" role="alert">{error()}</p></Show>
  </div>;
}

const aboveCapText = (above: boolean) => above ? t("Høyere enn denne trådens tillatelsesgrense") : undefined;
