// Wave 4 end to end in headless Chrome: the composer's favourite bar in Direkte API (Standard and
// Romslig) and in ACP & Pi, the fallback model for the app and per project, each project's own
// agent and model for new agent threads, and a turn that falls back when the chosen model answers
// 429. The providers are local stand-ins and every agent is a scripted fixture: no real API is
// called, no CLI is looked for or started, and nothing outside the temp folders is read.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import { NO_FALLBACK_MODEL, type Project, type Settings } from "../../shared/protocol.ts";
import type { AgentDriver, DriverEventSink, DriverTurnRequest } from "../../server/src/drivers/types.ts";
import { httpError, openaiText, sse, startFakeLlm } from "../../server/test/fake-llm.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, pane, ROOT, send, waitFor, watchErrors } from "./harness.ts";

const DEMO = "mock-demo";
const FAVORITES_KEY = "ad-favorite-models";
const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 760, height: 720 };

type Turn = (request: DriverTurnRequest, sink: DriverEventSink) => Promise<void>;
type ServerHarness = Awaited<ReturnType<typeof startHarness>>;

// Stands in for a built-in adapter that is installed, signed in and lists its models.
function fixtureDriver(id: string, name: string, models: Array<{ id: string; name: string }>, turn: Turn = async () => {}): AgentDriver {
  const capabilities = { streaming: true, thinking: true, planMode: true, steer: false, resumeSession: true, mcpForwarding: false, multiModel: true };
  return {
    id, name, kind: "acp", capabilities,
    async discover() {
      return { id, name, kind: "acp", capabilities, authState: "ready", installed: true, checkedAt: Date.now(), command: "acp-fixture", models };
    },
    async startTurn(request, sink) {
      await turn(request, sink);
      return {};
    },
    close() {},
  };
}

const CLAUDE_MODELS = [{ id: "opus", name: "Opus fixture" }, { id: "sonnet", name: "Sonnet fixture" }];
const CODEX_MODELS = [{ id: "codex-max", name: "Codex Max fixture" }, { id: "codex-mini", name: "Codex Mini fixture" }];

// A server with a temp data folder and home. The two fixture agents replace every built-in adapter.
async function workspace(context: TestContext, kind: "api" | "acp", turn?: Turn): Promise<{ h: ServerHarness; project: (name: string) => Promise<Project> }> {
  const root = tempDir(context, "ad-ui-w4-");
  const home = tempDir(context, "ad-ui-w4-home-");
  const webDist = process.env.AD_WEB_DIST ?? path.join(ROOT, "web/dist");
  assert.ok(existsSync(path.join(webDist, "build-info.json")), "Build the web UI first");
  // The server runs in this process: anything that reads the environment gets the temporary home.
  const realHome = process.env.HOME;
  process.env.HOME = home;
  context.after(() => {
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
  });
  const emptyBin = path.join(home, "empty-bin");
  mkdirSync(emptyBin);
  const h = await startHarness(context, { webDist, homeDir: home, mockDelayMs: 1, driverSetupEnv: () => ({ PATH: emptyBin, HOME: home }) });
  await h.api("PATCH", "/api/settings", { workspaceKind: kind, workspaceChosen: true, welcomeDone: true, enabledExternalDrivers: ["acp:claude-code", "acp:codex"] });
  for (const driver of h.app.drivers.list()) if (driver.kind !== "direct") await h.app.drivers.unregister(driver.id);
  h.app.drivers.register(fixtureDriver("acp:claude-code", "Claude fixture", CLAUDE_MODELS, turn));
  h.app.drivers.register(fixtureDriver("acp:codex", "Codex fixture", CODEX_MODELS, turn));
  await h.api("POST", "/api/drivers/discover");
  const project = (name: string) => {
    const folder = path.join(root, name);
    mkdirSync(folder);
    return h.project(folder);
  };
  return { h, project };
}

// An OpenAI-compatible provider with one model each. Nothing listens on port 9 unless a test passes a stand-in.
async function fakeModel(h: ServerHarness, name: string, url = "http://127.0.0.1:9"): Promise<string> {
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: `${name}-leverandør`, baseUrl: `${url}/v1`, apiKey: "test-key" });
  return (await h.api("POST", "/api/models", { providerId: provider.id, name, model: name.toLowerCase().replace(/\s+/g, "-"), contextWindow: 100_000 })).id;
}

// A page of its own, in Kode, with its own (empty) list of favourites.
async function openApp(browser: Browser, link: string, errors: string[], options: { viewport?: { width: number; height: number }; theme?: "light" | "dark" } = {}): Promise<Page> {
  const browserContext = await browser.newContext({ locale: "nb-NO", viewport: options.viewport ?? WIDE, colorScheme: options.theme ?? "dark" });
  await browserContext.addInitScript((prefs) => { if (!localStorage.getItem("ad-ui")) localStorage.setItem("ad-ui", JSON.stringify(prefs)); }, { mode: "code", sidebarWidth: 280 });
  const page = await browserContext.newPage();
  watchErrors(page, errors);
  await page.goto(link);
  await page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });
  await page.locator(".composer").first().waitFor();
  return page;
}

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  assert.ok(found, "the element is laid out");
  return { left: found.x, top: found.y, right: found.x + found.width, bottom: found.y + found.height, width: found.width, height: found.height };
};
type Box = Awaited<ReturnType<typeof box>>;
const boxes = async (locator: Locator) => Promise.all((await locator.all()).map(box));
const inside = (inner: Box, outer: Box, slack = 0.5) =>
  inner.left >= outer.left - slack && inner.right <= outer.right + slack && inner.top >= outer.top - slack && inner.bottom <= outer.bottom + slack;
const same = (values: number[], slack = 0.5) => Math.max(...values) - Math.min(...values) <= slack;
const focused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
const cut = (locator: Locator) => locator.evaluate((element) => element.scrollWidth > element.clientWidth);
const settingsOf = async (h: ServerHarness): Promise<Settings> => (await h.api<{ settings: Settings }>("GET", "/api/bootstrap")).settings;
const projectOf = async (h: ServerHarness, id: string): Promise<Project> => (await h.api<{ projects: Project[] }>("GET", "/api/bootstrap")).projects.find((item) => item.id === id)!;

// WCAG contrast of an element's text against what is painted behind it. A canvas does the colour
// maths, so translucent layers and every CSS colour notation are composited the way the page is.
const contrast = (locator: Locator) => locator.evaluate((element) => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext("2d", { willReadFrequently: true })!;
  const layers: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, 1, 1);
  for (const layer of layers) {
    pen.fillStyle = layer;
    pen.fillRect(0, 0, 1, 1);
  }
  const behind = [...pen.getImageData(0, 0, 1, 1).data];
  pen.fillStyle = getComputedStyle(element).color;
  pen.fillRect(0, 0, 1, 1);
  const text = [...pen.getImageData(0, 0, 1, 1).data];
  const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.slice(0, 3).map((value) => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(behind), luminance(text)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
});

// The same as a star in the model menu, for many models at once: the list is rewritten and the
// app is told the way another window tells it.
const setFavorites = (page: Page, keys: string[]) => page.evaluate(([key, value]) => {
  localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", { key }));
}, [FAVORITES_KEY, JSON.stringify(keys)] as const);

const openSettings = async (page: Page, section: string) => {
  if (!await page.locator(".sidebar").count()) await page.getByRole("button", { name: "Vis eller skjul sidefanen" }).click();
  await page.locator(".sidebar").getByRole("button", { name: "Innstillinger" }).first().click();
  await page.locator(".settings-nav").getByRole("button", { name: section, exact: true }).click();
};
const closeSettings = async (page: Page) => {
  await page.getByRole("button", { name: "Tilbake til appen" }).click();
  await page.locator(".settings-nav").waitFor({ state: "detached" });
};

// Rediger prosjekt on the Agent tab, from the project's own menu in the sidebar.
async function editProject(page: Page, name: string): Promise<Locator> {
  if (!await page.locator(".sidebar").count()) await page.getByRole("button", { name: "Vis eller skjul sidefanen" }).click();
  const group = page.locator(`.sidebar .group[data-project="${name}"]`).first();
  await group.locator(".group-head").hover();
  await group.getByRole("button", { name: "Valg for prosjektet" }).click();
  await page.getByRole("menuitem", { name: "Rediger prosjekt…" }).click();
  const dialog = page.getByRole("dialog", { name: "Rediger prosjekt" });
  await dialog.getByRole("tab", { name: "Agent" }).click();
  return dialog;
}

// A menu opened from inside a modal dialog must be the thing under the pointer, and inside the window.
async function menuIsOnTop(page: Page, menu: Locator): Promise<void> {
  const area = await box(menu);
  const viewport = page.viewportSize()!;
  assert.ok(inside(area, { left: 0, top: 0, right: viewport.width, bottom: viewport.height, width: viewport.width, height: viewport.height }), "the menu is inside the window");
  for (const item of await menu.getByRole("menuitemradio").all()) {
    const at = await box(item);
    const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role="menu"]'), [at.left + at.width / 2, at.top + at.height / 2]);
    assert.ok(hit, `«${(await item.textContent())?.trim()}» can be clicked`);
  }
}

test("Direkte API: the favourite bar appears with the first star, switches the model in one click in Standard and Romslig, scrolls in one row, and goes with the last star", { timeout: 120_000 }, async (context) => {
  const { h, project } = await workspace(context, "api");
  const alfa = await fakeModel(h, "Alfa");
  const beta = await fakeModel(h, "Beta");
  const extra: string[] = [];
  for (const name of ["Gamma med et langt navn som ikke får plass", "Delta Reasoner Preview", "Epsilon Coder Turbo", "Zeta Flash Thinking", "Omega Instruct Mini"]) extra.push(await fakeModel(h, name));
  const main = await project("kontrollplan");
  await h.api("PATCH", "/api/settings", { defaultModelId: alfa, composerStyle: "standard" });

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    await page.locator(`.sidebar .group[data-project="${main.name}"] .group-title`).first().click();
    const composer = page.locator(".pane-inner.focused .composer, .solo .pane-inner .composer").first();
    const field = composer.locator("textarea");
    const strip = composer.getByTestId("composer-favorites");
    const chips = strip.getByTestId("composer-favorite-chip");
    const chip = (name: string) => chips.filter({ hasText: name });
    const button = composer.getByTestId("model-button");
    const menu = page.getByTestId("model-menu");
    const pressed = () => chips.evaluateAll((list) => list.map((item) => item.getAttribute("aria-pressed")));
    await button.getByText("Alfa", { exact: true }).waitFor();

    // No favourites: no bar at all, and the composer is as tall as it always was.
    assert.equal(await strip.count(), 0);
    const bare = await box(composer);

    // Two stars in the model menu: the bar is there at once, behind the open menu, in star order.
    await button.click();
    await menu.getByRole("button", { name: /^Alfa-leverandør/ }).click();
    await menu.getByRole("button", { name: "Favoritt: Alfa", exact: true }).click();
    await strip.waitFor();
    assert.deepEqual(await chips.allTextContents(), ["Alfa"]);
    await menu.getByRole("button", { name: /^Beta-leverandør/ }).click();
    await menu.getByRole("button", { name: "Favoritt: Beta", exact: true }).click();
    await waitFor(async () => await chips.count() === 2, "two favourite chips");
    assert.deepEqual(await chips.allTextContents(), ["Alfa", "Beta"]);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.equal(await strip.getAttribute("aria-label"), "Favorittmodeller");
    assert.deepEqual(await pressed(), ["true", "false"], "the model in use is the pressed chip");
    assert.equal(await chip("Alfa").getAttribute("title"), "Alfa · Alfa-leverandør");
    for (const icon of await chips.locator("svg.provider-glyph").all()) assert.deepEqual([(await box(icon)).width, (await box(icon)).height], [13, 13], "every chip has its provider's mark at full size");

    // The bar is one row between the text and the foot, inside the composer, and adds only its own height.
    const withBar = await box(composer);
    const stripBox = await box(strip);
    assert.ok(inside(stripBox, withBar), "the bar is inside the composer");
    assert.ok(stripBox.top >= (await box(field)).bottom - 0.5 && stripBox.bottom <= (await box(composer.locator(".composer-foot"))).top + 0.5, "between the text and the foot");
    assert.equal(withBar.bottom, bare.bottom, "the composer grows upwards");
    assert.ok(withBar.height > bare.height && withBar.height - bare.height <= stripBox.height + 6, `only the bar is added: ${withBar.height - bare.height}`);
    assert.ok(Math.abs((await box(chips.first())).left - (await box(composer.locator(".composer-foot svg").first())).left) <= 2, "the first chip starts where the foot does");
    assert.equal(await strip.getAttribute("data-more"), null, "two chips fit: no edge fades");

    // One click on the other chip switches the model: no menu, no layout shift, and the text keeps the focus.
    await field.focus();
    const before = await boxes(chips);
    await chip("Beta").hover();
    assert.deepEqual(await boxes(chips), before, "nothing moves under the pointer");
    await chip("Beta").click();
    await button.getByText("Beta", { exact: true }).waitFor();
    assert.deepEqual(await pressed(), ["false", "true"]);
    assert.equal(await menu.count(), 0, "the model menu never opened");
    assert.deepEqual(await boxes(chips), before, "nothing moves on a click");
    assert.deepEqual(await box(composer), withBar);
    assert.ok(await focused(field), "the click leaves the focus in the message field");

    // By keyboard: the chips are ordinary buttons with a visible focus ring.
    await chip("Alfa").focus();
    await page.keyboard.press("Enter");
    await button.getByText("Alfa", { exact: true }).waitFor();
    assert.deepEqual(await pressed(), ["true", "false"]);
    await page.keyboard.press("Tab");
    assert.ok(await focused(chip("Beta")));
    assert.match(await chip("Beta").evaluate((element) => getComputedStyle(element).outlineStyle), /solid|auto/, "a focused chip has a focus ring");

    // The chosen and the other chip read clearly in both themes (WCAG AA for normal text).
    for (const theme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.mouse.move(640, 300);
      await field.focus();
      await page.waitForTimeout(250); // the colours fade over 150 ms
      for (const name of ["Alfa", "Beta"]) {
        const ratio = await contrast(chip(name).locator(".composer-favorite-name"));
        assert.ok(ratio >= 4.5, `${name} in ${theme}: contrast ${ratio.toFixed(2)}`);
      }
      const look = (name: string) => chip(name).evaluate((element) => [getComputedStyle(element).borderTopColor, getComputedStyle(element).backgroundColor]);
      assert.notDeepEqual(await look("Alfa"), await look("Beta"), `the chosen chip stands out in ${theme}`);
    }
    await page.emulateMedia({ colorScheme: "dark" });

    // Seven favourites, one of them long: still one row of the same height. What does not fit is
    // behind a faded edge, and the wheel and the keyboard both reach it.
    await setFavorites(page, [alfa, beta, ...extra]);
    await waitFor(async () => await chips.count() === 7, "seven favourite chips");
    assert.ok(same((await boxes(chips)).map((item) => item.top)), "the chips never wrap");
    assert.deepEqual(await box(composer), withBar, "more favourites do not make the composer taller");
    assert.ok(await cut(strip), "the row scrolls sideways");
    assert.ok(!await cut(composer), "and the composer itself does not");
    await waitFor(async () => await strip.getAttribute("data-more") === "end", "the end fades while there is more to the right");
    assert.match(await strip.evaluate((element) => getComputedStyle(element).maskImage), /gradient/);
    assert.ok(await cut(chip("Gamma").locator(".composer-favorite-name")), "a long name ends in an ellipsis");
    assert.ok((await box(chip("Gamma"))).width <= 220.5);
    await strip.hover();
    await page.mouse.wheel(0, 240);
    await waitFor(async () => await strip.getAttribute("data-more") === "both", "the wheel moves the row");
    // Tab goes from chip to chip, and a chip that takes the focus is brought clear of the faded edge.
    await chips.nth(5).focus();
    await page.keyboard.press("Tab");
    assert.ok(await focused(chips.last()));
    await waitFor(async () => await strip.getAttribute("data-more") === "start", "the last chip is reached by keyboard");
    assert.ok(inside(await box(chips.last()), await box(strip), 1), "and is in view");
    await page.keyboard.press("Enter");
    await button.getByText("Omega Instruct Mini", { exact: true }).waitFor();
    await chip("Gamma").focus();
    await waitFor(async () => (await box(chip("Gamma"))).left >= (await box(strip)).left + 27, "a focused chip is clear of the fade");
    // A model picked in the menu brings its chip back into view.
    await button.click();
    await menu.getByRole("button", { name: /^Alfa-leverandør/ }).click();
    await page.getByRole("listbox", { name: "Modeller" }).getByRole("option", { name: "Alfa", exact: true }).click();
    await waitFor(async () => await strip.getAttribute("data-more") === "end", "the chosen chip is brought into view");
    assert.ok(inside(await box(chip("Alfa")), await box(strip), 1));

    // A narrow window: the same single row, inside the composer.
    await page.setViewportSize(NARROW);
    await waitFor(async () => (await box(composer)).right <= NARROW.width, "the narrow layout");
    assert.ok(same((await boxes(chips)).map((item) => item.top)));
    assert.ok(inside(await box(strip), await box(composer)) && !await cut(composer));
    await page.setViewportSize(WIDE);
    await setFavorites(page, [alfa, beta]);
    await waitFor(async () => await chips.count() === 2, "two favourites again");

    // Romslig (T3-stil): the same bar inside the taller composer, over the foot, without overlap.
    await h.api("PATCH", "/api/settings", { composerStyle: "large" });
    await composer.and(page.locator(".composer-large")).waitFor();
    for (const viewport of [WIDE, NARROW]) {
      await page.setViewportSize(viewport);
      await waitFor(async () => (await box(composer)).right <= viewport.width, "the layout follows the window");
      const large = await box(composer);
      const row = await box(strip);
      assert.ok(inside(row, large), "the bar is inside the large composer");
      assert.ok(row.top >= (await box(field)).bottom - 0.5 && row.bottom <= (await box(composer.locator(".composer-foot"))).top + 0.5, "between the text and the foot");
      assert.ok(same((await boxes(chips)).map((item) => item.top)), "one row");
      for (const item of await boxes(chips)) assert.ok(inside(item, row, 1), "every chip is inside the bar");
      assert.ok(Math.abs((await box(chips.first())).left - (await box(field)).left) <= 4, "the first chip starts with the text");
    }
    await page.setViewportSize(WIDE);
    const large = await box(composer);
    await chip("Beta").click();
    await button.getByText("Beta", { exact: true }).waitFor();
    assert.deepEqual(await pressed(), ["false", "true"]);
    assert.deepEqual(await box(composer), large, "nothing moves on a click in Romslig");
    await chip("Alfa").click();
    await button.getByText("Alfa", { exact: true }).waitFor();
    assert.deepEqual(await pressed(), ["true", "false"]);
    assert.equal(await menu.count(), 0);

    // The chip's model is the one the thread starts with, and the bar follows into the thread.
    await setFavorites(page, [alfa, DEMO]);
    await waitFor(async () => (await chips.allTextContents()).join() === "Alfa,Demo-modell (uten API)", "the demo model is a favourite");
    await chip("Demo-modell").click();
    await button.getByText("Demo-modell", { exact: false }).waitFor();
    await send(page, "Hei");
    await waitFor(() => h.app.store.threads().some((thread) => thread.projectId === main.id && thread.modelId === DEMO), "the thread starts with the chip's model");
    const thread = h.app.store.threads().find((item) => item.projectId === main.id)!;
    await h.finished(thread.id);
    const inThread = pane(page, thread.id).getByTestId("composer-favorite-chip");
    await waitFor(async () => (await inThread.evaluateAll((list) => list.map((item) => item.getAttribute("aria-pressed")))).join() === "false,true", "the thread's model is the pressed chip");

    // The last star gone: the bar is gone, and the composer is as it was.
    await setFavorites(page, [alfa]);
    const threadComposer = pane(page, thread.id).locator(".composer");
    const threadButton = threadComposer.getByTestId("model-button");
    await waitFor(async () => await inThread.count() === 1, "one favourite left");
    const tall = await box(threadComposer);
    await threadButton.click();
    await menu.getByRole("button", { name: /Favoritter/ }).click();
    await menu.getByRole("button", { name: "Favoritt: Alfa", exact: true }).click();
    await menu.getByText(/Ingen favoritter ennå/).waitFor();
    await pane(page, thread.id).getByTestId("composer-favorites").waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.ok((await box(threadComposer)).height < tall.height, "the composer gives the row back");
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), FAVORITES_KEY), "[]");
    await h.api("PATCH", "/api/settings", { composerStyle: "standard" });
    await page.locator(".composer-large").first().waitFor({ state: "detached" });
    await page.locator(`.sidebar .group[data-project="${main.name}"] .group-title`).first().click();
    await waitFor(async () => await page.locator(".pane-inner.focused .composer, .solo .pane-inner .composer").first().getByTestId("model-button").count() === 1, "a new draft");
    assert.equal(await page.getByTestId("composer-favorites").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("Reservemodell: the app's choice under Standardmodell, a project's own in Innstillinger → Prosjekter and in Rediger prosjekt, all saved", { timeout: 120_000 }, async (context) => {
  const { h, project } = await workspace(context, "api");
  const primary = await fakeModel(h, "Hovedmodell");
  const reserve = await fakeModel(h, "Reserve");
  const main = await project("kontrollplan");
  await h.api("PATCH", "/api/settings", { defaultModelId: primary });
  assert.equal((await settingsOf(h)).fallbackModelId, null);

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    await page.locator(`.sidebar .group[data-project="${main.name}"] .group-title`).first().click();

    // Innstillinger → Modeller og leverandører: Reservemodell stands right under Standardmodell, one edge.
    await openSettings(page, "Modeller og leverandører");
    const panel = page.locator('[data-settings-panel="providers"]');
    const globalRow = panel.locator(".setting").filter({ has: page.getByTestId("global-fallback-model") });
    const defaultRow = panel.locator(".setting").filter({ has: page.getByRole("button", { name: "Standardmodell", exact: true }) });
    const globalButton = page.getByTestId("global-fallback-model").getByRole("button", { name: "Reservemodell", exact: true });
    await globalRow.scrollIntoViewIfNeeded();
    assert.equal(await globalRow.locator(".setting-text strong").textContent(), "Reservemodell");
    assert.equal(await globalRow.evaluate((row) => row.previousElementSibling?.querySelector(".setting-text strong")?.textContent), "Standardmodell");
    const [defaultBox, fallbackBox] = [await box(defaultRow), await box(globalRow)];
    assert.ok(Math.abs(fallbackBox.top - defaultBox.bottom) <= 1.5 && same([defaultBox.left, fallbackBox.left]) && same([defaultBox.right, fallbackBox.right]), "the two rows are one group");
    assert.ok(same([(await box(defaultRow.getByRole("button", { name: "Standardmodell", exact: true }))).right, (await box(globalButton)).right]), "the two menus end at one edge");
    assert.equal(await globalButton.locator(".select-value").textContent(), "Ingen");

    // The menu is inside the window, without the demo model, and the choice is saved by PATCH /api/settings.
    await globalButton.click();
    const globalMenu = page.getByRole("menu", { name: "Reservemodell" });
    await globalMenu.waitFor();
    assert.deepEqual(await globalMenu.getByRole("menuitemradio").allTextContents(), ["Ingen", "Hovedmodell (Hovedmodell-leverandør)", "Reserve (Reserve-leverandør)"]);
    await menuIsOnTop(page, globalMenu);
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/settings") && response.request().method() === "PATCH" && response.ok());
    await globalMenu.getByRole("menuitemradio", { name: "Reserve (Reserve-leverandør)" }).click();
    assert.deepEqual((await saved).request().postDataJSON(), { fallbackModelId: reserve });
    await waitFor(async () => (await settingsOf(h)).fallbackModelId === reserve, "the app's fallback model is saved");
    await globalButton.locator(".select-value").getByText("Reserve (Reserve-leverandør)", { exact: true }).waitFor();
    assert.ok(await focused(globalButton), "the focus is back on the menu button");
    // Ingen clears it, by keyboard.
    await globalButton.press("Enter");
    await globalMenu.waitFor();
    await waitFor(() => focused(globalMenu.getByRole("menuitemradio", { name: "Reserve (Reserve-leverandør)" })), "the menu opens on the current choice");
    await page.keyboard.press("ArrowDown"); // from the last row round to the first
    assert.ok(await focused(globalMenu.getByRole("menuitemradio", { name: "Ingen", exact: true })));
    await page.keyboard.press("Enter");
    await waitFor(async () => (await settingsOf(h)).fallbackModelId === null, "Ingen clears the app's fallback model");
    await globalButton.locator(".select-value").getByText("Ingen", { exact: true }).waitFor();
    await globalButton.click();
    await globalMenu.getByRole("menuitemradio", { name: "Reserve (Reserve-leverandør)" }).click();
    await waitFor(async () => (await settingsOf(h)).fallbackModelId === reserve, "the app's fallback model is set again");

    // Innstillinger → Prosjekter → Nye tråder: Modell, Reservemodell and ACP-agent as chips at one edge.
    await page.locator(".settings-nav").getByRole("button", { name: "Prosjekter", exact: true }).click();
    const scope = page.getByTestId("projects-scope");
    if (!await scope.getByRole("button", { name: new RegExp(main.name) }).count()) {
      await scope.getByRole("button").first().click();
      await page.getByRole("menu", { name: "Prosjekt" }).getByRole("menuitemradio", { name: main.name }).click();
    }
    const modelChip = page.getByTestId("project-model");
    const fallbackChip = page.getByTestId("project-fallback-model");
    const engineChip = page.getByTestId("project-acp-engine");
    await fallbackChip.scrollIntoViewIfNeeded();
    const rowOf = (control: Locator) => page.locator(".settings-page .setting").filter({ has: control });
    assert.deepEqual(await Promise.all([modelChip, fallbackChip, engineChip].map((control) => rowOf(control).locator(".setting-text strong").textContent())), ["Modell", "Reservemodell", "ACP-agent"]);
    assert.equal(await fallbackChip.getAttribute("aria-label"), "Reservemodell");
    assert.equal(await fallbackChip.locator(".select-value").textContent(), "Appens standard");
    // The last chip of each row ends at one edge, and each chip has its mark.
    const lastChips = [page.getByTestId("project-effort"), fallbackChip, engineChip];
    assert.ok(same((await Promise.all(lastChips.map(box))).map((item) => item.right)), "the chips end at one edge");
    assert.ok(same((await Promise.all([modelChip, fallbackChip, engineChip].map(box))).map((item) => item.height)), "and are equally tall");
    for (const control of [modelChip, fallbackChip, engineChip]) assert.equal(await control.locator(".project-chip-icon svg").count(), 1);
    assert.equal(await fallbackChip.locator("svg.provider-glyph").count(), 1, "the inherited model's mark");

    // The menu: the app's own choice with its name, Ingen, then the models (never the demo model).
    await fallbackChip.click();
    const projectMenu = page.getByRole("menu", { name: "Reservemodell" });
    await projectMenu.waitFor();
    assert.deepEqual(await projectMenu.locator(".menu-name").allTextContents(), ["Appens standard", "Ingen", "Hovedmodell", "Reserve"]);
    const inherit = projectMenu.getByRole("menuitemradio", { name: /^Appens standard/ });
    assert.equal(await inherit.getAttribute("aria-checked"), "true");
    assert.equal(await inherit.locator(".menu-keys").textContent(), "Reserve", "the app's fallback model is named");
    assert.ok((await box(inherit.locator(".menu-check-end"))).left >= (await box(inherit.locator(".menu-keys"))).right, "the check ends the row, after the name");
    await menuIsOnTop(page, projectMenu);
    // "Ingen" turns the fallback off for this project.
    await projectMenu.getByRole("menuitemradio", { name: "Ingen", exact: true }).click();
    await waitFor(async () => (await projectOf(h, main.id)).fallbackModelId === NO_FALLBACK_MODEL, "no fallback model for the project");
    await fallbackChip.locator(".select-value").getByText("Ingen", { exact: true }).waitFor();
    assert.equal(await fallbackChip.locator("svg.provider-glyph").count(), 0, "no model, no provider mark");
    assert.ok(await focused(fallbackChip));
    // A model of its own.
    await fallbackChip.click();
    await projectMenu.getByRole("menuitemradio", { name: "Hovedmodell", exact: true }).click();
    await waitFor(async () => (await projectOf(h, main.id)).fallbackModelId === primary, "the project's own fallback model");
    await fallbackChip.locator(".select-value").getByText("Hovedmodell", { exact: true }).waitFor();
    assert.equal(await fallbackChip.locator("svg.provider-glyph").count(), 1);
    assert.equal((await settingsOf(h)).fallbackModelId, reserve, "the app's own choice is untouched");

    // A narrow window: the chips go under the text, which keeps its width, and nothing scrolls sideways.
    await page.setViewportSize(NARROW);
    for (const control of [modelChip, fallbackChip, engineChip]) {
      await control.scrollIntoViewIfNeeded();
      const row = rowOf(control);
      const words = await box(row.locator(".setting-text"));
      assert.ok(words.width >= 200, `the text keeps its width: ${words.width}`);
      assert.ok(inside(await box(control), await box(row)), "the chip is inside its row");
    }
    assert.ok(!await cut(page.locator(".settings-page").first()), "the page does not scroll sideways");
    await fallbackChip.click();
    await menuIsOnTop(page, projectMenu);
    await page.keyboard.press("Escape");
    await projectMenu.waitFor({ state: "detached" });
    await page.setViewportSize(WIDE);
    await closeSettings(page);

    // Rediger prosjekt in Direkte API: Standardmodell and Reservemodell, saved with Lagre.
    const dialog = await editProject(page, main.name);
    assert.deepEqual(await dialog.locator(".project-agent-row .setting-text strong").allTextContents(), ["Standardmodell", "Reservemodell", "Tillatelser", "Agenttilgang til nettleseren"]);
    assert.equal(await dialog.getByTestId("project-acp-engine").count(), 0, "the agent is chosen in ACP & Pi");
    const select = dialog.getByRole("button", { name: "Reservemodell", exact: true });
    assert.equal(await select.locator(".select-value").textContent(), "Hovedmodell");
    assert.ok(same([(await box(select)).right, (await box(dialog.getByRole("button", { name: "Standardmodell", exact: true }))).right]));
    await select.click();
    const dialogMenu = dialog.getByRole("menu", { name: "Reservemodell" });
    await dialogMenu.waitFor();
    assert.deepEqual(await dialogMenu.getByRole("menuitemradio").allTextContents(), ["Appens standard", "Ingen", "Hovedmodell", "Reserve"]);
    await menuIsOnTop(page, dialogMenu);
    await dialogMenu.getByRole("menuitemradio", { name: "Reserve", exact: true }).click();
    assert.equal(await select.locator(".select-value").textContent(), "Reserve");
    assert.equal((await projectOf(h, main.id)).fallbackModelId, primary, "nothing is saved before Lagre");
    await dialog.getByRole("button", { name: "Lagre", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await waitFor(async () => (await projectOf(h, main.id)).fallbackModelId === reserve, "Lagre saves the project's fallback model");
    // And back to the app's own choice.
    const again = await editProject(page, main.name);
    await again.getByRole("button", { name: "Reservemodell", exact: true }).click();
    await again.getByRole("menu", { name: "Reservemodell" }).getByRole("menuitemradio", { name: "Appens standard", exact: true }).click();
    await again.getByRole("button", { name: "Lagre", exact: true }).click();
    await again.waitFor({ state: "detached" });
    await waitFor(async () => (await projectOf(h, main.id)).fallbackModelId === null, "Appens standard clears the project's own");
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("ACP & Pi: a project's own agent and model start its new threads, and a starred agent model is one click away in the composer", { timeout: 120_000 }, async (context) => {
  const turns: DriverTurnRequest[] = [];
  const { h, project } = await workspace(context, "acp", async (request, sink) => {
    turns.push(request);
    sink.onTextDelta("Ferdig.");
  });
  const first = await project("alfa-prosjekt");
  const second = await project("beta-prosjekt");

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    const sidebar = page.locator(".sidebar");
    const composer = page.locator(".pane-inner.focused .composer, .solo .pane-inner .composer").first();
    const button = composer.getByTestId("model-button");
    const hero = page.locator(".acp-draft-hero");
    const agents = hero.getByRole("group", { name: "Agent" });
    const draftIn = async (target: Project) => {
      await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
      await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(target.name) }).click();
      await hero.getByRole("group", { name: "Prosjekt" }).getByRole("button", { name: target.name }).waitFor();
    };

    // Before anything is chosen for the project, a new thread starts with the first ready agent.
    await draftIn(first);
    await hero.getByRole("heading", { name: `Hva skal Claude fixture gjøre i ${first.name}?` }).waitFor();
    assert.equal(await agents.getByRole("button", { name: /^Claude fixture/ }).getAttribute("aria-pressed"), "true");
    assert.equal(await composer.getByTestId("composer-favorites").count(), 0, "no favourites, no bar");
    const bare = await box(composer);

    // Rediger prosjekt in ACP & Pi: the agent, then its model, as two chips with the agent's mark.
    const dialog = await editProject(page, first.name);
    assert.deepEqual(await dialog.locator(".project-agent-row .setting-text strong").allTextContents(), ["Standard ACP-agent", "Reserveagent (ACP)", "Tillatelser"]);
    const engineChip = dialog.getByTestId("project-acp-engine");
    const modelChip = dialog.getByTestId("project-acp-model");
    assert.equal(await engineChip.locator(".select-value").textContent(), "Sist brukte agent");
    assert.equal(await modelChip.count(), 0, "no agent, no model to choose");
    await engineChip.click();
    const engineMenu = dialog.getByRole("menu", { name: "Standard ACP-agent" });
    await engineMenu.waitFor();
    assert.deepEqual(await engineMenu.locator(".menu-name").allTextContents(), ["Sist brukte agent", "Claude fixture", "Codex fixture"]);
    await menuIsOnTop(page, engineMenu);
    await engineMenu.getByRole("menuitemradio", { name: "Codex fixture" }).click();
    assert.equal(await engineChip.locator(".select-value").textContent(), "Codex fixture");
    assert.equal(await modelChip.getAttribute("aria-label"), "Agentmodell");
    assert.equal(await modelChip.locator(".select-value").textContent(), "Agentens standard");
    // The two chips are laid out as chips here too (the dialog can open before Innstillinger has
    // loaded): air between them, beside or under each other, at the row's end, inside the dialog.
    const chipsLaidOut = async () => {
      assert.deepEqual(await dialog.locator(".project-chips").filter({ has: page.getByTestId("project-acp-engine") }).evaluate((element) => [getComputedStyle(element).display, getComputedStyle(element).columnGap]), ["flex", "8px"]);
      const [engineBox, modelBox] = [await box(engineChip), await box(modelChip)];
      const apart = same([engineBox.top, modelBox.top]) ? modelBox.left - engineBox.right : modelBox.top - engineBox.bottom;
      assert.ok(apart >= 6, `the chips are apart: ${apart}`);
      assert.ok(inside(engineBox, await box(dialog)) && inside(modelBox, await box(dialog)));
      assert.ok(same([modelBox.right, (await box(dialog.getByRole("button", { name: "Tillatelser", exact: true }))).right]), "the chips end where the other controls do");
      assert.ok((await box(dialog.locator(".project-agent-row").first().locator(".setting-text"))).width >= 140, "the text keeps its room");
    };
    await chipsLaidOut();
    for (const control of [engineChip, modelChip]) assert.equal(await control.locator('svg.provider-icon[data-brand="openai"]').count(), 1, "the agent's mark");
    await modelChip.click();
    const modelMenu = dialog.getByRole("menu", { name: "Agentmodell" });
    await modelMenu.waitFor();
    assert.deepEqual(await modelMenu.getByRole("menuitemradio").allTextContents(), ["Agentens standard", "Codex Max fixture", "Codex Mini fixture"]);
    await menuIsOnTop(page, modelMenu);
    await modelMenu.getByRole("menuitemradio", { name: "Codex Mini fixture" }).click();
    assert.equal(await modelChip.locator(".select-value").textContent(), "Codex Mini fixture");
    await chipsLaidOut();
    assert.equal(h.app.store.project(first.id)!.defaultAcpEngineId, null, "nothing is saved before Lagre");
    await dialog.getByRole("button", { name: "Lagre", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await waitFor(() => h.app.store.project(first.id)!.defaultAcpEngineId === "acp:codex" && h.app.store.project(first.id)!.defaultAcpModelId === "codex-mini", "the project's agent and model are saved");

    // A new thread in the project now starts with that agent and model; another project does not.
    await draftIn(first);
    await hero.getByRole("heading", { name: `Hva skal Codex fixture gjøre i ${first.name}?` }).waitFor();
    assert.equal(await agents.getByRole("button", { name: /^Codex fixture/ }).getAttribute("aria-pressed"), "true");
    await button.getByText("Codex Mini fixture", { exact: true }).waitFor();
    await draftIn(second);
    await hero.getByRole("heading", { name: `Hva skal Claude fixture gjøre i ${second.name}?` }).waitFor();
    assert.equal(await agents.getByRole("button", { name: /^Claude fixture/ }).getAttribute("aria-pressed"), "true");
    await button.getByText("Claude fixture", { exact: true }).waitFor();

    // A star on an agent's model: its chip is in the composer at once, with the agent's mark.
    await draftIn(first);
    await button.getByText("Codex Mini fixture", { exact: true }).waitFor();
    await button.click();
    const menu = page.getByTestId("model-menu");
    await menu.getByRole("button", { name: /^Codex fixture/ }).click();
    await menu.getByRole("button", { name: "Favoritt: Codex Max fixture", exact: true }).click();
    const strip = composer.getByTestId("composer-favorites");
    const chips = strip.getByTestId("composer-favorite-chip");
    await strip.waitFor();
    await menu.getByRole("button", { name: /^Claude fixture/ }).click();
    await menu.getByRole("button", { name: "Favoritt: Sonnet fixture", exact: true }).click();
    await waitFor(async () => await chips.count() === 2, "two agent favourites");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    // Chips from two agents name their agent; the project's own model is not a favourite, so none is pressed.
    assert.deepEqual(await chips.allTextContents(), ["Codex fixture · Codex Max fixture", "Claude fixture · Sonnet fixture"]);
    assert.deepEqual(await chips.evaluateAll((list) => list.map((item) => item.getAttribute("aria-pressed"))), ["false", "false"]);
    assert.deepEqual(await chips.locator("svg.provider-icon").evaluateAll((list) => list.map((item) => item.getAttribute("data-brand"))), ["openai", "anthropic"]);
    const withBar = await box(composer);
    assert.ok(inside(await box(strip), withBar) && withBar.height > bare.height && withBar.bottom === bare.bottom, "the bar is inside the composer, which grows upwards");
    assert.ok(same((await boxes(chips)).map((item) => item.top)), "one row");

    // One click switches the model, and another agent's chip switches the agent too: no menu.
    await chips.nth(0).click();
    await button.getByText("Codex Max fixture", { exact: true }).waitFor();
    assert.deepEqual(await chips.evaluateAll((list) => list.map((item) => item.getAttribute("aria-pressed"))), ["true", "false"]);
    assert.equal(await menu.count(), 0, "the model menu never opened");
    assert.deepEqual(await box(composer), withBar, "nothing moves on a click");
    await chips.nth(1).click();
    await button.getByText("Sonnet fixture", { exact: true }).waitFor();
    await hero.getByRole("heading", { name: `Hva skal Claude fixture gjøre i ${first.name}?` }).waitFor();
    assert.deepEqual(await chips.evaluateAll((list) => list.map((item) => item.getAttribute("aria-pressed"))), ["false", "true"]);
    await chips.nth(0).click();
    await button.getByText("Codex Max fixture", { exact: true }).waitFor();

    // The turn runs on the chip's agent and model. In the thread only that agent's favourites are offered.
    await send(page, "Kjør med favoritten");
    await waitFor(() => turns.length === 1, "the turn started");
    const picked = h.app.store.thread(turns[0].threadId)!;
    assert.deepEqual([picked.projectId, picked.engineId, picked.modelId], [first.id, "acp:codex", "codex-max"]);
    await h.finished(picked.id);
    const inThread = pane(page, picked.id).getByTestId("composer-favorite-chip");
    await waitFor(async () => (await inThread.allTextContents()).join() === "Codex Max fixture", "the thread offers its own agent's favourite, without the agent's name");
    assert.equal(await inThread.getAttribute("aria-pressed"), "true");

    // The pick was for that draft only: the project's next thread starts from its own agent and model again.
    await draftIn(first);
    await hero.getByRole("heading", { name: `Hva skal Codex fixture gjøre i ${first.name}?` }).waitFor();
    await button.getByText("Codex Mini fixture", { exact: true }).waitFor();
    await send(page, "Kjør med prosjektets standard");
    await waitFor(() => turns.length === 2, "the second turn started");
    const defaulted = h.app.store.thread(turns[1].threadId)!;
    assert.deepEqual([defaulted.projectId, defaulted.engineId, defaulted.modelId], [first.id, "acp:codex", "codex-mini"]);
    await h.finished(defaulted.id);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("A 429 from the chosen model: the turn is answered by the fallback model, the switch stands before the answer, and the thread keeps its own model", { timeout: 120_000 }, async (context) => {
  const { h, project } = await workspace(context, "api");
  const primaryLlm = await startFakeLlm(context);
  const reserveLlm = await startFakeLlm(context);
  // A limit the app will not wait out, the way a provider says «come back in ten minutes».
  primaryLlm.always(httpError(429, { error: { message: "rate limited" } }, { "retry-after": "600" }));
  reserveLlm.always(sse(openaiText("Svar fra reservemodellen")));
  const primary = await fakeModel(h, "Hovedmodell", primaryLlm.url);
  const reserve = await fakeModel(h, "Reserve", reserveLlm.url);
  const main = await project("kontrollplan");
  await h.api("PATCH", "/api/settings", { defaultModelId: primary, fallbackModelId: reserve });

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [FAVORITES_KEY, JSON.stringify([primary, reserve])] as const);
    await page.reload();
    await page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });
    await page.locator(`.sidebar .group[data-project="${main.name}"] .group-title`).first().click();
    const draft = page.locator(".pane-inner.focused .composer, .solo .pane-inner .composer").first();
    await draft.getByTestId("model-button").getByText("Hovedmodell", { exact: true }).waitFor();
    // The thread's model is chosen by hand, with the favourite chip.
    await draft.getByTestId("composer-favorite-chip").filter({ hasText: "Hovedmodell" }).click();

    await send(page, "Hei, svar kort");
    await waitFor(() => h.app.store.threads().some((item) => item.projectId === main.id), "the thread is made");
    const thread = h.app.store.threads().find((item) => item.projectId === main.id)!;
    assert.equal(thread.modelId, primary);
    const view = pane(page, thread.id);
    // A message is its text row with its actions under it; the actions are drawn when the pointer comes.
    const message = (text: string) => view.locator(".msg").filter({ has: page.locator('[data-row="text"]', { hasText: text }) });
    const writtenBy = async (text: string) => {
      await message(text).locator('[data-row="text"]').hover();
      return message(text).locator(".answer-model-button").getAttribute("title");
    };
    const answer = message("Svar fra reservemodellen").locator('[data-row="text"]');
    await answer.waitFor();
    await h.finished(thread.id);
    assert.equal(primaryLlm.requests.length, 1, "the chosen model was asked once");
    assert.equal(reserveLlm.requests.length, 1, "and the fallback model answered");
    assert.equal(reserveLlm.requests[0].body.model, "reserve");

    // The timeline: the message, the switch with both models and their marks, then the answer.
    const timeline = async () => {
      const change = view.locator('[data-row="model-change"]');
      assert.equal(await change.count(), 1, "one switch");
      assert.equal((await change.locator(".model-change-text").textContent())!.replace(/\s+/g, " ").trim(), "Byttet modell: Hovedmodell → Reserve");
      assert.equal(await change.locator(".sr-only").textContent(), "Byttet modell: Hovedmodell til Reserve");
      assert.equal(await change.locator(".model-change-model svg.provider-icon").count(), 2, "each model has its mark");
      const [user, changed, answered] = [await box(view.locator('[data-row="user"]').first()), await box(change), await box(answer)];
      assert.ok(user.top < changed.top && changed.top < answered.top, "message, switch, answer");
      assert.ok(inside(changed, await box(view)), "the switch is inside the pane");
      // The answer carries the model that wrote it.
      assert.equal(await writtenBy("Svar fra reservemodellen"), "Svar fra Reserve · Reserve-leverandør");
    };
    await timeline();
    await message("Svar fra reservemodellen").locator(".answer-model-button").click();
    const card = page.getByTestId("answer-model-info");
    await card.waitFor();
    assert.equal(await card.locator("strong").textContent(), "Reserve");
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });

    // The thread keeps its own model: in the store, on the model button, and as the pressed favourite.
    assert.equal(h.app.store.thread(thread.id)!.modelId, primary);
    const composer = view.locator(".composer");
    await composer.getByTestId("model-button").getByText("Hovedmodell", { exact: true }).waitFor();
    assert.deepEqual(await composer.getByTestId("composer-favorite-chip").evaluateAll((list) => list.map((item) => [item.textContent, item.getAttribute("aria-pressed")])), [["Hovedmodell", "true"], ["Reserve", "false"]]);
    assert.equal(await view.getByText(/Kontekstoverføring/).count(), 0, "no handover is waiting: the next message goes to the thread's own model");
    assert.equal(await view.locator(".run-error, [data-row='error']").count(), 0, "the limit is not shown as a failed turn");

    // The same after a reload: the log is replayed into the same timeline.
    await page.reload();
    await page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });
    if (!await view.count()) await page.locator(`[data-thread-item="${thread.id}"]`).first().click();
    await answer.waitFor();
    await timeline();
    await composer.getByTestId("model-button").getByText("Hovedmodell", { exact: true }).waitFor();

    // The next turn goes to the thread's own model again, with no new switch.
    primaryLlm.always(sse(openaiText("Tilbake på hovedmodellen")));
    await send(page, "Og nå?", view);
    await message("Tilbake på hovedmodellen").waitFor();
    await h.finished(thread.id, 2);
    assert.equal(primaryLlm.requests.length, 2);
    assert.equal(reserveLlm.requests.length, 1);
    assert.equal(await view.locator('[data-row="model-change"]').count(), 1);
    assert.equal(await writtenBy("Tilbake på hovedmodellen"), "Svar fra Hovedmodell · Hovedmodell-leverandør");
    assert.equal(h.app.store.thread(thread.id)!.modelId, primary);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});
