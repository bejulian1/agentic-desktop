// Wave 5 end to end in headless Chrome: Regenerer tittel from the thread menu and from the top bar,
// the reserve agent for ACP threads (for the app, per project in Innstillinger and in Rediger
// prosjekt), Antigravity in the three-step setup, and a turn that moves to the reserve agent when
// the thread's own agent has reached its usage limit. The model provider is a local stand-in and
// every agent is a scripted fixture: no real API is called, no CLI is looked for or started, no
// installer is run, and nothing outside the temp folders is read.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import { DIRECT_API_FALLBACK_ENGINE, NO_FALLBACK_MODEL, type DriverAuthState, type EngineKind, type Project, type Settings } from "../../shared/protocol.ts";
import { DriverError } from "../../server/src/drivers/failure.ts";
import type { AgentDriver, DriverEventSink, DriverTurnRequest } from "../../server/src/drivers/types.ts";
import { openaiText, sse, startFakeLlm, type FakeLlm } from "../../server/test/fake-llm.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, pane, ROOT, send, threadItem, waitFor, watchErrors } from "./harness.ts";

const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 760, height: 720 };
const SIZES = [WIDE, NARROW];
const THEMES = ["dark", "light"] as const;
const ANTIGRAVITY_INSTALL = "curl -fsSL https://antigravity.google/cli/install.sh | bash";

type Turn = (request: DriverTurnRequest, sink: DriverEventSink) => Promise<void>;
type ServerHarness = Awaited<ReturnType<typeof startHarness>>;

interface Agent {
  id: string;
  name: string;
  kind?: EngineKind;
  state?: DriverAuthState;
  /** Like a built-in adapter, the agent can check itself, so the server guides its setup (drivers/setup.ts). */
  guided?: boolean;
  turn?: Turn;
}

// Stands in for a built-in adapter: discovery, the model list and every turn are what the fixture says.
function fixtureDriver(agent: Agent): AgentDriver {
  const { id, name, kind = "acp", state = "ready" } = agent;
  const capabilities = { streaming: true, thinking: true, planMode: true, steer: false, resumeSession: true, mcpForwarding: false, multiModel: true };
  return {
    id, name, kind, capabilities,
    async discover() {
      return {
        id, name, kind, capabilities, authState: state, installed: state !== "not-installed", checkedAt: Date.now(), command: "acp-fixture",
        models: state === "ready" ? [{ id: `${id}-model`, name: `${name}-modell` }] : [],
      };
    },
    ...(agent.guided ? { async verify() { return { ok: false, modelCount: 0, error: "fixture" }; } } : {}),
    async startTurn(request, sink) {
      await agent.turn?.(request, sink);
      return {};
    },
    close() {},
  };
}

const CLAUDE: Agent = { id: "acp:claude-code", name: "Claude fixture" };
const CODEX: Agent = { id: "acp:codex", name: "Codex fixture" };

// A server with a temp data folder and home. The fixture agents replace every built-in adapter, and
// the setup steps look for programs in an empty folder.
async function workspace(context: TestContext, kind: "api" | "acp", agents: Agent[], enabled = agents.map((agent) => agent.id)): Promise<{ h: ServerHarness; project: (name: string) => Promise<Project> }> {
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
  await h.api("PATCH", "/api/settings", { workspaceKind: kind, workspaceChosen: true, welcomeDone: true, enabledExternalDrivers: enabled });
  for (const driver of h.app.drivers.list()) if (driver.kind !== "direct") await h.app.drivers.unregister(driver.id);
  for (const agent of agents) h.app.drivers.register(fixtureDriver(agent));
  await h.api("POST", "/api/drivers/discover");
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
  const browserContext = await browser.newContext({ locale: "nb-NO", viewport: WIDE, colorScheme: "dark", permissions });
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
const focused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
// The text of an element that ends in an ellipsis is cut; one that fits is not.
const cut = (locator: Locator) => locator.evaluate((element) => element.scrollWidth > element.clientWidth);
const windowBox = (page: Page): Box => {
  const { width, height } = page.viewportSize()!;
  return { left: 0, top: 0, right: width, bottom: height, width, height };
};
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

const showSidebar = async (page: Page) => {
  if (!await page.locator(".sidebar").count()) await page.getByRole("button", { name: "Vis eller skjul sidefanen" }).click();
  await page.locator(".sidebar").waitFor();
};
const openSettings = async (page: Page, section: string) => {
  await showSidebar(page);
  await page.locator(".sidebar").getByRole("button", { name: "Innstillinger" }).first().click();
  await page.locator(".settings-nav").getByRole("button", { name: section, exact: true }).click();
};
const closeSettings = async (page: Page) => {
  await page.getByRole("button", { name: "Tilbake til appen" }).click();
  await page.locator(".settings-nav").waitFor({ state: "detached" });
};

// Rediger prosjekt on the Agent tab, from the project's own menu in the sidebar.
async function editProject(page: Page, name: string): Promise<Locator> {
  await showSidebar(page);
  const group = page.locator(`.sidebar .group[data-project="${name}"]`).first();
  await group.locator(".group-head").hover();
  await group.getByRole("button", { name: "Valg for prosjektet" }).click();
  await page.getByRole("menuitem", { name: "Rediger prosjekt…" }).click();
  const dialog = page.getByRole("dialog", { name: "Rediger prosjekt" });
  await dialog.getByRole("tab", { name: "Agent" }).click();
  return dialog;
}

// A menu must be inside the window and the thing under the pointer, also when it opens from a modal dialog.
async function menuIsOnTop(page: Page, menu: Locator, role = "menuitemradio"): Promise<void> {
  assert.ok(inside(await box(menu), windowBox(page)), "the menu is inside the window");
  for (const item of await menu.getByRole(role as "menuitem").all()) {
    const at = await box(item);
    const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role="menu"]'), [at.left + at.width / 2, at.top + at.height / 2]);
    assert.ok(hit, `«${(await item.textContent())?.trim()}» can be clicked`);
  }
}

// Every row of a menu: its mark and its name start at one edge each, the mark stands at the middle
// of its row's name, and no name is cut.
async function rowsAreAligned(menu: Locator, role = "menuitemradio"): Promise<void> {
  const rows = menu.getByRole(role as "menuitem");
  const icons: Box[] = [];
  const names: Box[] = [];
  for (const row of await rows.all()) {
    const [icon, name] = [await box(row.locator("svg").first()), await box(row.locator(".menu-name"))];
    assert.ok(Math.abs(middle(icon) - middle(name)) <= 1.5, `the mark of «${await row.locator(".menu-name").textContent()}» is centred on its name`);
    assert.ok(!await cut(row.locator(".menu-name")), `«${await row.locator(".menu-name").textContent()}» is read in full`);
    icons.push(icon);
    names.push(name);
  }
  assert.ok(same(icons.map((item) => item.left + item.width / 2), 1), "the marks stand in one column");
  assert.ok(same(names.map((item) => item.left), 1), "the names start at one edge");
}

test("Regenerer tittel: from the thread menu and the top bar's title card, in the sidebar and the top bar at once, kept after a reload, and a clear message on an empty thread", { timeout: 120_000 }, async (context) => {
  const { h, project } = await workspace(context, "api", [CLAUDE]);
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
      await page.setViewportSize(viewport);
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

test("Reserveagent (ACP): the app's choice under Reservemodell, a project's own in Innstillinger → Prosjekter and in Rediger prosjekt, all saved", { timeout: 120_000 }, async (context) => {
  const antigravity: Agent = { id: "acp:antigravity", name: "Antigravity" };
  const { h, project } = await workspace(context, "api", [CLAUDE, CODEX, antigravity]);
  const llm = await startFakeLlm(context);
  const primary = await fakeModel(h, llm, "Hovedmodell");
  const reserve = await fakeModel(h, llm, "Reserve");
  const main = await project("kontrollplan");
  await h.api("PATCH", "/api/settings", { defaultModelId: primary });
  assert.equal((await settingsOf(h)).fallbackAcpEngineId ?? null, null);
  const NAMES = ["Direct API (standardmodell)", "Claude fixture", "Codex fixture", "Antigravity"];
  // The marks of a menu's rows: none, the Direkte API model's provider, then each agent's own.
  const marks = (menu: Locator) => menu.getByRole("menuitemradio").evaluateAll((rows) => rows.map((item) => {
    const mark = item.querySelector("svg")!;
    return mark.getAttribute("data-brand") ?? (mark.classList.contains("provider-glyph") ? "glyph" : "none");
  }));

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    await page.locator(`.sidebar .group[data-project="${main.name}"] .group-title`).first().click();

    // Innstillinger → Modeller og leverandører: Reserveagent (ACP) stands right under Reservemodell, one group, one edge.
    await openSettings(page, "Modeller og leverandører");
    const panel = page.locator('[data-settings-panel="providers"]');
    const globalChip = page.getByTestId("global-acp-fallback");
    const globalRow = panel.locator(".setting").filter({ has: globalChip });
    const modelRow = panel.locator(".setting").filter({ has: page.getByTestId("global-fallback-model") });
    await globalRow.scrollIntoViewIfNeeded();
    assert.equal(await globalRow.locator(".setting-text strong").textContent(), "Reserveagent (ACP)");
    assert.equal(await globalRow.evaluate((element) => element.previousElementSibling?.querySelector(".setting-text strong")?.textContent), "Reservemodell");
    const [modelBox, agentBox] = [await box(modelRow), await box(globalRow)];
    assert.ok(Math.abs(agentBox.top - modelBox.bottom) <= 1.5 && same([modelBox.left, agentBox.left]) && same([modelBox.right, agentBox.right]), "the two rows are one group");
    assert.ok(same([(await box(page.getByTestId("global-fallback-model").getByRole("button", { name: "Reservemodell", exact: true }))).right, (await box(globalChip)).right]), "the two controls end at one edge");
    assert.equal(await globalChip.getAttribute("aria-label"), "Reserveagent (ACP)");
    assert.equal(await globalChip.locator(".select-value").textContent(), "Ingen");

    // The menu: Ingen, Direkte API with the model that would answer, then every agent with its own mark.
    await globalChip.click();
    const globalMenu = page.getByRole("menu", { name: "Reserveagent (ACP)" });
    await globalMenu.waitFor();
    assert.deepEqual(await globalMenu.locator(".menu-name").allTextContents(), ["Ingen", ...NAMES]);
    assert.deepEqual(await marks(globalMenu), ["none", "glyph", "anthropic", "openai", "antigravity"]);
    assert.equal(await globalMenu.getByRole("menuitemradio", { name: "Ingen", exact: true }).getAttribute("aria-checked"), "true");
    const direct = globalMenu.getByRole("menuitemradio", { name: /^Direct API/ });
    assert.equal(await direct.locator(".menu-keys").textContent(), "Hovedmodell", "with no reserve model, the default model answers");
    await menuIsOnTop(page, globalMenu);
    await rowsAreAligned(globalMenu);
    // "direct" is saved by PATCH /api/settings, and the focus is back on the chip.
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/settings") && response.request().method() === "PATCH" && response.ok());
    await direct.click();
    assert.deepEqual((await saved).request().postDataJSON(), { fallbackAcpEngineId: DIRECT_API_FALLBACK_ENGINE });
    await waitFor(async () => (await settingsOf(h)).fallbackAcpEngineId === DIRECT_API_FALLBACK_ENGINE, "the app's reserve agent is saved");
    await globalChip.locator(".select-value").getByText("Direct API (standardmodell)", { exact: true }).waitFor();
    assert.equal(await globalChip.locator("svg.provider-glyph").count(), 1, "the chip carries the model provider's mark");
    assert.ok(await focused(globalChip), "the focus is back on the chip");
    assert.ok(same([(await box(globalChip)).right, (await box(page.getByTestId("global-fallback-model").getByRole("button", { name: "Reservemodell", exact: true }))).right]), "a longer choice ends at the same edge");
    // With a reserve model, that is the model the menu names: it answers before the default model.
    await h.api("PATCH", "/api/settings", { fallbackModelId: reserve });
    await page.getByTestId("global-fallback-model").getByText("Reserve (Reserve-leverandør)", { exact: true }).waitFor();
    await globalChip.press("Enter");
    await globalMenu.waitFor();
    await waitFor(() => focused(direct), "the menu opens on the current choice");
    assert.equal(await direct.locator(".menu-keys").textContent(), "Reserve");
    await page.keyboard.press("Escape");
    await globalMenu.waitFor({ state: "detached" });

    // Innstillinger → Prosjekter → Nye tråder: Reserveagent (ACP) right under ACP-agent, as a chip at the same edge.
    await page.locator(".settings-nav").getByRole("button", { name: "Prosjekter", exact: true }).click();
    const scope = page.getByTestId("projects-scope");
    if (!await scope.getByRole("button", { name: new RegExp(main.name) }).count()) {
      await scope.getByRole("button").first().click();
      await page.getByRole("menu", { name: "Prosjekt" }).getByRole("menuitemradio", { name: main.name }).click();
    }
    const projectChip = page.getByTestId("project-acp-fallback");
    const engineChip = page.getByTestId("project-acp-engine");
    const rowOf = (control: Locator) => page.locator(".settings-page .setting").filter({ has: control });
    await projectChip.scrollIntoViewIfNeeded();
    assert.equal(await rowOf(projectChip).locator(".setting-text strong").textContent(), "Reserveagent (ACP)");
    assert.equal(await rowOf(projectChip).evaluate((element) => element.previousElementSibling?.querySelector(".setting-text strong")?.textContent), "ACP-agent");
    assert.equal(await projectChip.getAttribute("aria-label"), "Reserveagent (ACP)");
    assert.equal(await projectChip.locator(".select-value").textContent(), "Appens standard");
    assert.equal(await projectChip.locator("svg.provider-glyph").count(), 1, "the chip shows the mark of the app's choice it follows");
    const [engineBox, chipBox] = [await box(engineChip), await box(projectChip)];
    assert.ok(same([engineBox.right, chipBox.right]) && same([engineBox.height, chipBox.height]), "the two chips end at one edge and are equally tall");

    // The menu: the app's own choice with its name, Ingen, Direkte API, then the agents.
    await projectChip.click();
    const projectMenu = page.getByRole("menu", { name: "Reserveagent (ACP)" });
    await projectMenu.waitFor();
    assert.deepEqual(await projectMenu.locator(".menu-name").allTextContents(), ["Appens standard", "Ingen", ...NAMES]);
    assert.deepEqual(await marks(projectMenu), ["glyph", "none", "glyph", "anthropic", "openai", "antigravity"]);
    const inherit = projectMenu.getByRole("menuitemradio", { name: /^Appens standard/ });
    assert.equal(await inherit.getAttribute("aria-checked"), "true");
    assert.equal(await inherit.locator(".menu-keys").textContent(), "Direct API (standardmodell)", "the app's reserve agent is named");
    await menuIsOnTop(page, projectMenu);
    await rowsAreAligned(projectMenu);
    // "Ingen" turns the reserve agent off for this project.
    const patched = page.waitForResponse((response) => response.url().endsWith(`/api/projects/${main.id}`) && response.request().method() === "PATCH" && response.ok());
    await projectMenu.getByRole("menuitemradio", { name: "Ingen", exact: true }).click();
    assert.deepEqual((await patched).request().postDataJSON(), { fallbackAcpEngineId: NO_FALLBACK_MODEL });
    await waitFor(async () => (await projectOf(h, main.id)).fallbackAcpEngineId === NO_FALLBACK_MODEL, "no reserve agent for the project");
    await projectChip.locator(".select-value").getByText("Ingen", { exact: true }).waitFor();
    assert.equal(await projectChip.locator("svg.provider-glyph, svg.provider-icon").count(), 0, "no agent, no mark");
    assert.ok(await focused(projectChip));
    // A named agent of its own, by keyboard.
    await projectChip.press("Enter");
    await projectMenu.waitFor();
    await waitFor(() => focused(projectMenu.getByRole("menuitemradio", { name: "Ingen", exact: true })), "the menu opens on the current choice");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    assert.ok(await focused(projectMenu.getByRole("menuitemradio", { name: "Codex fixture", exact: true })));
    await page.keyboard.press("Enter");
    await waitFor(async () => (await projectOf(h, main.id)).fallbackAcpEngineId === "acp:codex", "the project's own reserve agent");
    await projectChip.locator(".select-value").getByText("Codex fixture", { exact: true }).waitFor();
    assert.equal(await projectChip.locator('svg.provider-icon[data-brand="openai"]').count(), 1, "the chip carries the agent's mark");
    assert.equal((await settingsOf(h)).fallbackAcpEngineId, DIRECT_API_FALLBACK_ENGINE, "the app's own choice is untouched");

    // Both themes read clearly, and in a narrow window the chip goes under its text: nothing is
    // squeezed and nothing scrolls sideways.
    for (const theme of THEMES) {
      await page.emulateMedia({ colorScheme: theme });
      assert.ok(await contrast(projectChip.locator(".select-value")) >= 4.5, `the chip in ${theme}`);
      assert.ok(await contrast(rowOf(projectChip).locator(".setting-text .muted")) >= 4.5, `the explanation in ${theme}`);
    }
    await page.setViewportSize(NARROW);
    for (const control of [engineChip, projectChip]) {
      await control.scrollIntoViewIfNeeded();
      const row = rowOf(control);
      const words = await box(row.locator(".setting-text"));
      assert.ok(words.width >= 200, `the text keeps its width: ${words.width}`);
      assert.ok(inside(await box(control), await box(row)), "the chip is inside its row");
      assert.ok(!await cut(control.locator(".select-value")), "the choice is read in full");
    }
    assert.ok(!await cut(page.locator(".settings-page").first()), "the page does not scroll sideways");
    await projectChip.click();
    await menuIsOnTop(page, projectMenu);
    await rowsAreAligned(projectMenu);
    await page.keyboard.press("Escape");
    await projectMenu.waitFor({ state: "detached" });
    await page.locator(".settings-nav").getByRole("button", { name: "Modeller og leverandører", exact: true }).click();
    await globalRow.scrollIntoViewIfNeeded();
    assert.ok((await box(globalRow.locator(".setting-text"))).width >= 200 && inside(await box(globalChip), await box(globalRow)), "the app's row keeps its shape in a narrow window");
    assert.ok(!await cut(globalChip.locator(".select-value")) && !await cut(page.locator(".settings-page").first()));
    await page.setViewportSize(WIDE);
    await page.emulateMedia({ colorScheme: "dark" });
    await closeSettings(page);

    // Rediger prosjekt in ACP & Pi: Standard ACP-agent, then Reserveagent (ACP), saved with Lagre.
    await h.api("PATCH", "/api/settings", { workspaceKind: "acp" });
    await page.reload();
    await online(page);
    await page.locator(".sidebar").getByTestId("acp-sidebar-views").waitFor();
    const dialog = await editProject(page, main.name);
    assert.deepEqual(await dialog.locator(".project-agent-row .setting-text strong").allTextContents(), ["Standard ACP-agent", "Reserveagent (ACP)", "Tillatelser"]);
    const editChip = dialog.getByTestId("edit-project-acp-fallback");
    assert.equal(await editChip.locator(".select-value").textContent(), "Codex fixture");
    assert.equal(await editChip.locator('svg.provider-icon[data-brand="openai"]').count(), 1);
    const dialogMenu = dialog.getByRole("menu", { name: "Reserveagent (ACP)" });
    // The menu opens inside the dialog in both window sizes and both themes, with every mark in its column.
    for (const viewport of SIZES) for (const theme of THEMES) {
      const where = `${viewport.width} px, ${theme}`;
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme });
      const dialogBox = await box(dialog);
      assert.ok(inside(dialogBox, windowBox(page)), `the dialog is inside the window (${where})`);
      const rows = dialog.locator(".project-agent-row");
      for (const item of await rows.all()) {
        assert.ok(inside(await box(item), dialogBox), `every row is inside the dialog (${where})`);
        assert.ok((await box(item.locator(".setting-text"))).width >= 140, `the text keeps its room (${where})`);
      }
      assert.ok(same([(await box(editChip)).right, (await box(dialog.getByTestId("project-acp-engine"))).right, (await box(dialog.getByRole("button", { name: "Tillatelser", exact: true }))).right]), `the controls end at one edge (${where})`);
      assert.ok(!await cut(editChip.locator(".select-value")), `the choice is read in full (${where})`);
      assert.ok(await contrast(editChip.locator(".select-value")) >= 4.5, `the chip reads clearly (${where})`);
      await editChip.click();
      await dialogMenu.waitFor();
      assert.deepEqual(await dialogMenu.locator(".menu-name").allTextContents(), ["Appens standard", "Ingen", ...NAMES], where);
      assert.deepEqual(await marks(dialogMenu), ["glyph", "none", "glyph", "anthropic", "openai", "antigravity"], where);
      await menuIsOnTop(page, dialogMenu);
      await rowsAreAligned(dialogMenu);
      for (const mark of await dialogMenu.locator("svg.provider-icon, svg.provider-glyph").all()) {
        const size = await box(mark);
        assert.deepEqual([size.width, size.height], [15, 15], `every mark is drawn at its full size (${where})`);
      }
      assert.ok(await contrast(dialogMenu.getByRole("menuitemradio", { name: "Antigravity", exact: true }).locator(".menu-name")) >= 4.5, `the names read clearly (${where})`);
      await page.keyboard.press("Escape");
      await dialogMenu.waitFor({ state: "detached" });
      assert.equal(await dialog.count(), 1, "Escape closes the menu, not the dialog");
    }
    await page.setViewportSize(WIDE);
    await page.emulateMedia({ colorScheme: "dark" });
    // Antigravity is chosen; nothing is saved before Lagre.
    await editChip.click();
    await dialogMenu.getByRole("menuitemradio", { name: "Antigravity", exact: true }).click();
    assert.equal(await editChip.locator(".select-value").textContent(), "Antigravity");
    assert.equal(await editChip.locator('svg.provider-icon[data-brand="antigravity"]').count(), 1, "the chip carries Antigravity's own mark");
    assert.equal((await projectOf(h, main.id)).fallbackAcpEngineId, "acp:codex", "nothing is saved before Lagre");
    const stored = page.waitForResponse((response) => response.url().endsWith(`/api/projects/${main.id}`) && response.request().method() === "PATCH" && response.ok());
    await dialog.getByRole("button", { name: "Lagre", exact: true }).click();
    assert.equal((await stored).request().postDataJSON().fallbackAcpEngineId, "acp:antigravity");
    await dialog.waitFor({ state: "detached" });
    await waitFor(async () => (await projectOf(h, main.id)).fallbackAcpEngineId === "acp:antigravity", "Lagre saves the project's reserve agent");
    // And back to the app's own choice, which the reopened dialog shows.
    const again = await editProject(page, main.name);
    const againChip = again.getByTestId("edit-project-acp-fallback");
    assert.equal(await againChip.locator(".select-value").textContent(), "Antigravity");
    await againChip.click();
    await again.getByRole("menu", { name: "Reserveagent (ACP)" }).getByRole("menuitemradio", { name: /^Appens standard/ }).click();
    assert.equal(await againChip.locator(".select-value").textContent(), "Appens standard");
    await again.getByRole("button", { name: "Lagre", exact: true }).click();
    await again.waitFor({ state: "detached" });
    await waitFor(async () => ((await projectOf(h, main.id)).fallbackAcpEngineId ?? null) === null, "Appens standard clears the project's own");
    assert.equal((await settingsOf(h)).fallbackAcpEngineId, DIRECT_API_FALLBACK_ENGINE);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("ACP setup: Antigravity is the ninth agent, behind Flere agenter, with its own mark and the official install command to copy, never run", { timeout: 120_000 }, async (context) => {
  const agents: Agent[] = [
    { id: "pi", name: "Pi", kind: "pi" },
    CLAUDE,
    CODEX,
    { id: "acp:gemini", name: "Gemini CLI", state: "needs-auth" },
    { id: "acp:opencode", name: "OpenCode", state: "not-installed" },
    { id: "acp:cursor", name: "Cursor", state: "not-installed", guided: true },
    { id: "acp:copilot", name: "GitHub Copilot", state: "not-installed", guided: true },
    { id: "acp:kiro", name: "Kiro", state: "not-installed" },
    { id: "acp:antigravity", name: "Antigravity", state: "not-installed", guided: true },
  ];
  const { h, project } = await workspace(context, "acp", agents, ["acp:claude-code", "acp:codex"]);
  const main = await project("kontrollplan");
  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors, ["clipboard-read", "clipboard-write"]);
    // Nothing may install or open a terminal for Antigravity, whatever is clicked.
    const ran: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/drivers\/[^/]+\/(?:install|setup-terminal)$/.test(new URL(request.url()).pathname)) ran.push(request.url());
    });
    const sidebar = page.locator(".sidebar");
    const setup = sidebar.getByTestId("acp-nav-setup");
    await setup.locator(".acp-sidebar-count").getByText("3/9", { exact: true }).waitFor();
    await setup.click();
    const wizard = page.getByTestId("acp-setup-wizard");
    await wizard.getByRole("heading", { level: 1, name: "Sett opp ACP-agenter" }).waitFor();
    await wizard.locator("#acp-wizard-step-1").click();
    const cards = wizard.locator(".acp-wizard-card");
    const card = (name: string) => wizard.getByRole("article", { name, exact: true });
    const status = async (name: string) => ((await card(name).locator(".acp-wizard-status").textContent()) ?? "").replace(/\s+/g, " ").trim();
    await waitFor(async () => await status("Pi") === "Funnet · klar til aktivering", "the automatic search has finished");

    // The six primary agents and Pi, which was found, are listed at once. Kiro and Antigravity are
    // neither primary nor installed here: they wait behind Flere agenter.
    const more = wizard.getByTestId("acp-wizard-more-agents");
    assert.deepEqual(await cards.getByRole("heading", { level: 2 }).allTextContents(),
      ["Pi", "Claude fixture", "Codex fixture", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot"]);
    assert.equal((await more.textContent())?.trim(), "Flere agenter (2)");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.equal(await card("Antigravity").count(), 0);
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    await waitFor(async () => await cards.count() === 9, "nine agent cards");

    // Antigravity is one of the agents, last in the catalog's order, with a mark of its own.
    assert.deepEqual(await cards.getByRole("heading", { level: 2 }).allTextContents(),
      ["Pi", "Claude fixture", "Codex fixture", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot", "Kiro", "Antigravity"]);
    assert.deepEqual(await cards.evaluateAll((list) => list.map((item) => item.querySelector(".acp-wizard-glyph svg.provider-icon")?.getAttribute("data-brand"))),
      ["pi", "anthropic", "openai", "google", "opencode", "cursor", "copilot", "kiro", "antigravity"]);
    const agy = card("Antigravity");
    const mark = agy.locator(".acp-wizard-glyph svg.provider-icon");
    assert.equal(await mark.getAttribute("data-brand"), "antigravity", "not the plug of an unknown agent, and not Gemini's mark");
    assert.equal(await mark.locator("linearGradient stop").count(), 4, "the four-colour arch");
    assert.equal(await mark.evaluate((element) => /^url\(#agy-/.test(element.querySelector("path")?.getAttribute("stroke") ?? "")), true, "the arch is drawn with the mark's own gradient");
    assert.equal(await status("Antigravity"), "Ikke installert");
    assert.equal(await wizard.locator(".acp-wizard-error").count(), 0, "a missing CLI is said once, in the status");

    // The official install command is shown in full, to select or copy. The app offers no button
    // that would run a vendor's script: neither Installer nor Åpne i terminal.
    const command = agy.locator(".acp-wizard-command");
    assert.equal(await command.locator("code").textContent(), ANTIGRAVITY_INSTALL);
    assert.equal(await command.locator("code").evaluate((element) => getComputedStyle(element).userSelect), "text");
    assert.deepEqual(await agy.getByRole("button").evaluateAll((list) => list.map((item) => item.getAttribute("aria-label") ?? item.textContent)), ["Kopier kommandoen"]);
    // An npm-installed agent keeps its Installer button, and a vendor script never gets a terminal button.
    assert.deepEqual(await card("GitHub Copilot").getByRole("button").evaluateAll((list) => list.map((item) => item.getAttribute("aria-label") ?? item.textContent)), ["Kopier kommandoen", "Installer"]);
    assert.equal(await card("Cursor").locator(".acp-wizard-command code").textContent(), "curl https://cursor.com/install -fsS | bash");
    assert.equal(await wizard.getByRole("button", { name: "Åpne i terminal" }).count(), 0);
    const copy = command.getByRole("button", { name: "Kopier kommandoen" });
    await copy.click();
    await waitFor(async () => await copy.getAttribute("title") === "Kopiert", "the copy is confirmed");
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), ANTIGRAVITY_INSTALL, "the clipboard holds the command, unchanged");
    assert.equal(await agy.locator(".acp-wizard-error").count(), 0);
    assert.equal(await status("Antigravity"), "Ikke installert", "copying installs nothing");

    // Nine cards in two columns with Flere agenter between the seventh and the eighth, in both
    // window sizes and both themes: the mark at full size, the command inside its card and broken
    // at a word or a slash, and nothing scrolling sideways.
    for (const viewport of SIZES) for (const theme of THEMES) {
      const where = `${viewport.width} px, ${theme}`;
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme });
      await waitFor(async () => (await box(wizard.locator(".acp-wizard-inner"))).right <= viewport.width, "the layout follows the window");
      const grid = await box(wizard.locator(".acp-wizard-grid"));
      const cardBoxes = await boxes(cards);
      assert.equal(new Set(cardBoxes.map((item) => Math.round(item.left))).size, 2, `two columns (${where})`);
      // The agents shown at once fill their rows two and two, and so do the extra ones under the button.
      for (const [index, item] of cardBoxes.entries()) {
        assert.ok(inside(item, grid), `card ${index} is inside the grid (${where})`);
        const pair = index < 7 ? index % 2 === 1 : index === 8;
        if (pair) assert.ok(same([item.top, cardBoxes[index - 1].top]) && same([item.height, cardBoxes[index - 1].height]), `cards ${index - 1} and ${index} share a row (${where})`);
      }
      const moreBox = await box(more);
      assert.ok(inside(moreBox, grid) && same([moreBox.left, cardBoxes[0].left]), `Flere agenter starts at the cards' edge (${where})`);
      assert.ok(moreBox.top >= cardBoxes[6].bottom && moreBox.bottom <= cardBoxes[7].top, `Flere agenter stands between the two groups (${where})`);
      assert.ok(!await cut(more) && await contrast(more) >= 4.5, `Flere agenter reads in full (${where})`);
      assert.ok(same([cardBoxes[7].left, cardBoxes[0].left]) && same([cardBoxes[8].width, cardBoxes[0].width]), `the extra cards keep the columns of the first ones (${where})`);
      for (const icon of await cards.locator(".acp-wizard-glyph svg.provider-icon").all()) {
        const size = await box(icon);
        assert.deepEqual([size.width, size.height], [22, 22], `every mark is drawn at its full size (${where})`);
      }
      await agy.scrollIntoViewIfNeeded();
      const [cardBox, commandBox, codeBox] = [await box(agy), await box(command), await box(command.locator("code"))];
      assert.ok(inside(commandBox, cardBox) && inside(codeBox, commandBox), `the command is inside its card (${where})`);
      assert.ok(!await cut(command.locator("code")) && !await cut(agy), `the command is not cut (${where})`);
      assert.ok(inside(await box(copy), commandBox), `the copy button is inside the command (${where})`);
      // Every line of the command ends at a space or after a slash, never inside a word.
      const lines = await command.locator("code").evaluate((element) => {
        const range = document.createRange();
        const ends: string[] = [];
        let text = "";
        let last = -1;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let index = 0; index < node.textContent!.length; index++) {
            range.setStart(node, index);
            range.setEnd(node, index + 1);
            const top = Math.round(range.getBoundingClientRect().top);
            if (last >= 0 && top > last + 2) ends.push(text.slice(-1));
            if (top > 0 || last < 0) last = Math.max(last, top);
            text += node.textContent![index];
          }
        }
        return ends;
      });
      for (const end of lines) assert.match(end, /[\s/]/, `a line of the command ends at a space or a slash (${where}): ${JSON.stringify(lines)}`);
      assert.ok(await contrast(command.locator("code")) >= 4.5, `the command reads clearly (${where})`);
      assert.ok(await contrast(agy.getByRole("heading", { level: 2 })) >= 4.5, `the name reads clearly (${where})`);
      // The mark's ink badge stands out from the tile behind it in both themes.
      const tile = await agy.locator(".acp-wizard-glyph").evaluate((element) => getComputedStyle(element).backgroundColor);
      assert.notEqual(tile, "rgb(11, 16, 32)", `the badge is not lost in its tile (${where})`);
      assert.ok(!await cut(wizard.locator(".acp-wizard-inner")), `the page does not scroll sideways (${where})`);
    }
    await page.setViewportSize(WIDE);
    await page.emulateMedia({ colorScheme: "dark" });

    // Step 2 keeps the same list, still open: what was found gets its login and activation, and a
    // missing Antigravity keeps its install command, with nothing to log in to or activate.
    await wizard.locator("#acp-wizard-step-2").click();
    await card("Claude fixture").getByRole("button", { name: "Test og aktiver", exact: true }).waitFor();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    assert.equal(await cards.count(), 9);
    assert.equal(await status("Antigravity"), "Ikke installert");
    assert.equal(await agy.locator(".acp-wizard-command code").textContent(), ANTIGRAVITY_INSTALL);
    assert.deepEqual(await agy.getByRole("button").evaluateAll((list) => list.map((item) => item.getAttribute("aria-label") ?? item.textContent)), ["Kopier kommandoen"]);
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.equal(await cards.count(), 7);
    assert.equal(await card("Antigravity").count(), 0);

    // The draft's agent row keeps Antigravity behind its own «+2 flere», and offers its setup with
    // the same mark once that is opened.
    await page.keyboard.press("Escape");
    await wizard.waitFor({ state: "detached" });
    const hero = page.locator(".acp-draft-hero");
    await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
    await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(main.name) }).click();
    const offered = hero.getByRole("group", { name: "Agent" }).locator(".acp-draft-chip").filter({ hasText: "Antigravity" });
    const moreChips = hero.getByTestId("acp-draft-more-agents");
    await moreChips.waitFor();
    assert.equal((await moreChips.textContent())?.trim(), "+2 flere");
    assert.equal(await offered.count(), 0);
    await moreChips.click();
    await offered.waitFor();
    assert.equal(await offered.locator('svg.provider-icon[data-brand="antigravity"]').count(), 1);
    assert.equal(await offered.locator(".acp-draft-status").textContent(), "Ikke installert");
    assert.deepEqual(ran, [], "no install and no terminal was asked for");
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("A usage limit in an ACP thread: the reserve agent answers the turn, and the thread stays with its own agent", { timeout: 120_000 }, async (context) => {
  const primaryTurns: DriverTurnRequest[] = [];
  const reserveTurns: DriverTurnRequest[] = [];
  let limited = true;
  const primary: Agent = {
    ...CLAUDE,
    // The limit is reached before the agent has said anything.
    turn: async (request, sink) => {
      primaryTurns.push(request);
      if (limited) throw new DriverError({ kind: "usage-limit", message: "Bruksgrensen er nådd.", retryable: false });
      sink.onTextDelta("Tilbake hos hovedagenten");
    },
  };
  const secondary: Agent = {
    ...CODEX,
    turn: async (request, sink) => {
      reserveTurns.push(request);
      sink.onTextDelta("Svar fra reserve-ACP-agent");
    },
  };
  const { h, project } = await workspace(context, "acp", [primary, secondary]);
  const main = await project("kontrollplan");
  await h.api("PATCH", "/api/settings", { fallbackAcpEngineId: secondary.id });
  await h.api("PATCH", `/api/projects/${main.id}`, { defaultAcpEngineId: primary.id });

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    const sidebar = page.locator(".sidebar");
    const hero = page.locator(".acp-draft-hero");
    await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
    await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(main.name) }).click();
    await hero.getByRole("heading", { name: `Hva skal Claude fixture gjøre i ${main.name}?` }).waitFor();
    assert.equal(await hero.getByRole("group", { name: "Agent" }).getByRole("button", { name: /^Claude fixture/ }).getAttribute("aria-pressed"), "true");

    // The message goes to the thread's own agent, which is out of quota: the reserve agent answers.
    await send(page, "Hei, svar kort");
    await waitFor(() => primaryTurns.length === 1, "the thread's own agent was asked");
    const thread = h.app.store.thread(primaryTurns[0].threadId)!;
    assert.deepEqual([thread.projectId, thread.engineId], [main.id, primary.id]);
    const view = pane(page, thread.id);
    const answer = view.locator('[data-row="text"]', { hasText: "Svar fra reserve-ACP-agent" });
    await answer.waitFor();
    const events = await h.finished(thread.id);
    const end = events.find((event) => event.type === "run.finished")!;
    assert.equal(end.type === "run.finished" && end.status, "done");
    assert.equal(primaryTurns.length, 1, "the agent out of quota is asked once");
    assert.equal(reserveTurns.length, 1, "and the reserve agent once");
    assert.equal(reserveTurns[0].threadId, thread.id);
    assert.equal(reserveTurns[0].modelId, null, "the reserve agent does not get the other agent's model");
    const switched = events.find((event) => event.type === "run.retrying");
    assert.match(switched?.type === "run.retrying" ? switched.reason : "", /Claude fixture feilet \(Bruksgrensen er nådd\.\)\. Bytter til reserveagent: Codex fixture\./);

    // The conversation: the message, then the reserve agent's answer, and no failed turn.
    const whole = async () => {
      const [user, answered] = [await box(view.locator('[data-row="user"]').first()), await box(answer)];
      assert.ok(user.top < answered.top && inside(answered, await box(view)), "the message, then the answer, inside the pane");
      assert.equal(await view.locator('[data-row="text"]').count(), 1, "one answer");
      assert.equal(await view.locator(".run-error, [data-row='error']").count(), 0, "the limit is not shown as a failed turn");
      assert.equal(await view.getByText("Bruksgrensen er nådd.").count(), 0);
    };
    await whole();

    // The thread is still bound to its own agent: in the store, in the composer and in the sidebar.
    const bound = async () => {
      const saved = h.app.store.thread(thread.id)!;
      assert.deepEqual([saved.engineId, saved.modelId], [primary.id, thread.modelId], "the thread keeps its agent and model");
      await view.locator(".composer").getByTestId("model-button").getByText(/Claude fixture/).waitFor();
      assert.equal(await view.locator(".composer").getByTestId("model-button").getByText(/Codex fixture/).count(), 0);
    };
    await bound();
    assert.equal((await settingsOf(h)).fallbackAcpEngineId, secondary.id);

    // The same after a reload: the log is replayed into the same conversation.
    await page.reload();
    await online(page);
    if (!await view.count()) await threadItem(page, thread.id).first().click();
    await answer.waitFor();
    await whole();
    await bound();

    // The next message goes to the thread's own agent again, which now has quota: no reserve agent.
    limited = false;
    await send(page, "Og nå?", view);
    await view.locator('[data-row="text"]', { hasText: "Tilbake hos hovedagenten" }).waitFor();
    await h.finished(thread.id, 2);
    assert.equal(primaryTurns.length, 2);
    assert.equal(reserveTurns.length, 1, "the reserve agent is not asked again");
    assert.equal(h.app.store.thread(thread.id)!.engineId, primary.id);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});
