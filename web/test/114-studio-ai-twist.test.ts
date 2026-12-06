// UI tests for Kode Studio's AI twist: code selection → Siter / «Hva gjør dette?» (and Ctrl+L) into
// the Kodeagent's field, the agent's edits followed live with the changed lines marked, Quick Open
// (Ctrl+P) and project-wide search (Ctrl+Shift+F) that jumps to the line and never shows .env.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { approveUntil, flow, openProject, send, waitFor, type Harness } from "./harness.ts";

const idle = (page: Page) => waitFor(async () => await page.locator(".pane-dot.running").count() === 0, "modellen er ferdig");
const studio = async (page: Page) => {
  await page.locator(".topbar-mode").getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByTestId("studio-files").waitFor();
};
const editorText = (page: Page) => page.locator('[data-testid="studio-editor"] .cm-content');
const tab = (page: Page, name: string) => page.getByTestId("studio-tabs").getByRole("tab", { name, exact: true });
const userMessages = async (h: Harness, threadId: string) =>
  (await h.events(threadId)).filter((e) => e.event.type === "user.message").map((e: any) => e.event.text as string);

async function openInTree(page: Page, dir: string, file: string) {
  await page.getByTestId("studio-tree").locator(`.tree-item[data-path="${dir}"]`).click();
  await page.getByTestId("studio-tree").locator(`.tree-item[data-path="${file}"]`).click();
  await tab(page, file).waitFor();
  await editorText(page).waitFor();
}

const SOURCE = "export function sum(a: number, b: number): number {\n  return a + b;\n}\n\nexport const total = sum(2, 3);\n";

flow("Kode Studio: markert kode blir et kodesitat med fil og linjer, «Hva gjør dette?» spør med én gang, og Ctrl+L siterer linjen", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, "src"), { recursive: true });
  writeFileSync(path.join(h.projectDir, "src/app.ts"), SOURCE);
  await openProject(h, "Siter");
  await studio(page);
  await openInTree(page, "src", "src/app.ts");

  // Select lines 1–3; the selection ends at the start of line 4, which does not count.
  const cm = editorText(page);
  await cm.click();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
  const actions = page.getByTestId("studio-code-actions");
  await actions.waitFor();
  assert.equal(await actions.getAttribute("role"), "toolbar");
  // The toolbar sits inside the window, near the selection.
  const box = (await actions.boundingBox())!;
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1360 && box.y + box.height <= 860, "verktøylinjen er innenfor vinduet");

  // Escape closes the toolbar and keeps the selection; selecting again brings it back.
  await page.keyboard.press("Escape");
  await actions.waitFor({ state: "detached" });
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
  await actions.waitFor();

  // Alt+Enter moves focus into the toolbar; arrows move between its buttons.
  await page.keyboard.press("Alt+Enter");
  await waitFor(async () => (await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "studio-cite", "fokus på Siter");
  await page.keyboard.press("ArrowRight");
  await waitFor(async () => (await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "studio-ask-explain", "fokus på Hva gjør dette?");
  await page.keyboard.press("ArrowLeft");

  // Siter: a removable code card in the Kodeagent's field, nothing typed into the field itself.
  await page.keyboard.press("Enter");
  await actions.waitFor({ state: "detached" });
  const agent = page.locator(".studio-agent");
  const cards = agent.getByTestId("cite-card");
  await cards.first().waitFor();
  assert.equal(await cards.first().getAttribute("data-cite-kind"), "code");
  assert.equal(await cards.first().locator(".cite-label").textContent(), "src/app.ts:1–3");
  assert.match(await cards.first().locator(".cite-code").textContent() ?? "", /^export function sum/);
  assert.equal(await cards.first().locator(".cite-code").evaluate((el) => getComputedStyle(el).webkitLineClamp), "2");
  assert.match(await cards.first().getAttribute("title") ?? "", /src\/app\.ts:1–3\nexport function sum[\s\S]*return a \+ b;\n\}$/);
  const field = agent.getByLabel("Melding", { exact: true });
  assert.equal(await field.inputValue(), "");
  assert.equal(await field.evaluate((el) => el === document.activeElement), true, "meldingsfeltet har fokus");

  // Sent with a comment: a labelled, fenced block, not quoted line by line.
  await field.fill("Forklar kort.");
  await field.press("Enter");
  await waitFor(async () => !!(await page.locator(".pane-inner.focused").getAttribute("data-thread-id")), "tråden er opprettet");
  const threadId = (await page.locator(".pane-inner.focused").getAttribute("data-thread-id"))!;
  await waitFor(async () => (await userMessages(h, threadId)).length === 1, "meldingen er sendt");
  assert.equal((await userMessages(h, threadId))[0], "Kode fra prosjektet:\n\n`src/app.ts:1–3`\n```ts\nexport function sum(a: number, b: number): number {\n  return a + b;\n}\n```\n\nForklar kort.");
  assert.equal(await cards.count(), 0);
  await idle(page);

  // «Hva gjør dette?» on line 5: the same card and the question, sent at once.
  await cm.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await actions.waitFor();
  await page.getByTestId("studio-ask-explain").click();
  await waitFor(async () => (await userMessages(h, threadId)).length === 2, "spørsmålet er sendt");
  assert.equal((await userMessages(h, threadId))[1], "Kode fra prosjektet:\n\n`src/app.ts:5`\n```ts\nexport const total = sum(2, 3);\n```\n\nHva gjør denne koden?");
  await agent.getByText(/Demo-forklaring av src\/app\.ts:5/).first().waitFor();
  await idle(page);
  assert.equal(await cards.count(), 0);
  assert.equal(await field.inputValue(), "");

  // Ctrl+L with no selection cites the cursor's line, without sending.
  await cm.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Control+l");
  await cards.first().waitFor();
  assert.equal(await cards.first().locator(".cite-label").textContent(), "src/app.ts:2");
  assert.equal((await userMessages(h, threadId)).length, 2, "Ctrl+L sender ikke");
  await agent.getByRole("button", { name: "Fjern sitat 1", exact: true }).click();
  assert.equal(await cards.count(), 0);
});

flow("Kode Studio: agentens redigering følges live, endrede linjer markeres og markeringen forsvinner når brukeren skriver", async (h) => {
  const { page } = h;
  await openProject(h, "AgentRediger");
  await studio(page);

  // write_file: the new file opens and every line it wrote is marked.
  await send(page, "lag en side");
  await approveUntil(page, async () => (await page.getByText("Ferdig. ").count()) > 0, "agenten ble ferdig");
  await tab(page, "index.html").waitFor();
  const pill = page.getByTestId("studio-agent-diff-pill");
  await pill.waitFor();
  const marked = page.locator('[data-testid="studio-editor"] .cm-agent-changed');
  await waitFor(async () => (await marked.count()) > 3, "linjene agenten skrev er markert");
  assert.match(await pill.textContent() ?? "", /Agenten endret \d+ linjer/);
  await pill.getByRole("button", { name: "Fjern markeringen" }).click();
  await pill.waitFor({ state: "detached" });
  assert.equal(await marked.count(), 0);
  await idle(page);

  // edit_file: while it waits for approval, Studio shows that the agent is at work on the file.
  await send(page, "rediger");
  const editing = page.getByTestId("studio-agent-editing");
  await editing.waitFor();
  assert.match(await editing.getAttribute("title") ?? "", /index\.html/);
  assert.equal(await tab(page, "index.html").locator(".studio-agent-pulse").count(), 1);
  await approveUntil(page, async () => (await page.getByText("Overskriften er endret.").count()) > 0, "redigeringen ble gjort");
  await editing.waitFor({ state: "detached" });

  // Only the changed line is marked, the editor is on it, and the pill counts it.
  await pill.waitFor();
  await waitFor(async () => (await marked.count()) === 1, "én endret linje er markert");
  assert.match(await marked.textContent() ?? "", /Hei igjen fra demo-modellen/);
  assert.equal(await pill.locator(".studio-agent-diff-jump").textContent(), "Agenten endret 1 linje");
  const status = page.locator(".studio-editor-status");
  const line = await page.evaluate(() => {
    const lines = [...document.querySelectorAll('[data-testid="studio-editor"] .cm-line')];
    return lines.findIndex((el) => el.classList.contains("cm-agent-changed")) + 1;
  });
  await waitFor(async () => (await status.textContent())?.includes(`Linje ${line},`) ?? false, "markøren står på den endrede linjen");

  // The pill opens Endringer in the dock.
  await pill.getByRole("button", { name: "Vis Endringer" }).click();
  await page.getByTestId("studio-dock").getByTestId("changes-panel").waitFor();
  await page.getByTestId("studio-dock").getByRole("button", { name: "Lukk verktøyet" }).click();

  // Typing in the file clears the marks; the draft is the user's.
  await editorText(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("<!-- min -->");
  await pill.waitFor({ state: "detached" });
  assert.equal(await marked.count(), 0);
  assert.equal(await tab(page, "index.html").getAttribute("data-dirty"), "true");
});

flow("Kode Studio: Ctrl+P åpner Hurtigåpning med nylige filer og søk, Enter åpner, Esc lukker og gir fokus tilbake", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, "src"), { recursive: true });
  mkdirSync(path.join(h.projectDir, "docs"), { recursive: true });
  writeFileSync(path.join(h.projectDir, "src/alpha.ts"), "export const alpha = 1;\n");
  writeFileSync(path.join(h.projectDir, "src/beta.ts"), "export const beta = 2;\n");
  writeFileSync(path.join(h.projectDir, "docs/readme.md"), "# Les meg\n");
  await openProject(h, "Hurtig");
  await studio(page);

  // Outside Studio, Ctrl+P is left alone.
  await page.locator(".topbar-mode").getByRole("button", { name: "Chat & Kode", exact: true }).click();
  await page.getByTestId("code-studio").waitFor({ state: "detached" });
  const prevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(prevented, false, "Ctrl+P utenfor Studio blir ikke tatt");
  assert.equal(await page.getByTestId("studio-quick-open").count(), 0);
  await studio(page);

  const toggle = page.getByRole("button", { name: "Skjul prosjektfiler" });
  await toggle.focus();
  await page.keyboard.press("Control+p");
  const dialog = page.getByTestId("studio-quick-open");
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute("role"), "dialog");
  const input = dialog.getByRole("combobox", { name: "Søk etter fil" });
  await waitFor(async () => input.evaluate((el) => el === document.activeElement), "søkefeltet har fokus");
  await input.fill("beta");
  const option = dialog.getByRole("option").filter({ hasText: "beta.ts" });
  await option.waitFor();
  assert.equal(await option.first().getAttribute("aria-selected"), "true");
  assert.equal(await input.getAttribute("aria-activedescendant"), await option.first().getAttribute("id"));
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "detached" });
  await waitFor(async () => (await tab(page, "src/beta.ts").getAttribute("aria-selected")) === "true", "beta.ts er åpen");
  await waitFor(async () => page.evaluate(() => !!document.activeElement?.closest('[data-testid="studio-editor"]')), "editoren har fokus");

  // The button opens it too; empty, it lists recent files. Arrows move, Escape returns focus.
  await page.getByTestId("studio-quick-open-button").click();
  await dialog.waitFor();
  assert.deepEqual(await dialog.getByRole("option").evaluateAll((items) => items.map((el) => el.getAttribute("data-path"))), ["src/beta.ts"]);
  await input.fill("md");
  await dialog.getByRole("option").filter({ hasText: "readme.md" }).waitFor();
  await input.fill("");
  await dialog.getByRole("option").first().waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await waitFor(async () => (await page.getByTestId("studio-quick-open-button").evaluate((el) => el === document.activeElement)), "fokus tilbake på knappen");

  // From the editor, Escape gives focus back to the editor.
  await editorText(page).click();
  await page.keyboard.press("Control+p");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await waitFor(async () => page.evaluate(() => !!document.activeElement?.closest('[data-testid="studio-editor"]')), "fokus tilbake i editoren");
});

flow("Kode Studio: Ctrl+Shift+F søker i alle filer, grupperer per fil, hopper til linjen og viser aldri .env", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, "src/deep"), { recursive: true });
  writeFileSync(path.join(h.projectDir, "src/a.ts"), "const nøkkelord = 1;\n");
  writeFileSync(path.join(h.projectDir, "src/deep/b.ts"), "// nøkkelord her\n\n\nexport const y = 'NØKKELORD';\n");
  writeFileSync(path.join(h.projectDir, "docs.md"), "Ingen treff.\n");
  writeFileSync(path.join(h.projectDir, ".env"), "NØKKELORD=hemmelig\n");
  await openProject(h, "Prosjektsøk");
  await studio(page);

  await page.getByTestId("studio-tree").locator('.tree-item[data-path="docs.md"]').click();
  await tab(page, "docs.md").waitFor();
  await editorText(page).click();
  await page.keyboard.press("Control+Shift+F");
  const panel = page.getByTestId("studio-project-search");
  await panel.waitFor();
  const input = panel.getByLabel("Søk i prosjektet", { exact: true });
  await waitFor(async () => input.evaluate((el) => el === document.activeElement), "søkefeltet har fokus");
  assert.equal(await page.locator(".studio-side-switch").getByRole("button", { name: "Søk", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByTestId("studio-tree").count(), 1, "filtreet er beholdt, bare skjult");

  await input.fill("nøkkelord");
  const results = page.getByTestId("studio-search-results");
  await waitFor(async () => (await results.locator(".studio-search-hit").count()) === 3, "tre treff");
  assert.deepEqual(await results.locator(".studio-search-group").evaluateAll((groups) => groups.map((g) => g.getAttribute("data-path"))), ["src/a.ts", "src/deep/b.ts"]);
  assert.equal(await results.locator('[data-path=".env"]').count(), 0, ".env vises aldri");
  assert.ok(!(await results.textContent())?.includes("hemmelig"));
  assert.equal(await results.locator("mark").first().textContent(), "nøkkelord");
  assert.match(await panel.locator(".studio-search-summary").textContent() ?? "", /3 treff i 2 filer/);

  // A hit opens the file at its line and column, with focus in the editor.
  await results.locator('.studio-search-hit[data-path="src/deep/b.ts"][data-line="4"]').click();
  await waitFor(async () => (await tab(page, "src/deep/b.ts").getAttribute("aria-selected")) === "true", "b.ts er åpen");
  await waitFor(async () => (await page.locator(".studio-editor-status").textContent())?.includes("Linje 4, kolonne 19") ?? false, "markøren står på treffet");
  await waitFor(async () => page.evaluate(() => !!document.activeElement?.closest('[data-testid="studio-editor"]')), "editoren har fokus");

  // Arrow keys move through the hits from the field; Filer brings the tree back.
  await input.focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-path")), "src/a.ts");
  await page.locator(".studio-side-switch").getByRole("button", { name: "Filer", exact: true }).click();
  await page.getByTestId("studio-tree").locator('.tree-item[data-path="docs.md"]').waitFor();
  await page.locator(".studio-side-switch").getByRole("button", { name: "Søk", exact: true }).click();
  await waitFor(async () => (await results.locator(".studio-search-hit").count()) === 3, "søket er beholdt");

  // Narrow windows: no sideways scrolling.
  for (const width of [760, 480]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `ingen vannrett rulling ved ${width}px (${overflow})`);
  }
});


flow("Kode Studio: regressjonstest for snarvei-isolasjon (terminal/palett/Dvorak), eksterne diskendringer, Quick Open-fokus og verktøylinje-lukking", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, "src"), { recursive: true });
  writeFileSync(path.join(h.projectDir, "src/app.ts"), SOURCE);
  await openProject(h, "Regresjon");
  await studio(page);
  await openInTree(page, "src", "src/app.ts");

  // S6: Clicking outside (status bar) dismisses the floating toolbar.
  await editorText(page).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+ArrowDown");
  const actions = page.getByTestId("studio-code-actions");
  await actions.waitFor();
  await page.locator(".studio-editor-status").click();
  await actions.waitFor({ state: "detached" });

  // M1: Dvorak Ctrl+L (key:"l", code:"KeyP") must NOT open Quick Open.
  await editorText(page).click();
  const dvorakPrevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", { key: "l", code: "KeyP", ctrlKey: true, bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(await page.getByTestId("studio-quick-open").count(), 0, "Dvorak Ctrl+L åpner ikke Hurtigåpning");
  assert.equal(typeof dvorakPrevented, "boolean");

  // M1: Command palette open → Ctrl+P must NOT open Quick Open on top of it.
  await page.keyboard.press("Control+k");
  await page.locator(".dialog.palette").waitFor();
  await page.keyboard.press("Control+p");
  assert.equal(await page.getByTestId("studio-quick-open").count(), 0, "Hurtigåpning åpnes ikke over kommandopaletten");
  await page.keyboard.press("Escape");
  await page.locator(".dialog.palette").waitFor({ state: "detached" });

  // S5: Quick Open empty click keeps Escape working; backdrop click restores focus.
  const quickBtn = page.getByTestId("studio-quick-open-button");
  await quickBtn.click();
  const dialog = page.getByTestId("studio-quick-open");
  await dialog.waitFor();
  const qInput = dialog.getByRole("combobox", { name: "Søk etter fil" });
  await qInput.fill("finnes-ikke-xyz");
  await dialog.getByText("Ingen filer funnet").waitFor();
  await dialog.getByText("Ingen filer funnet").click();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await waitFor(async () => quickBtn.evaluate((el) => el === document.activeElement), "fokus tilbake etter Esc fra tom-tilstand");

  await quickBtn.click();
  await dialog.waitFor();
  await page.locator(".studio-quick-open-backdrop").click({ position: { x: 8, y: 8 } });
  await dialog.waitFor({ state: "detached" });
  await waitFor(async () => quickBtn.evaluate((el) => el === document.activeElement), "fokus tilbake etter klikk på bakgrunn");

  // M2: External disk edits after agent finishes must NOT show «Agenten endret…» or reopen closed tabs.
  await send(page, "lag en side");
  await approveUntil(page, async () => (await page.getByText("Ferdig. ").count()) > 0, "agenten ble ferdig");
  await tab(page, "index.html").waitFor();
  await idle(page);
  const pill = page.getByTestId("studio-agent-diff-pill");
  if (await pill.count()) await pill.getByRole("button", { name: "Fjern markeringen" }).click();
  await pill.waitFor({ state: "detached" });

  writeFileSync(path.join(h.projectDir, "index.html"), "<!doctype html>\n<h1>Ekstern endring</h1>\n");
  await waitFor(async () => (await editorText(page).textContent())?.includes("Ekstern endring") ?? false, "ekstern endring lastet");
  assert.equal(await pill.count(), 0, "ekstern endring merkes ikke som agentens");
  assert.equal(await page.locator('[data-testid="studio-editor"] .cm-agent-changed').count(), 0, "ingen grønne agentlinjer på ekstern endring");

  // Close index.html and rewrite externally: tab must stay closed.
  await page.getByRole("button", { name: "Lukk index.html", exact: true }).click();
  await tab(page, "index.html").waitFor({ state: "detached" });
  writeFileSync(path.join(h.projectDir, "index.html"), "<!doctype html>\n<h1>Ekstern endring 2</h1>\n");
  await page.waitForTimeout(350);
  assert.equal(await tab(page, "index.html").count(), 0, "lukket fane gjenåpnes ikke ved ekstern endring");
});
