// Wave 6 end to end in headless Chrome: the six primary Direct API providers with the rest behind
// «Flere leverandører», the six primary ACP agents with the rest of the seventeen behind «Flere
// agenter» (setup, the draft's agent row and the start screen), the Git hosts under Innstillinger →
// Git with a self-hosted instance, and a GitLab merge request linked to a thread in a project whose
// origin is GitLab. Every agent is a scripted fixture and every host CLI is a stand-in script in a
// temp folder: no real API, CLI, installer or network host is used, and nothing outside the temp
// folders is read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import { PRIMARY_ACP_DRIVER_IDS, type DriverAuthState, type EngineKind, type Project, type ProviderPreset, type Settings, type Thread } from "../../shared/protocol.ts";
import type { AgentDriver } from "../../server/src/drivers/types.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, openTool, pane, ROOT, threadItem, waitFor, watchErrors } from "./harness.ts";

const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 760, height: 720 };
const SIZES = [WIDE, NARROW];
const THEMES = ["dark", "light"] as const;

type ServerHarness = Awaited<ReturnType<typeof startHarness>>;

interface Agent {
  id: string;
  name: string;
  brand: string;
  kind?: EngineKind;
  /** Read at every discovery, so a test can let an agent be found later. */
  state?: DriverAuthState;
}

// The seventeen built-in agents in the catalog's order, with the mark each one is drawn with.
const agents = (): Agent[] => [
  { id: "pi", name: "Pi", brand: "pi", kind: "pi" },
  { id: "acp:claude-code", name: "Claude Code", brand: "anthropic" },
  { id: "acp:codex", name: "Codex", brand: "openai" },
  { id: "acp:gemini", name: "Gemini CLI", brand: "google" },
  { id: "acp:opencode", name: "OpenCode", brand: "opencode" },
  { id: "acp:cursor", name: "Cursor", brand: "cursor" },
  { id: "acp:copilot", name: "GitHub Copilot", brand: "copilot" },
  { id: "acp:kiro", name: "Kiro", brand: "kiro" },
  { id: "acp:antigravity", name: "Antigravity", brand: "antigravity" },
  { id: "acp:goose", name: "Goose", brand: "goose" },
  { id: "acp:qwen-code", name: "Qwen Code", brand: "qwen" },
  { id: "acp:mistral-vibe", name: "Mistral Vibe", brand: "mistral" },
  { id: "acp:auggie", name: "Auggie", brand: "auggie" },
  { id: "acp:cline", name: "Cline", brand: "cline" },
  { id: "acp:kilo", name: "Kilo", brand: "kilo" },
  { id: "acp:junie", name: "Junie", brand: "junie" },
  { id: "acp:kimi-code", name: "Kimi Code", brand: "moonshot" },
];

// Stands in for a built-in adapter: discovery and the model list are what the fixture says.
function fixtureDriver(agent: Agent): AgentDriver {
  const { id, name, kind = "acp" } = agent;
  const capabilities = { streaming: true, thinking: true, planMode: true, steer: false, resumeSession: true, mcpForwarding: false, multiModel: true };
  return {
    id, name, kind, capabilities,
    async discover() {
      const state = agent.state ?? "not-installed";
      return {
        id, name, kind, capabilities, authState: state, installed: state !== "not-installed", checkedAt: Date.now(), command: "acp-fixture",
        models: state === "ready" ? [{ id: `${id}-model`, name: `${name}-modell` }] : [],
      };
    },
    async startTurn() { return {}; },
    close() {},
  };
}

interface Workspace {
  h: ServerHarness;
  /** The ids of the adapters the server itself comes with, before the fixtures replace them. */
  builtIn: string[];
  project: (name: string) => Promise<Project>;
  /** A Git repository with one commit on main and one on feature/login, as a project. */
  repository: (name: string, origin?: string) => Promise<{ project: Project; folder: string }>;
}

// A server with a temp data folder and home. The fixture agents replace every built-in adapter, the
// setup steps look for programs in an empty folder, and the host CLIs the Git settings ask for
// (gh, glab, tea, az) are stand-in scripts first on PATH: only glab answers, so the machine's own
// tools are never started.
async function workspace(context: TestContext, kind: "api" | "acp", list: Agent[] = [], enabled: string[] = []): Promise<Workspace> {
  const root = tempDir(context, "ad-ui-w6-");
  const home = tempDir(context, "ad-ui-w6-home-");
  const webDist = process.env.AD_WEB_DIST ?? path.join(ROOT, "web/dist");
  assert.ok(existsSync(path.join(webDist, "build-info.json")), "Build the web UI first");
  const emptyBin = path.join(home, "empty-bin");
  const hostBin = path.join(home, "host-bin");
  mkdirSync(emptyBin);
  mkdirSync(hostBin);
  for (const [command, code] of [["glab", 0], ["gh", 1], ["tea", 1], ["az", 1]] as const) {
    writeFileSync(path.join(hostBin, command), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
  }
  // The server runs in this process: anything that reads the environment gets the temporary home
  // and the stand-in host CLIs.
  const real = { HOME: process.env.HOME, PATH: process.env.PATH };
  process.env.HOME = home;
  process.env.PATH = `${hostBin}${path.delimiter}${real.PATH ?? ""}`;
  context.after(() => {
    for (const [name, value] of Object.entries(real)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const h = await startHarness(context, { webDist, homeDir: home, mockDelayMs: 1, driverSetupEnv: () => ({ PATH: emptyBin, HOME: home }) });
  await h.api("PATCH", "/api/settings", { workspaceKind: kind, workspaceChosen: true, welcomeDone: true, enabledExternalDrivers: enabled });
  const builtIn = h.app.drivers.list().filter((driver) => driver.kind !== "direct").map((driver) => driver.id);
  for (const id of builtIn) await h.app.drivers.unregister(id);
  for (const agent of list) h.app.drivers.register(fixtureDriver(agent));
  await h.api("POST", "/api/drivers/discover");
  const project = (name: string) => {
    const folder = path.join(root, name);
    mkdirSync(folder, { recursive: true });
    return h.project(folder);
  };
  const repository = async (name: string, origin?: string) => {
    const folder = path.join(root, name);
    mkdirSync(folder);
    const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) => { execFileSync("git", ["-C", folder, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { env: gitEnv }); };
    writeFileSync(path.join(folder, "app.ts"), "export const greeting = \"hei\";\n");
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "Initial commit");
    git("switch", "-q", "-c", "feature/login");
    writeFileSync(path.join(folder, "app.ts"), "export const greeting = \"hei igjen\";\n");
    git("commit", "-q", "-am", "Change the greeting");
    if (origin) git("remote", "add", "origin", origin);
    return { project: await h.project(folder), folder };
  };
  return { h, builtIn, project, repository };
}

const online = (page: Page) => page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });

// A page of its own, in Kode. Links that would leave the app are noted in window.__opened, not opened.
async function openApp(browser: Browser, link: string, errors: string[]): Promise<Page> {
  const browserContext = await browser.newContext({ locale: "nb-NO", viewport: WIDE, colorScheme: "dark" });
  await browserContext.addInitScript((prefs) => {
    if (!localStorage.getItem("ad-ui")) localStorage.setItem("ad-ui", JSON.stringify(prefs));
    const opened: string[] = [];
    Object.assign(window, { __opened: opened, open: (url?: string | URL) => { opened.push(String(url)); return null; } });
  }, { mode: "code", sidebarWidth: 280 });
  const page = await browserContext.newPage();
  watchErrors(page, errors);
  await page.goto(link);
  await online(page);
  await page.locator(".composer").first().waitFor();
  return page;
}
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

const plain = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();
const text = async (locator: Locator) => plain(await locator.textContent());
const texts = async (locator: Locator) => (await locator.allTextContents()).map(plain);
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
// The text of an element that ends in an ellipsis is cut; one that fits is not.
const cut = (locator: Locator) => locator.evaluate((element) => element.scrollWidth > element.clientWidth);
const focused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
const attributes = (locator: Locator, name: string) => locator.evaluateAll((list, attribute) => list.map((item) => item.getAttribute(attribute)), name);
const settingsOf = async (h: ServerHarness): Promise<Settings> => (await h.api<{ settings: Settings }>("GET", "/api/bootstrap")).settings;
const threadOf = async (h: ServerHarness, id: string): Promise<Thread> => (await h.api<{ threads: Thread[] }>("GET", "/api/bootstrap")).threads.find((item) => item.id === id)!;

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
  const ink = [...pen.getImageData(0, 0, 1, 1).data];
  const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.slice(0, 3).map((value) => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(behind), luminance(ink)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
});

// Each mark in the list is a drawing of its own: the shapes inside differ from every other mark's.
// Gradient ids are made per mark, so they are left out of the comparison.
const drawings = (marks: Locator) => marks.evaluateAll((list) => list.map((mark) => mark.innerHTML.replace(/(id="|url\(#)[^")]+/g, "$1")));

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
// A theme change fades the colours of buttons over. Colours are read when those transitions are
// done; animations that run for ever, such as a spinner, are not waited for.
async function look(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((animation) => animation instanceof CSSTransition)
    .map((animation) => animation.finished.catch(() => undefined))));
}
// Every window size in both themes, then back to the wide, dark window the tests start in.
async function everyLook(page: Page, check: (where: string, viewport: typeof WIDE) => Promise<void>): Promise<void> {
  for (const viewport of SIZES) for (const theme of THEMES) {
    await page.setViewportSize(viewport);
    await look(page, theme);
    await check(`${viewport.width} px, ${theme}`, viewport);
  }
  await page.setViewportSize(WIDE);
  await look(page, "dark");
}

test("Direkte API: six primary providers, the rest behind Flere leverandører, a search that finds them at once, and a connected one moved up", { timeout: 120_000 }, async (context) => {
  const { h } = await workspace(context, "api");
  const presets = await h.api<ProviderPreset[]>("GET", "/api/provider-presets");
  const named = presets.filter((preset) => preset.id !== "custom");
  const extra = named.filter((preset) => preset.tier !== "primary");
  assert.equal(named.length - extra.length, 6, "the catalog has six primary providers");
  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    await openSettings(page, "Modeller og leverandører");
    const catalog = page.locator(".settings-card", { has: page.getByRole("searchbox", { name: "Søk etter leverandør" }) });
    const search = catalog.getByRole("searchbox", { name: "Søk etter leverandør" });
    const more = catalog.getByTestId("direct-providers-more");
    const rows = catalog.locator(".provider-catalog-list > li");
    const names = () => texts(rows.locator(".setting-text strong"));
    const filter = catalog.getByRole("group", { name: "Leverandørtype" });
    const count = page.locator(".provider-count");
    const custom = catalog.getByRole("button", { name: "Egendefinert oppsett", exact: true });
    await more.waitFor();

    // Closed: the six primary providers and nothing else, each with a mark of its own, the count of
    // the whole catalog, and Egendefinert oppsett outside the list.
    const PRIMARY = ["Anthropic", "OpenAI", "Google Gemini", "OpenRouter", "xAI (Grok)", "Ollama"];
    assert.deepEqual(await names(), PRIMARY);
    assert.equal(await text(more), `Flere leverandører (${extra.length})`);
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.equal(await text(count), `${named.length} leverandører`);
    assert.equal(await filter.count(), 0, "the type filter belongs to the extra providers");
    const marks = rows.locator("svg.provider-icon");
    assert.equal(new Set(await attributes(marks, "data-brand")).size, 6, "six different marks");
    assert.equal(new Set(await drawings(marks)).size, 6, "six different drawings");
    assert.equal(await rows.getByRole("button", { name: /^Koble til / }).count(), 6);
    await custom.waitFor();
    for (const hidden of ["Perplexity", "GitHub Models", "Venice"]) assert.equal(await rows.filter({ hasText: hidden }).count(), 0, `${hidden} is not shown yet`);

    await everyLook(page, async (where, viewport) => {
      await more.scrollIntoViewIfNeeded();
      const card = await box(catalog);
      assert.ok(card.right <= viewport.width, `the catalog is inside the window (${where})`);
      const rowBoxes = await boxes(rows);
      for (const row of rowBoxes) assert.ok(row.left >= card.left - 0.5 && row.right <= card.right + 0.5, `a row is inside the catalog (${where})`);
      for (const mark of await boxes(marks)) assert.deepEqual([mark.width, mark.height], [16, 16], `every mark is drawn at its full size (${where})`);
      assert.ok(same((await boxes(marks)).map((mark) => mark.left)), `the marks share one edge (${where})`);
      const moreBox = await box(more);
      assert.ok(same([moreBox.left, card.left], 1.5) && same([moreBox.right, card.right], 1.5), `Flere leverandører is a row of the catalog (${where})`);
      assert.ok(moreBox.top >= rowBoxes[5].bottom - 0.5, `it follows the sixth provider (${where})`);
      assert.ok(!await cut(more) && await contrast(more) >= 4.5, `Flere leverandører reads clearly (${where})`);
      for (const name of await rows.locator(".setting-text strong").all()) assert.ok(await contrast(name) >= 4.5, `the names read clearly (${where})`);
      const customBox = await box(custom);
      assert.ok(customBox.top >= moreBox.bottom - 0.5 && inside(customBox, card, 1.5), `Egendefinert oppsett stands under it, in the catalog (${where})`);
      assert.ok(!await cut(page.locator(".settings-content, .settings-main").first()), `the page does not scroll sideways (${where})`);
    });

    // A search finds an extra provider at once, while the list is closed: one row, no › in the way,
    // and the type filter set apart from the rows before it by a line.
    for (const [query, found] of [["Perplexity", "Perplexity"], ["venice", "Venice"], ["GitHub Models", "GitHub Models"]]) {
      await search.fill(query);
      await waitFor(async () => (await names()).join() === found, `${query} is found`);
      assert.equal(await text(count), "1 leverandør");
      assert.equal(await more.count(), 0, "the › gives way to the search");
      await filter.waitFor();
      await custom.waitFor();
    }
    assert.equal(await catalog.locator(".provider-catalog-extra > .provider-catalog-tools").evaluate((element) => getComputedStyle(element).borderTopWidth), "1px");
    const found = rows.filter({ hasText: "GitHub Models" });
    assert.equal(await found.locator("svg.provider-icon").getAttribute("data-brand"), "github");
    await found.getByRole("button", { name: "Koble til GitHub Models", exact: true }).waitFor();
    // A primary provider is found by the same search, and Escape clears it back to the closed list.
    await search.fill("anthropic");
    await waitFor(async () => (await names()).join() === "Anthropic", "a primary provider is found too");
    await search.fill("finnes-ikke-her");
    await catalog.getByText("Ingen leverandører passer søket og filteret.").waitFor();
    await search.press("Escape");
    assert.equal(await search.inputValue(), "");
    await waitFor(async () => (await names()).join() === PRIMARY.join(), "the six primary providers are back");
    assert.equal(await more.getAttribute("aria-expanded"), "false");

    // Open: the type filter and the extra providers follow the six, a page at a time.
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    assert.equal(await text(more), "Skjul ekstra leverandører");
    await filter.waitFor();
    assert.deepEqual(await texts(filter.getByRole("button")), ["Alle", "Sky", "Gatewayer", "Lokal drift"]);
    assert.deepEqual((await names()).slice(0, 6), PRIMARY);
    assert.equal((await names()).length, 6 + 8, "the first eight extra providers");
    assert.ok((await names()).includes("Perplexity"));
    assert.equal(await catalog.locator(".provider-catalog-extra > .provider-catalog-tools").evaluate((element) => getComputedStyle(element).borderTopWidth), "0px", "under the › the filter needs no line");
    const nextPage = catalog.getByRole("button", { name: `Vis flere leverandører (8 av ${extra.length})`, exact: true });
    await nextPage.click();
    await waitFor(async () => (await names()).length === 6 + 16, "the next eight");
    for (const name of ["GitHub Models", "Venice"]) assert.ok((await names()).includes(name), `${name} is among the extra providers`);
    assert.equal(new Set(await names()).size, 22, "no provider is listed twice");
    await everyLook(page, async (where, viewport) => {
      await more.scrollIntoViewIfNeeded();
      const card = await box(catalog);
      const [moreBox, filterBox] = [await box(more), await box(filter)];
      assert.ok(card.right <= viewport.width && inside(filterBox, card), `the filter is inside the catalog (${where})`);
      assert.ok(filterBox.top >= moreBox.bottom - 0.5, `the filter follows Skjul ekstra leverandører (${where})`);
      assert.ok(!await cut(more) && await contrast(more) >= 4.5, `Skjul ekstra leverandører reads clearly (${where})`);
      assert.ok(!await cut(page.locator(".settings-content, .settings-main").first()), `the page does not scroll sideways (${where})`);
    });
    // A type filter narrows both groups, and closing the list clears it.
    await filter.getByRole("button", { name: "Gatewayer", exact: true }).click();
    await waitFor(async () => (await names())[0] === "OpenRouter", "the gateways, the primary one first");
    assert.ok(!(await names()).includes("Anthropic"));
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.deepEqual(await names(), PRIMARY);

    // A connected extra provider is one of the providers shown at once, after the six.
    const perplexity = presets.find((preset) => preset.id === "perplexity")!;
    await h.api("POST", "/api/providers", { kind: perplexity.kind, name: perplexity.name, baseUrl: perplexity.baseUrl, presetId: perplexity.id, apiKey: "test-key" });
    await waitFor(async () => (await names()).join() === [...PRIMARY, "Perplexity"].join(), "Perplexity moves up");
    assert.equal(await text(more), `Flere leverandører (${extra.length - 1})`);
    await rows.filter({ hasText: "Perplexity" }).getByRole("button", { name: "Vis oppsett for Perplexity", exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("ACP: six primary agents, the rest of the seventeen behind Flere agenter in the setup, the draft and the start screen, and a found agent moved up", { timeout: 180_000 }, async (context) => {
  const list = agents();
  const byId = (id: string) => list.find((agent) => agent.id === id)!;
  byId("acp:claude-code").state = "ready";
  byId("acp:codex").state = "ready";
  const { h, builtIn, project } = await workspace(context, "acp", list, ["acp:claude-code", "acp:codex"]);
  // The fixtures stand in for exactly the adapters the server comes with: seventeen, six of them primary.
  assert.deepEqual([...builtIn].sort(), list.map((agent) => agent.id).sort());
  assert.equal(list.length, 17);
  assert.deepEqual(list.filter((agent) => (PRIMARY_ACP_DRIVER_IDS as readonly string[]).includes(agent.id)).map((agent) => agent.name),
    ["Claude Code", "Codex", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot"]);
  const PRIMARY = ["Claude Code", "Codex", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot"];
  const EXTRA = ["Pi", "Kiro", "Antigravity", "Goose", "Qwen Code", "Mistral Vibe", "Auggie", "Cline", "Kilo", "Junie", "Kimi Code"];
  const brandOf = (name: string) => list.find((agent) => agent.name === name)!.brand;
  const main = await project("kontrollplan");
  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    const sidebar = page.locator(".sidebar");
    const setup = sidebar.getByTestId("acp-nav-setup");
    // Oppsett counts the agents that can run of all seventeen.
    await setup.locator(".acp-sidebar-count").getByText("2/17", { exact: true }).waitFor();
    await setup.click();
    const wizard = page.getByTestId("acp-setup-wizard");
    await wizard.getByRole("heading", { level: 1, name: "Sett opp ACP-agenter" }).waitFor();
    await wizard.locator("#acp-wizard-step-1").click();
    const cards = wizard.locator(".acp-wizard-card");
    const card = (name: string) => wizard.getByRole("article", { name, exact: true });
    const status = (name: string) => text(card(name).locator(".acp-wizard-status"));
    const cardNames = () => texts(cards.getByRole("heading", { level: 2 }));
    const cardMarks = cards.locator(".acp-wizard-glyph svg.provider-icon");
    const more = wizard.getByTestId("acp-wizard-more-agents");
    await waitFor(async () => await status("Codex") === "Klar" && !await wizard.getByText("Sjekker installerte CLI-er…").count(), "the automatic search has finished");

    // Step 1, closed: the six primary agents, what was found first. The eleven others wait.
    assert.deepEqual(await cardNames(), PRIMARY);
    assert.equal(await text(more), "Flere agenter (11)");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.equal(await more.getAttribute("aria-controls"), await wizard.locator(".provider-disclosure-content").getAttribute("id"));
    for (const name of EXTRA) assert.equal(await card(name).count(), 0, `${name} is behind Flere agenter`);

    // Open: all seventeen, each with a mark that is its own.
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    await waitFor(async () => await cards.count() === 17, "seventeen agent cards");
    assert.deepEqual(await cardNames(), [...PRIMARY, ...EXTRA]);
    assert.deepEqual(await attributes(cardMarks, "data-brand"), [...PRIMARY, ...EXTRA].map(brandOf));
    assert.equal(new Set(await attributes(cardMarks, "data-brand")).size, 17, "seventeen different marks, none the plug of an unknown agent");
    assert.equal(new Set(await drawings(cardMarks)).size, 17, "seventeen different drawings");
    assert.ok((await drawings(cardMarks)).every((drawing) => /<(path|rect|circle)\b/.test(drawing)), "every mark is drawn");
    assert.deepEqual(await Promise.all(["Claude Code", "Codex", "Gemini CLI", "Antigravity", "Kimi Code"].map(status)), ["Klar", "Klar", "Ikke installert", "Ikke installert", "Ikke installert"]);
    assert.equal(await wizard.locator(".acp-wizard-error").count(), 0, "a missing CLI is said once, in its status");

    await everyLook(page, async (where, viewport) => {
      await waitFor(async () => (await box(wizard.locator(".acp-wizard-inner"))).right <= viewport.width, "the layout follows the window");
      const grid = await box(wizard.locator(".acp-wizard-grid"));
      const cardBoxes = await boxes(cards);
      assert.equal(new Set(cardBoxes.map((item) => Math.round(item.left))).size, 2, `two columns (${where})`);
      for (const [index, item] of cardBoxes.entries()) {
        assert.ok(inside(item, grid), `card ${index} is inside the grid (${where})`);
        // Six and then eleven: both groups fill their rows two and two from the first column.
        const pair = index < 6 ? index % 2 === 1 : (index - 6) % 2 === 1;
        if (pair) assert.ok(same([item.top, cardBoxes[index - 1].top]) && same([item.height, cardBoxes[index - 1].height]), `cards ${index - 1} and ${index} share a row (${where})`);
      }
      const moreBox = await box(more);
      assert.ok(inside(moreBox, grid) && same([moreBox.left, cardBoxes[0].left]), `Flere agenter starts at the cards' edge (${where})`);
      assert.ok(moreBox.top >= cardBoxes[5].bottom && moreBox.bottom <= cardBoxes[6].top, `Flere agenter stands between the two groups (${where})`);
      assert.ok(!await cut(more) && await contrast(more) >= 4.5, `Flere agenter reads in full (${where})`);
      for (const mark of await boxes(cardMarks)) assert.deepEqual([mark.width, mark.height], [22, 22], `every mark is drawn at its full size (${where})`);
      for (const name of await cards.getByRole("heading", { level: 2 }).all()) {
        assert.ok(!await cut(name) && await contrast(name) >= 4.5, `the names read in full (${where})`);
      }
      assert.ok(!await cut(wizard.locator(".acp-wizard-inner")), `the page does not scroll sideways (${where})`);
    });

    // Goose is installed and signed in, and Pi is installed: a new search moves both up among the
    // agents shown at once, found ones first, and leaves nine behind the button.
    byId("acp:goose").state = "ready";
    byId("pi").state = "needs-auth";
    await wizard.getByRole("button", { name: "Søk på nytt", exact: true }).click();
    await waitFor(async () => await card("Goose").count() === 1 && await status("Goose") === "Funnet · krever verifisering", "Goose is found");
    assert.equal(await status("Pi"), "Funnet · krever innlogging");
    const SHOWN = ["Pi", "Claude Code", "Codex", "Goose", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot"];
    const BEHIND = EXTRA.filter((name) => name !== "Pi" && name !== "Goose");
    assert.equal(await text(more), "Flere agenter (9)");
    assert.deepEqual(await cardNames(), [...SHOWN, ...BEHIND], "the list stays open over the search");
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.deepEqual(await cardNames(), SHOWN);
    // Step 2 lists the same agents: the found ones to sign in to and activate, the missing ones to install.
    await wizard.locator("#acp-wizard-step-2").click();
    await card("Goose").getByRole("button", { name: "Test og aktiver", exact: true }).waitFor();
    assert.deepEqual(await cardNames(), SHOWN);
    assert.equal(await text(more), "Flere agenter (9)");
    assert.equal(await wizard.getByRole("button", { name: "Test og aktiver", exact: true }).count(), 4, "one for each found agent");
    await card("Goose").getByRole("button", { name: "Test og aktiver", exact: true }).click();
    await waitFor(async () => await status("Goose") === "Klar", "Goose is activated");
    await setup.locator(".acp-sidebar-count").getByText("3/17", { exact: true }).waitFor();
    assert.deepEqual(h.app.store.settings().enabledExternalDrivers, ["acp:claude-code", "acp:codex", "acp:goose"]);
    await wizard.getByRole("button", { name: "Tilbake til tråder", exact: true }).click();
    await wizard.waitFor({ state: "detached" });

    // The draft's agent row: the primary agents, the ready and the found ones, then «+9 flere».
    const hero = page.locator(".acp-draft-hero");
    await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
    await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(main.name) }).click();
    const agentRow = hero.getByRole("group", { name: "Agent" });
    const chips = agentRow.locator(".acp-draft-chip:not(.provider-disclosure)");
    const chipNames = () => texts(chips.locator("span[title]"));
    const moreChips = hero.getByTestId("acp-draft-more-agents");
    await moreChips.waitFor();
    assert.deepEqual((await chipNames()).slice(0, 3), ["Claude Code", "Codex", "Goose"], "the ready agents come first");
    assert.deepEqual([...await chipNames()].sort(), [...SHOWN].sort());
    assert.equal(await text(moreChips), "+9 flere");
    assert.equal(await moreChips.getAttribute("title"), "Flere agenter (9)");
    assert.equal(await moreChips.getAttribute("aria-expanded"), "false");
    assert.equal(await chips.first().getAttribute("aria-pressed"), "true", "the project's agent is chosen");
    await everyLook(page, async (where, viewport) => {
      const listBox = await box(agentRow.locator(".acp-draft-agent-list"));
      assert.ok(listBox.right <= viewport.width, `the agent row is inside the window (${where})`);
      for (const chip of await boxes(chips)) assert.ok(chip.left >= listBox.left - 0.5 && chip.right <= listBox.right + 0.5, `a chip is inside the row (${where})`);
      const moreBox = await box(moreChips);
      assert.ok(moreBox.left >= listBox.left - 0.5 && moreBox.right <= listBox.right + 0.5, `«+9 flere» is inside the row (${where})`);
      assert.ok(same([moreBox.height, (await box(chips.first())).height], 1), `it is as tall as the agents' chips (${where})`);
      assert.ok(!await cut(moreChips) && await contrast(moreChips) >= 4.5, `«+9 flere» reads in full (${where})`);
      for (const name of await chips.locator("span[title]").all()) assert.ok(!await cut(name), `no agent's name is cut (${where})`);
      assert.ok(!await cut(hero), `the draft does not scroll sideways (${where})`);
    });
    // Open: all seventeen with their marks, and every one can be reached by scrolling the draft.
    await moreChips.click();
    assert.equal(await moreChips.getAttribute("aria-expanded"), "true");
    assert.equal(await text(moreChips), "Skjul ekstra agenter");
    await waitFor(async () => await chips.count() === 17, "seventeen agent chips");
    const chipMarks = chips.locator("svg.provider-icon");
    assert.equal(new Set(await attributes(chipMarks, "data-brand")).size, 17, "seventeen different marks");
    assert.deepEqual([...await chipNames()].sort(), list.map((agent) => agent.name).sort());
    await everyLook(page, async (where, viewport) => {
      const listBox = await box(agentRow.locator(".acp-draft-agent-list"));
      assert.ok(listBox.right <= viewport.width, `the open agent row is inside the window (${where})`);
      for (const chip of await boxes(chips)) assert.ok(chip.left >= listBox.left - 0.5 && chip.right <= listBox.right + 0.5, `a chip is inside the open row (${where})`);
      for (const name of await chips.locator("span[title]").all()) assert.ok(!await cut(name), `no agent's name is cut (${where})`);
      for (const mark of await boxes(chipMarks)) assert.deepEqual([mark.width, mark.height], [16, 16], `every mark is drawn at its full size (${where})`);
      const last = chips.last();
      await last.scrollIntoViewIfNeeded();
      const [lastBox, heroBox] = [await box(last), await box(hero)];
      assert.ok(lastBox.top >= heroBox.top - 0.5 && lastBox.bottom <= heroBox.bottom + 0.5, `the last agent can be scrolled into view (${where})`);
      assert.ok(!await cut(hero), `the open draft does not scroll sideways (${where})`);
      await hero.evaluate((element) => { element.scrollTop = 0; });
    });
    // Setting up an agent from behind the button opens the setup on that agent, shown at once.
    await agentRow.getByRole("button", { name: "Sett opp Kiro", exact: true }).click();
    await wizard.waitFor();
    await waitFor(async () => await card("Kiro").getAttribute("data-focused") === "true", "the setup opens on Kiro");
    assert.ok(await card("Kiro").isVisible());
    await page.keyboard.press("Escape");
    await wizard.waitFor({ state: "detached" });
    await moreChips.click();
    assert.equal(await text(moreChips), "+9 flere");
    assert.equal(await chips.count(), 8);

    // The start screen: six agents, the ready ones first, and the eleven others behind «+11 flere».
    await showSidebar(page);
    await page.getByTestId("workspace-switcher").click();
    await page.getByRole("menuitem", { name: "Startskjerm", exact: true }).click();
    const drivers = page.locator(".workspace-driver-status");
    const startChips = drivers.locator("li:not(.workspace-driver-more)");
    const startMore = page.getByTestId("workspace-start-more-agents");
    await startMore.waitFor();
    assert.deepEqual(await texts(startChips.locator("strong")), ["Claude Code", "Codex", "Goose", "Pi", "Gemini CLI", "OpenCode"]);
    assert.equal(await text(startMore), "+11 flere");
    assert.equal(await startMore.getAttribute("aria-expanded"), "false");
    await startMore.click();
    assert.equal(await startMore.getAttribute("aria-expanded"), "true");
    assert.equal(await text(startMore), "Skjul ekstra agenter");
    assert.equal(await startChips.count(), 17);
    assert.equal(new Set(await attributes(startChips.locator("svg.provider-icon"), "data-brand")).size, 17, "seventeen different marks");
    await everyLook(page, async (where, viewport) => {
      const cardBox = await box(page.locator(".workspace-card", { has: drivers }));
      assert.ok(cardBox.right <= viewport.width, `the card is inside the window (${where})`);
      for (const chip of await boxes(drivers.locator("li"))) assert.ok(chip.left >= cardBox.left && chip.right <= cardBox.right, `a chip is inside the card (${where})`);
      assert.ok(!await cut(startMore) && await contrast(startMore) >= 4.5, `Skjul ekstra agenter reads in full (${where})`);
    });
    await startMore.click();
    assert.equal(await startChips.count(), 6);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("Innstillinger → Git: six primary Git hosts with their marks and CLI status, three more behind Flere Git-leverandører, and a self-hosted Forgejo kept over a reload", { timeout: 120_000 }, async (context) => {
  const { h, repository } = await workspace(context, "api");
  const { project } = await repository("nettside");
  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    const openGit = async () => {
      await showSidebar(page);
      await page.locator(`.sidebar .group[data-project="${project.name}"] .group-title`).first().click();
      await openSettings(page, "Git");
      await page.getByTestId("git-hosts").locator(".git-host-row").first().waitFor();
    };
    await openGit();
    const hosts = page.getByTestId("git-hosts");
    const rows = hosts.locator(".git-host-row:visible");
    const row = (id: string) => hosts.getByTestId(`git-host-${id}`);
    const more = hosts.getByTestId("git-hosts-more");
    const badge = (id: string) => row(id).locator(".git-host-badge").first();
    await page.getByRole("heading", { name: "Git-leverandører", exact: true }).waitFor();

    // The six primary hosts in the catalog's order, each with a mark of its own and what it can do.
    assert.deepEqual(await texts(rows.locator(".git-host-head strong")), ["GitHub", "GitLab", "Bitbucket", "Codeberg", "Azure DevOps", "Gitea / Forgejo"]);
    assert.deepEqual(await attributes(rows.locator(".git-host-mark svg.git-host-icon"), "data-host"), ["github", "gitlab", "bitbucket", "codeberg", "azure-devops", "gitea"]);
    assert.equal(new Set(await drawings(rows.locator(".git-host-mark svg.git-host-icon"))).size, 6, "six different drawings");
    assert.deepEqual(await texts(row("github").locator(".git-host-pills .pill")), ["PR-lenking", "Sammenligning", "Innebygd PR", "PR-status"]);
    assert.deepEqual(await texts(row("gitlab").locator(".git-host-pills .pill")), ["MR-lenking", "Sammenligning"]);
    assert.deepEqual(await texts(row("gitea").locator(".git-host-pills .pill")), ["PR-lenking", "Sammenligning", "Selvdriftet"]);
    assert.equal(await text(row("gitlab").locator(".git-host-review")), "Merge Request");
    // The CLI status says what was found on PATH, and never stands in for an account.
    assert.deepEqual(await Promise.all(["github", "gitlab", "bitbucket", "codeberg", "azure-devops", "gitea"].map(async (id) => [await text(badge(id)), await badge(id).getAttribute("data-state")])), [
      ["gh ikke funnet", "missing"], ["glab installert", "ok"], ["Ingen CLI trengs", "none"], ["tea ikke funnet", "missing"], ["az ikke funnet", "missing"], ["tea ikke funnet", "missing"],
    ]);
    assert.equal(await text(row("github").locator(".git-host-badge").nth(1)), "Konto ikke tilkoblet");
    await row("github").getByRole("button", { name: "GitHub-innstillinger", exact: true }).waitFor();
    assert.equal(await hosts.locator(".git-host-add").count(), 4, "one for each host that can be self-hosted");
    assert.equal(await rows.getByRole("button", { name: "Legg til instans", exact: true }).count(), 1, "of the primary hosts only Gitea / Forgejo");

    // Three more behind the ›.
    const extra = hosts.locator("#git-hosts-extra");
    assert.equal(await text(more), "Flere Git-leverandører (3)");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.equal(await more.getAttribute("aria-controls"), "git-hosts-extra");
    assert.ok(await extra.isHidden());
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    await waitFor(async () => await rows.count() === 9, "nine hosts");
    assert.deepEqual((await texts(rows.locator(".git-host-head strong"))).slice(6), ["GitHub Enterprise", "GitLab Self-Managed", "Gerrit"]);
    assert.deepEqual((await attributes(rows.locator(".git-host-mark svg.git-host-icon"), "data-host")).slice(6), ["github", "gitlab", "gerrit"]);
    assert.deepEqual(await texts(row("gerrit").locator(".git-host-pills .pill")), ["CL-lenking", "Selvdriftet"]);
    assert.equal(await text(badge("gerrit")), "Ingen CLI trengs");

    await everyLook(page, async (where, viewport) => {
      await more.scrollIntoViewIfNeeded();
      const card = await box(hosts);
      assert.ok(card.right <= viewport.width, `the hosts are inside the window (${where})`);
      for (const [index, item] of (await boxes(rows)).entries()) assert.ok(item.left >= card.left - 0.5 && item.right <= card.right + 0.5, `host ${index} is inside the card (${where})`);
      for (const mark of await boxes(rows.locator(".git-host-mark svg.git-host-icon"))) assert.deepEqual([mark.width, mark.height], [18, 18], `every mark is drawn at its full size (${where})`);
      assert.ok(same((await boxes(rows.locator(".git-host-mark"))).map((mark) => mark.left)), `the marks share one edge (${where})`);
      for (const status of await rows.locator(".git-host-badge").all()) {
        assert.ok(!await cut(status) && await contrast(status) >= 4.5, `a status reads in full (${where})`);
        assert.ok((await box(status)).right <= card.right, `a status is inside the card (${where})`);
      }
      for (const name of await rows.locator(".git-host-head strong").all()) assert.ok(await contrast(name) >= 4.5, `the names read clearly (${where})`);
      // GitHub's mark and Gerrit's frame are drawn in the text colour, so they follow the theme.
      for (const id of ["github", "gerrit"]) assert.ok(await contrast(row(id).locator(".git-host-mark")) >= 4.5, `the ${id} mark stands out from its tile (${where})`);
      const moreBox = await box(more);
      assert.ok(same([moreBox.left, card.left], 1.5) && same([moreBox.right, card.right], 1.5) && !await cut(more), `Flere Git-leverandører is a row of the list (${where})`);
      assert.ok(await contrast(more) >= 4.5, `Flere Git-leverandører reads clearly (${where})`);
      assert.ok(!await cut(page.locator(".settings-content, .settings-main").first()), `the page does not scroll sideways (${where})`);
    });
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.equal(await rows.count(), 6);

    // A self-hosted Forgejo: the form says what is wrong with an address, and nothing is saved before Lagre.
    const gitea = row("gitea");
    await gitea.getByRole("button", { name: "Legg til instans", exact: true }).click();
    const form = gitea.getByRole("form", { name: "Selvdriftet Gitea / Forgejo", exact: true });
    const address = form.getByLabel("Nettadresse");
    const save = form.getByRole("button", { name: "Lagre", exact: true });
    assert.ok(await save.isDisabled(), "no address, nothing to save");
    await address.fill("ftp://forge.example.test");
    await save.click();
    assert.equal(await text(form.getByRole("alert")), "Bruk en nettadresse som starter med https:// eller http://, uten innlogging, ? eller #.");
    await address.fill("https://forge.example.test/");
    assert.equal(await form.getByRole("alert").count(), 0, "the message goes when the address is changed");
    await form.getByLabel("Navn (valgfritt)").fill("Teamets Forgejo");
    await form.getByLabel("SSH-vert (valgfritt)").fill("ssh.forge.example.test:2222");
    await form.getByRole("button", { name: "Ikon", exact: true }).click();
    await page.getByRole("menu", { name: "Ikon", exact: true }).getByRole("menuitemradio", { name: "Forgejo", exact: true }).click();
    assert.deepEqual((await settingsOf(h)).customGitHosts ?? [], []);
    // The form has the width of the row in both window sizes: every field shows what was typed.
    await everyLook(page, async (where, viewport) => {
      await form.scrollIntoViewIfNeeded();
      const [formBox, rowBox] = [await box(form), await box(gitea)];
      assert.ok(inside(formBox, rowBox) && rowBox.right <= viewport.width, `the form is inside its host's row (${where})`);
      assert.ok(same([formBox.right, (await box(badge("gitea"))).right], 1), `the form reaches the row's edge, under the status (${where})`);
      for (const field of await form.locator("input").all()) {
        assert.ok(inside(await box(field), formBox) && !await cut(field), `a field is inside the form and shows its text (${where})`);
      }
      for (const label of await form.locator("label > span").all()) assert.ok((await box(label)).height < 24, `a label is one line (${where})`);
      assert.ok(inside(await box(save), formBox), `Lagre is inside the form (${where})`);
    });
    await save.click();
    const instance = gitea.locator(".git-host-instance");
    await instance.waitFor();
    await form.waitFor({ state: "detached" });
    const saved = (await settingsOf(h)).customGitHosts ?? [];
    assert.equal(saved.length, 1);
    assert.deepEqual({ ...saved[0], id: "" }, { id: "", hostId: "gitea", webBaseUrl: "https://forge.example.test", name: "Teamets Forgejo", sshHost: "ssh.forge.example.test:2222", iconVariant: "forgejo" });
    assert.match(saved[0].id, /^gitea-/);
    const shown = async () => {
      assert.equal(await text(instance.locator(".git-host-instance-name")), "Teamets Forgejo");
      assert.equal(await text(instance.locator("code")), "forge.example.test");
      assert.equal(await instance.locator("svg.git-host-icon").getAttribute("data-host"), "forgejo", "the instance has Forgejo's mark, the host keeps Gitea's");
      assert.equal(await gitea.locator(".git-host-mark svg.git-host-icon").getAttribute("data-host"), "gitea");
      assert.equal(await text(gitea.locator(".git-host-head .git-host-configured")), "1 satt opp");
    };
    await shown();
    await everyLook(page, async (where) => {
      await instance.scrollIntoViewIfNeeded();
      const [instanceBox, rowBox] = [await box(instance), await box(gitea)];
      assert.ok(inside(instanceBox, rowBox), `the instance is inside its host's row (${where})`);
      assert.ok(!await cut(instance.locator(".git-host-instance-name")) && !await cut(instance.locator("code")), `its name and address are read in full (${where})`);
      for (const button of await boxes(instance.getByRole("button"))) assert.ok(inside(button, instanceBox), `Endre and Fjern are inside the instance (${where})`);
      assert.ok(await contrast(instance.locator(".git-host-instance-name")) >= 4.5, `the name reads clearly (${where})`);
    });
    // The same address cannot be added twice.
    await gitea.getByRole("button", { name: "Legg til instans", exact: true }).click();
    await address.fill("https://forge.example.test");
    await save.click();
    assert.equal(await text(form.getByRole("alert")), "Denne adressen er allerede lagt til.");
    await form.getByRole("button", { name: "Avbryt", exact: true }).click();
    await form.waitFor({ state: "detached" });

    // Kept over a reload. A GitHub Enterprise added meanwhile opens the extra hosts by itself and is counted on the ›.
    await h.api("PATCH", "/api/settings", { customGitHosts: [...saved, { id: "ghe-1", hostId: "github-enterprise", webBaseUrl: "https://github.example.test" }] });
    await page.reload();
    await online(page);
    await openGit();
    await shown();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    assert.equal(await text(more), "Flere Git-leverandører (3) 1 satt opp");
    assert.equal(await text(row("github-enterprise").locator(".git-host-instance-name")), "github.example.test");
    // Endre shows what was saved; Fjern asks first and then forgets the instance.
    await instance.getByRole("button", { name: "Endre", exact: true }).click();
    assert.equal(await address.inputValue(), "https://forge.example.test");
    assert.equal(await form.getByLabel("Navn (valgfritt)").inputValue(), "Teamets Forgejo");
    assert.equal(await text(form.getByRole("button", { name: "Ikon", exact: true }).locator(".select-value")), "Forgejo");
    await form.getByRole("button", { name: "Avbryt", exact: true }).click();
    await instance.getByRole("button", { name: "Fjern", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Fjerne Teamets Forgejo?" });
    await confirm.getByRole("button", { name: "Fjern", exact: true }).click();
    await instance.waitFor({ state: "detached" });
    assert.deepEqual(((await settingsOf(h)).customGitHosts ?? []).map((item) => item.hostId), ["github-enterprise"]);
    assert.equal(await gitea.locator(".git-host-configured").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});

test("GitLab origin: a merge request linked from the thread menu, GitLab's mark in the top bar, the sidebar, the Git settings, the linked review and the compare button, and no request to GitHub", { timeout: 120_000 }, async (context) => {
  const { h, repository } = await workspace(context, "api");
  const { project } = await repository("web", "https://gitlab.com/acme/web.git");
  const thread = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, mode: "code" });
  await h.api("PATCH", `/api/threads/${thread.id}`, { title: "Innlogging" });
  // A second GitLab project that is never opened: its host is first asked for by its thread's menu.
  const { project: other } = await repository("api", "https://gitlab.com/acme/api.git");
  const otherThread = await h.api<Thread>("POST", "/api/threads", { projectId: other.id, mode: "code" });
  await h.api("PATCH", `/api/threads/${otherThread.id}`, { title: "Ruter" });
  const MR = "https://gitlab.com/acme/web/-/merge_requests/42";
  const COMPARE = "https://gitlab.com/acme/web/-/compare/main...feature%2Flogin";
  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors);
    // Everything the page asks the GitHub API routes for. A GitLab review must not cause one.
    const github: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/api/github/")) github.push(pathname);
    });
    await showSidebar(page);
    const item = threadItem(page, thread.id).first();
    await item.locator(".thread-text").click();
    await pane(page, thread.id).waitFor();

    // The top bar names the project with GitLab's mark, found from origin.
    const topHost = page.getByTestId("topbar-git-host");
    await topHost.waitFor();
    assert.equal(await topHost.getAttribute("title"), "GitLab · acme/web");
    assert.equal(await topHost.locator("svg.git-host-icon").getAttribute("data-host"), "gitlab");
    assert.equal(await topHost.locator("svg.git-host-icon").getAttribute("aria-label"), "GitLab");
    const crumb = page.getByTestId("topbar-thread-crumb");
    const [hostBox, nameBox] = [await box(topHost), await box(crumb.locator(".crumb-name"))];
    assert.ok(hostBox.left >= nameBox.right && inside(hostBox, await box(crumb)), "the mark follows the project's name, inside the crumb");
    assert.ok(same([hostBox.top + hostBox.height / 2, nameBox.top + nameBox.height / 2], 1), "on the name's line");

    // A thread in a project whose host is not known yet: the menu's label follows when the host is
    // read, and the focus stays in the menu, so Esc still gives it back to the ⋯ it came from.
    const otherItem = threadItem(page, otherThread.id).first();
    const otherMore = otherItem.getByRole("button", { name: "Valg for tråden", exact: true });
    await otherItem.hover();
    await otherMore.click();
    const otherMenu = page.getByRole("menu", { name: "Valg for Ruter", exact: true });
    await otherMenu.getByRole("menuitem", { name: "Knytt til PR/MR…", exact: true }).waitFor();
    assert.ok(await otherMenu.evaluate((element) => element.contains(document.activeElement)), "the focus stays in the menu when its entries are made again");
    await page.keyboard.press("ArrowDown");
    assert.ok(await otherMenu.evaluate((element) => element.contains(document.activeElement)), "the arrow keys still move in the menu");
    await page.keyboard.press("Escape");
    await otherMenu.waitFor({ state: "detached" });
    assert.ok(await focused(otherMore), "Escape gives the focus back to ⋯");

    // The thread menu offers a review, not a GitHub PR, and the dialog says what a valid link is.
    const openThreadMenu = async () => {
      await showSidebar(page);
      await item.hover();
      await item.getByRole("button", { name: "Valg for tråden", exact: true }).click();
      const menu = page.getByRole("menu", { name: "Valg for Innlogging", exact: true });
      await menu.waitFor();
      return menu;
    };
    let menu = await openThreadMenu();
    assert.equal(await menu.getByRole("menuitem", { name: "Knytt til GitHub-PR…", exact: true }).count(), 0);
    await menu.getByRole("menuitem", { name: "Knytt til PR/MR…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Lenke til kodegjennomgang", exact: true });
    const field = dialog.getByRole("textbox");
    await field.fill("ikke en lenke");
    await dialog.getByRole("button", { name: "Lagre", exact: true }).click();
    assert.equal(await field.evaluate((element) => (element as HTMLInputElement).validationMessage), "Lim inn en gyldig lenke til en PR, MR eller Gerrit-endring.");
    assert.equal((await threadOf(h, thread.id)).linkedPr ?? null, null);
    await field.fill(MR);
    await dialog.getByRole("button", { name: "Lagre", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await waitFor(async () => (await threadOf(h, thread.id)).linkedPr?.number === 42, "the merge request is saved");
    const linked = (await threadOf(h, thread.id)).linkedPr!;
    assert.deepEqual([linked.repo, linked.number, linked.hostId, linked.url], ["acme/web", 42, "gitlab", MR]);

    // The sidebar row: GitLab's mark and the number.
    const chip = item.getByTestId("thread-pr");
    await chip.waitFor();
    assert.equal(await chip.getAttribute("data-host"), "gitlab");
    assert.equal(await text(chip), "#42");
    assert.equal(await chip.getAttribute("title"), "GitLab MR #42 · acme/web");
    assert.equal(await chip.locator("svg.git-host-icon").getAttribute("data-host"), "gitlab");
    assert.equal(await chip.locator("svg.git-host-icon").getAttribute("aria-label"), "GitLab MR");
    assert.ok(inside(await box(chip), await box(item)), "the chip is inside the thread's row");
    // The menu now names the merge request and opens it on GitLab.
    menu = await openThreadMenu();
    const linkedEntry = menu.getByRole("menuitem", { name: "Tilknyttet MR #42" });
    await linkedEntry.hover();
    await linkedEntry.click();
    await page.getByRole("menuitem", { name: "Endre GitLab-MR…", exact: true }).waitFor();
    await page.getByRole("menuitem", { name: "Åpne på GitLab", exact: true }).click();
    assert.deepEqual(await opened(page), [MR]);

    // The linked review in the side panel: where it is, with GitLab's mark, and no status from GitHub.
    await openTool(page, "Tilknyttede pull requests");
    const panel = page.getByTestId("linked-pull-requests-panel");
    const reviewCard = panel.locator(".linked-pr-card");
    await reviewCard.waitFor();
    assert.equal(await reviewCard.getAttribute("data-host"), "gitlab");
    assert.equal(await text(reviewCard.locator(".linked-pr-host")), "acme/web #42");
    assert.equal(await reviewCard.locator(".linked-pr-host svg.git-host-icon").getAttribute("data-host"), "gitlab");
    assert.equal(await reviewCard.locator(".linked-pr-host svg.git-host-icon").getAttribute("aria-label"), "GitLab MR");
    await reviewCard.getByText("Status hentes bare for GitHub. Åpne gjennomgangen hos GitLab for å se den.").waitFor();
    assert.deepEqual(await texts(reviewCard.getByRole("button")), ["Åpne på GitLab", "Endre GitLab-MR…", "Fjern PR-tilknytning"]);
    await reviewCard.getByRole("button", { name: "Åpne på GitLab", exact: true }).click();
    assert.deepEqual(await opened(page), [MR, MR]);
    for (const theme of THEMES) {
      await look(page, theme);
      const cardBox = await box(reviewCard);
      assert.ok(inside(cardBox, await box(panel)), `the card is inside the panel (${theme})`);
      for (const button of await boxes(reviewCard.getByRole("button"))) assert.ok(inside(button, cardBox), `a button is inside the card (${theme})`);
      for (const button of await reviewCard.getByRole("button").all()) assert.ok(!await cut(button) && await contrast(button) >= 4.5, `a button reads in full (${theme})`);
      assert.ok(await contrast(reviewCard.locator(".linked-pr-host span")) >= 4.5, `the review's name reads clearly (${theme})`);
      assert.deepEqual(await Promise.all([topHost, chip].map(async (mark) => (await box(mark.locator("svg.git-host-icon"))).width)), [13, 11], `the marks keep their size (${theme})`);
    }
    await look(page, "dark");

    // Diff: no in-app PR for GitLab, but a button that opens the comparison there.
    await openTool(page, "Diff");
    const changes = page.getByTestId("changes-panel");
    await changes.getByRole("button", { name: "Gren", exact: true }).click();
    const compare = changes.getByTestId("git-host-compare");
    await compare.waitFor();
    assert.equal(await text(compare), "Åpne sammenligning");
    assert.equal(await compare.getAttribute("title"), COMPARE);
    assert.equal(await compare.locator("svg.git-host-icon").getAttribute("data-host"), "gitlab");
    assert.equal(await changes.getByRole("button", { name: "Lag PR…", exact: true }).count(), 0);
    for (const theme of THEMES) {
      await look(page, theme);
      assert.ok(inside(await box(compare), await box(changes.locator(".git-action-bar"))), `the button is inside the action bar (${theme})`);
      assert.ok(!await cut(compare) && await contrast(compare) >= 4.5, `Åpne sammenligning reads in full (${theme})`);
    }
    await look(page, "dark");
    await compare.click();
    assert.deepEqual(await opened(page), [MR, MR, COMPARE]);

    // Innstillinger → Git names the repository on GitLab with a link to it and the CLI that was found.
    await openSettings(page, "Git");
    const checkout = page.getByTestId("git-workspace-host");
    await checkout.waitFor();
    assert.equal(await checkout.locator("svg.git-host-icon").getAttribute("data-host"), "gitlab");
    assert.deepEqual(await texts(checkout.locator(":scope > span, :scope > a")), ["GitLab", "acme/web", "glab installert"]);
    assert.equal(await checkout.getByRole("link", { name: "acme/web", exact: true }).getAttribute("href"), "https://gitlab.com/acme/web");
    await everyLook(page, async (where, viewport) => {
      const checkoutBox = await box(checkout);
      assert.ok(checkoutBox.right <= viewport.width && !await cut(checkout.getByRole("link")), `the repository is read in full (${where})`);
      assert.ok(await contrast(checkout.getByRole("link")) >= 4.5, `the link reads clearly (${where})`);
    });
    await closeSettings(page);

    // A narrow window keeps the top bar uncluttered: the mark gives way, and nothing scrolls sideways.
    await page.setViewportSize(NARROW);
    await waitFor(async () => !await topHost.isVisible(), "the top bar's mark gives way in a narrow window");
    assert.ok(!await cut(page.locator(".topbar")), "the top bar does not scroll sideways");
    await page.setViewportSize(WIDE);
    await topHost.waitFor();

    assert.deepEqual(github, [], "nothing was asked of the GitHub routes for a GitLab review");
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
  }
});
