import assert from "node:assert/strict";
import { test } from "node:test";

// The module reads localStorage when it loads: give it an isolated, in-memory one first.
const stored = new Map<string, string>([["ad-favorite-models", JSON.stringify(["m-start", 42])]]);
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  },
});
const favorites = await import("../src/state/favorite-models.ts");
const {
  favoriteModels, isFavoriteModel, resolveDirectFavoriteModels, toggleFavoriteModel,
} = favorites;

test("favoritter leses fra lagringen og ugyldige verdier hoppes over", () => {
  assert.deepEqual([...favoriteModels()], ["m-start"]);
  assert.equal(isFavoriteModel("m-start"), true);
});

test("en stjerne legges til og fjernes, og lagres under samme nøkkel", () => {
  toggleFavoriteModel("m-a");
  assert.equal(isFavoriteModel("m-a"), true);
  assert.deepEqual(JSON.parse(stored.get("ad-favorite-models")!), ["m-start", "m-a"]);
  toggleFavoriteModel("m-a");
  toggleFavoriteModel("m-start");
  assert.equal(isFavoriteModel("m-a"), false);
  assert.deepEqual([...favoriteModels()], []);
  assert.deepEqual(JSON.parse(stored.get("ad-favorite-models")!), []);
});

test("Direct API-favoritter beholder stjernerekkefølgen og hopper over slettede modeller", () => {
  const models = [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }];
  const shown = resolveDirectFavoriteModels(models, ["c", "deleted", "a", JSON.stringify(["external", "codex", "a"])]);
  assert.deepEqual(shown.map((model) => model.id), ["c", "a"]);
});

test("uten favoritter er listene tomme, så linjen i meldingsfeltet vises ikke", () => {
  assert.deepEqual(resolveDirectFavoriteModels([{ id: "a" }], []), []);
  assert.deepEqual(resolveDirectFavoriteModels([{ id: "a" }], favoriteModels()), []);
});
