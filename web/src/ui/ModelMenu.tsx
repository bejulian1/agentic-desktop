import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { modelAllowsTools, type DriverListing, type DriverSetupStep } from "../../../shared/protocol";
import { t } from "../lib/i18n";
import { app, modelDisplayName, modelFor } from "../state/app";
import { IconCheck, IconCpu, IconSearch, IconSliders } from "./icons";
import { authHintText, driverStatus, drivers, driverUsable, setupStep } from "../state/workspace-kind";
import { brandFromModel, ProviderIcon, providerBrand } from "./ProviderIcon";

const FAVORITES_KEY = "ad-favorite-models";

function readFavorites(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const [favorites, setFavorites] = createSignal<ReadonlySet<string>>(new Set(readFavorites()));
window.addEventListener("storage", (event) => {
  if (event.key === FAVORITES_KEY || event.key === null) setFavorites(new Set(readFavorites()));
});

function toggleFavorite(id: string): void {
  const ids = new Set(favorites());
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  setFavorites(ids);
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...ids]));
  } catch {
    // The picker remains usable when storage is unavailable.
  }
}

export function ModelMenu(props: {
  chosen: string | null;
  comparing: string[];
  allowCompare: boolean;
  onPick: (id: string, shift: boolean) => void;
  onManage: () => void;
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
  const favoriteCount = () => providers().reduce((count, group) => count + group.models.filter((m) => favorites().has(m.id)).length, 0);
  const rows = createMemo(() => {
    const words = query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    return providers().flatMap(({ provider, models }) => {
      if (tab() !== null && tab() !== provider.id) return [];
      return models.filter((model) => {
        if (tab() === null && !favorites().has(model.id)) return false;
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
  onMount(() => search.focus({ preventScroll: true }));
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
            placeholder={t("Søk etter modeller")}
            spellcheck={false}
            autocomplete="off"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={onSearchKey}
          />
        </label>
        <div class="model-list" ref={list}>
          <div role="listbox" aria-label={t("Modeller")} aria-multiselectable={props.allowCompare} id={listId}>
            <For each={rows()}>{({ provider, model }) => {
              const starred = () => favorites().has(model.id);
              return <div class="model-menu-row" role="presentation">
                <button
                  type="button"
                  role="option"
                  tabindex="-1"
                  id={optionId(model.id)}
                  class="menu-item model-option"
                  classList={{ active: active() === model.id }}
                  aria-selected={selected(model.id)}
                  title={model.model === "mock" ? modelDisplayName(model) : `${model.name} (${model.model})`}
                  onPointerMove={() => setActive(model.id)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => props.onPick(model.id, event.shiftKey)}
                >
                  <ProviderIcon brand={providerBrand(provider, model)} size={14} decorative />
                  <span class="menu-name">{modelDisplayName(model)}</span>
                  <Show when={provider.localKind}><span class="model-tools">{modelAllowsTools(model, provider.localKind) ? t("Verktøy på") : t("Verktøy av")}</span></Show>
                  <span class="menu-check"><Show when={selected(model.id)}><IconCheck size={14} /></Show></span>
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
            <p class="model-none" role="status">{tab() === null && !favoriteCount()
              ? t("Ingen favoritter ennå. Bruk stjernen ved en modell for å legge den til.")
              : query().trim() ? t("Ingen modeller passer «{query}».", { query: query().trim() }) : t("Ingen modeller")}</p>
          </Show>
        </div>
        <div class="model-foot">
          <Show when={props.allowCompare && app.models.length > 1}>
            <p class="model-compare-hint">
              {props.comparing.length >= 2
                ? t("Sammenlign ({count})", { count: props.comparing.length })
                : t("Shift+klikk for å sammenligne modeller (maks 4)")}
            </p>
          </Show>
          <button type="button" class="menu-item model-manage" onClick={props.onManage}><IconSliders size={15} /><span class="menu-name">{t("Administrer modeller")}</span></button>
        </div>
      </div>
      <div class="model-providers" role="group" aria-label={t("Leverandører")}>
        <button type="button" class="menu-item model-provider" aria-pressed={tab() === null} onClick={() => showTab(null)}>
          <span class="model-provider-star" aria-hidden="true">★</span><span class="menu-name">{t("Favoritter")}</span><span class="model-count">{favoriteCount()}</span>
        </button>
        <div class="model-provider-list">
          <For each={providers()}>{({ provider, models }) => (
            <button type="button" class="menu-item model-provider" title={provider.name} aria-pressed={tab() === provider.id} onClick={() => showTab(provider.id)}>
              <ProviderIcon brand={providerBrand(provider)} size={16} decorative />
              <span class="menu-name">{provider.name}</span><span class="model-count">{models.length}</span>
            </button>
          )}</For>
        </div>
      </div>
    </div>
  );
}

export function AgentIcon(props: { driver?: DriverListing; size?: number }) {
  const brand = () => brandFromModel({ name: props.driver?.name });
  return <Show when={brand()} fallback={<IconCpu size={props.size ?? 16} />}>
    {(value) => <ProviderIcon brand={value()} size={props.size ?? 16} decorative />}
  </Show>;
}

const externalKey = (driverId: string, modelId: string) => JSON.stringify(["external", driverId, modelId]);

export function AcpModelMenu(props: {
  engineId?: string;
  modelId: string | null;
  fixedEngine: boolean;
  onPick: (engineId: string, modelId: string | null, close: boolean) => void;
  onManage: () => void;
  /** Opens the agent's setup steps in Innstillinger at the step it needs. */
  onSetup: (engineId: string, step: DriverSetupStep | null) => void;
  children: JSX.Element;
}) {
  // Built-in adapters are listed even when missing; open on one that is installed, else the empty state.
  const [tab, setTab] = createSignal<string | null>(props.engineId ?? drivers().find((driver) => driver.availability?.installed)?.id ?? null);
  const [query, setQuery] = createSignal("");
  // Only an agent that has passed all three setup steps can start a turn.
  const pickable = (driver: DriverListing) => driverUsable(driver) && (!props.fixedEngine || driver.id === props.engineId);
  const current = () => drivers().find((driver) => driver.id === tab());
  const blocked = (driver: DriverListing) => !(props.fixedEngine && driver.id !== props.engineId) && setupStep(driver) !== null;
  const unavailable = (driver: DriverListing) => {
    if (props.fixedEngine && driver.id !== props.engineId) return t("Start en ny tråd for å bruke en annen agent.");
    switch (setupStep(driver)) {
      case 1: return t("CLI-en er ikke installert ennå.");
      case 2: return t("Agenten krever innlogging.");
      case 3: return t("Agenten er ikke testet og aktivert ennå.");
      default: return driver.availability?.authHint ? authHintText(driver.availability.authHint) : driverStatus(driver);
    }
  };
  const status = (driver: DriverListing) => {
    switch (setupStep(driver)) {
      case 1: return t("Ikke installert");
      case 2: return t("Krever innlogging");
      case 3: return t("Ikke aktivert");
      default: return driverStatus(driver);
    }
  };
  const rows = createMemo(() => {
    const words = query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    return drivers()
      .filter((driver) => tab() === null ? pickable(driver) : driver.id === tab())
      .flatMap((driver) => (driver.availability?.models ?? [])
        .filter((model) => (tab() !== null || favorites().has(externalKey(driver.id, model.id))) &&
          words.every((word) => `${model.name} ${model.id} ${driver.name}`.toLowerCase().includes(word)))
        .map((model) => ({ driver, model })));
  });
  const selected = (driverId: string, modelId: string | null) => props.engineId === driverId && props.modelId === modelId;
  let search!: HTMLInputElement;
  onMount(() => search.focus({ preventScroll: true }));

  return (
    <div class="model-menu acp-model-menu" role="dialog" aria-label={t("Velg agent og modell")} data-testid="model-menu">
      <div class="model-extra">{props.children}</div>
      <div class="model-middle">
        <label class="model-search">
          <IconSearch size={14} />
          <input ref={search} type="search" aria-label={t("Søk etter modeller")} placeholder={t("Søk etter modeller")} autocomplete="off"
            value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
        <div class="model-list" role="group" aria-label={t("Modeller")}>
          <Show when={current()}>{(driver) =>
            <Show when={pickable(driver()) && !query().trim()}>
              <button type="button" class="menu-item model-option" aria-pressed={selected(driver().id, null)}
                onClick={() => props.onPick(driver().id, null, true)}>
                <AgentIcon driver={driver()} size={14} /><span class="menu-name">{t("Agentens standardmodell")}</span>
                <Show when={selected(driver().id, null)}><IconCheck size={14} /></Show>
              </button>
            </Show>
          }</Show>
          <For each={rows()}>{({ driver, model }) => {
            const key = externalKey(driver.id, model.id);
            const starred = () => favorites().has(key);
            return (
              <div class="model-menu-row">
                <button type="button" class="menu-item model-option" disabled={!pickable(driver)} aria-pressed={selected(driver.id, model.id)}
                  title={model.description ?? model.id} onClick={() => props.onPick(driver.id, model.id, true)}>
                  <AgentIcon driver={driver} size={14} /><span class="menu-name">{model.name}</span>
                  <Show when={selected(driver.id, model.id)}><IconCheck size={14} /></Show>
                </button>
                <button type="button" class="icon-button model-favorite" aria-label={t("Favoritt: {model}", { model: model.name })}
                  aria-pressed={starred()} onClick={() => toggleFavorite(key)}>{starred() ? "★" : "☆"}</button>
              </div>
            );
          }}</For>
          <Show when={current()}>{(driver) =>
            <Show when={!pickable(driver())}>
              <div class="acp-model-setup" role="status" data-testid="acp-model-setup">
                <p class="model-none">{unavailable(driver())}</p>
                <Show when={blocked(driver())}>
                  <button type="button" class="btn btn-small btn-primary" onClick={() => props.onSetup(driver().id, setupStep(driver()))}>
                    {t("Sett opp {name}", { name: driver().name })}
                  </button>
                </Show>
              </div>
            </Show>
          }</Show>
          <Show when={query().trim() && !rows().length}><p class="model-none" role="status">{t("Ingen modeller passer «{query}».", { query: query().trim() })}</p></Show>
          <Show when={tab() === null && !query().trim() && !rows().length && drivers().some(pickable)}>
            <p class="model-none">{t("Ingen favoritter ennå. Bruk stjernen ved en modell for å legge den til.")}</p>
          </Show>
          {/* Nothing to pick yet: say so where the models would be, with the way to the agent settings. */}
          <Show when={tab() === null && !query().trim() && !drivers().some(pickable)}>
            <div class="acp-model-empty" role="status" data-testid="acp-model-empty">
              {/* The built-in adapters are always listed, so this means none of them is installed. */}
              <Show when={!drivers().some((driver) => driver.availability?.installed)}><p class="model-none">{t("Ingen eksterne agenter funnet.")}</p></Show>
              <button type="button" class="btn btn-small btn-primary" onClick={props.onManage}>{t("Sett opp agenter i Innstillinger")}</button>
            </div>
          </Show>
        </div>
        <div class="model-foot">
          <button type="button" class="menu-item model-manage" onClick={props.onManage}>
            <IconSliders size={15} /><span class="menu-name">{t("Sett opp agenter i Innstillinger")}</span>
          </button>
        </div>
      </div>
      <div class="model-providers" role="group" aria-label={t("Agenter")}>
        <button type="button" class="menu-item model-provider" aria-pressed={tab() === null} onClick={() => setTab(null)}>
          <span class="model-provider-star" aria-hidden="true">★</span><span class="menu-name">{t("Favoritter")}</span>
        </button>
        <div class="model-provider-list">
          <For each={drivers()}>{(driver) =>
            <button type="button" class="menu-item model-provider acp-model-driver" aria-pressed={tab() === driver.id}
              data-setup-step={setupStep(driver) ?? undefined}
              onClick={() => {
                // An agent that is not set up opens its setup at the step it needs.
                if (blocked(driver)) return props.onSetup(driver.id, setupStep(driver));
                setTab(driver.id);
                setQuery("");
                if (pickable(driver) && props.engineId !== driver.id) props.onPick(driver.id, null, false);
              }}>
              <AgentIcon driver={driver} /><span class="menu-stack">
                <span class="menu-name">{driver.name}</span>
                <span class="muted acp-status" data-state={setupStep(driver) === null ? driver.availability?.authState : setupStep(driver) === 2 ? "needs-auth" : undefined}>{status(driver)}</span>
              </span>
            </button>
          }</For>
        </div>
      </div>
    </div>
  );
}
