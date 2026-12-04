// Starred model IDs shared by the model menu and composer, in the order they were starred.
import { createSignal } from "solid-js";
import type { ModelConfig } from "../../../shared/protocol.ts";

export const FAVORITES_KEY = "ad-favorite-models";

function readFavorites(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const [favorites, setFavorites] = createSignal<ReadonlySet<string>>(new Set(readFavorites()));
/** The starred keys, in the order they were starred. */
export const favoriteModels = favorites;

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === FAVORITES_KEY || event.key === null) setFavorites(new Set(readFavorites()));
  });
}

export const isFavoriteModel = (key: string): boolean => favorites().has(key);

export function toggleFavoriteModel(key: string): void {
  const ids = new Set(favorites());
  if (ids.has(key)) ids.delete(key);
  else ids.add(key);
  setFavorites(ids);
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...ids]));
  } catch {
    // The picker remains usable when storage is unavailable.
  }
}

/** Starred Direct API models that still exist, in the order they were starred. */
export function resolveDirectFavoriteModels<M extends Pick<ModelConfig, "id">>(models: readonly M[], favorites: Iterable<string>): M[] {
  const byId = new Map(models.map((model) => [model.id, model]));
  const out: M[] = [];
  for (const key of favorites) {
    const model = byId.get(key);
    if (model) out.push(model);
  }
  return out;
}
