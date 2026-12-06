import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeChromeProfile } from "./runde12-fakes.ts";
import { startHarness, tempDir } from "./helpers.ts";

test("rg, checkpoint git, gh and cookie secret-tool receive the app's scrubbed environment", async t => {
  const home = tempDir(t);
  const bin = tempDir(t);
  const h = await startHarness(t, { homeDir: home });
  const project = await h.project();
  const thread = await h.thread(project.id);
  const previous = process.env.PATH;
  const originalEnv = process.env;
  process.env = { ...originalEnv, PATH: bin + ":" + previous, COLOR_PROFILE: "synth-environment-value", LC_FIXTURE: "synth-environment-value", LC_COMPOSITE: "prefix/synth-environment-value/suffix" };
  t.after(() => { process.env = originalEnv; });
  await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Fixture", baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "COLOR_PROFILE" });
  const commands = {
    rg: "echo fixture.txt",
    git: 'echo "not a git repository" >&2; exit 128',
    gh: 'echo "Logged in to github.com account fixture"',
    "secret-tool": "echo fixture",
  };
  for (const [name, response] of Object.entries(commands)) {
    const file = path.join(bin, name);
    writeFileSync(file, `#!/bin/sh
if [ -n "$COLOR_PROFILE$LC_FIXTURE$LC_COMPOSITE" ] || [ -z "$HOME" ] || [ -z "$PATH" ]; then echo leaked; else echo clean; fi > "$0.result"
${response}
`, { mode: 0o700 });
  }
  await h.api("GET", `/api/projects/${project.id}/mentions?q=fixture`);
  await h.api("GET", "/api/github/cli");
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "hello" });
  await h.finished(thread.id);
  makeChromeProfile(home, [{ host: ".fixture.example", name: "sid", value: "fixture", version: "v11" }]);
  // A synthetic keyring response may fail decryption. The helper must still have been called.
  await h.raw("POST", "/api/browser/cookie-import", { body: JSON.stringify({ browser: "chrome", profile: "Default", sites: ["fixture.example"] }), headers: { "content-type": "application/json" } });
  for (const name of Object.keys(commands)) assert.equal(readFileSync(path.join(bin, name + ".result"), "utf8").trim(), "clean", name);
});
