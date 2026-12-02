import assert from "node:assert/strict";
import { test } from "node:test";
import type { DriverAvailability, DriverListing, DriverModelInfo } from "../../shared/protocol.ts";
import { projectExternalDefault } from "../src/state/acp-project-defaults.ts";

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
  externalFavoriteKey, favoriteModels, isFavoriteModel, parseExternalFavoriteKey,
  resolveAcpFavoriteModels, resolveDirectFavoriteModels, toggleFavoriteModel,
} = favorites;

const capabilities = {
  streaming: true, thinking: false, planMode: false, steer: false,
  resumeSession: false, mcpForwarding: false, multiModel: true,
};

function driver(id: string, models: DriverModelInfo[], ready = true): Pick<DriverListing, "id" | "availability"> {
  const availability: DriverAvailability = {
    id, kind: "acp", name: id, installed: ready, authState: ready ? "ready" : "not-installed",
    models, capabilities, checkedAt: 0,
  };
  return { id, availability };
}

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

test("agentnøkler går fram og tilbake, og andre nøkler er ikke agentnøkler", () => {
  const key = externalFavoriteKey("claude-code", "opus/1m");
  assert.equal(key, JSON.stringify(["external", "claude-code", "opus/1m"]));
  assert.deepEqual(parseExternalFavoriteKey(key), { driverId: "claude-code", modelId: "opus/1m" });
  assert.equal(parseExternalFavoriteKey("m-a"), null);
  assert.equal(parseExternalFavoriteKey("[not json"), null);
  assert.equal(parseExternalFavoriteKey(JSON.stringify(["other", "a", "b"])), null);
  assert.equal(parseExternalFavoriteKey(JSON.stringify(["external", "a"])), null);
});

test("Direct API-favoritter beholder stjernerekkefølgen og hopper over slettede modeller", () => {
  const models = [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }];
  const shown = resolveDirectFavoriteModels(models, ["c", "deleted", "a", externalFavoriteKey("codex", "a")]);
  assert.deepEqual(shown.map((model) => model.id), ["c", "a"]);
});

test("ACP-favoritter tar bare med brukbare agenter og modeller de fortsatt har", () => {
  const claude = driver("claude-code", [{ id: "opus", name: "Opus" }, { id: "sonnet", name: "Sonnet" }]);
  const codex = driver("codex", [{ id: "gpt", name: "GPT" }]);
  const missing = driver("gemini", [{ id: "pro", name: "Pro" }], false);
  const disabled = new Set(["codex"]);
  const usable = (item: Pick<DriverListing, "id" | "availability">) =>
    item.availability?.installed === true && item.availability.authState === "ready" && !disabled.has(item.id);
  const keys = [
    externalFavoriteKey("claude-code", "sonnet"),
    "direct-model",
    externalFavoriteKey("codex", "gpt"),
    externalFavoriteKey("gemini", "pro"),
    externalFavoriteKey("claude-code", "gone"),
    externalFavoriteKey("unknown", "x"),
    externalFavoriteKey("claude-code", "opus"),
  ];
  const shown = resolveAcpFavoriteModels([claude, codex, missing], keys, usable);
  assert.deepEqual(shown.map(({ driver, model }) => `${driver.id}/${model.id}`), ["claude-code/sonnet", "claude-code/opus"]);
  assert.equal(shown[0].key, keys[0]);
  disabled.clear();
  assert.deepEqual(resolveAcpFavoriteModels([claude, codex, missing], keys, usable).map(({ model }) => model.id), ["sonnet", "gpt", "opus"]);
});

test("uten favoritter er listene tomme, så linjen i meldingsfeltet vises ikke", () => {
  assert.deepEqual(resolveDirectFavoriteModels([{ id: "a" }], []), []);
  assert.deepEqual(resolveAcpFavoriteModels([driver("codex", [{ id: "gpt", name: "GPT" }])], [], () => true), []);
  assert.deepEqual(resolveDirectFavoriteModels([{ id: "a" }], favoriteModels()), []);
});

test("prosjektets ACP-agent brukes når den er klar, ellers sist brukte agent", () => {
  const claude = driver("claude-code", [{ id: "opus", name: "Opus" }]);
  const pi = driver("pi", []);
  const fallback = { engineId: "codex", modelId: "gpt" };
  const project = { defaultAcpEngineId: "claude-code", defaultAcpModelId: "opus" };

  assert.deepEqual(projectExternalDefault(project, [claude, pi], fallback), { engineId: "claude-code", modelId: "opus" });
  // The agent is not usable (not installed, not activated or gone): the last agent is used.
  assert.deepEqual(projectExternalDefault(project, [pi], fallback), fallback);
  assert.equal(projectExternalDefault(project, [], undefined), undefined);
  // No project default.
  assert.deepEqual(projectExternalDefault({ defaultAcpEngineId: null, defaultAcpModelId: null }, [claude], fallback), fallback);
  assert.deepEqual(projectExternalDefault(undefined, [claude], fallback), fallback);
  assert.deepEqual(projectExternalDefault(null, [claude], undefined), undefined);
  // The agent's own default model, and a model the agent no longer lists.
  assert.deepEqual(projectExternalDefault({ defaultAcpEngineId: "claude-code" }, [claude], fallback), { engineId: "claude-code", modelId: null });
  assert.deepEqual(projectExternalDefault({ defaultAcpEngineId: "claude-code", defaultAcpModelId: "gone" }, [claude], fallback), { engineId: "claude-code", modelId: null });
  // An agent that lists no models yet keeps the saved model.
  assert.deepEqual(projectExternalDefault({ defaultAcpEngineId: "pi", defaultAcpModelId: "local/qwen" }, [pi], fallback), { engineId: "pi", modelId: "local/qwen" });
});
