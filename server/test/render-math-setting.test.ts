// v1.6: Innstillinger → Utseende → Vis matematikk (LaTeX). On by default (the field is left out),
// saved in SQLite when turned off, checked in PATCH /api/settings, and reset with null.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../src/db.ts";
import { startHarness, tempDir } from "./helpers.ts";

const JSON_HEADERS = { "content-type": "application/json" };

test("Vis matematikk: off is saved in SQLite and outlives a restart, and on is the default", (t) => {
  const dir = tempDir(t);
  const first = new Store(dir);
  assert.equal(first.settings().renderMath, undefined, "on by default: nothing stored");
  assert.equal(first.updateSettings({ renderMath: false }).renderMath, false);
  first.close();
  const again = new Store(dir);
  t.after(() => again.close());
  assert.equal(again.settings().renderMath, false, "read back from the database");
  assert.equal(again.updateSettings({ renderMath: undefined }).renderMath, undefined, "back on");
});

test("Vis matematikk: PATCH /api/settings saves, refuses non-booleans and resets with null", async (t) => {
  const h = await startHarness(t);
  assert.equal((await h.api("GET", "/api/bootstrap")).settings.renderMath, undefined);
  assert.equal((await h.api("PATCH", "/api/settings", { renderMath: false })).renderMath, false);
  assert.equal((await h.api("GET", "/api/bootstrap")).settings.renderMath, false);
  for (const value of ["nei", 0, 1, {}, []]) {
    const res = await h.raw("PATCH", "/api/settings", { headers: JSON_HEADERS, body: JSON.stringify({ renderMath: value }) });
    assert.equal(res.status, 400, JSON.stringify(value));
  }
  assert.equal((await h.api("GET", "/api/bootstrap")).settings.renderMath, false, "a refused value changes nothing");
  assert.equal((await h.api("PATCH", "/api/settings", { renderMath: true })).renderMath, true);
  assert.equal((await h.api("PATCH", "/api/settings", { renderMath: null })).renderMath, undefined, "null goes back to the default");
});
