// PR 4: the thread menu's Kopier (Sti, Gren, Tråd-ID) and Utsett with wall-clock times and an
// indefinite snooze; MCP's Test tilkobling, Importer fra JSON and the transport/permission guide;
// Siter as removable quote cards in the message field; and the attach menu with project files
// and folders, from the + in Standard and the paperclip in Romslig.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "playwright-core";
import { SNOOZE_INDEFINITE } from "../../shared/protocol.ts";
import { flow, openProject, pane, ROOT, send, threadItem, waitFor, type Harness } from "./harness.ts";

const FAKE = path.join(ROOT, "server/test/mcp-fake-stdio.ts");
// Synthetic, built from parts so nothing here looks like a real credential.
const TOKEN = ["fake", "ui", "test", "value", "0123456789"].join("_");

const idle = (page: Page) => waitFor(async () => await page.locator(".pane-dot.running").count() === 0, "modellen er ferdig");
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const submenu = (page: Page) => page.locator('.context-menu[data-depth="1"]');
const bootstrapThread = async (h: Harness, id: string) => (await h.api("GET", "/api/bootstrap")).threads.find((t: any) => t.id === id);

async function openSubmenu(page: Page, item: Locator, name: RegExp): Promise<Locator> {
  await item.click({ button: "right" });
  await page.locator(".context-menu").first().getByRole("menuitem", { name }).hover();
  await submenu(page).waitFor();
  return submenu(page);
}

async function selectText(locator: Locator, length?: number): Promise<string> {
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return locator.evaluate((element, count) => {
    const selection = window.getSelection()!;
    const range = document.createRange();
    if (count) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode()!;
      range.setStart(node, 0);
      range.setEnd(node, Math.min(count, node.textContent!.length));
    } else range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    return selection.toString();
  }, length);
}

flow("Trådmenyen: Kopier sti, gren og tråd-ID; Utsett med klokkeslett, på ubestemt tid og hent tilbake", async (h) => {
  const { page } = h;
  // A Git checkout on a named branch, read from .git/HEAD like the branch chip does.
  mkdirSync(path.join(h.projectDir, ".git"), { recursive: true });
  writeFileSync(path.join(h.projectDir, ".git/HEAD"), "ref: refs/heads/feature/meny\n");
  const project = await openProject(h);
  await send(page, "hei");
  await page.locator(".row-text p").first().waitFor();
  await idle(page);
  const thread = (await h.api("GET", "/api/bootstrap")).threads.find((t: any) => t.projectId === project.id);
  const item = threadItem(page, thread.id);

  // Kopier: Sti, Gren, the conversation formats and Tråd-ID, in that order.
  let copy = await openSubmenu(page, item, /^Kopier/);
  assert.deepEqual(
    (await copy.getByRole("menuitem").allTextContents()).map((text) => text.trim()),
    ["Sti", "Gren", "Som tekst", "Som Markdown", "Siste svar", "Tråd-ID"],
  );
  await copy.getByRole("menuitem", { name: "Sti", exact: true }).click();
  await waitFor(async () => (await clipboard(page)) === project.path, "stien er kopiert");
  copy = await openSubmenu(page, item, /^Kopier/);
  await copy.getByRole("menuitem", { name: "Gren", exact: true }).click();
  await waitFor(async () => (await clipboard(page)) === "feature/meny", "grenen er kopiert");
  copy = await openSubmenu(page, item, /^Kopier/);
  await copy.getByRole("menuitem", { name: "Tråd-ID", exact: true }).click();
  await waitFor(async () => (await clipboard(page)) === thread.id, "tråd-ID-en er kopiert");

  // Utsett: the local wall-clock time in parentheses, I kveld only before 18:00.
  let snooze = await openSubmenu(page, item, /^Utsett/);
  const labels = (await snooze.getByRole("menuitem").allTextContents()).map((text) => text.trim());
  assert.match(labels[0], /^Om 1 time \(\d\d[:.]\d\d\)$/);
  assert.match(labels[1], /^Om 3 timer \(\d\d[:.]\d\d\)$/);
  const beforeSix = await page.evaluate(() => new Date().getHours() < 18);
  assert.equal(labels.includes("I kveld (18:00)"), beforeSix, "I kveld bare før 18:00");
  assert.ok(labels.includes("I morgen (09:00)"));
  assert.ok(labels.includes("På ubestemt tid"));
  assert.ok(labels.some((label) => label.startsWith("Velg tidspunkt…")));
  assert.equal(labels.includes("Hent tilbake"), false, "ikke utsatt ennå");
  const expected = await page.evaluate(() => new Date(Date.now() + 3_600_000).toLocaleTimeString("nb", { hour: "2-digit", minute: "2-digit" }));
  assert.equal(labels[0], `Om 1 time (${expected})`);

  await snooze.getByRole("menuitem", { name: "På ubestemt tid", exact: true }).click();
  await waitFor(async () => (await bootstrapThread(h, thread.id)).snoozedUntil === SNOOZE_INDEFINITE, "utsatt på ubestemt tid");
  await page.locator(".toast", { hasText: "Utsatt på ubestemt tid" }).first().waitFor();
  // The row says it without a time (in the Utsatt fold of the inbox list, when that is shown), and
  // the page arms no timer that would overflow.
  const fold = page.locator('[data-inbox-fold="snoozed"] .smart-group-head');
  if (await fold.count()) await fold.click();
  const wake = page.locator(".sidebar").getByRole("button", { name: "Utsatt på ubestemt tid. Hent tilbake", exact: true });
  await wake.waitFor();
  await page.waitForTimeout(300);
  assert.equal((await bootstrapThread(h, thread.id)).snoozedUntil, SNOOZE_INDEFINITE, "ingen tidtaker vekker den");

  // Hent tilbake from the menu (the row in the fold has the same menu).
  snooze = await openSubmenu(page, item, /^Utsett/);
  await snooze.getByRole("menuitem", { name: "Hent tilbake", exact: true }).click();
  await waitFor(async () => (await bootstrapThread(h, thread.id)).snoozedUntil === null, "hentet tilbake");

  // Om 1 time sets a time about an hour ahead.
  snooze = await openSubmenu(page, item, /^Utsett/);
  await snooze.getByRole("menuitem", { name: /^Om 1 time/ }).click();
  await waitFor(async () => (await bootstrapThread(h, thread.id)).snoozedUntil > Date.now() + 50 * 60_000, "om en time");
  await h.api("PATCH", `/api/threads/${thread.id}`, { snoozedUntil: null });
});

flow("MCP-servere: Test tilkobling før lagring, Importer fra JSON med hemmeligheter og navnekollisjon, og veiledningen", async (h) => {
  const { page } = h;
  await send(page, "/mcp");
  const settings = page.locator(".settings-page");
  await settings.locator(".settings-title", { hasText: "MCP-servere" }).waitFor();

  // The guide: transports, secrets and permission modes, in plain words.
  const guide = page.getByTestId("mcp-guide");
  for (const text of ["Transportstøtte", "Streamable HTTP", "tools/list_changed", "nøkkelringen", "Tillatelsesmodus for MCP-verktøy", "Full tilgang", "Automatisk"]) await guide.getByText(text).first().waitFor();

  // Egen server → fill in the fake stdio server and test it without saving.
  await settings.locator("button.btn", { hasText: /^Egen server$/ }).click();
  const form = page.getByRole("form", { name: "MCP-server" });
  await form.getByLabel("Navn", { exact: true }).fill("Fake");
  await form.getByLabel("Kommando", { exact: true }).fill(process.execPath);
  await form.getByLabel("Argumenter, ett per linje").fill(FAKE);
  await form.getByRole("button", { name: "Legg til variabel" }).click();
  await form.getByLabel("Navn på miljøvariabel").fill("FAKE_TOKEN");
  await form.locator(".mcp-pair .mcp-secret input").check();
  await form.getByLabel("Verdi for FAKE_TOKEN").fill(TOKEN);
  await form.getByTestId("mcp-test").click();
  const result = form.getByTestId("mcp-test-result");
  await result.getByText("Tilkoblingen virker").waitFor({ timeout: 20_000 });
  await result.getByText("fake-stdio").waitFor();
  await result.getByText("2025-11-25").waitFor();
  await result.getByRole("list", { name: "Verktøy serveren tilbyr" }).getByText("echo", { exact: true }).waitFor();
  assert.ok(!(await result.textContent())!.includes(TOKEN), "hemmeligheten vises ikke i resultatet");
  assert.deepEqual((await h.api("GET", "/api/mcp")).servers, [], "testen lagrer ingenting");
  // A change makes the result stale; a broken command shows a clean error.
  await form.getByLabel("Kommando", { exact: true }).fill(path.join(h.projectDir, "finnes-ikke"));
  assert.equal(await result.count(), 0);
  await form.getByTestId("mcp-test").click();
  await form.getByTestId("mcp-test-result").getByText("Tilkoblingen feilet").waitFor({ timeout: 20_000 });
  await form.getByLabel("Kommando", { exact: true }).fill(process.execPath);
  await form.getByRole("button", { name: "Lagre og koble til" }).click();
  await waitFor(async () => (await h.api("GET", "/api/mcp")).servers.some((s: any) => s.name === "Fake" && s.status === "connected"), "Fake er lagret og tilkoblet", 20_000);

  // Importer fra JSON: paste an mcpServers map. FAKE_TOKEN is marked secret, Fake becomes Fake (2).
  await page.getByTestId("mcp-import-open").click();
  const panel = page.getByTestId("mcp-import");
  const json = { mcpServers: {
    Fake: { command: process.execPath, args: [FAKE], env: { FAKE_TOKEN: TOKEN, LOG_LEVEL: "info" } },
    Fjern: { type: "streamable-http", url: "https://example.test/mcp", headers: { Authorization: "Bearer " + TOKEN } },
    Gammel: { type: "sse", url: "https://example.test/sse" },
  } };
  await panel.getByLabel("JSON", { exact: true }).fill(JSON.stringify(json, null, 2));
  const rows = panel.getByTestId("mcp-import-row");
  await waitFor(async () => (await rows.count()) === 3, "tre servere i forhåndsvisningen");
  await rows.nth(0).getByText("Navnet finnes fra før, så serveren heter Fake (2).").waitFor();
  assert.equal(await rows.nth(0).locator(".mcp-import-pairs li", { hasText: "FAKE_TOKEN" }).locator("input[type=checkbox]").isChecked(), true, "TOKEN merkes som hemmelig");
  assert.equal(await rows.nth(0).locator(".mcp-import-pairs li", { hasText: "LOG_LEVEL" }).locator("input[type=checkbox]").isChecked(), false);
  assert.equal(await rows.nth(1).locator(".mcp-import-pairs li", { hasText: "Authorization" }).locator("input[type=checkbox]").isChecked(), true);
  await rows.nth(2).getByText(/SSE-transporten/).waitFor();
  assert.equal(await rows.nth(2).getByRole("checkbox", { name: "Importer Gammel" }).isDisabled(), true);
  assert.ok(!(await panel.locator(".mcp-import-list").textContent())!.includes(TOKEN), "forhåndsvisningen viser ikke hemmeligheten");
  // Only the stdio one: untick the HTTP server.
  await rows.nth(1).getByRole("checkbox", { name: "Importer Fjern" }).uncheck();
  await panel.getByTestId("mcp-import-run").filter({ hasText: "Importer 1 server" }).click();
  await panel.waitFor({ state: "detached" });
  await waitFor(async () => {
    const servers = (await h.api("GET", "/api/mcp")).servers;
    const copy = servers.find((s: any) => s.name === "Fake (2)");
    return servers.length === 2 && copy?.env.find((p: any) => p.name === "FAKE_TOKEN")?.secret === true && copy.env.find((p: any) => p.name === "FAKE_TOKEN").set === true;
  }, "Fake (2) er importert med hemmeligheten i nøkkelringen");
  assert.ok(!JSON.stringify(await h.api("GET", "/api/mcp")).includes(TOKEN));

  // A .mcp.json file from disk fills the same preview, and 30 servers render smoothly in O(N).
  await page.getByTestId("mcp-import-open").click();
  const thirty: Record<string, { command: string; args: string[] }> = {};
  for (let i = 0; i < 30; i++) thirty[`srv-${i}`] = { command: "npx", args: ["-y", `pkg-${i}`] };
  const t0 = Date.now();
  await page.getByTestId("mcp-import-file").setInputFiles({ name: ".mcp.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ mcpServers: thirty })) });
  await waitFor(async () => (await page.getByTestId("mcp-import-row").count()) === 30, "tretti servere i forhåndsvisningen");
  assert.ok(Date.now() - t0 < 5_000, `30-server forhåndsvisning var for treg (${Date.now() - t0} ms)`);
  await page.getByTestId("mcp-import").getByRole("button", { name: "Lukk" }).click();
  await waitFor(async () => await page.getByTestId("mcp-import-open").evaluate((el) => el === document.activeElement), "fokus tilbake på Importer fra JSON");
});

flow("Siter: utdrag blir sitatkort over feltet, kan fjernes enkeltvis, følger utkastet og sendes som sitat", async (h) => {
  const { page } = h;
  const project = await openProject(h);
  await send(page, "hei");
  const answer = page.locator(".row-text p").first();
  await answer.waitFor();
  await idle(page);
  const threadId = (await page.locator(".pane-inner.focused").getAttribute("data-thread-id"))!;
  const field = page.getByLabel("Melding", { exact: true });
  const cards = page.locator(".pane-inner.focused").getByTestId("cite-card");
  const selection = page.getByTestId("response-selection");

  const first = await selectText(answer, 12);
  await selection.getByRole("button", { name: "Siter", exact: true }).click();
  await cards.first().waitFor();
  const whole = await selectText(answer);
  await selection.getByRole("button", { name: "Siter", exact: true }).click();
  await waitFor(async () => (await cards.count()) === 2, "to sitatkort");
  // The same excerpt twice is still one card.
  await selectText(answer);
  await selection.getByRole("button", { name: "Siter", exact: true }).click();
  await page.waitForTimeout(100);
  assert.equal(await cards.count(), 2);
  assert.equal(await field.inputValue(), "", "ingen rå tekst i feltet");
  assert.deepEqual(await cards.locator(".cite-text").allTextContents(), [first, whole]);
  // Calm card: a quote icon, two lines at most, and a named remove button.
  const card = cards.first();
  assert.equal(await card.locator("svg[data-icon='quote']").count(), 1);
  assert.equal(await card.locator(".cite-text").evaluate((el) => getComputedStyle(el).webkitLineClamp), "2");
  await page.getByRole("button", { name: "Fjern sitat 2", exact: true }).click();
  assert.deepEqual(await cards.locator(".cite-text").allTextContents(), [first]);

  // The cards belong to this thread's draft: away and back again, they are still there.
  const other = await h.createThread(project.id);
  await threadItem(page, other.id).click();
  await pane(page, other.id).waitFor();
  assert.equal(await page.locator(".pane-inner.focused").getByTestId("cite-card").count(), 0);
  await threadItem(page, threadId).click();
  await pane(page, threadId).waitFor();
  await waitFor(async () => (await cards.count()) === 1, "sitatet er bevart i utkastet");

  // Sent with a comment: the excerpt goes first, as a quote.
  await field.fill("Kan du forklare dette?");
  await field.press("Enter");
  await waitFor(async () => (await cards.count()) === 0, "kortene er borte etter sending");
  await waitFor(async () => (await h.events(threadId)).filter((e) => e.event.type === "user.message").length === 2, "meldingen er sendt");
  let messages = (await h.events(threadId)).filter((e) => e.event.type === "user.message").map((e: any) => e.event.text);
  assert.equal(messages[1], `Utdrag fra svaret:\n\n> ${first}\n\nKan du forklare dette?`);
  await idle(page);

  // A citation can be sent on its own: the send button is enabled with only a card.
  await selectText(page.locator(".row-text p").first(), 8);
  await selection.getByRole("button", { name: "Siter", exact: true }).click();
  await cards.first().waitFor();
  const sendButton = page.locator(".pane-inner.focused .send-button:not(.stop)");
  assert.equal(await sendButton.isDisabled(), false);
  await sendButton.click();
  await waitFor(async () => (await h.events(threadId)).filter((e) => e.event.type === "user.message").length === 3, "sitatet er sendt alene");
  messages = (await h.events(threadId)).filter((e) => e.event.type === "user.message").map((e: any) => e.event.text);
  assert.match(messages[2], /^Utdrag fra svaret:\n\n> \S/);
  assert.ok(!messages[2].includes("\n\n\n"));
});

flow("Legg ved: prosjektfiler og mapper fra + i Standard og binders i Romslig, med Alle, Filer og Mapper", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, "src/lib"), { recursive: true });
  mkdirSync(path.join(h.projectDir, "docs"), { recursive: true });
  writeFileSync(path.join(h.projectDir, "src/app.ts"), "export const app = 1;\n");
  writeFileSync(path.join(h.projectDir, "src/lib/util.ts"), "export const util = 2;\n");
  writeFileSync(path.join(h.projectDir, "docs/guide.md"), "# Guide\n");
  await openProject(h);
  const composer = page.locator(".pane-inner.focused form.composer");

  // Standard: + opens the attach menu with the four rows.
  const plus = composer.getByRole("button", { name: "Legg ved", exact: true });
  await plus.click();
  const menu = page.getByRole("menu", { name: "Legg ved" });
  assert.deepEqual((await menu.getByRole("menuitem").allTextContents()).map((t) => t.replace(/[/@]$/, "").trim()),
    ["Prosjektfiler og mapper", "Last opp filer fra maskinen", "Bilder", "Skråstrekkommandoer"]);
  await menu.getByRole("menuitem", { name: /Prosjektfiler og mapper/ }).click();
  const picker = page.getByRole("dialog", { name: "Prosjektfiler og mapper" });
  const tabs = picker.getByRole("tab");
  assert.deepEqual(await tabs.allTextContents(), ["Alle", "Filer", "Mapper"]);
  assert.equal(await picker.getByRole("tab", { name: "Alle" }).getAttribute("aria-selected"), "true");
  // Alle: files and folders together, never threads.
  await picker.getByRole("option", { name: "src/app.ts", exact: true }).waitFor();
  await picker.getByRole("option", { name: "docs/", exact: true }).waitFor();
  await page.keyboard.type("app");
  await waitFor(async () => (await picker.getByRole("option").first().textContent()) === "src/app.ts", "src/app.ts først");
  await page.keyboard.press("Enter");
  await composer.locator(".chip", { hasText: "src/app.ts" }).waitFor();

  // Mapper only folders; Filer only files, with the arrow keys moving between the tabs.
  await plus.click();
  await menu.getByRole("menuitem", { name: /Prosjektfiler og mapper/ }).click();
  await picker.getByRole("tab", { name: "Mapper" }).click();
  await picker.getByRole("option", { name: "./", exact: true }).waitFor();
  await picker.getByRole("option", { name: "src/lib/", exact: true }).waitFor();
  assert.equal(await picker.locator('[role="option"][data-kind="file"]').count(), 0, "bare mapper");
  await picker.getByRole("tab", { name: "Mapper" }).focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await picker.getByRole("tab", { name: "Filer" }).getAttribute("aria-selected"), "true");
  await picker.getByRole("option", { name: "docs/guide.md", exact: true }).waitFor();
  assert.equal(await picker.locator('[role="option"][data-kind="dir"]').count(), 0, "bare filer");
  await picker.getByRole("tab", { name: "Mapper" }).click();
  await picker.getByRole("option", { name: "docs/", exact: true }).click();
  await composer.locator(".chip", { hasText: "docs/" }).waitFor();
  assert.equal(await picker.count(), 0, "velgeren lukkes");

  await send(page, "Se på disse");
  await page.locator(".row-user .chip", { hasText: "src/app.ts" }).waitFor();
  await idle(page);
  const threadId = (await page.locator(".pane-inner.focused").getAttribute("data-thread-id"))!;
  const message = (await h.events(threadId)).find((e) => e.event.type === "user.message")!.event as any;
  assert.deepEqual(message.attachments.map((a: any) => `${a.kind}:${a.path}`).sort(), ["dir:docs", "file:src/app.ts"]);

  // Romslig (T3-stil): the paperclip opens the same menu, including project files and folders.
  await h.api("PATCH", "/api/settings", { composerStyle: "large" });
  const clip = composer.getByTestId("attach-files");
  await clip.waitFor();
  assert.equal(await composer.getByRole("button", { name: "Legg ved", exact: true }).count(), 0, "ingen + i Romslig");
  await clip.click();
  await menu.getByRole("menuitem", { name: /Last opp filer fra maskinen/ }).waitFor();
  await menu.getByRole("menuitem", { name: /Skråstrekkommandoer/ }).waitFor();
  await menu.getByRole("menuitem", { name: /Prosjektfiler og mapper/ }).click();
  await picker.getByRole("option", { name: "src/lib/util.ts", exact: true }).click();
  await composer.locator(".chip", { hasText: "src/lib/util.ts" }).waitFor();
  // Files from the machine still open the system picker from the menu.
  await clip.click();
  const chooser = page.waitForEvent("filechooser");
  await menu.getByRole("menuitem", { name: /Last opp filer fra maskinen/ }).click();
  assert.equal((await chooser).isMultiple(), true);
  await h.api("PATCH", "/api/settings", { composerStyle: "standard" });
});
