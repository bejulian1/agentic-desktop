import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { app, modelDisplayName } from "../state/app";
import { favoriteModels, resolveDirectFavoriteModels } from "../state/favorite-models";
import { ProviderGlyph, providerFamily } from "./ProviderGlyph";
import "../styles/composer-favorites.css";

// The faded edge of a row with more chips behind it (composer-favorites.css); the chosen chip is kept clear of it.
const EDGE = 28;

// The row itself. More chips than fit scroll sideways: the edge with more behind it fades out, the
// mouse wheel moves the row, and the chosen model is brought into view when it changes.
function FavoriteStrip(props: { chips: string; active: string; children: JSX.Element }) {
  let strip!: HTMLDivElement;
  const [more, setMore] = createSignal<"start" | "end" | "both">();
  const measure = () => {
    const start = strip.scrollLeft > 1;
    const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
    setMore(start && end ? "both" : start ? "start" : end ? "end" : undefined);
  };
  // Brings a chip clear of the row's edges. The browser leaves a half-hidden chip where it is when it takes the focus.
  const show = (chip: Element | null | undefined) => {
    if (!chip || strip.scrollWidth <= strip.clientWidth) return;
    const box = strip.getBoundingClientRect();
    const item = chip.getBoundingClientRect();
    if (item.left < box.left + EDGE) strip.scrollLeft -= box.left + EDGE - item.left;
    else if (item.right > box.right - EDGE) strip.scrollLeft += item.right - (box.right - EDGE);
  };
  const reveal = () => show(strip.querySelector('[data-active="true"]'));
  onMount(() => {
    const observer = new ResizeObserver(() => {
      reveal();
      measure();
    });
    observer.observe(strip);
    // Not passive: a wheel turn that moves the row must not also scroll what is behind it.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const before = strip.scrollLeft;
      strip.scrollLeft += event.deltaY;
      if (strip.scrollLeft !== before) event.preventDefault();
    };
    strip.addEventListener("wheel", wheel, { passive: false });
    onCleanup(() => {
      observer.disconnect();
      strip.removeEventListener("wheel", wheel);
    });
  });
  createEffect(on(() => [props.chips, props.active], () => {
    reveal();
    measure();
  }));
  return (
    <div ref={strip} class="composer-favorites" role="group" aria-label={t("Favorittmodeller")} data-testid="composer-favorites" data-more={more()} onScroll={measure}
      onFocusIn={(event) => show((event.target as Element).closest(".composer-favorite"))}>
      {props.children}
    </div>
  );
}

export function ComposerFavorites(props: {
  /** Direct API: the models in use (one, or the models being compared). */
  chosen: readonly string[];
  disabled?: boolean;
  onPickModel: (id: string, shift: boolean) => void;
}) {
  const direct = createMemo(() => resolveDirectFavoriteModels(app.models, favoriteModels()));
  const chips = () => direct().map((model) => `${model.id}:${modelDisplayName(model)}`).join("\n");
  return (
    <Show when={direct().length > 0}>
      <FavoriteStrip chips={chips()} active={props.chosen.join("\n")}>
        <For each={direct()}>{(model) => {
          const provider = () => app.providers.find((item) => item.id === model.providerId);
          const active = () => props.chosen.includes(model.id);
          return (
            <button
              type="button"
              class="composer-favorite"
              data-testid="composer-favorite-chip"
              data-active={active() ? "true" : undefined}
              aria-pressed={active()}
              disabled={props.disabled}
              title={provider() ? `${modelDisplayName(model)} · ${provider()!.name}` : modelDisplayName(model)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => props.onPickModel(model.id, event.shiftKey)}
            >
              <ProviderGlyph family={providerFamily(model, provider())} provider={provider()} size={13} />
              <span class="composer-favorite-name">{modelDisplayName(model)}</span>
            </button>
          );
        }}</For>
      </FavoriteStrip>
    </Show>
  );
}
