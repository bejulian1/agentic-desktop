// A choice from a short list, in the app's own style instead of a native <select>: a button with
// the current value and a chevron, and the same floating menu as the rest of the app, with a check
// on the current one. Arrows, Enter and Esc work, and Esc gives focus back to the button.
import { createEffect, createSignal, createUniqueId, Show } from "solid-js";
import { t } from "../lib/i18n";
import { ContextMenu, type MenuAnchor } from "./ContextMenu";
import { IconChevronDown } from "./icons";

export interface SelectOption<T> {
  value: T;
  label: string;
  hint?: string; // a quiet word on the right, like «standard»
  swatch?: readonly [string, string];
}

export function Select<T extends string | number | null>(props: {
  label: string; // the accessible name, usually the row title
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  active?: boolean; // A retained, hidden workspace must release its portal and keyboard listeners.
  class?: string;
}) {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  let button!: HTMLButtonElement;
  const active = () => props.active !== false;
  createEffect(() => { if (!active()) setAnchor(null); });
  const current = () => props.options.find((o) => o.value === props.value);
  // The name stays the row title; the value is read after it as the description, so a screen
  // reader says «Standardmodell, button, Demo-modell» without the name changing with the choice.
  const valueId = `select-value-${createUniqueId()}`;
  return (
    <>
      <button
        ref={button}
        type="button"
        class={`btn btn-small select-button ${props.class ?? ""}`}
        aria-label={props.label}
        aria-describedby={valueId}
        aria-haspopup="menu"
        aria-expanded={active() && !!anchor()}
        disabled={props.disabled || !active()}
        data-value={String(props.value)}
        onClick={(e) => active() && setAnchor(anchor() ? null : { x: 0, y: 0, rect: e.currentTarget.getBoundingClientRect(), alignLeft: true })}
      >
        <Show when={current()?.swatch}>{(colors) => <span class="select-swatch" aria-hidden="true"><i style={{ background: colors()[0] }} /><i style={{ background: colors()[1] }} /></span>}</Show>
        <span class="select-value" id={valueId}>{current()?.label ?? t("Velg")}</span>
        <IconChevronDown size={13} />
      </button>
      <Show when={active() && anchor()}>
        {(a) => (
          <ContextMenu
            anchor={a()}
            label={props.label}
            class="select-menu"
            mount={button.closest("dialog") ?? undefined}
            onClose={() => setAnchor(null)}
            returnFocus={active()}
            entries={props.options.map((o) => ({ label: o.label, hint: o.hint, swatch: o.swatch, chosen: o.value === props.value, run: () => o.value !== props.value && props.onChange(o.value) }))}
          />
        )}
      </Show>
    </>
  );
}
