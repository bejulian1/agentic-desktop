import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { MemoryKeyring } from "../src/keyring.ts";
import { anthropicEvents, openaiChunk, openaiText, openaiToolCall, sse, startFakeLlm, type FakeLlm } from "./fake-llm.ts";
import { ofType, startHarness, tempDir, until, type Harness } from "./helpers.ts";

async function addModel(h: Harness, llm: FakeLlm, providerName: string, name: string, model: string, contextWindow = 50_000) {
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: providerName, baseUrl: `${llm.url}/v1`, apiKey: "test-only" });
  return h.api("POST", "/api/models", { providerId: provider.id, name, model, contextWindow });
}

async function setup(t: TestContext, mode: "ask" | "full" = "full", contextWindow?: number) {
  const h = await startHarness(t, { localWorkspace: true, homeDir: tempDir(t) });
  const project = await h.project(undefined, { permissionMode: mode });
  const coordinator = await startFakeLlm(t);
  const helper = await startFakeLlm(t);
  const source = await addModel(h, coordinator, "Kilde", "Første modell", "source", contextWindow);
  const target = await addModel(h, helper, "Mål", "Andre modell", "target");
  const thread = await h.thread(project.id, "code", source.id);
  return { h, project, coordinator, helper, source, target, thread };
}

for (const action of ["allow", "deny", "stop", "change", "rotate", "steer"] as const) {
  test(`delegering på tvers av leverandører: ${action}`, async (t) => {
    const { h, project, coordinator, helper, target, thread } = await setup(t, action === "allow" ? "ask" : "full");
    await h.api("PATCH", `/api/threads/${thread.id}`, { title: "PRIVAT-TITTEL-FRA-BRUKERMELDING" });
    const socket = await h.socket();
    socket.send({ type: "thread.subscribe", threadId: thread.id, afterSeq: 0 });
    coordinator.reply(sse(openaiToolCall("thread_create", { title: "Hjelper", task: "Se på testene", model: "andre modell" }, "create")));
    coordinator.reply(sse(openaiText("Koordinator ferdig")));
    helper.reply(sse(openaiText("Hjelper ferdig")));
    await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "Be en hjelper gjennomgå testene" });
    const { envelope } = await socket.waitFor((message) => message.type === "thread.event" && message.envelope.event.type === "approval.requested") as any;
    const approval = envelope.event;
    assert.equal(approval.canAllowAlways, false);
    assert.match(approval.title, /Mål/);
    assert.match(approval.detail, /Andre modell.+prosjektkonteksten/s);
    assert.equal(helper.requests.length, 0);
    if (action === "stop") await h.api("POST", `/api/threads/${thread.id}/stop`);
    else {
      if (action === "rotate") await h.api("PATCH", `/api/providers/${target.providerId}`, { apiKey: "synth-helper-second" });
      if (action === "change") await h.api("PATCH", `/api/models/${target.id}`, { model: "new-destination" });
      if (action === "steer") await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "Ikke deleger", steer: true });
      await h.api("POST", `/api/approvals/${approval.approvalId}`, { decision: action === "deny" ? "deny" : "allow" });
    }
    const events = await h.finished(thread.id);
    const spawned = ofType(events, "thread.spawned");
    if (action !== "allow") {
      assert.equal(spawned.length, 0);
      assert.equal(helper.requests.length, 0);
      assert.equal(ofType(events, "tool.finished")[0].status, action === "stop" ? "cancelled" : (action === "change" || action === "rotate") ? "error" : "denied");
      if (action === "steer") assert.match(coordinator.requests[1].body.messages.at(-1).content, /Ikke deleger/);
      return;
    }
    assert.equal(spawned.length, 1);
    const child = h.app.store.thread(spawned[0].childThreadId)!;
    assert.equal(child.projectId, project.id);
    assert.equal(child.permissionCap, "ask");
    assert.equal(child.parentThreadId, thread.id);
    assert.equal(spawned[0].model?.providerName, "Mål");
    await h.finished(child.id);
    assert.equal(helper.requests[0].body.model, "target");
    const prompt = JSON.stringify(helper.requests[0].body.messages);
    assert.ok(prompt.includes(`tråd-id: ${thread.id}`));
    assert.ok(!prompt.includes("PRIVAT-TITTEL-FRA-BRUKERMELDING"));
    assert.ok(!prompt.includes("Be en hjelper gjennomgå testene"));
  });
}

test("modellsøk paginerer gyldig JSON i liten kontekst, uten tilgang utenfor prosjektet", async (t) => {
  const { h, project, source, target, thread, coordinator } = await setup(t, "full", 1000);
  const name = "Filter ".padEnd(210, "ø");
  for (const index of Array.from({ length: 13 }, (_, index) => index)) await h.api("POST", "/api/models", { providerId: target.providerId, name: `${name}${index}`, model: "samme-navn".repeat(20), contextWindow: 2000 });
  let offset = 0;
  const found = new Set<string>();
  coordinator.always((req, res) => {
    const results = req.body.messages.filter((message: any) => message.role === "tool");
    if (results.length) {
      const page = JSON.parse(results.at(-1).content);
      for (const entry of page.models) found.add(entry.id);
      if (page.nextOffset === null) return sse(openaiText("Ferdig"))(req, res);
      offset = page.nextOffset;
    }
    return sse(openaiToolCall("thread_models", { query: "Filter", offset }, `models-${offset}`))(req, res);
  });
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "List opp modeller" });
  const events = await h.finished(thread.id);
  assert.equal(found.size, 13);
  assert.ok(ofType(events, "tool.finished").every(({ result }) => result!.length <= 2000));
  assert.equal(h.app.runner.toolNames("code", project).includes("thread_models"), true);
  assert.equal(h.app.runner.toolNames("code", undefined).includes("thread_models"), false);
  assert.equal(h.app.runner.toolNames("chat", undefined).includes("thread_models"), false);
  const plan = { ...h.app.store.thread(thread.id)!, planMode: true, modelId: source.id };
  assert.equal(h.app.runner.toolDefs(plan, project, []).some((tool) => tool.name === "thread_create"), false);
});

test("et implisitt modellvalg arver den pågående kjøringen selv om standarden byttes", async (t) => {
  const { h, project, coordinator, helper, source, target } = await setup(t);
  await h.api("PATCH", "/api/settings", { defaultModelId: source.id });
  const thread = await h.thread(project.id);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  coordinator.reply(async (req, res) => {
    await gate;
    await sse(openaiToolCall("thread_create", { title: "Hjelper", task: "Test" }, "inherit"))(req, res);
  });
  coordinator.always(sse(openaiText("Ferdig")));
  helper.always(sse(openaiText("Feil leverandør")));
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "Deleger" });
  try {
    await until(() => coordinator.requests.length > 0, "første modellkall");
    await h.api("PATCH", "/api/settings", { defaultModelId: target.id });
  } finally { release(); }
  const events = await h.finished(thread.id);
  const spawned = ofType(events, "thread.spawned")[0];
  assert.equal(spawned.model?.modelId, source.id);
  await h.finished(spawned.childThreadId);
  assert.equal(helper.requests.length, 0);
});

test("the next step in a live run uses a rotated key and drops the old account's private state", async t => {
  const { h, coordinator, source, thread } = await setup(t);
  const gate = Promise.withResolvers<void>();
  coordinator.reply(async (req, res) => {
    await gate.promise;
    await sse(openaiChunk({ reasoning_content: "old-private-reason" }) + openaiToolCall("thread_models", {}))(req, res);
  });
  coordinator.reply(sse(openaiText("done")));
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "list models" });
  try {
    await until(() => coordinator.requests.length > 0, "first step");
    await h.api("PATCH", `/api/providers/${source.providerId}`, { apiKey: "synth-rotated-key" });
  } finally { gate.resolve(); }
  await h.finished(thread.id);
  assert.equal(coordinator.requests[1].headers.authorization, "Bearer synth-rotated-key");
  assert.doesNotMatch(JSON.stringify(coordinator.requests[1].body.messages), /old-private-reason/);
  assert.match(JSON.stringify(coordinator.requests[1].body.messages), /thread_models/);
});

test("OpenAI-compatible reasoning finishes before the answer in events and stored blocks", async t => {
  const h = await startHarness(t);
  const upstream = await startFakeLlm(t);
  const provider = await h.api("POST", "/api/providers", {
    kind: "openai-compatible", name: "Fixture", baseUrl: upstream.url, apiKey: "synth-key-alpha-1234",
  });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, model: "fixture", name: "Fixture", contextWindow: 50_000 });
  const thread = await h.thread(null, "chat", model.id);
  upstream.reply(sse(openaiChunk({ reasoning_content: "Notes" }) + openaiText("Answer.")));
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "hello" });
  const events = await h.finished(thread.id);
  const deltas = events.filter(event => event.type === "thinking.delta" || event.type === "text.delta");
  assert.deepEqual(deltas.map(delta => [delta.type, delta.text]), [["thinking.delta", "Notes"], ["text.delta", "Answer."]]);
  const blocks = h.app.store.messages(thread.id).find(message => message.role === "assistant")!.content;
  assert.deepEqual(blocks.map(block => block.type), ["thinking", "text"]);
  assert.ok(blocks[0].type === "thinking" && blocks[0].text === "Notes" && blocks[0].field === "reasoning_content");
});

for (const kind of ["anthropic", "openai-compatible"] as const) {
  test(`${kind} private history survives an unchanged server restart and is stripped after external key rotation`, async t => {
    const keyring = new MemoryKeyring();
    const options = { dataDir: tempDir(t), keyring };
    const upstream = await startFakeLlm(t);
    const apiKey = "synth-key-before-restart";
    const initial = await startHarness(t, options);
    const provider = await initial.api("POST", "/api/providers", { kind, name: "Fixture", baseUrl: upstream.url, apiKey });
    const model = await initial.api("POST", "/api/models", { providerId: provider.id, model: "fixture", name: "Fixture", contextWindow: 50_000 });
    const thread = await initial.thread(null, "chat", model.id);
    const url = `/api/threads/${thread.id}/messages`;
    const firstThought = "prior private reasoning";
    const signature = "fixture-signed-thinking";
    const providerMarker = "fixture-provider-history";
    const privateMarkers = kind === "anthropic" ? [firstThought, signature, providerMarker] : [firstThought, "reasoning_content"];
    const turn = (thinking: string) => sse(kind === "openai-compatible"
      ? openaiChunk({ reasoning_content: thinking }) + openaiText("Shared answer.")
      : anthropicEvents([
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking } },
        { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "server_tool_use", id: "fixture-search", name: "web_search", input: { query: providerMarker } } },
        { type: "content_block_stop", index: 1 },
        { type: "content_block_start", index: 2, content_block: { type: "text", text: "Shared answer." } },
        { type: "content_block_stop", index: 2 },
        { type: "message_stop" },
      ]));
    function generation(h: Harness): number {
      const thinking = h.app.store.messages(thread.id).at(-1)?.content.find(block => block.type === "thinking");
      assert.ok(thinking?.type === "thinking" && thinking.provenance);
      return thinking.provenance.credentialGeneration;
    }
    upstream.reply(turn(firstThought));
    await initial.api("POST", url, { text: "First turn" });
    await initial.finished(thread.id);
    const originalGeneration = generation(initial);
    await initial.api("PATCH", `/api/providers/${provider.id}`, { apiKey });
    await initial.app.close();

    const same = await startHarness(t, options);
    upstream.reply(turn("unchanged private reasoning"));
    await same.api("POST", url, { text: "Same account" });
    await same.finished(thread.id, 2);
    assert.equal(generation(same), originalGeneration);
    const replayed = JSON.stringify(upstream.requests[1].body.messages);
    for (const marker of privateMarkers) assert.ok(replayed.includes(marker), marker);
    await same.app.close();

    await keyring.store(provider.id, "Fixture", "synth-key-after-restart");
    const rotated = await startHarness(t, options);
    upstream.reply(turn("rotated private reasoning"));
    await rotated.api("POST", url, { text: "Changed account" });
    await rotated.finished(thread.id, 3);
    assert.ok(generation(rotated) > originalGeneration);
    const request = upstream.requests[2];
    assert.equal(request.headers[kind === "anthropic" ? "x-api-key" : "authorization"],
      kind === "anthropic" ? "synth-key-after-restart" : "Bearer synth-key-after-restart");
    const stripped = JSON.stringify(request.body.messages);
    for (const marker of [...privateMarkers, "unchanged private reasoning"]) assert.ok(!stripped.includes(marker), marker);
    assert.match(stripped, /Shared answer/);
    await rotated.app.close();
  });
}

for (const kind of ["openai-compatible", "anthropic"] as const) {
  test(`reflected credentials split across ${kind} events are absent from WebSocket and durable history`, async t => {
    const h = await startHarness(t);
    const upstream = await startFakeLlm(t);
    const apiKey = "synth-private-account-1234";
    const head = apiKey.slice(0, 9), tail = apiKey.slice(9);
    const provider = await h.api("POST", "/api/providers", { kind, name: "Fixture", baseUrl: upstream.url, apiKey });
    const model = await h.api("POST", "/api/models", { providerId: provider.id, model: "fixture", name: "Fixture", contextWindow: 50_000 });
    const thread = await h.thread(null, "chat", model.id);
    const socket = await h.socket();
    socket.send({ type: "thread.subscribe", threadId: thread.id, afterSeq: 0 });
    upstream.reply(sse(kind === "anthropic" ? anthropicEvents([
      { type: "content_block_start", index: 0, content_block: { type: "text", text: head.slice(0, 4) } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: head.slice(4) } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: tail } },
      { type: "content_block_stop", index: 1 },
      { type: "message_stop" },
    ]) : openaiChunk({ content: head }) + openaiText(tail)));
    await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "hello" });
    const events = await h.finished(thread.id);
    await socket.waitFor(m => m.type === "thread.event" && m.envelope.event.type === "run.finished");
    const live = socket.received.flatMap(m => m.type === "thread.event" && m.envelope.event.type === "text.delta" ? [m.envelope.event.text] : []).join("");
    const persisted = ofType(events, "text.delta").map(p => p.text).join("");
    assert.equal(live, persisted);
    assert.equal(live, "[skjult]");
    assert.ok(!JSON.stringify(h.app.store.messages(thread.id)).includes(head));
  });
}
