// The composer's favourite bar: one click switches to a starred model. Direct API threads show the
// starred Direct API models; ACP threads show the starred models of agents that can take a turn
// (only the thread's own agent once the thread exists). With no favourites nothing is rendered, so
// the composer looks exactly as before.
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { app, modelDisplayName } from "../state/app";
import { favoriteModels, resolveAcpFavoriteModels, resolveDirectFavoriteModels } from "../state/favorite-models";
import { drivers, driverUsable } from "../state/workspace-kind";
import { AgentIcon } from "./ModelMenu";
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
  acp: boolean;
  /** Set once an agent thread exists: its agent cannot change, so only its models are offered. */
  fixedEngine?: string;
  /** Direct API: the models in use (one, or the models being compared). */
  chosen: readonly string[];
  engineId?: string;
  modelId: string | null;
  disabled?: boolean;
  onPickModel: (id: string, shift: boolean) => void;
  onPickExternal: (engineId: string, modelId: string) => void;
}) {
  const direct = createMemo(() => props.acp ? [] : resolveDirectFavoriteModels(app.models, favoriteModels()));
  const external = createMemo(() => {
    if (!props.acp) return [];
    const found = resolveAcpFavoriteModels(drivers(), favoriteModels(), driverUsable);
    return props.fixedEngine ? found.filter((item) => item.driver.id === props.fixedEngine) : found;
  });
  // Agent names are added only when the chips come from more than one agent.
  const mixed = createMemo(() => new Set(external().map((item) => item.driver.id)).size > 1);
  const count = () => props.acp ? external().length : direct().length;
  // What the row holds and which chip is chosen, as text: the row measures itself again when either changes.
  const chips = () => props.acp ? external().map((item) => `${item.key}${mixed() ? item.driver.name : ""}`).join("\n") : direct().map((model) => `${model.id}:${modelDisplayName(model)}`).join("\n");
  const activeKey = () => props.acp ? `${props.engineId ?? ""}\n${props.modelId ?? ""}` : props.chosen.join("\n");

  return (
    <Show when={count() > 0}>
      <FavoriteStrip chips={chips()} active={activeKey()}>
        <Show when={props.acp} fallback={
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
                <ProviderGlyph family={providerFamily(model, provider())} size={13} />
                <span class="composer-favorite-name">{modelDisplayName(model)}</span>
              </button>
            );
          }}</For>
        }>
          <For each={external()}>{(item) => {
            const active = () => props.engineId === item.driver.id && props.modelId === item.model.id;
            const label = () => mixed() ? `${item.driver.name} · ${item.model.name}` : item.model.name;
            return (
              <button
                type="button"
                class="composer-favorite"
                data-testid="composer-favorite-chip"
                data-active={active() ? "true" : undefined}
                aria-pressed={active()}
                disabled={props.disabled}
                title={`${item.driver.name} · ${item.model.name}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => props.onPickExternal(item.driver.id, item.model.id)}
              >
                <AgentIcon driver={item.driver} engineId={item.driver.id} size={13} />
                <span class="composer-favorite-name">{label()}</span>
              </button>
            );
          }}</For>
        </Show>
      </FavoriteStrip>
    </Show>
  );
}
