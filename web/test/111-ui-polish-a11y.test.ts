// 1.6.3: keyboard and screen reader polish, the missing-key cue in the model menu, recovery from
// a failed run, and a top bar whose controls never overlap.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { SIMPLE_WORKSPACE } from "../../shared/protocol.ts";
import { flow, pane, send, threadItem, waitFor } from "./harness.ts";

const focusedIn = (page: Page, selector: string) => page.evaluate((s) => !!document.activeElement?.closest(s), selector);

flow("Trådoversikten tar fokus, går rundt med Tab, lukkes med Escape og viser alle underagenter", async (h) => {
  const { page } = h;
  const project = await h.createProject("Verksted");
  const parent = await h.createThread(project.id);
  for (let i = 1; i <= 10; i++) await h.api("POST", "/api/threads", { mode: "code", projectId: project.id, sideOf: parent.id, title: `Underagent ${i}` });
  await h.api("PATCH", "/api/settings", SIMPLE_WORKSPACE);
  await threadItem(page, parent.id).getByText(parent.title, { exact: true }).click();
  await pane(page, parent.id).waitFor();

  const trigger = page.getByTestId("thread-details-button");
  await trigger.click();
  const card = page.getByRole("dialog", { name: "Trådoversikt" });
  await card.waitFor();
  await waitFor(() => focusedIn(page, ".details-card"), "fokus flyttes inn i oversikten");

  // Eight rows, then a button for the rest; every status dot has text for a screen reader.
  const agents = card.getByTestId("details-agent");
  await waitFor(async () => await agents.count() === 8, "åtte underagenter vises først");
  assert.match(await agents.first().locator(".sr-only").textContent() ?? "", /\S: $/);
  const more = card.getByTestId("details-agents-all");
  assert.equal(await more.textContent(), "Vis alle underagenter (10)");
  assert.equal(await more.getAttribute("aria-expanded"), "false");
  await more.click();
  await waitFor(async () => await agents.count() === 10, "alle ti vises");
  assert.equal(await more.getAttribute("aria-expanded"), "true");

  // Tab and Shift+Tab stay inside the card.
  await more.focus();
  const buttons = await card.locator("button:not([disabled]), a[href]").count();
  for (let i = 0; i < buttons + 2; i++) await page.keyboard.press("Tab");
  assert.ok(await focusedIn(page, ".details-card"), "Tab går rundt i kortet");
  for (let i = 0; i < buttons + 2; i++) await page.keyboard.press("Shift+Tab");
  assert.ok(await focusedIn(page, ".details-card"), "Shift+Tab går rundt i kortet");

  await page.keyboard.press("Escape");
  await card.waitFor({ state: "detached" });
  await waitFor(() => trigger.evaluate((button) => button === document.activeElement), "fokus tilbake på knappen");
}, { viewport: { width: 1280, height: 860 } });

flow("radiogruppen for startsiden i Kode flytter valget med piltastene", async (h) => {
  const { page } = h;
  await page.keyboard.press("Control+Comma");
  await page.locator(".settings-nav").getByRole("button", { name: "Kode", exact: true }).click();
  const group = page.getByRole("radiogroup", { name: "Startsiden i Kode", exact: true });
  const text = group.getByRole("radio", { name: /^Tekst/ });
  const tokens = group.getByRole("radio", { name: /^Token-historikk/ });
  assert.equal(await text.getAttribute("aria-checked"), "true");
  assert.equal(await text.getAttribute("tabindex"), "0");
  assert.equal(await tokens.getAttribute("tabindex"), "-1", "bare det valgte alternativet er et Tab-stopp");
  await text.focus();
  await page.keyboard.press("ArrowRight");
  await waitFor(async () => await tokens.getAttribute("aria-checked") === "true", "pil høyre velger neste");
  assert.ok(await tokens.evaluate((radio) => radio === document.activeElement), "fokus følger valget");
  await waitFor(async () => (await h.api("GET", "/api/bootstrap")).settings.codeStart === "tokens", "valget lagres");
  await page.keyboard.press("Home");
  await waitFor(async () => await text.getAttribute("aria-checked") === "true", "Home går til første");
  await page.keyboard.press("ArrowLeft");
  const last = group.getByRole("radio").last();
  await waitFor(async () => await last.getAttribute("aria-checked") === "true", "pil venstre fra første går rundt til siste");
});

flow("modell uten nøkkel er merket i menyen, og feilen tilbyr veien til nøkkelen", async (h) => {
  const { page } = h;
  h.allow(/status of 4\d\d/);
  const provider = await h.api("POST", "/api/providers", { kind: "anthropic", name: "Anthropic uten nøkkel", presetId: "anthropic", baseUrl: "https://api.anthropic.com" });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Claude uten nøkkel", model: "claude-test", contextWindow: 200000 });
  await h.reload();
  await page.getByTestId("model-button").click();
  const option = page.getByRole("option", { name: model.name, exact: true });
  await option.waitFor();
  await option.getByTestId("model-no-key").getByText("Ingen nøkkel", { exact: true }).waitFor();
  assert.equal(await option.getAttribute("aria-description"), "Ingen API-nøkkel for Anthropic uten nøkkel");
  assert.equal(await page.getByRole("option", { name: /^Demo-modell/ }).getByTestId("model-no-key").count(), 0, "demo-modellen trenger ingen nøkkel");
  await option.click();

  await send(page, "hei");
  const error = page.getByRole("group", { name: "Kjøringen feilet", exact: true }).last();
  await error.getByText("Mangler API-nøkkel for Anthropic", { exact: true }).waitFor();
  await waitFor(async () => /^Kjøringen feilet: Mangler API-nøkkel for Anthropic/.test(await page.getByTestId("run-error-announcement").textContent() ?? ""), "feilen leses opp én gang");

  // A repeated identical failure must still trigger a fresh DOM mutation for screen readers.
  await page.evaluate(() => {
    const region = document.querySelector('[data-testid="run-error-announcement"]')!;
    (window as any).__errorAnnouncements = [];
    const obs = new MutationObserver(() => {
      const text = region.textContent?.trim();
      if (text) (window as any).__errorAnnouncements.push(text);
    });
    obs.observe(region, { childList: true, characterData: true, subtree: true });
  });
  await error.getByRole("button", { name: "Prøv igjen", exact: true }).click();
  await waitFor(async () => (await page.evaluate(() => (window as any).__errorAnnouncements.length)) >= 1, "gjentatt lik feil annonseres på nytt");

  // Switching models from the error card keeps "Prøv igjen" available and lets the user recover.
  await error.getByRole("button", { name: "Bytt modell", exact: true }).click();
  await page.getByRole("combobox", { name: "Søk etter modeller" }).fill("Demo");
  await page.getByRole("option", { name: /^Demo-modell/ }).click();
  const retryAfterSwitch = error.getByRole("button", { name: "Prøv igjen", exact: true });
  await retryAfterSwitch.waitFor();
  await retryAfterSwitch.click();
  await waitFor(async () => (await page.locator('[data-row="text"]').count()) >= 1, "bytt-modell-og-prøv-igjen gir svar");

  // Switching back to the keyless model and failing again lets us jump straight to provider settings.
  await page.getByTestId("model-button").click();
  await page.getByRole("combobox", { name: "Søk etter modeller" }).fill("Claude");
  await page.getByRole("option", { name: /^Claude uten nøkkel/ }).click();
  await send(page, "hei igjen");
  const latestError = page.getByRole("group", { name: "Kjøringen feilet", exact: true }).last();
  await latestError.getByText("Mangler API-nøkkel for Anthropic", { exact: true }).waitFor();
  await latestError.getByRole("button", { name: "Åpne Modeller og leverandører", exact: true }).click();
  await page.locator(`#provider-card-${provider.id}`).waitFor();
  await waitFor(() => focusedIn(page, `#provider-card-${provider.id}`), "leverandøren får fokus");
});

flow("standard tillatelsesmodus skifter ikke til full tilgang med ett piltasttrykk", async (h) => {
  const { page } = h;
  await page.keyboard.press("Control+Comma");
  await page.locator(".settings-nav").getByRole("button", { name: "Tillatelser", exact: true }).click();
  const group = page.getByRole("radiogroup", { name: "Standard tillatelsesmodus", exact: true });
  const ask = group.getByRole("radio", { name: /^Spør/ });
  const accept = group.getByRole("radio", { name: /^Godta redigeringer/ });
  const full = group.getByRole("radio", { name: /^Full tilgang/ });
  await ask.focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await full.getAttribute("aria-checked"), "false", "ArrowUp fra Spør pakker ikke rundt til Full tilgang");
  await page.keyboard.press("ArrowDown");
  assert.ok(await accept.evaluate((el) => el === document.activeElement), "piltast flytter fokus");
  assert.equal(await accept.getAttribute("aria-checked"), "false", "piltast lagrer ikke før Enter/Space");
  assert.equal((await h.api("GET", "/api/bootstrap")).settings.defaultPermissionMode, "ask");
});

flow("toppfeltets knapper overlapper ikke i bred, smal og mobil bredde", async (h) => {
  const { page } = h;
  const project = await h.createProject("Verksted med et ganske langt navn");
  const thread = await h.createThread(project.id);
  const overlaps = () => page.evaluate(() => {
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
  for (const opened of [false, true]) {
    if (opened) {
      await page.setViewportSize({ width: 1440, height: 860 });
      await threadItem(page, thread.id).getByText(thread.title, { exact: true }).click();
      await pane(page, thread.id).waitFor();
    }
    for (const width of [1440, 900, 861, 760, 480, 390]) {
      await page.setViewportSize({ width, height: 860 });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.deepEqual(await overlaps(), { found: [], outside: [], scroll: false }, `${opened ? "tråd" : "start"} ${width}px`);
    }
  }
  // Focus ring around the thread title must not be clipped vertically at 900px (sidebar open) or 800px.
  for (const width of [900, 800]) {
    await page.setViewportSize({ width, height: 860 });
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const titleBtn = page.getByTestId("topbar-title");
    await titleBtn.focus();
    const clip = await page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="topbar-title"]')!;
      const ancestors = [btn.closest<HTMLElement>(".topbar-title"), btn.closest<HTMLElement>(".topbar-mid")].filter(Boolean) as HTMLElement[];
      return ancestors.map((el) => ({ cls: el.className, overflowY: getComputedStyle(el).overflowY }));
    });
    for (const item of clip) assert.equal(item.overflowY, "visible", `${width}px ${item.cls} skal ikke klippe fokusringen loddrett`);
  }
}, { viewport: { width: 1440, height: 860 } });
