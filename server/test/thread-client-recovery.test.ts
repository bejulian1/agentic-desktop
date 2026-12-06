// Exercise the actual browser state modules with an in-memory HTTP endpoint and socket.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("the client resyncs sequence gaps and same-revision overflow resets, archives legacy threads and rejects malformed JSON", async t => {
  const web = new URL("../../web/src/", import.meta.url);
  const socket = "data:text/javascript," + encodeURIComponent(`
    export const listeners = {};
    export const on = (name, handler) => listeners[name] = handler;
    export const onOpen = () => {};
    export const send = () => {};
  `);
  const app = "data:text/javascript," + encodeURIComponent("export const app={threads:{}}; export const report=e=>{throw e}; export const toast=()=>{}; export const setSettingsOpen=()=>{};");
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(web.href) && specifier.startsWith(".") && !specifier.endsWith(".ts")) {
      if (specifier === "./app") return { url: app, shortCircuit: true };
      if (specifier === "../lib/socket") return { url: socket, shortCircuit: true };
      return next(specifier + ".ts", context);
    }
    return next(specifier, context);
  } });
  t.after(() => hook.deregister());
  const { get } = await import(new URL("lib/api.ts", web).href);
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response("bad", { headers: { "content-type": "application/problem+json" } }));
  await assert.rejects(get("/fixture"), { status: 200, message: "Ugyldig JSON" });
  fetched.mock.mockImplementation(async () => new Response(null, { status: 204 }));
  assert.equal(await get("/fixture"), undefined);

  const { archiveMany } = await import(new URL("state/archive.ts", web).href);
  fetched.mock.mockImplementation(async (_url, options) => {
    assert.deepEqual(JSON.parse(String(options?.body)), { projectId: "project", archived: true });
    return Response.json({ ids: ["legacy"], running: 0 });
  });
  assert.deepEqual(await archiveMany({ projectId: "project" }, "project"), ["legacy"]);

  const { loadModel, retainModel, wireThreadEvents } = await import(new URL("state/thread-model.ts", web).href);
  const { listeners } = await import(socket);
  let seq = 1;
  let loads = 0;
  const envelope = (n: number) => ({ seq: n, threadId: "fixture", at: n, event: { type: "notice", text: "event " + n } });
  fetched.mock.mockImplementation(async url => {
    if (String(url).includes("/queue")) return Response.json({ seq, items: [] });
    loads++;
    return Response.json(Array.from({ length: seq }, (_, i) => envelope(i + 1)));
  });
  wireThreadEvents();
  const model = await loadModel("fixture", true);
  const release = retainModel(model);
  t.after(release);
  assert.equal(model.lastSeq, 1);
  seq = 3;
  listeners["thread.event"]({ envelope: envelope(3), historyRevision: 0 });
  assert.equal(model.lastSeq, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(model.lastSeq, 3);
  assert.equal(loads, 2);
  seq = 4;
  listeners["thread.reset"]({ threadId: "fixture", historyRevision: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(model.lastSeq, 4);
  assert.equal(loads, 3);
});
