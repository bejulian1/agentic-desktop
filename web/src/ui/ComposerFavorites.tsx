// The composer's favourite bar: one click switches to a starred model. Direct API threads show the
// starred Direct API models; ACP threads show the starred models of agents that can take a turn
// (only the thread's own agent once the thread exists). With no favourites nothing is rendered, so
// the composer looks exactly as before.
import { createMemo, For, Show } from "solid-js";
import { t } from "../lib/i18n";
import { app, modelDisplayName } from "../state/app";
import { favoriteModels, resolveAcpFavoriteModels, resolveDirectFavoriteModels } from "../state/favorite-models";
import { drivers, driverUsable } from "../state/workspace-kind";
import { AgentIcon } from "./ModelMenu";
import { ProviderGlyph, providerFamily } from "./ProviderGlyph";
import "../styles/composer-favorites.css";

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

  return (
    <Show when={count() > 0}>
      <div class="composer-favorites" role="group" aria-label={t("Favorittmodeller")} data-testid="composer-favorites">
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
      </div>
    </Show>
  );
}
