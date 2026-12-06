import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { childEnv } from "../src/env.ts";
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

test("gh receives proxy and CA settings after the app scrubs known credential values", async t => {
  const bin = tempDir(t);
  const h = await startHarness(t);
  const credential = "synth-proxy-credential";
  const network = {
    HTTPS_PROXY: "http://secure.example.test:80", HTTP_PROXY: "http://proxy.example.test:80",
    NO_PROXY: "localhost", ALL_PROXY: "socks5://proxy.example.test:1080",
    https_proxy: "http://secure2.example.test:80", http_proxy: "http://proxy2.example.test:80",
    no_proxy: "127.0.0.1", all_proxy: "socks5://proxy2.example.test:1080",
    SSL_CERT_FILE: "/fixture/ca.pem", SSL_CERT_DIR: "/fixture/certs",
  };
  const originalEnv = process.env;
  process.env = { ...originalEnv, PATH: bin + ":" + originalEnv.PATH, ...network };
  t.after(() => { process.env = originalEnv; });
  const gh = path.join(bin, "gh");
  writeFileSync(gh, "#!/bin/sh\nenv > \"$0.result\"\necho 'Logged in to github.com account fixture'\n", { mode: 0o700 });
  await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Fixture", baseUrl: "http://127.0.0.1:9/v1", apiKey: credential });
  assert.equal((await h.api("GET", "/api/github/cli")).state, "signed-in");
  const captured = () => Object.fromEntries(readFileSync(gh + ".result", "utf8").trimEnd().split("\n").map(line => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  const first = captured();
  for (const [name, value] of Object.entries(network)) assert.equal(first[name], value, name);
  process.env.HTTPS_PROXY = `http://fixture:${credential}@secure.example.test:80`;
  process.env.SSL_CERT_FILE = credential;
  await h.api("GET", "/api/github/cli");
  const second = captured();
  assert.equal(second.HTTPS_PROXY, undefined);
  assert.equal(second.SSL_CERT_FILE, undefined);
  assert.equal(second.SSL_CERT_DIR, network.SSL_CERT_DIR);
});

test("substring scrubbing preserves essential environment values but honors configured credential names", t => {
  const essential = ["PATH", "HOME", "USER", "SHELL", "TERM", "LANG", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "DBUS_SESSION_BUS_ADDRESS"];
  const secret = "synth-path-fragment";
  const fixtures = Object.fromEntries(essential.map(name => [name, `/prefix/${secret}/${name}`]));
  const originalEnv = process.env;
  process.env = { ...originalEnv, ...fixtures, LC_FIXTURE: `/prefix/${secret}/locale` };
  t.after(() => { process.env = originalEnv; });
  const scrubbed = childEnv({ names: ["XDG_CONFIG_HOME"], values: [secret] });
  for (const name of essential) assert.equal(scrubbed[name], name === "XDG_CONFIG_HOME" ? undefined : fixtures[name], name);
  assert.equal(scrubbed.LC_FIXTURE, undefined);
});
