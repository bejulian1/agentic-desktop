// Arbeidsflate Rolig, the default: a calm top bar (no split-pane buttons, no Tema og mods or Festet
// sammendrag until they are in use) and a message field without the / $ @ button row. Nothing is
// gone: typing / $ @ and the ⋯ menu still reach it all, and Innstillinger → Utseende → Arbeidsflate
// turns each part back on, right under Tema og farge, and keeps it after a reload. Only the demo
// model; nothing leaves the machine.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { flow, openProject, pane, send, threadItem, waitFor } from "./harness.ts";

const focusedPane = (page: Page) => page.locator(".pane-inner.focused, .solo .pane-inner").first();
const topRight = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".topbar-right button")]
  .filter((b) => b.checkVisibility() && b.getBoundingClientRect().width > 0)
  .map((b) => b.dataset.testid || b.getAttribute("aria-label") || b.className));
const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function openWorkspaceSettings(page: Page) {
  await page.getByRole("button", { name: "Innstillinger" }).first().click();
  await page.locator(".settings-nav").getByRole("button", { name: "Utseende", exact: true }).click();
  return page.getByRole("region", { name: "Innstillinger" }).getByRole("group", { name: "Arbeidsflate", exact: true });
}
const backToApp = (page: Page) => page.getByRole("button", { name: "Tilbake til appen" }).click();

// Every visible control in the top bar keeps its own room and stays inside the window.
const overlaps = (page: Page) => page.evaluate(() => {
  const bar = document.querySelector(".topbar")!;
  const items = [...bar.querySelectorAll<HTMLElement>("button, [role=group], .topbar-mode, .topbar-thread-crumb, .topbar-title")]
    .filter((item) => item.checkVisibility() && item.getBoundingClientRect().width > 0);
  const found: string[] = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    if (items[i].contains(items[j]) || items[j].contains(items[i])) continue;
    const a = items[i].getBoundingClientRect(), b = items[j].getBoundingClientRect();
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (x > 0.5 && y > 0.5) found.push(`${items[i].getAttribute("aria-label") || items[i].className} × ${items[j].getAttribute("aria-label") || items[j].className}`);
  }
  const outside = items.filter((item) => item.getBoundingClientRect().right > innerWidth + 0.5).map((item) => item.getAttribute("aria-label") || item.className);
  return { found, outside, scroll: document.documentElement.scrollWidth > innerWidth };
});

flow("Rolig arbeidsflate: færre knapper som standard, men / $ @ og ⋯ når alt", async (h) => {
  const { page } = h;
  // 1. Chat: Trådoversikt and ⋯ at the right, nothing more; no / $ @ row in the field.
  await focusedPane(page).locator("form.composer").waitFor();
  await waitFor(async () => (await topRight(page)).join() === "thread-details-button,more-options", `to rolige ikoner i Chat (${(await topRight(page)).join()})`);
  for (const gone of ["ui-mods-button", "new-pane", "pinned-summary"]) assert.equal(await page.getByTestId(gone).count(), 0, gone);
  assert.equal(await page.locator(".composer-triggers").count(), 0, "ingen snarveirad i meldingsfeltet");
  // Typing / and $ still opens the lists.
  const input = focusedPane(page).getByRole("textbox").first();
  await input.click();
  await page.keyboard.type("/");
  await page.getByTestId("composer-menu").getByText("Kommandoer").first().waitFor();
  await page.keyboard.press("Escape");
  await input.fill("");
  await page.keyboard.type("$");
  await page.getByTestId("composer-menu").waitFor();
  await page.keyboard.press("Escape");
  await input.fill("");

  // 2. ⋯ has the split-pane buttons and Tema og mods; Del til høyre opens a second pane.
  await page.getByTestId("more-options").click();
  const more = page.getByRole("menu", { name: "Flere valg" });
  await more.getByRole("menuitem", { name: "Del nedover" }).waitFor();
  await more.getByRole("menuitem", { name: "Tema og mods" }).waitFor();
  await more.getByRole("menuitem", { name: "Del til høyre" }).click();
  await waitFor(async () => (await page.locator(".pane-inner").count()) === 2, "to ruter");
  await page.getByTestId("more-options").click();
  await more.getByRole("menuitem", { name: "Lukk ruten" }).click();
  await waitFor(async () => (await page.locator(".pane-inner").count()) === 1, "én rute igjen");
  await page.getByTestId("more-options").click();
  await more.getByRole("menuitem", { name: "Tema og mods" }).click();
  const mods = page.getByRole("dialog", { name: "Tema og mods", exact: true });
  await mods.waitFor();
  await mods.getByRole("button", { name: "Lukk tema og mods", exact: true }).click();

  // 3. A visual mod in use brings its palette into the bar; without it the palette goes again.
  await h.api("PUT", "/api/ui-mods/preferences", { defaults: { chat: "hav" } });
  await page.getByTestId("ui-mods-button").waitFor();
  await h.api("PUT", "/api/ui-mods/preferences", { defaults: { chat: null } });
  await waitFor(async () => (await page.getByTestId("ui-mods-button").count()) === 0, "paletten går bort uten mod");

  // 4. Kode: Trådoversikt, Playtest, the terminal drawer, ⋯ and the panel; no pin without a goal,
  //    and the pin as soon as the thread has one.
  const project = await openProject(h, "Demo");
  await send(page, "hjelp");
  await page.getByText("Dette er demo-modellen").first().waitFor();
  await waitFor(async () => (await page.locator(".pane-dot.running").count()) === 0, "svaret er ferdig");
  const right = await topRight(page);
  for (const gone of ["ui-mods-button", "new-pane", "pinned-summary"]) assert.equal(right.includes(gone), false, `${gone} i ${right.join()}`);
  assert.ok(right.includes("thread-details-button") && right.includes("more-options"), right.join());
  assert.ok(right.length <= 6, `høyst seks knapper i Kode (${right.join()})`);
  assert.equal(await page.locator(".composer-triggers").count(), 0, "ingen snarveirad i Kode");
  assert.match((await focusedPane(page).getByTestId("composer-hint").textContent()) ?? "", /@ filer, \$ skills, \/ kommandoer/);
  await page.keyboard.press("Escape");
  await focusedPane(page).getByRole("textbox").first().click();
  await page.keyboard.type("@");
  await page.getByTestId("composer-menu").waitFor();
  await page.keyboard.press("Escape");
  await focusedPane(page).getByRole("textbox").first().fill("");
  const thread = (await h.api("GET", "/api/bootstrap")).threads.find((t: any) => t.projectId === project.id);
  await h.api("PATCH", `/api/threads/${thread.id}`, { goal: "Rydd i topplinjen" });
  await page.getByTestId("pinned-summary").waitFor();
  await h.api("PATCH", `/api/threads/${thread.id}`, { goal: null });
  await waitFor(async () => (await page.getByTestId("pinned-summary").count()) === 0, "ingen nål uten mål");

  // 5. Arbeidsflate stands right under Tema og farge, with Rolig chosen.
  const preset = await openWorkspaceSettings(page);
  const groups = await page.getByRole("region", { name: "Innstillinger" }).locator(".settings-group").evaluateAll((els) => els.map((el) => el.querySelector(":scope > .settings-group-head h2")?.textContent?.trim() ?? ""));
  const theme = groups.findIndex((g) => g === "Tema og farge"), look = groups.findIndex((g) => g === "Arbeidsflate");
  assert.ok(theme >= 0 && look === theme + 1, `Arbeidsflate rett under Tema og farge (${groups.join(" | ")})`);
  await preset.getByRole("button", { name: "Rolig", exact: true }).and(page.locator('[aria-pressed="true"]')).waitFor();

  // 6. Each switch on its own shows its buttons at once, and they stay after a reload.
  await page.getByRole("switch", { name: "Ekstra knapper i topplinjen", exact: true }).click();
  await page.getByRole("switch", { name: "Snarveiknapper i meldingsfeltet", exact: true }).click();
  await waitFor(async () => {
    const s = (await h.api("GET", "/api/bootstrap")).settings;
    return s.topbarShowExtras === true && s.composerShowTriggers === true && !("topbarShowPanes" in s);
  }, "to brytere er lagret");
  await page.getByText(/Egendefinert: du har valgt delene under selv/).waitFor();
  await page.getByRole("switch", { name: "Knapper for flere ruter", exact: true }).click();
  // All three on is the same as Full.
  await preset.getByRole("button", { name: "Full", exact: true }).and(page.locator('[aria-pressed="true"]')).waitFor();
  await backToApp(page);
  await page.getByTestId("ui-mods-button").waitFor();
  await page.getByTestId("new-pane").waitFor();
  await page.getByTestId("pinned-summary").waitFor();
  await focusedPane(page).getByTestId("composer-trigger-command").waitFor();
  await h.reload();
  await page.getByTestId("ui-mods-button").waitFor();
  await page.getByTestId("new-pane").waitFor();
  await focusedPane(page).getByTestId("composer-trigger-skill").waitFor();

  // 7. The presets: Enkel gives the minimal bar, Rolig clears everything again.
  let presets = await openWorkspaceSettings(page);
  await presets.getByRole("button", { name: "Enkel (Kode-fokus)" }).click();
  await backToApp(page);
  await page.getByTestId("topbar-minimal").waitFor();
  assert.equal(await page.locator(".composer-triggers").count(), 0, "Enkel har ingen snarveirad");
  presets = await openWorkspaceSettings(page);
  await presets.getByRole("button", { name: "Rolig", exact: true }).click();
  await waitFor(async () => {
    const s = (await h.api("GET", "/api/bootstrap")).settings;
    return ["topbarLayout", "topbarShowPanes", "topbarShowExtras", "sidebarSimple", "composerSimple", "composerShowTriggers", "composerStyle"].every((key) => !(key in s));
  }, "Rolig fjerner alle valg");
  await backToApp(page);
  await waitFor(async () => (await page.getByTestId("topbar-minimal").count()) === 0 && (await page.getByTestId("new-pane").count()) === 0 && (await page.getByTestId("ui-mods-button").count()) === 0, "rolig igjen");
  // Toggling Festet sammendrag from ⋯ shows and hides the pin right away in Rolig even without a goal.
  await page.getByTestId("more-options").click();
  await page.getByRole("menu", { name: "Flere valg" }).getByRole("menuitemcheckbox", { name: /Festet sammendrag/ }).click();
  await page.getByTestId("pinned-summary").waitFor();
  await page.getByTestId("more-options").click();
  await page.getByRole("menu", { name: "Flere valg" }).getByRole("menuitemcheckbox", { name: /Festet sammendrag/ }).click();
  await waitFor(async () => (await page.getByTestId("pinned-summary").count()) === 0, "nålen skjules igjen");
}, { calmWorkspace: true, viewport: { width: 1440, height: 900 } });

flow("Rolig og Full: topplinjen overlapper ikke fra 1440 til 390 px", async (h) => {
  const { page } = h;
  const project = await h.createProject("Verksted med et ganske langt navn");
  const thread = await h.createThread(project.id);
  await h.api("PATCH", `/api/threads/${thread.id}`, { title: "En ganske lang samtaletittel som må korte seg ned pent i smale vinduer" });
  await threadItem(page, thread.id).waitFor();
  await threadItem(page, thread.id).click();
  await pane(page, thread.id).waitFor();
  for (const look of ["calm", "full"] as const) {
    if (look === "full") await h.api("PATCH", "/api/settings", { topbarShowPanes: true, topbarShowExtras: true, composerShowTriggers: true });
    await page.setViewportSize({ width: 1440, height: 860 });
    if (look === "full") await page.getByTestId("ui-mods-button").waitFor();
    for (const width of [1440, 1180, 1080, 1024, 860, 760, 600, 480, 390]) {
      await page.setViewportSize({ width, height: 860 });
      await settled(page);
      assert.deepEqual(await overlaps(page), { found: [], outside: [], scroll: false }, `${look} ${width}px`);
    }
  }
}, { calmWorkspace: true, viewport: { width: 1440, height: 860 } });
