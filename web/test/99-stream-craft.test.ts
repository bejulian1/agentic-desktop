// Stream craft: one live Kode turn, held open at each stage by a local fake provider, so every
// state is looked at while it is on screen. Thinking opens on its own and folds away when the
// answer starts, a mixed run of reading and searching is one «Utforsket» line, the status strip
// says what goes on with a clock, a file name in the answer jumps to its line in Filer, and a
// queued message is moved up and sent into the turn. Only tempdata; no real model or home folder.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { flow, openProject, pane, send, threadItem, waitFor } from "./harness.ts";

const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "stream-craft", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const call = (index: number, name: string, input: object) => ({ index, id: `explore_${index}`, type: "function", function: { name, arguments: JSON.stringify(input) } });

flow("strømmen i Kode: tenkingen folder seg, utforskning er én linje, filnavn hopper til Filer og køen styres med ett klikk", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, "src"), { recursive: true });
  writeFileSync(path.join(h.projectDir, "src/runner.ts"), Array.from({ length: 40 }, (_, i) => `export const steg${i + 1} = ${i + 1};`).join("\n") + "\n");
  writeFileSync(path.join(h.projectDir, "src/app.ts"), "import './runner';\n");

  // The fake model answers in three stages, and waits at the first two until the test lets go.
  let release: Array<() => void> = [];
  const hold = () => new Promise<void>((resolve) => release.push(resolve));
  let requests = 0;
  const fake = http.createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const stage = ++requests;
      if (stage === 1) {
        res.write(chunk({ role: "assistant", reasoning_content: "Jeg må finne hvor kjøringen starter.\nFørst leser jeg filene, så søker jeg.\n" }));
        await hold();
        res.end(chunk({ tool_calls: [
          call(0, "read_file", { path: "src/runner.ts" }), call(1, "read_file", { path: "src/app.ts" }),
          call(2, "search", { pattern: "steg1", path: "src" }), call(3, "list_dir", { path: "src" }),
        ] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n");
      } else if (stage === 2) {
        res.write(chunk({ role: "assistant", content: "Kjøringen starter i `src/runner.ts:12`." }));
        await hold();
        res.end(chunk({}, "stop") + "data: [DONE]\n\n");
      } else res.end(chunk({ role: "assistant", content: "Notert." }) + chunk({}, "stop") + "data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const letGo = () => { const waiting = release; release = []; for (const go of waiting) go(); };
  try {
    const project = await openProject(h);
    await h.api("PATCH", `/api/projects/${project.id}`, { permissionMode: "full" });
    const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Lokal strømtest", baseUrl: `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`, apiKey: "kun-lokal-test" });
    const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Lokal strømtest", model: "local-stream", contextWindow: 100_000 });
    await h.api("PATCH", "/api/settings", { defaultModelId: model.id });
    const thread = await h.createThread(project.id);
    await h.reload();
    await threadItem(page, thread.id).locator(".thread-text").click();
    const view = pane(page, thread.id);
    await send(page, "Hvor starter kjøringen?", view);

    // 1. Thinking: the strip says so with a running clock, and the thought opens on its own.
    const now = view.getByTestId("now-line");
    await now.locator(".now-label", { hasText: "Tenker…" }).waitFor();
    assert.match((await now.getByTestId("now-time").textContent()) ?? "", /^\d:\d\d$/, "klokken er m:ss");
    const thinking = view.locator(".row-thinking");
    await thinking.locator('[data-testid="thinking-text"].thinking-live', { hasText: "så søker jeg" }).waitFor();
    assert.equal(await thinking.locator(".step-head").getAttribute("aria-expanded"), "true");

    // 2. The answer starts: the thought folds away by itself, and the strip follows the model.
    letGo();
    await now.locator(".now-label", { hasText: "Skriver svar…" }).waitFor();
    await waitFor(async () => (await view.getByTestId("thinking-text").count()) === 0, "tenkingen foldet seg sammen");
    assert.equal(await thinking.locator(".step-head").getAttribute("aria-expanded"), "false");

    // 3. Reading, searching and listing in a row are one line, which folds out to every call.
    const explore = view.locator('.row-run[data-kind="explore"]');
    assert.equal(await explore.locator(".explore-lead").textContent(), "Utforsket");
    assert.equal(await explore.locator(".explore-parts").textContent(), "leste 2 filer, søkte 1 gang og så i 1 mappe");
    assert.equal(await explore.locator(".row-tool").count(), 0, "foldet til å begynne med");
    await explore.locator(".run-head").click();
    await waitFor(async () => (await explore.locator(".row-tool").count()) === 4, "alle fire kallene vises");
    assert.equal(await explore.locator('.row-tool[data-tool="read_file"] .tool-file-name').first().textContent(), "runner.ts");

    // 4. The queue while the turn runs: move a message up, and send one into the turn.
    const first = await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "første i kø" });
    const second = await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "andre i kø" });
    const queue = view.getByTestId("queue");
    const ids = () => queue.locator(".queue-entry").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-message-id")));
    await waitFor(async () => (await ids()).length === 2, "to meldinger i kø");
    await queue.getByRole("button", { name: "Flytt «andre i kø» opp i køen", exact: true }).click();
    await waitFor(async () => (await ids()).join() === [second.messageId, first.messageId].join(), "andre står først");
    assert.deepEqual((await h.api("GET", `/api/threads/${thread.id}/queue`)).items.map((item: any) => item.messageId), [second.messageId, first.messageId]);
    const steer = queue.getByRole("button", { name: "Send «første i kø» med en gang", exact: true });
    assert.equal((await steer.textContent())?.trim(), "Send nå");
    await steer.click();
    const steered = queue.locator(`.queue-entry[data-message-id="${first.messageId}"]`);
    await steered.locator(".queue-item.steer").waitFor();
    assert.equal(await steered.getByTestId("queue-steer-tag").textContent(), "Ved neste steg");

    // 5. The turn ends: the steered message went in first, although it stood last in the queue.
    letGo();
    await waitFor(async () => (await queue.count()) === 0 && (await now.count()) === 0, "turen og køen er ferdige", 30_000);
    const sent = (await h.events(thread.id)).filter((e: any) => e.event.type === "user.message").map((e: any) => e.event.text);
    assert.deepEqual(sent, ["Hvor starter kjøringen?", "første i kø", "andre i kø"]);

    // 6. The file name in the answer: Ctrl+click is the mini editor, and a plain click opens Filer
    // beside the conversation, on its line.
    const chip = view.locator("code.md-file-chip", { hasText: "src/runner.ts:12" });
    await chip.click({ modifiers: ["Control"] });
    await page.getByTestId("mini-editor").getByText("Linje 12, kolonne 1").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("mini-editor").waitFor({ state: "detached" });
    await chip.click();
    const files = page.getByTestId("files-panel");
    assert.equal(await files.getByTestId("file-line").textContent(), ":12");
    assert.equal(await files.locator(".cm-jump-line").textContent(), "export const steg12 = 12;");
    assert.equal(await page.getByTestId("mini-editor").count(), 0);
  } finally {
    letGo();
    fake.close();
  }
});
