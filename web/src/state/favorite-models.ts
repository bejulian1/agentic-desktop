// Starred models, shared by the model menus and the composer's favourite bar. A Direct API
// favourite is the model's id; an agent model is externalFavoriteKey(driver, model). The list is
// kept in localStorage under the same key as before, so existing stars carry over.
import { createSignal } from "solid-js";
import type { DriverListing, DriverModelInfo, ModelConfig } from "../../../shared/protocol.ts";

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

export const externalFavoriteKey = (driverId: string, modelId: string): string => JSON.stringify(["external", driverId, modelId]);

export function parseExternalFavoriteKey(key: string): { driverId: string; modelId: string } | null {
  if (!key.startsWith("[")) return null;
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts) && parts.length === 3 && parts[0] === "external" && typeof parts[1] === "string" && typeof parts[2] === "string") {
      return { driverId: parts[1], modelId: parts[2] };
    }
  } catch {
    // Not an agent key.
  }
  return null;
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

export interface AcpFavorite<D extends Pick<DriverListing, "id" | "availability"> = DriverListing> {
  key: string;
  driver: D;
  model: DriverModelInfo;
}

/** Starred agent models whose agent can take a turn (usable) and still lists the model. */
export function resolveAcpFavoriteModels<D extends Pick<DriverListing, "id" | "availability">>(
  drivers: readonly D[],
  favorites: Iterable<string>,
  usable: (driver: D) => boolean,
): Array<AcpFavorite<D>> {
  const byId = new Map(drivers.map((driver) => [driver.id, driver]));
  const out: Array<AcpFavorite<D>> = [];
  for (const key of favorites) {
    const parsed = parseExternalFavoriteKey(key);
    const driver = parsed ? byId.get(parsed.driverId) : undefined;
    if (!parsed || !driver || !usable(driver)) continue;
    const model = driver.availability?.models.find((item) => item.id === parsed.modelId);
    if (model) out.push({ key, driver, model });
  }
  return out;
}
