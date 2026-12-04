import assert from "node:assert/strict";
import { flow, threadItem, waitFor } from "./harness.ts";

flow("modellvelgeren: leverandørfilter, favoritter, tastatur og oppsett i Chat og Kode", async (h) => {
  const { page } = h;
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "OpenRouter test", baseUrl: "http://127.0.0.1:9/v1" });
  await h.api("POST", "/api/models", { providerId: provider.id, name: "Beta stor", model: "beta-stor", contextWindow: 100000 });
  await h.api("PATCH", "/api/settings", { defaultModelId: "mock-demo" });
  const button = page.getByTestId("model-button");
  await button.press("ArrowDown");
  const menu = page.getByTestId("model-menu");
  const search = page.getByRole("combobox", { name: "Søk etter modeller" });
  await waitFor(() => search.evaluate((element) => element === document.activeElement), "søkefeltet får fokus");
  const list = page.getByRole("listbox", { name: "Modeller" });
  await list.getByRole("option", { name: /Demo-modell/, selected: true }).waitFor();
  assert.equal(await menu.getByTestId("model-permissions").count(), 0, "Chat har egne verktøyvalg");
  const columns = await menu.evaluate((el) => [".model-providers", ".model-middle", ".model-extra"].map((selector) => el.querySelector(selector)!.getBoundingClientRect().left));
  assert.ok(columns[0] < columns[1] && columns[1] < columns[2], "leverandørskinnen, modellene og tenkeinnsatsen ligger i tre kolonner");
  const favoriteTab = menu.getByRole("button", { name: /Favoritter/ });
  await favoriteTab.click();
  await menu.getByText(/Ingen favoritter ennå/).waitFor();
  await menu.getByRole("button", { name: /^OpenRouter test/ }).click();
  await search.fill("openrouter beta");
  const beta = list.getByRole("option", { name: "Beta stor" });
  await beta.waitFor();
  assert.equal(await list.getByRole("option").count(), 1);
  const star = menu.getByRole("button", { name: "Favoritt: Beta stor" });
  await star.click();
  await star.and(menu.locator('[aria-pressed="true"]')).waitFor();
  await search.press("Enter");
  await list.waitFor({ state: "detached" });
  assert.equal(await button.evaluate((element) => element === document.activeElement), true);
  await button.getByText("Beta stor", { exact: true }).waitFor();
  await button.click();
  await favoriteTab.and(menu.locator('[aria-pressed="true"]')).waitFor();
  await beta.and(menu.locator('[aria-selected="true"]')).waitFor();
  await page.keyboard.press("Escape");

  await h.reload();
  const project = await h.createProject("Picker workspace");
  await page.locator(".sidebar").getByRole("button", { name: "Ny tråd", exact: true }).click();
  await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(project.name) }).click();
  await button.click();
  // Kode: the bar under the columns names the permission and opens the Tillatelser popover.
  await menu.getByTestId("model-permission-button").getByText("Be om godkjenning").waitFor();
  assert.equal(await menu.getByTestId("model-permissions").count(), 0, "tillatelsene har sin egen popover");
  const codeMenu = page.getByTestId("model-permissions");
  await favoriteTab.click();
  await beta.waitFor();
  await star.click();
  await menu.getByText(/Ingen favoritter ennå/).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await button.evaluate((element) => element === document.activeElement), true);
  await button.click();
  await menu.getByTestId("model-permission-button").click();
  await menu.waitFor({ state: "detached" });
  await codeMenu.getByRole("radio", { name: "Be om godkjenning", checked: true }).waitFor();
  await codeMenu.getByRole("button", { name: "Planmodus" }).click();
  await codeMenu.getByRole("button", { name: "Planmodus", pressed: true }).waitFor();
  await page.keyboard.press("Escape");
  const field = page.getByLabel("Melding", { exact: true });
  await field.fill("hjelp");
  await field.press("Enter");
  await waitFor(async () => (await h.api("GET", "/api/bootstrap")).threads.some((thread: any) => thread.mode === "code" && thread.planMode), "planmodus brukes fra første melding");
});

flow("modell og innsats: menyen holder seg ved knappen gjennom filtrering, smalt vindu og nivåvalg", async (h) => {
  const { page } = h;
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Lokal liste", baseUrl: "http://127.0.0.1:9/v1" });
  for (let index = 0; index < 18; index++) {
    await h.api("POST", "/api/models", { providerId: provider.id, name: `Modell ${index}`, model: `modell-${index}`, contextWindow: 100000 });
  }
  const button = page.getByTestId("model-button");
  await button.click();
  const popup = page.locator(".popover:has(.model-menu)");
  const search = page.getByRole("combobox", { name: "Søk etter modeller" });
  await popup.waitFor();
  await popup.getByRole("button", { name: /^Lokal liste/ }).click();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  assert.equal(await popup.evaluate((element) => element.closest(".pane") === null), true, "menyen slipper ut av rutens contain:strict");
  const before = (await popup.boundingBox())!;
  const trigger = (await button.boundingBox())!;
  assert.ok(Math.abs(before.y + before.height + 6 - trigger.y) < 1, "menyen er forankret over knappen");
  assert.equal(await page.locator(".model-list").evaluate((element) => element.scrollHeight > element.clientHeight), true);
  await search.fill("Modell 17");
  await waitFor(async () => (await page.getByRole("option").count()) === 1, "filtrert til én modell");
  const filtered = (await popup.boundingBox())!;
  assert.ok(Math.abs(filtered.x - before.x) < 1);
  assert.ok(Math.abs(filtered.y + filtered.height - before.y - before.height) < 1, "filtrering beholder forankringen");
  await search.fill("");
  await page.setViewportSize({ width: 540, height: 600 });
  await waitFor(async () => {
    const box = (await popup.boundingBox())!;
    const anchor = (await button.boundingBox())!;
    return box.x >= 7 && box.y >= 7 && box.x + box.width <= 533 && box.y + box.height <= anchor.y - 5;
  }, "menyen følger knappen og holder seg i det smale vinduet");
  await page.keyboard.press("Escape");

  await button.press("ArrowUp");
  const effort = popup.getByTestId("model-effort");
  await effort.getByRole("radio", { name: "Lav", exact: true }).click();
  await effort.getByRole("radio", { name: "Lav", checked: true, exact: true }).waitFor();
  await effort.getByRole("radio", { name: "Standard", exact: true }).click();
  await effort.getByRole("radio", { name: "Standard", checked: true, exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await button.evaluate((element) => element === document.activeElement), true);
});

flow("innsats på eksisterende tråd: raske valg og nullstilling lagrer alltid siste ønske", async (h) => {
  const { page } = h;
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "OpenRouter innsats", baseUrl: "https://openrouter.ai/api/v1" });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Innsatsmodell", model: "test-effort", contextWindow: 100000, thinking: true, effort: "medium" });
  const thread = await h.createThread(null);
  await h.api("PATCH", `/api/threads/${thread.id}`, { modelId: model.id, reasoning: "xhigh" });
  await h.reload();
  await threadItem(page, thread.id).locator(".thread-text").click();
  const button = page.getByTestId("model-button");
  await button.getByText("Ekstra høy", { exact: true }).waitFor();
  await button.click();
  const effort = page.getByTestId("model-effort");
  const level = (name: string) => effort.getByRole("radio", { name, exact: true });
  const chosen = (name: string) => effort.getByRole("radio", { name, exact: true, checked: true });
  const requested: Array<string | null> = [];
  let release!: () => void;
  let blocked = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/threads/${thread.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    const value = route.request().postDataJSON().reasoning;
    if (value === undefined) return route.continue();
    requested.push(value);
    if (value === "max") await blocked;
    await route.continue();
  });
  const savedEffort = async () => (await h.api("GET", "/api/bootstrap")).threads.find((item: any) => item.id === thread.id).reasoning;
  try {
    await level("Maks").click();
    await waitFor(() => requested.length === 1, "Maks-forespørselen holdes tilbake");
    await chosen("Maks").waitFor();
    await level("Ekstra høy").click();
    await chosen("Ekstra høy").waitFor();
    assert.deepEqual(requested, ["max"], "nytt valg sendes etter forrige forespørsel");
    release();
    await waitFor(async () => requested.length === 2 && await savedEffort() === "xhigh", "returen til allerede lagret nivå blir sist lagret");
    assert.deepEqual(requested, ["max", "xhigh"]);
    await chosen("Ekstra høy").waitFor();
    await button.getByText("Ekstra høy", { exact: true }).waitFor();

    blocked = new Promise<void>((resolve) => { release = resolve; });
    await level("Maks").click();
    await waitFor(() => requested.length === 3, "andre Maks-forespørsel holdes tilbake");
    await level("Standard").click();
    await chosen("Standard").waitFor();
    release();
    await waitFor(async () => requested.length === 4 && await savedEffort() === null, "nullstilling kommer etter det eldre Maks-valget");
    assert.deepEqual(requested, ["max", "xhigh", "max", null]);
    await chosen("Standard").waitFor();
  } finally {
    release();
    await page.unroute(`**/api/threads/${thread.id}`);
  }

  // Sending a message waits for the selected effort to reach the server. No provider is called.
  let messageCount = 0;
  let messageEffort: string | null | undefined;
  await page.route(`**/api/threads/${thread.id}/messages`, async (route) => {
    messageEffort = await savedEffort();
    messageCount++;
    await route.fulfill({ status: 204 });
  });
  blocked = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/threads/${thread.id}`, async (route) => {
    if (route.request().method() === "PATCH" && route.request().postDataJSON().reasoning === "max") await blocked;
    await route.continue();
  });
  try {
    await level("Maks").click();
    await chosen("Maks").waitFor();
    await page.keyboard.press("Escape");
    const field = page.getByLabel("Melding", { exact: true });
    await field.fill("Melding etter innsatsvalg");
    await field.press("Enter");
    await waitFor(async () => await field.inputValue() === "", "send venter med ryddet felt");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(messageCount, 0, "ingen tur starter med et eldre innsatsnivå");
    release();
    await waitFor(() => messageCount === 1, "meldingen sendes etter lagret innsats");
    assert.equal(messageEffort, "max");
  } finally {
    release();
    await page.unroute(`**/api/threads/${thread.id}`);
  }

  await button.click();
  await level("Standard").click();
  await waitFor(async () => await savedEffort() === null, "standard er lagret før feilprøven");
  h.allow(/status of 503/);
  let releaseError!: () => void;
  const errorGate = new Promise<void>((resolve) => { releaseError = resolve; });
  await page.route(`**/api/threads/${thread.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    await errorGate;
    await route.fulfill({ status: 503, json: { error: "Innsats kunne ikke lagres" } });
  });
  try {
    await level("Lav").click();
    await page.keyboard.press("Escape");
    const field = page.getByLabel("Melding", { exact: true });
    await field.fill("Utkast ved lagrefeil");
    await field.press("Enter");
    await waitFor(async () => await field.inputValue() === "", "send venter på innsatslagring");
    releaseError();
    await page.getByText("Innsats kunne ikke lagres", { exact: true }).waitFor();
    await waitFor(async () => await field.inputValue() === "Utkast ved lagrefeil", "lagrefeil beholder usendt utkast");
    assert.equal(messageCount, 1, "meldingen ved lagrefeil ble ikke sendt");
    await button.click();
    await chosen("Standard").waitFor();
    assert.equal(await savedEffort(), null, "lagrefeil viser serverens bekreftede standard");
  } finally {
    releaseError();
  }
});
