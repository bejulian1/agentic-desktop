// Headless coverage for title regeneration from both menus with a local model fixture.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import type { Project } from "../../shared/protocol.ts";
import { openaiText, sse, startFakeLlm, type FakeLlm } from "../../server/test/fake-llm.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, pane, ROOT, send, threadItem, waitFor, watchErrors } from "./harness.ts";

const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 760, height: 720 };
const SIZES = [WIDE, NARROW];
const THEMES = ["dark", "light"] as const;
type ServerHarness = Awaited<ReturnType<typeof startHarness>>;

async function workspace(context: TestContext): Promise<{ h: ServerHarness; project: (name: string) => Promise<Project> }> {
  const root = tempDir(context, "ad-ui-w5-");
  const home = tempDir(context, "ad-ui-w5-home-");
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
  for (const driver of h.app.drivers.list()) if (driver.kind !== "direct") await h.app.drivers.unregister(driver.id);
  const project = (name: string) => {
    const folder = path.join(root, name);
    mkdirSync(folder);
    return h.project(folder);
  };
  return { h, project };
}

// An OpenAI-compatible provider with one model, answered by the local stand-in.
async function fakeModel(h: ServerHarness, llm: FakeLlm, name: string): Promise<string> {
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: `${name}-leverandør`, baseUrl: `${llm.url}/v1`, apiKey: "test-key" });
  return (await h.api("POST", "/api/models", { providerId: provider.id, name, model: name.toLowerCase(), contextWindow: 100_000 })).id;
}

const online = (page: Page) => page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });

// A page of its own, in Kode.
async function openApp(browser: Browser, link: string, errors: string[], permissions: string[] = []): Promise<Page> {
  const browserContext = await browser.newContext({ locale: "nb-NO", viewport: WIDE, colorScheme: "dark", reducedMotion: "reduce", permissions });
  await browserContext.addInitScript((prefs) => { if (!localStorage.getItem("ad-ui")) localStorage.setItem("ad-ui", JSON.stringify(prefs)); }, { mode: "code", sidebarWidth: 280 });
  const page = await browserContext.newPage();
  watchErrors(page, errors);
  await page.goto(link);
  await online(page);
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
const middle = (item: Box) => item.top + item.height / 2;
// The text of an element that ends in an ellipsis is cut; one that fits is not.
const cut = (locator: Locator) => locator.evaluate((element) => element.scrollWidth > element.clientWidth);
const windowBox = (page: Page): Box => {
  const { width, height } = page.viewportSize()!;
  return { left: 0, top: 0, right: width, bottom: height, width, height };
};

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

const showSidebar = async (page: Page) => {
  if (!await page.locator(".sidebar").count()) await page.getByRole("button", { name: "Vis eller skjul sidefanen" }).click();
  await page.locator(".sidebar").waitFor();
};
// A menu must be inside the window and the thing under the pointer, also when it opens from a modal dialog.
async function menuIsOnTop(page: Page, menu: Locator, role = "menuitemradio"): Promise<void> {
  assert.ok(inside(await box(menu), windowBox(page)), "the menu is inside the window");
  for (const item of await menu.getByRole(role as "menuitem").all()) {
    const at = await box(item);
    const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role="menu"]'), [at.left + at.width / 2, at.top + at.height / 2]);
    assert.ok(hit, `«${(await item.textContent())?.trim()}» can be clicked`);
  }
}

test("Regenerer tittel: from the thread menu and the top bar's title card, in the sidebar and the top bar at once, kept after a reload, and a clear message on an empty thread", { timeout: 120_000 }, async (context) => {
  const { h, project } = await workspace(context);
  const llm = await startFakeLlm(context);
  // The stand-in answers a turn with a sentence, and a request for a title with the next title.
  const titles = ["Planlegge lansering av nettbutikken", "Lanseringsplan for nettbutikken"];
  const isTitle = (body: unknown) => JSON.stringify(body).includes("concise title");
  llm.always((request, response) => sse(openaiText(isTitle(request.body) ? titles.shift() ?? "Uventet tittel" : "Her er en plan for lanseringen."))(request, response));
  const model = await fakeModel(h, llm, "Hovedmodell");
  const main = await project("kontrollplan");
  await h.api("PATCH", "/api/settings", { defaultModelId: model });

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    await page.locator(`.sidebar .group[data-project="${main.name}"] .group-title`).first().click();
    await page.locator(".pane-inner.focused .composer, .solo .pane-inner .composer").first().getByTestId("model-button").getByText("Hovedmodell", { exact: true }).waitFor();

    // A real turn in a Direkte API thread, answered by the stand-in.
    await send(page, "Kan du hjelpe meg med å planlegge lanseringen av nettbutikken?");
    await waitFor(() => h.app.store.threads().some((item) => item.projectId === main.id), "the thread is made");
    const thread = h.app.store.threads().find((item) => item.projectId === main.id)!;
    const view = pane(page, thread.id);
    await view.getByText("Her er en plan for lanseringen.").waitFor();
    await h.finished(thread.id);
    assert.equal(llm.requests.filter((request) => isTitle(request.body)).length, 0, "no title is asked for before Regenerer tittel");

    const topTitle = page.getByTestId("topbar-title");
    const row = threadItem(page, thread.id).first();
    const shown = async (title: string) => {
      await topTitle.getByText(title, { exact: true }).waitFor();
      await row.getByText(title, { exact: true }).waitFor();
    };
    // The name is changed by hand, in the top bar.
    const rename = async (title: string) => {
      await topTitle.click();
      const field = page.getByRole("textbox", { name: "Gi nytt navn", exact: true });
      await field.fill(title);
      await field.press("Enter");
      await shown(title);
      await waitFor(() => h.app.store.thread(thread.id)!.title === title, "the new name is saved");
    };
    await rename("Midlertidig navn");

    const openThreadMenu = async (item: Locator, title: string) => {
      await showSidebar(page);
      await item.hover();
      await item.getByRole("button", { name: "Valg for tråden", exact: true }).click();
      const menu = page.getByRole("menu", { name: `Valg for ${title}`, exact: true });
      await menu.waitFor();
      return menu;
    };
    const details = page.locator(".topbar-title-more");
    const card = page.getByRole("dialog", { name: "Tråden", exact: true });
    const cardButton = page.getByTestId("topbar-regenerate-title");

    // Both ways in, in both window sizes and both themes: Regenerer tittel stands right under Gi nytt
    // navn in the menu and beside Fest in the title card, with its mark, uncut and inside the window.
    for (const viewport of SIZES) for (const theme of THEMES) {
      const where = `${viewport.width} px, ${theme}`;
      const enteringNarrow = page.viewportSize()!.width > 860 && viewport.width <= 860;
      await page.setViewportSize(viewport);
      if (enteringNarrow) await page.locator(".sidebar").waitFor({ state: "detached" });
      await page.emulateMedia({ colorScheme: theme });
      const menu = await openThreadMenu(row, "Midlertidig navn");
      const items = menu.getByRole("menuitem");
      assert.deepEqual((await items.locator(".menu-name").allTextContents()).slice(0, 3), ["Gi nytt navn", "Regenerer tittel", "Fest"], where);
      const entry = menu.getByRole("menuitem", { name: "Regenerer tittel", exact: true });
      assert.equal(await entry.getAttribute("title"), "Lager en ny tittel ut fra samtalen så langt");
      await menuIsOnTop(page, menu, "menuitem");
      const [renameRow, entryRow, pinRow] = [await box(items.nth(0)), await box(entry), await box(items.nth(2))];
      assert.ok(same([renameRow.height, entryRow.height, pinRow.height]) && same([entryRow.top - renameRow.bottom, pinRow.top - entryRow.bottom]), `the rows keep one rhythm (${where})`);
      const [icon, name] = [await box(entry.locator("svg").first()), await box(entry.locator(".menu-name"))];
      assert.ok(same([icon.left, (await box(items.nth(0).locator("svg").first())).left]) && same([name.left, (await box(items.nth(0).locator(".menu-name"))).left]), `the mark and the name stand in the menu's columns (${where})`);
      assert.ok(Math.abs(middle(icon) - middle(name)) <= 1.5 && name.left - icon.right >= 4, `the mark is centred on the name, with air between (${where})`);
      assert.ok(!await cut(entry.locator(".menu-name")), `the name is read in full (${where})`);
      await entry.hover();
      assert.ok(await contrast(entry.locator(".menu-name")) >= 4.5, `the name reads clearly (${where})`);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      await details.click();
      await card.waitFor();
      const panel = page.locator(".title-popover");
      const actions = card.locator(".title-card-actions");
      assert.deepEqual(await actions.getByRole("button").allTextContents(), ["Fest", "Regenerer tittel", "Lag gaffel", "Åpne i nytt vindu", "Arkiver"], where);
      assert.equal(await cardButton.getAttribute("title"), "Lager en ny tittel ut fra samtalen så langt");
      assert.ok(inside(await box(panel), windowBox(page)), `the title card is inside the window (${where})`);
      const buttons = await boxes(actions.getByRole("button"));
      for (const item of buttons) assert.ok(inside(item, await box(actions), 1), `every button is inside the card (${where})`);
      assert.ok(same(buttons.map((item) => item.height)), `the buttons are equally tall (${where})`);
      for (const [index, item] of buttons.entries()) {
        if (index && same([item.top, buttons[index - 1].top])) assert.ok(item.left - buttons[index - 1].right >= 4, `the buttons do not crowd each other (${where})`);
      }
      assert.ok(!await cut(cardButton), `Regenerer tittel is read in full (${where})`);
      const mark = await box(cardButton.locator("svg"));
      assert.deepEqual([mark.width, mark.height], [13, 13], "the mark is drawn at its full size");
      assert.ok(Math.abs(middle(mark) - middle(await box(cardButton))) <= 1, `the mark is centred in its button (${where})`);
      assert.ok(await contrast(cardButton) >= 4.5, `the button reads clearly (${where})`);
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "detached" });
    }
    await page.setViewportSize(WIDE);
    await page.emulateMedia({ colorScheme: "dark" });

    // From the thread menu: one request, and the new title is in the top bar and the sidebar at
    // once. The note comes and goes without moving the page.
    const composer = view.locator(".composer");
    const answer = view.getByText("Her er en plan for lanseringen.");
    const still = [await box(composer), await box(answer), await box(row)];
    const menu = await openThreadMenu(row, "Midlertidig navn");
    const regenerated = page.waitForResponse((response) => response.url().endsWith(`/api/threads/${thread.id}/regenerate-title`) && response.request().method() === "POST");
    await menu.getByRole("menuitem", { name: "Regenerer tittel", exact: true }).click();
    assert.deepEqual(await (await regenerated).json(), { title: "Planlegge lansering av nettbutikken", source: "model" });
    await shown("Planlegge lansering av nettbutikken");
    const note = page.locator(".toasts .toast").filter({ hasText: "Oppdaterte tittelen." });
    await note.waitFor();
    assert.equal(await note.evaluate((element) => element.classList.contains("error")), false, "a quiet note, not an error");
    assert.ok(inside(await box(note), windowBox(page)), "the note is inside the window");
    assert.deepEqual([await box(composer), await box(answer), await box(row)], still, "nothing moves when the title and the note arrive");
    assert.equal(h.app.store.thread(thread.id)!.title, "Planlegge lansering av nettbutikken");
    const asked = llm.requests.filter((request) => isTitle(request.body));
    assert.equal(asked.length, 1, "the model is asked for a title once");
    assert.equal(asked[0].body.tools, undefined, "without tools");
    assert.match(JSON.stringify(asked[0].body.messages), /planlegge lanseringen av nettbutikken/);
    await note.getByRole("button", { name: "Lukk" }).click();
    await note.waitFor({ state: "detached" });
    assert.deepEqual([await box(composer), await box(answer)], still.slice(0, 2), "nor when the note goes");

    // From the top bar's title card: the card closes, and both places get the next title.
    await rename("Midlertidig navn");
    await details.click();
    await cardButton.click();
    await card.waitFor({ state: "detached" });
    await shown("Lanseringsplan for nettbutikken");
    await note.waitFor();
    assert.equal(llm.requests.filter((request) => isTitle(request.body)).length, 2);

    // The title is the thread's own: it is there after a reload.
    await page.reload();
    await online(page);
    await shown("Lanseringsplan for nettbutikken");
    assert.equal(h.app.store.thread(thread.id)!.title, "Lanseringsplan for nettbutikken");

    // A thread with nothing said in it: the server says so, the app shows it, and the name stays.
    const empty = await h.thread(main.id, "code", model);
    await h.api("PATCH", `/api/threads/${empty.id}`, { title: "Tom tråd" });
    const emptyRow = threadItem(page, empty.id).first();
    await emptyRow.getByText("Tom tråd", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    const emptyMenu = await openThreadMenu(emptyRow, "Tom tråd");
    const refused = page.waitForResponse((response) => response.url().endsWith(`/api/threads/${empty.id}/regenerate-title`));
    await emptyMenu.getByRole("menuitem", { name: "Regenerer tittel", exact: true }).click();
    assert.equal((await refused).status(), 400);
    const failure = page.locator(".toasts .toast.error").filter({ hasText: "Tråden har ingen meldinger ennå" });
    await failure.waitFor();
    assert.ok(inside(await box(failure), windowBox(page)));
    assert.equal(await page.locator(".toasts .toast").filter({ hasText: "Oppdaterte tittelen." }).count(), 0, "no note of success");
    await emptyRow.getByText("Tom tråd", { exact: true }).waitFor();
    assert.equal(h.app.store.thread(empty.id)!.title, "Tom tråd");
    assert.equal(llm.requests.filter((request) => isTitle(request.body)).length, 2, "no model is asked about an empty thread");
    // The app is still whole: the other thread opens and keeps its title.
    await row.click();
    await shown("Lanseringsplan for nettbutikken");
    await view.getByText("Her er en plan for lanseringen.").waitFor();
    // The refused request is the only thing the browser has to say.
    assert.deepEqual(errors, ["konsoll: Failed to load resource: the server responded with a status of 400 (Bad Request)"]);
  } finally {
    await closeChrome(browser);
  }
});
