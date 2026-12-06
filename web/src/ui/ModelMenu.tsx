import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { modelAllowsTools, type PermissionMode } from "../../../shared/protocol";
import { t } from "../lib/i18n";
import { app, modelDisplayName, modelFor } from "../state/app";
import { Dynamic } from "solid-js/web";
import { IconCheck, IconChevronUp, IconSearch, IconSliders } from "./icons";
import { permissionIcon, permissionLabel } from "./PermissionPicker";
import { ProviderIcon } from "./ProviderIcon";
import { favoriteModels as favorites, toggleFavoriteModel as toggleFavorite } from "../state/favorite-models";
import { loadProviderPresets, providerNeedsKey } from "../state/provider-keys";

const SHORTCUT_PREFIX = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌥" : "Alt+";

export function ModelMenu(props: {
  chosen: string | null;
  comparing: string[];
  allowCompare: boolean;
  onPick: (id: string, shift: boolean) => void;
  onManage: () => void;
  /** Kode: the permission at the right of the bottom bar, which opens the Tillatelser popover. */
  permission?: { mode: PermissionMode; onOpen: () => void };
  children: JSX.Element;
}) {
  const listId = `model-list-${createUniqueId()}`;
  const providers = createMemo(() => {
    const modelsByProvider = Map.groupBy(app.models, (model) => model.providerId);
    return app.providers.map((provider) => {
      const models = modelsByProvider.get(provider.id);
      return { provider, models: models ?? [] };
    });
  });
  const [tab, setTab] = createSignal<string | null>(
    props.chosen && favorites().has(props.chosen) ? null : modelFor(props.chosen)?.providerId ?? providers().find((group) => group.models.length)?.provider.id ?? providers()[0]?.provider.id ?? null,
  );
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal<string | null>(props.chosen);
  const searchWords = createMemo(() => query().trim().toLowerCase().split(/\s+/).filter(Boolean));
  const searching = () => searchWords().length > 0;
  const favoriteCount = () => providers().reduce((count, group) => count + group.models.filter((m) => favorites().has(m.id)).length, 0);
  const rows = createMemo(() => {
    const words = searchWords();
    return providers().flatMap(({ provider, models }) => {
      if (!words.length && tab() !== null && tab() !== provider.id) return [];
      return models.filter((model) => {
        if (!words.length && tab() === null && !favorites().has(model.id)) return false;
        const text = `${modelDisplayName(model)} ${model.model} ${provider.name}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }).map((model) => ({ provider, model }));
    });
  });
  const optionId = (id: string) => `${listId}-${encodeURIComponent(id)}`;
  const selected = (id: string) => props.allowCompare && props.comparing.length >= 2
    ? props.comparing.includes(id)
    : props.chosen === id;
  let search!: HTMLInputElement;
  let list!: HTMLDivElement;
  let frame = 0;
  const reveal = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const row = document.getElementById(optionId(active() ?? ""));
      if (!row) return;
      const box = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < box.top) list.scrollTop -= box.top - item.top;
      else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom;
    });
  };
  createEffect(() => {
    const options = rows();
    setActive((current) => options.some(({ model }) => model.id === current)
      ? current
      : options.find(({ model }) => model.id === props.chosen)?.model.id ?? options[0]?.model.id ?? null);
    reveal();
  });
  onMount(() => {
    search.focus({ preventScroll: true });
    loadProviderPresets();
  });
  onCleanup(() => cancelAnimationFrame(frame));

  const onSearchKey = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    const options = rows();
    if (!options.length) return;
    const index = options.findIndex(({ model }) => model.id === active());
    if (event.key === "Enter") {
      event.preventDefault();
      if (index >= 0) props.onPick(options[index].model.id, event.shiftKey);
      return;
    }
    // Alt+1…8 picks one of the first eight rows, as the badges at the right say.
    const digit = /^Digit([1-8])$/.exec(event.code)?.[1];
    if (event.altKey && !event.ctrlKey && !event.metaKey && digit) {
      const pick = options[Number(digit) - 1];
      if (!pick) return;
      event.preventDefault();
      props.onPick(pick.model.id, event.shiftKey);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") {
      event.preventDefault();
      if (index >= 0) toggleFavorite(options[index].model.id);
      return;
    }
    let next: number;
    if (event.key === "ArrowDown") next = (index + 1) % options.length;
    else if (event.key === "ArrowUp") next = (index - 1 + options.length) % options.length;
    else if (!query() && event.key === "Home") next = 0;
    else if (!query() && event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault();
    setActive(options[next].model.id);
    reveal();
  };

  const showTab = (id: string | null) => {
    setQuery("");
    setActive(props.chosen);
    setTab(id);
    search.focus({ preventScroll: true });
  };

  return (
    <div class="model-menu" role="dialog" aria-label={t("Velg modell")} data-testid="model-menu">
      <div class="model-extra">{props.children}</div>
      <div class="model-middle">
        <label class="model-search">
          <IconSearch size={14} />
          <input
            ref={search}
            type="text"
            role="combobox"
            aria-label={t("Søk etter modeller")}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active() ? optionId(active()!) : undefined}
            placeholder={t("Søk etter modeller…")}
            spellcheck={false}
            autocomplete="off"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={onSearchKey}
          />
        </label>
        <div class="model-list" ref={list}>
          <div role="listbox" aria-label={t("Modeller")} aria-multiselectable={props.allowCompare} id={listId}>
            <For each={rows()}>{({ provider, model }, index) => {
              const starred = () => favorites().has(model.id);
              // A model whose provider needs a key and has none fails at once: say so before sending.
              const noKey = () => providerNeedsKey(provider);
              return <div class="model-menu-row" role="presentation" classList={{ active: active() === model.id }}>
                <button
                  type="button"
                  role="option"
                  tabindex="-1"
                  id={optionId(model.id)}
                  class="menu-item model-option"
                  classList={{ active: active() === model.id }}
                  aria-selected={selected(model.id)}
                  aria-description={noKey() ? t("Ingen API-nøkkel for {name}", { name: provider.name }) : undefined}
                  title={model.model === "mock" ? modelDisplayName(model) : `${model.name} (${model.model})`}
                  onPointerMove={() => setActive(model.id)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => props.onPick(model.id, event.shiftKey)}
                >
                  <ProviderIcon provider={provider} model={model} size={16} decorative />
                  <span class="menu-name">{modelDisplayName(model)}</span>
                  <Show when={searching()}><span class="model-source" title={provider.name}>{provider.name}</span></Show>
                  <Show when={provider.localKind}><span class="model-tools">{modelAllowsTools(model, provider.localKind) ? t("Verktøy på") : t("Verktøy av")}</span></Show>
                  <Show when={noKey()}><span class="model-no-key" data-testid="model-no-key" aria-hidden="true" title={t("Ingen API-nøkkel for {name}", { name: provider.name })}>{t("Ingen nøkkel")}</span></Show>
                  <span class="menu-check"><Show when={selected(model.id)}><IconCheck size={14} /></Show></span>
                  <Show when={index() < 8}><kbd class="model-shortcut" aria-hidden="true">{SHORTCUT_PREFIX}{index() + 1}</kbd></Show>
                </button>
                <button
                  type="button"
                  tabindex="-1"
                  class="icon-button model-favorite"
                  aria-label={t("Favoritt: {model}", { model: modelDisplayName(model) })}
                  aria-pressed={starred()}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (tab() === null) search.focus({ preventScroll: true });
                    toggleFavorite(model.id);
                  }}
                >{starred() ? "★" : "☆"}</button>
              </div>;
            }}</For>
          </div>
          <Show when={!rows().length}>
            <p class="model-none" role="status">{searching()
              ? t("Ingen modeller passer «{query}».", { query: query().trim() })
              : tab() === null ? t("Ingen favoritter ennå. Bruk stjernen ved en modell for å legge den til.") : t("Ingen modeller")}</p>
          </Show>
        </div>
      </div>
      {/* The slim bar under all three columns: Administrer modeller, the compare hint, the permission. */}
      <div class="model-foot model-bar">
        <button type="button" class="menu-item model-manage" onClick={props.onManage}><IconSliders size={14} /><span class="menu-name">{t("Administrer modeller")}</span></button>
        <Show when={props.allowCompare && app.models.length > 1}>
          <p class="model-compare-hint">
            {props.comparing.length >= 2
              ? t("Sammenlign ({count})", { count: props.comparing.length })
              : t("Shift+klikk for å sammenligne modeller (maks 4)")}
          </p>
        </Show>
        <Show when={props.permission}>{(permission) => (
          <button type="button" class="model-bar-permission" data-testid="model-permission-button" data-mode={permission().mode}
            aria-label={t("Tillatelse: {mode}", { mode: permissionLabel(permission().mode) })} aria-haspopup="dialog" onClick={() => permission().onOpen()}>
            <Dynamic component={permissionIcon(permission().mode)} size={14} />
            <span>{permissionLabel(permission().mode)}</span>
            <IconChevronUp size={12} />
          </button>
        )}</Show>
      </div>
      {/* The rail: ★ Favoritter on top, then one icon per provider. Names are in the tips. */}
      <div class="model-providers" role="group" aria-label={t("Leverandører")}>
        <button type="button" class="model-provider model-rail-button" aria-label={t("Favoritter")} title={t("Favoritter ({count})", { count: favoriteCount() })} aria-pressed={!searching() && tab() === null} onClick={() => showTab(null)}>
          <span class="model-provider-star" aria-hidden="true">★</span>
        </button>
        <div class="model-provider-list">
          <For each={providers()}>{({ provider, models }) => (
            <button type="button" class="model-provider model-rail-button" aria-label={provider.name} title={t("{name} ({count})", { name: provider.name, count: models.length })} aria-pressed={!searching() && tab() === provider.id} onClick={() => showTab(provider.id)}>
              <ProviderIcon provider={provider} size={20} decorative />
            </button>
          )}</For>
        </div>
      </div>
    </div>
  );
}
