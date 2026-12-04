import assert from "node:assert/strict";
import { test } from "node:test";
import type { RegenerateTitleResult } from "../../shared/protocol.ts";
import { deriveSmartTitle } from "../src/agent/title.ts";
import { httpError, openaiText, sse, startFakeLlm, type FakeLlm } from "./fake-llm.ts";
import { startHarness, type Harness } from "./helpers.ts";

async function fakeModel(h: Harness, llm: FakeLlm, name: string): Promise<string> {
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name, baseUrl: `${llm.url}/v1`, apiKey: "test-key" });
  return (await h.api("POST", "/api/models", { providerId: provider.id, name, model: name.toLowerCase(), contextWindow: 100_000 })).id;
}

const say = (h: Harness, threadId: string, role: "user" | "assistant", text: string) =>
  h.app.store.appendMessage(threadId, { role, content: [{ type: "text", text }] });

const regenerate = (h: Harness, threadId: string) => h.api<RegenerateTitleResult>("POST", `/api/threads/${threadId}/regenerate-title`);

test("deriveSmartTitle skips code, paths and commands and keeps the first plain sentence", () => {
  assert.equal(deriveSmartTitle([{ role: "user", text: "```ts\nconst x = 1;\n```\n$ npm test\n/home/user/project/src/app.ts\nKan du fikse innloggingsfeilen i appen? Den krasjer." }]),
    "Fikse innloggingsfeilen i appen");
  assert.equal(deriveSmartTitle([{ role: "user", text: "Please add dark mode support to the settings page and the sidebar component of the application" }]).length <= 72, true);
  assert.equal(deriveSmartTitle([{ role: "user", text: "```\nonly code\n```" }, { role: "assistant", text: "Oppsummering av endringene i byggeskriptet." }]),
    "Oppsummering av endringene i byggeskriptet");
  assert.equal(deriveSmartTitle([]), "Ny tråd");
});

test("POST /api/threads/:id/regenerate-title: local title with only the demo model, 400 on an empty thread, 404 on an unknown one", async (t) => {
  const h = await startHarness(t);
  const ws = await h.socket();
  const project = await h.project();
  const thread = await h.thread(project.id);
  await assert.rejects(regenerate(h, thread.id), { status: 400, body: { error: "Tråden har ingen meldinger ennå" } });
  await assert.rejects(regenerate(h, "missing"), { status: 404 });
  say(h, thread.id, "user", "```bash\nnpm run build\n```\nKan du rydde opp i testoppsettet for serveren?");
  say(h, thread.id, "assistant", "Ja, jeg har ryddet.");
  const result = await regenerate(h, thread.id);
  assert.deepEqual(result, { title: "Rydde opp i testoppsettet for serveren", source: "local" });
  assert.equal(h.app.store.thread(thread.id)!.title, result.title);
  await ws.waitFor((m) => m.type === "thread.changed" && m.thread.id === thread.id && m.thread.title === result.title);
});

test("regenerate-title asks a real Direct API model once and cleans its answer; an error falls back to the local title", async (t) => {
  const h = await startHarness(t);
  const llm = await startFakeLlm(t);
  const modelId = await fakeModel(h, llm, "Tittel");
  const project = await h.project();
  const thread = await h.thread(project.id, "code", modelId);
  say(h, thread.id, "user", "Jeg trenger hjelp med å sette opp CI for prosjektet");
  say(h, thread.id, "assistant", "Her er en arbeidsflyt for GitHub Actions.");
  llm.reply(sse(openaiText("\"Oppsett av CI med GitHub Actions.\"")));
  const result = await regenerate(h, thread.id);
  assert.deepEqual(result, { title: "Oppsett av CI med GitHub Actions", source: "model" });
  assert.equal(llm.requests.length, 1);
  const body = llm.requests[0].body;
  assert.equal(body.tools, undefined, "no tools");
  assert.match(JSON.stringify(body.messages), /concise title of 3 to 7 words/);
  assert.match(JSON.stringify(body.messages), /sette opp CI for prosjektet/);
  assert.ok(!JSON.stringify(body).includes("test-key"));

  llm.always(httpError(400, { error: { message: "bad" } }));
  const fallback = await regenerate(h, thread.id);
  assert.equal(fallback.source, "local");
  assert.equal(fallback.title, "Sette opp CI for prosjektet");
});
