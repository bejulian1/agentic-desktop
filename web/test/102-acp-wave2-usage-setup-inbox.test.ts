// Wave 2 of the ACP workspace, end to end in headless Chrome: the three-step setup with all eight
// providers, the usage meter after real fixture turns, and the Innboks | Tråder | Prosjekter
// sidebar with quick triage and a worktree that inherits its repository's icon. Every agent is a
// scripted fixture: no CLI is looked for or started, and nothing outside the temp folders is read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Locator, Page } from "playwright-core";
import type { DriverAuthState, DriverUsageDelta, EngineKind, Project, Thread } from "../../shared/protocol.ts";
import type { AgentDriver, DriverEventSink, DriverTurnRequest } from "../../server/src/drivers/types.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, pane, ROOT, send, threadItem, waitFor, watchErrors } from "./harness.ts";

type Turn = (request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal) => Promise<void>;

// The eight providers of the catalog, in its order, with the brand each one is drawn with.
const PROVIDERS = [
  { id: "pi", name: "Pi", kind: "pi", brand: "pi" },
  { id: "acp:claude-code", name: "Claude Code", kind: "acp", brand: "anthropic" },
  { id: "acp:codex", name: "Codex", kind: "acp", brand: "openai" },
  { id: "acp:gemini", name: "Gemini CLI", kind: "acp", brand: "google" },
  { id: "acp:opencode", name: "OpenCode", kind: "acp", brand: "opencode" },
  { id: "acp:cursor", name: "Cursor", kind: "acp", brand: "cursor" },
  { id: "acp:copilot", name: "GitHub Copilot", kind: "acp", brand: "copilot" },
  { id: "acp:kiro", name: "Kiro", kind: "acp", brand: "kiro" },
] as const satisfies ReadonlyArray<{ id: string; name: string; kind: EngineKind; brand: string }>;
type ProviderId = (typeof PROVIDERS)[number]["id"];

const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#e2572b"/><path d="M4 11V5h2l2 3 2-3h2v6h-2V8l-2 3-2-3v3z" fill="#fff"/></svg>';

// Stands in for a built-in adapter. It has no verify step, so the server never treats it as a
// guided install: discovery, the auth check and activation all read what the fixture reports.
function fixtureDriver(provider: (typeof PROVIDERS)[number], authState: DriverAuthState, turn: Turn): AgentDriver {
  const { id, name, kind } = provider;
  const capabilities = { streaming: true, thinking: true, planMode: true, steer: false, resumeSession: true, mcpForwarding: false, multiModel: true };
  return {
    id, name, kind, capabilities,
    async discover() {
      return {
        id, name, kind, capabilities, authState, installed: authState !== "not-installed", checkedAt: Date.now(), command: "acp-fixture",
        models: authState === "ready" ? [{ id: "fixture-model", name: "Fixture Model", reasoningSteps: ["high"] }] : [],
      };
    },
    async startTurn(request, sink, signal) {
      await turn(request, sink, signal);
      return {};
    },
    close() {},
  };
}

interface Workspace {
  h: Awaited<ReturnType<typeof startHarness>>;
  root: string;
  main: Project;
  git: (...args: string[]) => void;
}

// A server with a temp data folder and home, the eight fixture providers, and a Git repository
// whose icon is not committed: a linked worktree has no icon of its own and must inherit it.
async function workspace(context: TestContext, states: Partial<Record<ProviderId, DriverAuthState>>, enabled: ProviderId[], turn: Turn = async () => {}): Promise<Workspace> {
  const root = tempDir(context, "ad-ui-acp-w2-");
  const home = tempDir(context, "ad-ui-acp-w2-home-");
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
  const h = await startHarness(context, { webDist, homeDir: home, driverSetupEnv: () => ({ PATH: emptyBin, HOME: home }) });

  const folder = path.join(root, "kontrollplan");
  mkdirSync(path.join(folder, "src"), { recursive: true });
  writeFileSync(path.join(folder, "src/app.ts"), "export const greeting = \"hei\";\n");
  const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => { execFileSync("git", ["-C", folder, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { env: gitEnv }); };
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Initial commit");
  writeFileSync(path.join(folder, "favicon.svg"), FAVICON);
  const main = await h.project(folder);

  await h.api("PATCH", "/api/settings", { workspaceKind: "acp", workspaceChosen: true, welcomeDone: true, enabledExternalDrivers: enabled });
  for (const driver of h.app.drivers.list()) if (driver.kind !== "direct") await h.app.drivers.unregister(driver.id);
  for (const provider of PROVIDERS) h.app.drivers.register(fixtureDriver(provider, states[provider.id] ?? "not-installed", turn));
  await h.api("POST", "/api/drivers/discover");
  return { h, root, main, git };
}

async function openApp(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });
  await page.locator(".sidebar").getByTestId("acp-sidebar-views").waitFor();
}

// Numbers are written with the locale's own spaces; the tests compare them with plain ones.
const plain = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();
const text = async (locator: Locator) => plain(await locator.textContent());
const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  assert.ok(found, "the element is laid out");
  return { left: found.x, top: found.y, right: found.x + found.width, bottom: found.y + found.height, width: found.width, height: found.height };
};
type Box = Awaited<ReturnType<typeof box>>;
const inside = (inner: Box, outer: Box, slack = 0.5) =>
  inner.left >= outer.left - slack && inner.right <= outer.right + slack && inner.top >= outer.top - slack && inner.bottom <= outer.bottom + slack;
const focused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
const loaded = (image: Locator) => image.evaluate((element) => (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0);
// The text of an element that ends in an ellipsis is cut; one that fits is not.
const cut = (locator: Locator) => locator.evaluate((element) => element.scrollWidth > element.clientWidth);

test("ACP setup: eight providers with their brand marks, Flere agenter, three steps by mouse and keyboard, activation, projects and the way back", { timeout: 120_000 }, async (context) => {
  const { h, main } = await workspace(context, { pi: "ready", "acp:claude-code": "ready", "acp:codex": "ready", "acp:gemini": "needs-auth" }, ["acp:codex"]);
  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ locale: "nb-NO", viewport: { width: 1280, height: 800 } });
    watchErrors(page, errors);
    await openApp(page, h.app.link);
    const sidebar = page.locator(".sidebar");
    const setup = sidebar.getByTestId("acp-nav-setup");
    // Oppsett counts the agents that can run of all eight: Codex is active and Pi only needs activating.
    await setup.locator(".acp-sidebar-count").getByText("2/8", { exact: true }).waitFor();
    await setup.click();
    const wizard = page.getByTestId("acp-setup-wizard");
    await wizard.getByRole("heading", { level: 1, name: "Sett opp ACP-agenter" }).waitFor();
    assert.equal(await setup.getAttribute("aria-current"), "page");

    // Step 1: what was found comes first, then what can be installed, each with its own mark.
    const steps = wizard.getByRole("navigation", { name: "Oppsettstrinn" }).getByRole("button");
    const step = (number: 1 | 2 | 3) => wizard.locator(`#acp-wizard-step-${number}`);
    await step(1).click();
    assert.equal(await step(1).getAttribute("aria-current"), "step");
    assert.deepEqual(await steps.evaluateAll((buttons) => buttons.map((button) => button.querySelector("span")!.textContent)),
      ["1. Oppdag CLI-er", "2. Logg inn og aktiver", "3. Prosjekter og start"]);
    const cards = wizard.locator(".acp-wizard-card");
    const card = (name: string) => wizard.getByRole("article", { name, exact: true });
    const status = (name: string) => text(card(name).locator(".acp-wizard-status"));
    await waitFor(async () => await status("Pi") === "Funnet · klar til aktivering", "the automatic search has finished");
    // The six primary agents and Pi, which was found, are shown at once. Kiro is neither, so it
    // waits behind Flere agenter, which opens and closes by mouse and by keyboard.
    const more = wizard.getByTestId("acp-wizard-more-agents");
    assert.deepEqual(await cards.getByRole("heading", { level: 2 }).allTextContents(),
      ["Pi", "Claude Code", "Codex", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot"]);
    assert.equal(await text(more), "Flere agenter (1)");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    await more.focus();
    await page.keyboard.press("Enter");
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    await waitFor(async () => await cards.count() === 8, "eight provider cards");
    assert.ok(await focused(more), "the focus stays on Flere agenter");
    await more.click();
    await waitFor(async () => await cards.count() === 7, "Flere agenter closes again");
    await more.click();
    await waitFor(async () => await cards.count() === 8, "eight provider cards again");
    assert.deepEqual(await cards.getByRole("heading", { level: 2 }).allTextContents(),
      ["Pi", "Claude Code", "Codex", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot", "Kiro"]);
    assert.deepEqual(await cards.evaluateAll((list) => list.map((item) => item.querySelector(".acp-wizard-glyph svg.provider-icon")?.getAttribute("data-brand"))),
      ["pi", "anthropic", "openai", "google", "opencode", "cursor", "copilot", "kiro"]);
    for (const icon of await cards.locator(".acp-wizard-glyph svg.provider-icon").all()) {
      const size = await box(icon);
      assert.deepEqual([size.width, size.height], [22, 22], "every mark is drawn at its full size");
    }
    assert.deepEqual(await Promise.all(["Claude Code", "Codex", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot", "Kiro"].map(status)), [
      "Funnet · krever verifisering", "Klar", "Funnet · krever innlogging", "Ikke installert", "Ikke installert", "Ikke installert", "Ikke installert",
    ]);
    // A missing CLI says so once, in its status, and shows the command that installs it.
    assert.equal(await wizard.locator(".acp-wizard-error").count(), 0);
    assert.equal(await card("Kiro").locator(".acp-wizard-command code").textContent(), "acp-fixture");
    await card("Kiro").getByRole("button", { name: "Kopier kommandoen" }).waitFor();
    assert.deepEqual(await steps.locator(".acp-wizard-chip").allTextContents(), ["4", "1", "1"]);

    // Two columns of cards and one row of steps, all inside the page: nothing is cut. Flere
    // agenter has a row of its own between the agents shown at once and the extra one.
    const grid = await box(wizard.locator(".acp-wizard-grid"));
    const cardBoxes = await Promise.all((await cards.all()).map(box));
    for (const [index, item] of cardBoxes.entries()) {
      assert.ok(inside(item, grid), `card ${index} is inside the grid`);
      if (index % 2 && index < 7) assert.equal(item.top, cardBoxes[index - 1].top, `cards ${index - 1} and ${index} share a row`);
    }
    const moreBox = await box(more);
    assert.ok(inside(moreBox, grid) && moreBox.left === cardBoxes[0].left, "Flere agenter starts at the cards' edge");
    assert.ok(moreBox.top >= cardBoxes[6].bottom && moreBox.bottom <= cardBoxes[7].top, "Flere agenter stands between the two groups");
    assert.deepEqual([cardBoxes[7].left, cardBoxes[7].width], [cardBoxes[0].left, cardBoxes[0].width], "the extra card keeps the first column");
    assert.equal(new Set((await Promise.all((await steps.all()).map(box))).map((item) => item.top)).size, 1);
    assert.ok(!await cut(wizard.locator(".acp-wizard-inner")), "the page does not scroll sideways");

    // The steps are one group for the keyboard: arrows, Home and End move and follow the focus.
    await step(1).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await step(2).getAttribute("aria-current"), "step");
    assert.ok(await focused(step(2)));
    // Step 2 keeps the list and what was opened: the four found agents get their login and
    // activation, and the four missing ones keep the command that installs them.
    await card("Codex").getByRole("button", { name: "Test og aktiver", exact: true }).waitFor();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    assert.equal(await cards.count(), 8);
    assert.equal(await wizard.getByRole("button", { name: "Test og aktiver", exact: true }).count(), 4);
    assert.equal(await card("Kiro").locator(".acp-wizard-command code").textContent(), "acp-fixture");
    assert.equal(await card("Kiro").getByRole("button", { name: "Test og aktiver", exact: true }).count(), 0);
    await page.keyboard.press("End");
    assert.ok(await focused(step(3)));
    await wizard.getByRole("heading", { level: 2, name: "Standardagent" }).waitFor();
    await page.keyboard.press("ArrowRight");
    assert.ok(await focused(step(1)), "the arrows wrap around");
    await page.keyboard.press("ArrowLeft");
    assert.ok(await focused(step(3)));
    await page.keyboard.press("Home");
    assert.equal(await step(1).getAttribute("aria-current"), "step");

    // Step 1 offers to activate what is ready, and the server remembers it.
    const banner = wizard.locator(".acp-wizard-banner");
    assert.equal(await banner.getByRole("status").textContent(), "Fant én klar agent på maskinen");
    await banner.getByRole("button", { name: "Aktiver alle klare", exact: true }).click();
    await waitFor(async () => await status("Pi") === "Klar", "Pi is activated");
    await banner.waitFor({ state: "detached" });
    assert.deepEqual(h.app.store.settings().enabledExternalDrivers, ["acp:codex", "pi"]);
    await waitFor(async () => (await steps.locator(".acp-wizard-chip").allTextContents())[1] === "2", "step 2 counts the active agents");

    // Logg inn on a card leads to that agent in step 2, with the focus on its card.
    await card("Gemini CLI").getByRole("button", { name: "Logg inn", exact: true }).click();
    await waitFor(() => step(2).getAttribute("aria-current").then((current) => current === "step"), "step 2 opens");
    await waitFor(() => focused(card("Gemini CLI")), "the focus is on the agent that needs a login");
    assert.equal(await card("Gemini CLI").getAttribute("data-focused"), "true");
    assert.deepEqual(await cards.getByRole("heading", { level: 2 }).allTextContents(),
      ["Pi", "Claude Code", "Codex", "Gemini CLI", "OpenCode", "Cursor", "GitHub Copilot", "Kiro"]);
    assert.ok(await card("Gemini CLI").getByRole("button", { name: "Test og aktiver", exact: true }).isDisabled(), "no activation before the login");
    assert.deepEqual(await card("Codex").getByRole("list", { name: "Tilgjengelige modeller" }).getByRole("listitem").allTextContents(), ["Fixture Model"]);

    // Step 2 verifies and activates one agent, and the sidebar counts it at once.
    await card("Claude Code").getByRole("button", { name: "Test og aktiver", exact: true }).click();
    await waitFor(async () => await status("Claude Code") === "Klar", "Claude Code is activated");
    await setup.locator(".acp-sidebar-count").getByText("3/8", { exact: true }).waitFor();
    assert.equal(await setup.locator(".acp-sidebar-count").getAttribute("data-tone"), "ok");
    assert.deepEqual(h.app.store.settings().enabledExternalDrivers, ["acp:codex", "pi", "acp:claude-code"]);

    // Step 3: the project with its own icon, the default agent, and back and forth with the footer.
    await wizard.getByRole("button", { name: "Neste: Prosjekter og start" }).click();
    assert.equal(await step(3).getAttribute("aria-current"), "step");
    assert.ok(await focused(step(3)), "the focus follows the step");
    const projectRow = wizard.locator(".acp-wizard-project").filter({ hasText: main.name });
    assert.equal(await projectRow.locator("strong").textContent(), main.name);
    const projectIcon = projectRow.locator("img.project-favicon");
    await waitFor(() => loaded(projectIcon), "the project's own icon has loaded");
    assert.match((await projectIcon.getAttribute("src"))!, new RegExp(`^/api/projects/${main.id}/favicon\\?v=`));
    const start = projectRow.getByRole("button", { name: `Start tråd i ${main.name}`, exact: true });
    const rowBox = await box(projectRow);
    const startBox = await box(start);
    assert.ok(inside(startBox, rowBox) && startBox.right > rowBox.right - 40, "Start tråd stands at the end of the project's row");
    const agents = wizard.locator(".acp-wizard-default").getByRole("button");
    assert.deepEqual(await agents.evaluateAll((buttons) => buttons.map((button) => button.textContent)), ["Pi", "Claude Code", "Codex"]);
    assert.deepEqual(await agents.evaluateAll((buttons) => buttons.map((button) => button.querySelector("svg.provider-icon")?.getAttribute("data-brand"))), ["pi", "anthropic", "openai"]);
    await agents.filter({ hasText: "Claude Code" }).click();
    assert.deepEqual(await agents.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-pressed"))), ["false", "true", "false"]);
    await wizard.getByRole("button", { name: "Tilbake", exact: true }).click();
    assert.equal(await step(2).getAttribute("aria-current"), "step");
    await step(3).click();

    // Starting a thread leaves the wizard for a draft with the chosen project and agent.
    await start.click();
    await wizard.waitFor({ state: "detached" });
    const hero = page.locator(".acp-draft-hero");
    await hero.getByRole("heading", { name: `Hva skal Claude Code gjøre i ${main.name}?` }).waitFor();
    assert.equal(await setup.getAttribute("aria-current"), null);

    // Escape and Tilbake til tråder both return to the threads, and to the control that opened the page.
    await setup.click();
    await wizard.waitFor();
    await waitFor(async () => await steps.evaluateAll((buttons) => buttons.some((button) => button === document.activeElement)), "the focus starts on the current step");
    await page.keyboard.press("Escape");
    await wizard.waitFor({ state: "detached" });
    assert.ok(await focused(setup), "Escape gives the focus back to Oppsett");
    await page.keyboard.press("Enter");
    await wizard.waitFor();
    await wizard.getByRole("button", { name: "Tilbake til tråder" }).click();
    await wizard.waitFor({ state: "detached" });
    assert.ok(await focused(setup));
    await hero.waitFor();

    // A narrow window: the sidebar closes behind the page, the cards stack, and Escape puts the
    // focus in the message field instead of dropping it.
    await page.setViewportSize({ width: 620, height: 720 });
    if (!await sidebar.isVisible()) await page.getByRole("button", { name: "Vis eller skjul sidefanen" }).click();
    await setup.click();
    await wizard.waitFor();
    await sidebar.waitFor({ state: "detached" });
    await step(1).click();
    // The page was opened anew, so Flere agenter is closed again.
    await waitFor(async () => await cards.count() === 7, "the agents shown at once in the narrow window");
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    await more.click();
    await waitFor(async () => await cards.count() === 8, "all providers in the narrow window");
    const narrowMore = await box(more);
    const narrow = await Promise.all((await cards.all()).map(box));
    const page620 = await box(wizard.locator(".acp-wizard-inner"));
    assert.equal(new Set(narrow.map((item) => item.left)).size, 1, "one column of cards");
    for (const item of narrow) assert.ok(item.left >= page620.left && item.right <= page620.right + 0.5, "no card is wider than the page");
    assert.ok(narrowMore.left === narrow[0].left && narrowMore.right <= page620.right && !await cut(more), "Flere agenter fits the narrow page");
    assert.ok(!await cut(wizard), "the narrow page does not scroll sideways");
    await page.keyboard.press("Escape");
    await wizard.waitFor({ state: "detached" });
    await waitFor(() => focused(page.locator(".main-panes textarea").first()), "the focus lands in the message field");
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
    await h.app.close();
  }
});

test("ACP usage meter: the sidebar readout, totals, window limits with pace, periods, the chart, shares and the table", { timeout: 120_000 }, async (context) => {
  const usage: Record<string, DriverUsageDelta> = {
    "acp:codex": { modelId: "gpt-5.3-codex", uncachedInputTokens: 6_000, outputTokens: 2_000, cacheReadTokens: 12_000, cacheWriteTokens: 0, reportedCostUsd: null },
    "acp:claude-code": { modelId: "claude-opus-5-5", uncachedInputTokens: 3_000, outputTokens: 1_000, cacheReadTokens: 1_000, cacheWriteTokens: 0, reportedCostUsd: null },
  };
  const turns: DriverTurnRequest[] = [];
  const { h, main } = await workspace(context, { "acp:claude-code": "ready", "acp:codex": "ready" }, ["acp:codex", "acp:claude-code"], async (request, sink) => {
    turns.push(request);
    const delta = usage[h.app.store.thread(request.threadId)!.engineId!];
    sink.onTextDelta("Ferdig.");
    sink.onUsage({
      inputTokens: delta.uncachedInputTokens + delta.cacheReadTokens!, outputTokens: delta.outputTokens, cachedInputTokens: delta.cacheReadTokens!,
      contextTokens: delta.uncachedInputTokens + delta.cacheReadTokens! + delta.outputTokens, costUsd: null,
    }, delta);
  });
  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ locale: "nb-NO", viewport: { width: 1280, height: 800 } });
    watchErrors(page, errors);
    await openApp(page, h.app.link);
    const sidebar = page.locator(".sidebar");
    const pill = sidebar.getByTestId("acp-sidebar-usage");
    const readout = pill.locator(".usage-meter-sidebar-readout");
    await readout.getByText("0", { exact: true }).waitFor();

    // A real turn through the fixture: the readout in the sidebar follows without a reload.
    await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
    await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(main.name) }).click();
    const hero = page.locator(".acp-draft-hero");
    await hero.getByRole("group", { name: "Agent" }).getByRole("button", { name: /^Codex/ }).click();
    await hero.getByRole("heading", { name: `Hva skal Codex gjøre i ${main.name}?` }).waitFor();
    await send(page, "Tell tokens");
    await waitFor(() => turns.length === 1 && !h.app.store.thread(turns[0].threadId)?.running, "the Codex turn finished");
    await readout.getByText("20k", { exact: true }).waitFor();
    assert.equal(plain(await pill.getAttribute("title")), "20 000 tokens de siste 24 timene");
    const other = await h.api<Thread>("POST", "/api/threads", { projectId: main.id, engineId: "acp:claude-code", title: "Andre leverandør" });
    await h.api("POST", `/api/threads/${other.id}/messages`, { text: "Tell tokens" });
    await h.finished(other.id);
    await readout.getByText("25k", { exact: true }).waitFor();

    // Bruk opens the page; the two rows of the sidebar end in pills of one shape and one edge.
    const pillBox = await box(readout);
    const countBox = await box(sidebar.getByTestId("acp-nav-setup").locator(".acp-sidebar-count"));
    assert.deepEqual([pillBox.right, pillBox.height], [countBox.right, countBox.height]);
    await pill.click();
    const view = page.getByTestId("acp-usage-view");
    await view.getByRole("heading", { level: 1, name: "Bruk og grenser" }).waitFor();
    assert.equal(await pill.getAttribute("aria-current"), "page");
    const stats = view.locator(".usage-meter-stats .usage-meter-card");
    await waitFor(async () => await stats.count() === 4, "the four totals");
    const stat = (label: string) => stats.filter({ has: page.getByRole("heading", { name: label, exact: true }) });
    assert.deepEqual(await stats.getByRole("heading").allTextContents(), ["Tokens totalt", "Hurtigbuffer-treff", "API-ekvivalent", "Økter og turer"]);
    assert.equal(plain(await stat("Tokens totalt").locator(".usage-meter-stat").getAttribute("title")), "25 000");
    assert.equal(await text(stat("Tokens totalt").locator(".usage-meter-stat")), "25k");
    assert.equal(await text(stat("Hurtigbuffer-treff").locator(".usage-meter-stat")), "59,1 %");
    assert.equal(await text(stat("Hurtigbuffer-treff").locator(".usage-meter-stat-note")), "13 000 tokens lest fra hurtigbufferen");
    assert.match(await text(stat("API-ekvivalent").locator(".usage-meter-stat")), /^0,\d+ \$$/);
    assert.match(await text(stat("API-ekvivalent").locator(".usage-meter-stat-note")), /100 % av tokenene har kjent pris\.$/);
    assert.equal(await text(stat("Økter og turer").locator(".usage-meter-stat")), "2");
    assert.match(await text(stat("Økter og turer").locator(".usage-meter-stat-note")), /^2 turer · [12] aktive dager$/);

    // Windows: every provider has a 5-hour and a 7-day card; without a limit there is no percentage.
    const providers = view.locator(".usage-meter-provider");
    assert.deepEqual(await providers.getByRole("heading").allTextContents(), ["Codex", "Claude Code"], "the installed providers, the most used first");
    const codex = providers.filter({ has: page.getByRole("heading", { name: "Codex", exact: true }) });
    assert.equal(await codex.locator("svg.provider-icon").getAttribute("data-brand"), "openai");
    assert.equal(await text(codex.locator(".usage-meter-status")), "Klar");
    const windows = codex.locator(".usage-meter-window");
    assert.deepEqual(await windows.locator(".usage-meter-window-row > strong:first-child").allTextContents(), ["5-timers vindu", "7-dagers vindu"]);
    for (const window of await windows.all()) {
      assert.match(await text(window), /20 000 tokens · 1 turer/);
      assert.match(await text(window), /Valgfri grense$/);
      assert.doesNotMatch(await text(window), /%/);
      assert.equal(await window.locator(".usage-meter-marker").count(), 0);
    }

    // Sett grense: the form is in the card, wrong input is explained, and a limit gives a
    // percentage, a bar against the limit, a pace tick inside the track and a pace badge.
    const limit = codex.getByRole("button", { name: "Sett grense", exact: true });
    await limit.click();
    assert.equal(await limit.getAttribute("aria-expanded"), "true");
    const form = codex.locator("form.usage-meter-budget");
    const fiveHours = form.getByRole("textbox", { name: "5-timers vindu" });
    const sevenDays = form.getByRole("textbox", { name: "7-dagers vindu" });
    await waitFor(() => focused(fiveHours), "the first field has the focus");
    await page.keyboard.type("mange");
    await page.keyboard.press("Enter");
    assert.equal(await form.getByRole("alert").textContent(), "Skriv et positivt antall tokens, for eksempel 500000 eller 5M.");
    assert.equal(await fiveHours.getAttribute("aria-invalid"), "true");
    await fiveHours.fill("40k");
    await sevenDays.fill("1M");
    await form.getByRole("button", { name: "Lagre", exact: true }).click();
    await form.waitFor({ state: "detached" });
    const change = codex.getByRole("button", { name: "Endre grense", exact: true });
    await waitFor(() => focused(change), "the focus returns to the button that opened the form");
    assert.deepEqual(await windows.locator(".usage-meter-window-row > strong:last-child").evaluateAll((values) => values.map((value) => value.textContent!.replace(/\s+/g, " "))),
      ["50 % igjen", "98 % igjen"]);
    for (const [index, share] of [0.5, 0.02].entries()) {
      const window = windows.nth(index);
      const track = await box(window.locator(".usage-meter-track"));
      // The bar eases to its new width.
      await waitFor(async () => Math.abs((await box(window.locator(".usage-meter-fill"))).width - share * track.width) <= 1, `window ${index}: the bar is ${share * 100} % of the track`);
      const marker = await box(window.locator(".usage-meter-marker"));
      assert.ok(marker.left >= track.left && marker.right <= track.right, `window ${index}: the pace tick is inside the track`);
      assert.match(await text(window.locator(".usage-meter-pace")), /^(Foran|På|Under) tempo$/);
      assert.ok(inside(await box(window.locator(".usage-meter-pace")), await box(window)), `window ${index}: the pace badge is inside the card`);
    }
    assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem("ad-acp-usage-budgets")!)), { "acp:codex": { window5hTokens: 40_000, window7dTokens: 1_000_000 } });

    // Escape leaves the form alone, without leaving the page; Fjern grensene takes the percentages away.
    await change.click();
    assert.equal(await fiveHours.inputValue(), "40000");
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    await view.waitFor();
    await change.click();
    await form.getByRole("button", { name: "Fjern grensene", exact: true }).click();
    await form.waitFor({ state: "detached" });
    await limit.waitFor();
    for (const window of await windows.all()) {
      assert.doesNotMatch(await text(window), /%/);
      assert.equal(await window.locator(".usage-meter-marker, .usage-meter-pace").count(), 0);
    }
    assert.equal(await page.evaluate(() => localStorage.getItem("ad-acp-usage-budgets")), "{}");

    // The chart: one stacked column per period, in the providers' colours, with round axis values.
    const chart = view.locator(".usage-meter-chart");
    const targets = chart.locator(".usage-meter-chart-target");
    const period = view.getByRole("group", { name: "Periode" });
    assert.deepEqual(await period.getByRole("button").allTextContents(), ["24 t", "7 dager", "30 dager", "Totalt"]);
    assert.equal(await period.getByRole("button", { name: "7 dager", exact: true }).getAttribute("aria-pressed"), "true");
    await chart.getByRole("group", { name: "Aktivitet per leverandør" }).waitFor();
    assert.equal(await targets.count(), 7);
    assert.deepEqual(await chart.locator("rect.usage-meter-chart-bar").evaluateAll((bars) => bars.map((bar) => bar.getAttribute("fill")).sort()), ["#10A37F", "#D97757"]);
    const axis = () => chart.locator("svg text[text-anchor='end']").evaluateAll((labels) => labels.map((label) => label.textContent!.replace(/\s+/g, " ")));
    assert.deepEqual(await axis(), ["40k", "30k", "20k", "10k", "0"]);

    // Pointer: the tooltip names every provider, stays inside the chart and beside its column.
    await targets.last().scrollIntoViewIfNeeded();
    await targets.last().hover();
    const tooltip = chart.locator(".usage-meter-tooltip");
    assert.deepEqual((await tooltip.locator(".usage-meter-tooltip-row").evaluateAll((rows) => rows.map((row) => row.textContent!.replace(/\s+/g, " ")))).sort(), ["Claude Code5 000", "Codex20 000"]);
    assert.match(await text(tooltip), /Tokens · 25 000/);
    const card = await box(chart);
    let tip = await box(tooltip);
    assert.ok(inside(tip, card), "the tooltip of the last column is inside the chart");
    const lastBar = await box(chart.locator("svg > g").last().locator(".usage-meter-chart-bar").first());
    assert.ok(tip.right <= lastBar.left, "and stands before the column it describes, never on top of it");
    await targets.first().hover();
    tip = await box(tooltip);
    assert.ok(inside(tip, card), "the tooltip of the first column is inside the chart");
    const firstColumn = await box(targets.first());
    assert.ok(tip.left >= firstColumn.left + firstColumn.width / 2, "and stands after the column it describes");
    await view.getByRole("heading", { level: 1 }).hover();
    await tooltip.waitFor({ state: "detached" });

    // Keyboard: the chart is one tab stop, the arrows move between the columns, and Escape first
    // puts the tooltip away.
    assert.deepEqual(await targets.evaluateAll((list) => list.map((target) => target.getAttribute("tabindex"))), ["-1", "-1", "-1", "-1", "-1", "-1", "0"]);
    await targets.last().focus();
    await tooltip.waitFor();
    await page.keyboard.press("ArrowLeft");
    assert.ok(await focused(targets.nth(5)));
    assert.equal(await targets.nth(5).getAttribute("tabindex"), "0");
    assert.equal(await targets.last().getAttribute("tabindex"), "-1");
    await page.keyboard.press("Home");
    assert.ok(await focused(targets.first()));
    await page.keyboard.press("End");
    assert.ok(await focused(targets.last()));
    assert.match((await targets.last().getAttribute("aria-label"))!.replace(/\s+/g, " "), /25 000 · .*Codex 20 000/);
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "detached" });
    await view.waitFor();

    // Periods and the unit: hours, days, or the weeks since the first activity, and USD on its own axis.
    for (const [label, columns] of [["24 t", 24], ["30 dager", 30], ["Totalt", 1], ["7 dager", 7]] as const) {
      await period.getByRole("button", { name: label, exact: true }).click();
      await waitFor(async () => await targets.count() === columns, `${label}: ${columns} columns`);
      assert.equal(await period.getByRole("button", { name: label, exact: true }).getAttribute("aria-pressed"), "true");
      assert.equal(await view.getByText("Opptil 26 uker", { exact: true }).count(), label === "Totalt" ? 1 : 0);
      assert.equal(await chart.locator("rect.usage-meter-chart-bar").count(), 2, `${label}: both providers are in the chart`);
      assert.equal(await text(stat("Tokens totalt").locator(".usage-meter-stat")), "25k");
    }
    const unit = view.getByRole("group", { name: "Måleenhet" });
    const legend = view.locator(".usage-meter-legend li");
    assert.deepEqual(await legend.evaluateAll((items) => items.map((item) => item.textContent!.replace(/\s+/g, " "))), ["Codex80 %", "Claude Code20 %"]);
    assert.equal(await view.locator(".usage-meter-share-track > span").count(), 2);
    assert.deepEqual(await legend.locator("svg.provider-icon").evaluateAll((icons) => icons.map((icon) => icon.getAttribute("data-brand"))), ["openai", "anthropic"]);
    await unit.getByRole("button", { name: "API-ekvivalent", exact: true }).click();
    await waitFor(async () => (await axis()).every((label) => label === "0" || label.includes("$")), "the axis is in USD");
    assert.equal(await chart.locator("rect.usage-meter-chart-bar").count(), 2);
    assert.match((await legend.allTextContents()).join(" "), /Codex.*%.*Claude Code.*%/);
    await unit.getByRole("button", { name: "Tokens", exact: true }).click();
    await waitFor(async () => (await axis())[0] === "40k", "back to tokens");

    // The table: per provider first, sortable, and per model with the provider under each name.
    const table = view.locator("table.usage-meter-table");
    const head = table.locator("thead th");
    const names = () => table.locator("tbody th strong").allTextContents();
    assert.equal(await head.first().textContent(), "Leverandør");
    assert.equal(await head.filter({ hasText: /^Tokens$/ }).getAttribute("aria-sort"), "descending");
    assert.deepEqual(await names(), ["Codex", "Claude Code"]);
    const tokens = table.locator("tbody tr").first().locator("td").first();
    assert.equal(await text(tokens), "20 000");
    // A heading ends where the numbers under it end.
    const edges = await head.filter({ hasText: /^Tokens$/ }).evaluate((cell) => {
      const button = cell.querySelector("button")!;
      const value = cell.closest("table")!.querySelector("tbody td")!;
      return [button.getBoundingClientRect().right - parseFloat(getComputedStyle(button).paddingRight),
        value.getBoundingClientRect().right - parseFloat(getComputedStyle(value).paddingRight)];
    });
    assert.ok(Math.abs(edges[0] - edges[1]) <= 0.5, `the heading and its values share an edge: ${edges}`);
    await head.getByRole("button", { name: "Tokens", exact: true }).click();
    assert.equal(await head.filter({ hasText: /^Tokens$/ }).getAttribute("aria-sort"), "ascending");
    assert.deepEqual(await names(), ["Claude Code", "Codex"]);
    await head.getByRole("button", { name: "Leverandør", exact: true }).click();
    assert.equal(await head.first().getAttribute("aria-sort"), "ascending");
    assert.equal(await head.filter({ hasText: /^Tokens$/ }).getAttribute("aria-sort"), null);
    assert.deepEqual(await names(), ["Claude Code", "Codex"]);
    await head.getByRole("button", { name: "Leverandør", exact: true }).click();
    assert.equal(await head.first().getAttribute("aria-sort"), "descending");
    assert.deepEqual(await names(), ["Codex", "Claude Code"]);
    const grouping = view.getByRole("group", { name: "Grupper etter" });
    assert.equal(await grouping.getByRole("button", { name: "Per leverandør", exact: true }).getAttribute("aria-pressed"), "true");
    await grouping.getByRole("button", { name: "Per modell", exact: true }).click();
    assert.equal(await head.first().textContent(), "Modell");
    assert.deepEqual(await table.locator("tbody th").evaluateAll((cells) => cells.map((cell) =>
      [cell.querySelector("strong")!.textContent, cell.querySelector(".usage-meter-muted")!.textContent, cell.querySelector("svg.provider-icon")!.getAttribute("data-brand")])), [
      ["gpt-5.3-codex", "Codex", "openai"], ["claude-opus-5-5", "Claude Code", "anthropic"],
    ], "the models that used tokens, and no nameless rows without any");

    // Escape and Tilbake til tråder leave the page for the control that opened it.
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached" });
    await waitFor(() => focused(pill), "Escape gives the focus back to Bruk");
    assert.equal(await pill.getAttribute("aria-current"), null);
    await page.keyboard.press("Enter");
    await view.waitFor();
    await view.getByRole("button", { name: "Tilbake til tråder" }).click();
    await view.waitFor({ state: "detached" });
    assert.ok(await focused(pill));

    // A narrow window, with the page opened again: the totals fold into two columns, the toolbar
    // wraps inside the page, and the tooltip still stays inside the chart and the window.
    await pill.click();
    await view.waitFor();
    await page.setViewportSize({ width: 760, height: 720 });
    await waitFor(async () => new Set((await Promise.all((await stats.all()).map(box))).map((item) => item.left)).size === 2, "two columns of totals");
    const viewBox = await box(view);
    assert.ok(inside(await box(view.locator(".usage-meter-toolbar")), { ...viewBox, top: -Infinity, bottom: Infinity }), "the toolbar is inside the page");
    await targets.last().focus();
    tip = await box(tooltip);
    assert.ok(inside(tip, await box(chart)) && tip.left >= 0 && tip.right <= 760, "the tooltip is inside the chart in a narrow window");
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
    await h.app.close();
  }
});

test("ACP sidebar: Innboks, Tråder and Prosjekter at the narrowest width, Trenger deg, quick triage, an inherited worktree icon and the top bar", { timeout: 120_000 }, async (context) => {
  const release = Promise.withResolvers<void>();
  const { h, root, main, git } = await workspace(context, { "acp:codex": "ready" }, ["acp:codex"], async (request, sink, signal) => {
    if (request.text.startsWith("Deploy")) {
      await sink.onRequestApproval({
        callId: "deploy", title: "Run deploy", detail: "npm run deploy",
        preview: { toolKind: "execute", locations: [], command: "npm run deploy", options: [{ id: "once", kind: "allow_once", label: "Allow once" }, { id: "no", kind: "reject_once", label: "Reject" }] },
      });
    }
    if (request.text.startsWith("Vent")) await Promise.race([release.promise, new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
    sink.onTextDelta("Ferdig.");
  });
  // A linked worktree of the repository, added as a project of its own. It has no icon file.
  const worktreeFolder = path.join(root, "kontrollplan-innboks");
  git("worktree", "add", "-q", "-b", "feature/innboks", worktreeFolder);
  assert.ok(!existsSync(path.join(worktreeFolder, "favicon.svg")), "the icon is not part of the worktree");
  const worktree = await h.project(worktreeFolder);
  const thread = (projectId: string, title: string) => h.api<Thread>("POST", "/api/threads", { projectId, engineId: "acp:codex", title });
  const done = await thread(main.id, "Rydd opp i bruksmåleren og legg til tester");
  const waiting = await thread(worktree.id, "Deploy til staging");
  const unread = await thread(main.id, "Oppdater dokumentasjonen");
  await h.api("POST", `/api/threads/${done.id}/messages`, { text: "Hei" });
  await h.finished(done.id);
  await h.api("POST", `/api/threads/${waiting.id}/messages`, { text: "Deploy nå" });
  await waitFor(() => h.app.store.thread(waiting.id)?.pendingApprovals === 1, "the approval waits");

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    // 240 px is the sidebar at its tightest for the three-way switch with a count in it.
    const browserContext = await browser.newContext({ locale: "nb-NO", viewport: { width: 1280, height: 800 } });
    await browserContext.addInitScript(() => { localStorage.setItem("ad-ui", JSON.stringify({ sidebarWidth: 240 })); });
    const page = await browserContext.newPage();
    watchErrors(page, errors);
    await openApp(page, h.app.link);
    const sidebar = page.locator(".sidebar");
    assert.equal((await box(sidebar)).width, 240);
    const views = sidebar.getByTestId("acp-sidebar-views");
    const view = (id: "inbox" | "threads" | "projects") => views.locator(`[data-acp-view="${id}"]`);
    const pressed = () => views.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-pressed")));
    assert.deepEqual(await pressed(), ["false", "false", "true"], "a new workspace starts in Prosjekter");

    // A thread that finishes while nobody looks at it is unread: it needs you, like the approval.
    await h.api("POST", `/api/threads/${unread.id}/messages`, { text: "Vent litt" });
    await waitFor(() => h.app.store.thread(unread.id)?.running === true, "the unread turn runs");
    release.resolve();
    await h.finished(unread.id);

    // Innboks: the choice is saved, and the list splits into Trenger deg and Nylig.
    await view("inbox").click();
    assert.deepEqual(await pressed(), ["true", "false", "false"]);
    await waitFor(() => h.app.store.settings().sidebarGroupBy === "inbox", "the view is saved");
    const inbox = sidebar.getByTestId("sidebar-inbox");
    await view("inbox").locator(".acp-sidebar-count").getByText("2", { exact: true }).waitFor();
    const sections = () => inbox.evaluate((list) => {
      const out: Array<[string, string[]]> = [];
      for (const child of list.children) {
        if (child.matches(".acp-inbox-label")) out.push([child.firstElementChild?.textContent ?? child.textContent!, []]);
        else if (child instanceof HTMLElement && child.dataset.threadItem) out.at(-1)![1].push(child.dataset.threadItem);
      }
      return out.map(([label, ids]) => [label, ids.sort()] as const);
    });
    assert.deepEqual(await sections(), [["Trenger deg", [waiting.id, unread.id].sort()], ["Nylig", [done.id]]]);
    assert.equal(await inbox.locator(".acp-inbox-label").first().locator(".acp-sidebar-count").textContent(), "2");

    // The switch: one row, every label whole, nothing outside the sidebar.
    const switchBox = await box(views);
    const viewBoxes = await Promise.all((await views.getByRole("button").all()).map(box));
    assert.equal(new Set(viewBoxes.map((item) => item.top)).size, 1, "the three views share one row");
    for (const item of viewBoxes) assert.ok(inside(item, switchBox), "every view is inside the switch");
    assert.ok(inside(switchBox, await box(sidebar)));
    assert.deepEqual(await views.locator(".acp-sidebar-view-label").allTextContents(), ["Innboks", "Tråder", "Prosjekter"]);
    for (const label of await views.locator(".acp-sidebar-view-label").all()) assert.ok(!await cut(label), `«${await label.textContent()}» is not cut`);
    // Bruk and Oppsett under it: icons in one column, pills ending at one edge.
    const usage = sidebar.getByTestId("acp-sidebar-usage");
    const setup = sidebar.getByTestId("acp-nav-setup");
    assert.equal((await box(usage.locator("svg").first())).left + (await box(usage.locator("svg").first())).width / 2,
      (await box(setup.locator("svg").first())).left + (await box(setup.locator("svg").first())).width / 2);
    const pills = [await box(usage.locator(".usage-meter-sidebar-readout")), await box(setup.locator(".acp-sidebar-count"))];
    assert.deepEqual([pills[0].right, pills[0].height], [pills[1].right, pills[1].height]);
    assert.equal(await text(setup.locator(".acp-sidebar-count")), "1/8");

    // A row: the title has the line to itself, then the project's icon and the agent's mark. The
    // worktree's thread shows the icon it inherits from the main repository.
    const row = threadItem(page, waiting.id);
    assert.equal(await row.locator(".thread-title").textContent(), "Deploy til staging");
    assert.ok(!await cut(row.locator(".thread-title")), "a short title is shown whole");
    const rowIcon = row.locator(".thread-where img.project-favicon");
    await waitFor(() => loaded(rowIcon), "the inherited icon has loaded in the row");
    assert.equal(await row.locator(".thread-provider svg.provider-icon").getAttribute("data-brand"), "openai");
    assert.equal(await row.locator('.acp-row-status[data-kind="waiting"]').textContent(), "Venter på deg");
    await waitFor(() => loaded(threadItem(page, done.id).locator(".thread-where img.project-favicon")), "the repository's own icon has loaded");
    const longTitle = threadItem(page, done.id).locator(".thread-title");
    const age = await box(threadItem(page, done.id).locator(".acp-inbox-age"));
    assert.ok((await box(longTitle)).right <= age.left, "a long title ends before the age, not far from it");
    assert.ok(age.left - (await box(longTitle)).right <= 12, "and uses the line up to the age");

    // Hover: the triage buttons come over the end of the line. Nothing in the row moves, and the
    // text under the buttons fades out instead of showing through them.
    const actions = row.locator(".thread-actions button");
    const visibleActions = () => actions.evaluateAll((buttons) => buttons.filter((button) => getComputedStyle(button).display !== "none").map((button) => button.getAttribute("aria-label")));
    const geometry = () => row.evaluate((element) => [element, ...[".thread-title", ".thread-line .badge", ".thread-meta", ".thread-provider", ".thread-dot"].map((selector) => element.querySelector(selector)!)].map((part) => {
      const rect = part.getBoundingClientRect();
      return [rect.left, rect.top, rect.width, rect.height];
    }));
    const mask = () => row.locator(".thread-line").evaluate((line) => getComputedStyle(line).maskImage);
    await page.mouse.move(900, 500);
    assert.deepEqual(await visibleActions(), []);
    assert.equal(await mask(), "none");
    const before = await geometry();
    await row.hover();
    assert.deepEqual(await visibleActions(), ["Merk som ferdig og arkiver", "Utsett i 2 timer", "Fest tråden", "Valg for tråden"]);
    assert.deepEqual(await geometry(), before, "nothing in the row moves when the buttons show");
    assert.match(await mask(), /^linear-gradient\(/);
    const rowBox = await box(row);
    const buttonBoxes = await Promise.all((await actions.all()).map(box));
    const meta = await box(row.locator(".thread-meta"));
    for (const [index, button] of buttonBoxes.entries()) {
      assert.ok(inside(button, rowBox), `button ${index} is inside the row`);
      assert.ok(button.bottom <= meta.top + 1, `button ${index} stays on the title's line`);
      if (index) assert.ok(button.left >= buttonBoxes[index - 1].right - 0.5, `buttons ${index - 1} and ${index} do not overlap`);
    }
    // The fade ends before the first button: under the buttons the line is fully transparent.
    const fade = await row.locator(".thread-line").evaluate((line) => {
      const stops = [...getComputedStyle(line).maskImage.matchAll(/(\d+(?:\.\d+)?)px/g)].map((stop) => Number(stop[1]));
      return line.getBoundingClientRect().right - stops[0];
    });
    assert.ok(fade <= buttonBoxes[0].left + 0.5, `the text is gone where the buttons begin: ${fade} ≤ ${buttonBoxes[0].left}`);

    // The keyboard reaches the same buttons from the row.
    await page.mouse.move(900, 500);
    await row.locator(".thread-text").focus();
    assert.deepEqual(await visibleActions(), ["Merk som ferdig og arkiver", "Utsett i 2 timer", "Fest tråden", "Valg for tråden"]);
    await page.keyboard.press("Tab");
    assert.ok(await focused(row.getByRole("button", { name: "Merk som ferdig og arkiver" })));
    await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // ⏰ snoozes the unread thread for two hours: it leaves Trenger deg and the count follows.
    const snoozeFrom = Date.now();
    await threadItem(page, unread.id).hover();
    await threadItem(page, unread.id).getByRole("button", { name: "Utsett i 2 timer", exact: true }).click();
    await waitFor(() => (h.app.store.thread(unread.id)?.snoozedUntil ?? 0) > 0, "the thread is snoozed");
    const until = h.app.store.thread(unread.id)!.snoozedUntil!;
    assert.ok(until >= snoozeFrom + 2 * 3_600_000 - 1000 && until <= Date.now() + 2 * 3_600_000 + 1000, "for two hours");
    await waitFor(async () => JSON.stringify(await sections()) === JSON.stringify([["Trenger deg", [waiting.id]], ["Nylig", [done.id]]]), "the snoozed thread left the inbox");
    await view("inbox").locator(".acp-sidebar-count").getByText("1", { exact: true }).waitFor();

    // ✓ archives the finished thread, with a way to undo it.
    await threadItem(page, done.id).hover();
    await threadItem(page, done.id).getByRole("button", { name: "Merk som ferdig og arkiver", exact: true }).click();
    await waitFor(() => h.app.store.thread(done.id)?.archived === true, "the thread is archived");
    await page.locator(".toast").filter({ hasText: `Arkiverte «${done.title}».` }).waitFor();
    await waitFor(async () => JSON.stringify(await sections()) === JSON.stringify([["Trenger deg", [waiting.id]]]), "only the waiting thread is left");
    assert.equal(await inbox.locator(`[data-thread-item="${done.id}"]`).count(), 0);

    // Tråder: one list across the projects.
    await view("threads").click();
    assert.deepEqual(await pressed(), ["false", "true", "false"]);
    await inbox.waitFor({ state: "detached" });
    await sidebar.locator(".section-label").getByText("Tråder", { exact: true }).waitFor();
    await threadItem(page, waiting.id).waitFor();
    assert.equal(await sidebar.locator(".acp-worktree").count(), 0, "no project groups in the thread list");
    assert.equal(h.app.store.settings().sidebarGroupBy, "project");

    // Prosjekter: the worktree stands under its repository, named by its branch, with the
    // repository's icon and a small worktree badge on its corner.
    await view("projects").click();
    assert.deepEqual(await pressed(), ["false", "false", "true"]);
    await sidebar.locator(".section-label").getByText("Prosjekter", { exact: true }).waitFor();
    const group = sidebar.locator(`.acp-repo-worktrees .acp-worktree[data-project="${worktree.name}"]`);
    await group.waitFor();
    assert.equal(await group.locator(".group-title").textContent(), "feature/innboks");
    const inherited = group.locator(".acp-worktree-glyph img.project-favicon");
    await waitFor(() => loaded(inherited), "the worktree shows the repository's icon");
    assert.match((await inherited.getAttribute("src"))!, new RegExp(`^/api/projects/(${worktree.id}|${main.id})/favicon\\?v=`));
    assert.ok(await inherited.evaluate((image) => (image as HTMLImageElement).naturalWidth > 0));
    const own = sidebar.locator(`.group[data-project="${main.name}"] > .group-head img.project-favicon`).first();
    await waitFor(() => loaded(own), "the repository shows its own icon");
    const icon = await box(inherited);
    const badge = await box(group.locator(".acp-worktree-glyph > svg"));
    const head = await box(group.locator(".group-head"));
    const overlap = Math.max(0, Math.min(icon.right, badge.right) - Math.max(icon.left, badge.left)) * Math.max(0, Math.min(icon.bottom, badge.bottom) - Math.max(icon.top, badge.top));
    assert.ok(badge.width <= 10 && badge.height <= 10, "the badge is small");
    assert.ok(overlap <= 0.2 * icon.width * icon.height, `the badge covers a corner of the icon, not the icon: ${overlap}px²`);
    assert.ok(inside(badge, head), "the badge is not cut by the row");
    assert.ok(badge.right <= (await box(group.locator(".group-title span"))).left, "and does not touch the branch name");

    // The top bar of an agent thread: the project's icon and name, a slash, the agent's mark, the title.
    await threadItem(page, waiting.id).locator(".thread-text").focus();
    await page.keyboard.press("Enter");
    await pane(page, waiting.id).waitFor();
    const crumb = page.getByTestId("topbar-thread-crumb");
    await crumb.locator(".crumb-name").getByText(worktree.name, { exact: true }).waitFor();
    const crumbIcon = crumb.locator("img.project-favicon");
    await waitFor(() => loaded(crumbIcon), "the top bar shows the inherited icon");
    const agent = crumb.locator(".topbar-acp-agent");
    assert.equal(await agent.getAttribute("title"), "Codex");
    assert.equal(await agent.locator("svg.provider-icon").getAttribute("data-brand"), "openai");
    assert.deepEqual(await crumb.evaluate((element) => [...element.children].map((child) => child.className.split(" ")[0])), ["project-glyph", "crumb-name", "crumb-slash", "topbar-acp-agent"]);
    const parts = { icon: await box(crumbIcon), name: await box(crumb.locator(".crumb-name")), slash: await box(crumb.locator(".crumb-slash")), agent: await box(agent.locator("svg")) };
    const middle = (part: Box) => part.top + part.height / 2;
    assert.ok(Math.abs(middle(parts.icon) - middle(parts.agent)) <= 0.5 && Math.abs(middle(parts.icon) - middle(parts.name)) <= 1, "the icon, the name and the mark share a centre line");
    assert.ok(Math.abs((parts.slash.left - parts.name.right) - (parts.agent.left - parts.slash.right)) <= 0.5, "the slash stands midway between the project and the agent");
    await page.locator(".topbar-title").getByText("Deploy til staging", { exact: true }).waitFor();
    // Over the narrow sidebar the tools keep to the sidebar's column: the machine's name shortens
    // before search and notifications run in over the crumb.
    const tools = await box(page.locator(".topbar-sidebar-tools"));
    assert.ok(tools.right <= (await box(sidebar)).right, "the tools above the sidebar end where the sidebar ends");
    assert.ok(tools.right <= parts.icon.left, "and do not reach the crumb");
    for (const button of await page.locator(".topbar-sidebar-tools .icon-button").all()) assert.ok(inside(await box(button), tools), "every tool is whole");

    // Answering the approval ends the turn; the thread no longer waits for anybody.
    await pane(page, waiting.id).getByRole("group", { name: "Godkjenning" }).getByRole("button", { name: /^Tillat én gang/ }).click();
    await waitFor(() => h.app.store.thread(waiting.id)?.running === false, "the waiting turn finished");
    assert.equal(h.app.store.thread(waiting.id)?.pendingApprovals, 0);
    assert.deepEqual(errors, []);
  } finally {
    release.resolve();
    await closeChrome(browser);
    await h.app.close();
  }
});
