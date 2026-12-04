// v1.6: the side panel's start page «Åpne en flate» (one column, a key per row), ```mermaid blocks
// drawn as diagrams with «Diagram | Kode», file-type icons on code blocks, and Vis matematikk
// (LaTeX) taking effect at once.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { flow, openPanel, send, toolShown, waitFor } from "./harness.ts";

flow("Åpne en flate: én rolig kolonne, en tast per rad, og tasten åpner flaten", async (h) => {
  const { page } = h;
  // Open the legacy projectless coding scope, where the side panel is available.
  await page.keyboard.press("Control+Shift+m");
  await openPanel(page);
  const home = page.getByTestId("panel-home");
  await home.getByRole("heading", { name: "Åpne en flate" }).waitFor();
  const rows = home.locator(".panel-tool");
  const keys = await rows.evaluateAll((els) => els.map((el) => [el.getAttribute("data-tool"), el.querySelector("kbd")?.textContent, el.getAttribute("aria-keyshortcuts")]));
  assert.deepEqual(keys.map(([tool, key]) => `${tool}:${key}`), ["session:S", "overview:O", "files:F", "changes:D", "terminal:T", "browser:B", "side:C", "team:M", "github:P", "agents:A", "linked-prs:L"]);
  for (const [tool, key, shortcut] of keys) assert.equal(shortcut, key, `${tool} names its key`);
  assert.equal(new Set(keys.map(([, key]) => key)).size, keys.length, "every key is used once");
  const lefts = await rows.evaluateAll((els) => [...new Set(els.map((el) => Math.round(el.getBoundingClientRect().left)))]);
  assert.equal(lefts.length, 1, "one column");
  // No boxes: a row has no background until the pointer is on it.
  assert.equal(await rows.first().evaluate((el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
  // Without a project, the project's pull requests are muted but still a row that opens.
  assert.equal(await home.locator('.panel-tool[data-tool="github"]').getAttribute("data-quiet"), "");
  assert.equal(await home.locator('.panel-tool[data-tool="github"]').getAttribute("aria-disabled"), null);
  // The arrows walk the list, and the letter opens the row.
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-tool")), "overview");
  await page.keyboard.press("f");
  await toolShown(page, "Filer");
});

function chunk(text: string, finish: "stop" | null = null): string {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] })}\n\n`;
}

flow("Mermaid: ferdige blokker blir diagram med Diagram | Kode, feil viser koden, og matte følger bryteren", async (h) => {
  const { page } = h;
  const reply = [
    "Slik henger det sammen:",
    "```mermaid\nflowchart LR\n  A[Melding] --> B{Gyldig?}\n  B -->|ja| C[Svar]\n  B -->|nei| D[Feil]\n```",
    "Og en som ikke går:",
    "```mermaid\nflowchart LR\n  A --> <<<\n```",
    "```ts\nconst svar = 42;\n```",
    "Matte: $x^2 + 1$.",
  ].join("\n\n");
  const fake = createServer((request, response) => {
    request.resume();
    request.on("end", async () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      // In pieces, so the diagram is code while it streams.
      for (let at = 0; at < reply.length; at += 24) {
        response.write(chunk(reply.slice(at, at + 24)));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      response.end(chunk("", "stop") + "data: [DONE]\n\n");
    });
  });
  fake.listen(0, "127.0.0.1");
  await once(fake, "listening");
  try {
    const baseUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
    const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Diagramtest", baseUrl });
    const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Diagrammer", model: "local", contextWindow: 100_000 });
    await page.getByTestId("model-button").click();
    await page.getByRole("option", { name: model.name, exact: true }).click();
    await send(page, "Tegn flyten.");

    const good = page.locator('.md-mermaid[data-state="ready"]').first();
    await good.waitFor({ timeout: 30_000 });
    const svg = good.locator(".md-mermaid-diagram > svg");
    await svg.waitFor();
    assert.equal(await svg.evaluate((el) => el.namespaceURI), "http://www.w3.org/2000/svg");
    assert.ok((await svg.locator("text, tspan").allTextContents()).join(" ").includes("Melding"), "the labels are drawn as SVG text");
    assert.equal(await good.locator("script, foreignObject, iframe").count(), 0, "nothing but SVG");
    assert.equal(await good.getByRole("img", { name: "Mermaid-diagram" }).count(), 1);
    assert.equal(await good.locator("pre").isVisible(), false, "the code is behind Kode");
    const view = good.getByRole("group", { name: "Vis som" });
    await view.getByRole("button", { name: "Kode" }).click();
    await good.locator("pre").waitFor();
    assert.equal(await good.locator(".md-mermaid-diagram").isVisible(), false);
    assert.equal(await view.getByRole("button", { name: "Kode" }).getAttribute("aria-pressed"), "true");
    await view.getByRole("button", { name: "Diagram" }).click();
    await svg.waitFor();

    // A syntax error: the code, and a quiet line that says so.
    const bad = page.locator('.md-mermaid[data-state="error"]');
    await bad.waitFor();
    await bad.locator("pre").waitFor();
    await bad.getByText("Diagrammet kunne ikke tegnes. Koden vises i stedet.").waitFor();
    assert.equal(await bad.locator(".md-mermaid-diagram svg").count(), 0);
    assert.equal(await page.locator('body > [id^="dmd-mermaid"], body > [id^="md-mermaid"]').count(), 0, "Mermaid leaves nothing behind");

    // The language's icon on a code block.
    await page.locator('.md-code .md-code-head > svg.file-type-icon[data-file-kind="ts"]').waitFor();

    // Vis matematikk (LaTeX): on by default, and off takes effect on the answer already shown.
    await page.locator("math").first().waitFor();
    await h.api("PATCH", "/api/settings", { renderMath: false });
    await waitFor(async () => (await page.locator("math").count()) === 0, "the formula is text again");
    await page.getByText("$x^2 + 1$").waitFor();
    await waitFor(async () => (await page.locator('.md-mermaid[data-state="ready"] .md-mermaid-diagram > svg').count()) === 1, "the diagram is drawn again");
    await h.api("PATCH", "/api/settings", { renderMath: null });
    await page.locator("math").first().waitFor();
  } finally {
    fake.close();
  }
});
