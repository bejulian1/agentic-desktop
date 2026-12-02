// Direkte API with the look of the ACP workspace, end to end in headless Chrome: the Innboks |
// Tråder | Prosjekter sidebar with quick triage in Kode and Chat, a worktree that inherits its
// repository's icon, the project and provider marks in the top bar, and the Bruk page with its
// totals, provider shares, charts and models. Every turn is answered by the demo model, the
// providers have no keys, and nothing outside the temp folders is read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import type { Project, Thread } from "../../shared/protocol.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, pane, ROOT, threadItem, waitFor, watchErrors } from "./harness.ts";

const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#e2572b"/><path d="M4 11V5h2l2 3 2-3h2v6h-2V8l-2 3-2-3v3z" fill="#fff"/></svg>';
const DEMO = "mock-demo";
const TRIAGE = ["Merk som ferdig og arkiver", "Utsett i 2 timer", "Fest tråden", "Valg for tråden"];

interface Workspace {
  h: Awaited<ReturnType<typeof startHarness>>;
  root: string;
  main: Project;
  git: (...args: string[]) => void;
  thread: (project: Project | null, title: string, modelId?: string) => Promise<Thread>;
}

// A server with a temp data folder and home, in Direkte API, and a Git repository whose icon is
// not committed: a linked worktree has no icon of its own and must inherit it.
async function workspace(context: TestContext): Promise<Workspace> {
  const root = tempDir(context, "ad-ui-api-w3-");
  const home = tempDir(context, "ad-ui-api-w3-home-");
  const webDist = process.env.AD_WEB_DIST ?? path.join(ROOT, "web/dist");
  assert.ok(existsSync(path.join(webDist, "build-info.json")), "Build the web UI first");
  // The server runs in this process: anything that reads the environment gets the temporary home.
  const realHome = process.env.HOME;
  process.env.HOME = home;
  context.after(() => {
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
  });
  const h = await startHarness(context, { webDist, homeDir: home, mockDelayMs: 1 });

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

  await h.api("PATCH", "/api/settings", { workspaceKind: "api", workspaceChosen: true, welcomeDone: true });
  const thread: Workspace["thread"] = async (project, title, modelId = DEMO) => {
    const made = await h.api<Thread>("POST", "/api/threads", { projectId: project?.id ?? null, mode: project ? "code" : "chat", modelId });
    await h.api("PATCH", `/api/threads/${made.id}`, { title });
    return { ...made, title };
  };
  return { h, root, main, git, thread };
}

// A page of its own, in Kode or Chat, with the sidebar at a chosen width.
async function openApp(browser: Browser, link: string, errors: string[], options: { mode: "code" | "chat"; sidebarWidth?: number; viewport?: { width: number; height: number }; theme?: "light" | "dark" }): Promise<Page> {
  const browserContext = await browser.newContext({ locale: "nb-NO", viewport: options.viewport ?? { width: 1280, height: 800 }, colorScheme: options.theme ?? "light" });
  await browserContext.addInitScript((prefs) => { if (!localStorage.getItem("ad-ui")) localStorage.setItem("ad-ui", JSON.stringify(prefs)); }, { mode: options.mode, sidebarWidth: options.sidebarWidth ?? 280 });
  const page = await browserContext.newPage();
  watchErrors(page, errors);
  await page.goto(link);
  await page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });
  await page.locator(".sidebar").getByTestId("acp-sidebar-views").waitFor();
  return page;
}

// Numbers are written with the locale's own spaces; the tests compare them with plain ones.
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
const middle = (part: Box) => part.top + part.height / 2;
const same = (values: number[], slack = 0.5) => Math.max(...values) - Math.min(...values) <= slack;
const focused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
const loaded = (image: Locator) => image.evaluate((element) => (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0);
// The text of an element that ends in an ellipsis is cut; one that fits is not.
const cut = (locator: Locator) => locator.evaluate((element) => element.scrollWidth > element.clientWidth);
const background = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

// The inbox as it reads: every label with the threads under it.
const inboxSections = (inbox: Locator) => inbox.evaluate((list) => {
  const out: Array<[string, string[]]> = [];
  for (const child of list.children) {
    if (child.matches(".acp-inbox-label")) out.push([child.firstElementChild?.textContent ?? child.textContent!, []]);
    else if (child instanceof HTMLElement && child.dataset.threadItem) out.at(-1)![1].push(child.dataset.threadItem);
  }
  return out.map(([label, ids]) => [label, ids.sort()] as const);
});
const visibleActions = (row: Locator) => row.locator(".thread-actions button").evaluateAll((buttons) =>
  buttons.filter((button) => getComputedStyle(button).display !== "none").map((button) => button.getAttribute("aria-label")));
const geometry = (row: Locator, selectors: string[]) => row.evaluate((element, parts) => [element, ...parts.map((selector) => element.querySelector(selector)!)].map((part) => {
  const rect = part.getBoundingClientRect();
  return [rect.left, rect.top, rect.width, rect.height];
}), selectors);

test("Direkte API Kode: the mode switch and the three views, Trenger deg, quick triage, an inherited worktree icon and the top bar", { timeout: 120_000 }, async (context) => {
  const { h, root, main, git, thread } = await workspace(context);
  // A linked worktree of the repository, added as a project of its own. It has no icon file.
  const worktreeFolder = path.join(root, "kontrollplan-innboks");
  git("worktree", "add", "-q", "-b", "feature/innboks", worktreeFolder);
  assert.ok(!existsSync(path.join(worktreeFolder, "favicon.svg")), "the icon is not part of the worktree");
  const worktree = await h.project(worktreeFolder);
  const done = await thread(main, "Rydd opp i bruksmåleren og legg til tester");
  const waiting = await thread(worktree, "Deploy til staging");
  const unread = await thread(main, "Oppdater dokumentasjonen");
  await h.api("POST", `/api/threads/${done.id}/messages`, { text: "Hei" });
  await h.finished(done.id);
  // The demo model writes a protected file here, which always waits for an approval.
  await h.api("POST", `/api/threads/${waiting.id}/messages`, { text: "godkjenning" });
  await waitFor(() => h.app.store.thread(waiting.id)?.pendingApprovals === 1, "the approval waits");

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    // 240 px is the sidebar at its tightest for the three-way switch with a count in it.
    const page = await openApp(browser, h.app.link, errors, { mode: "code", sidebarWidth: 240 });
    const sidebar = page.locator(".sidebar");
    assert.equal((await box(sidebar)).width, 240);
    const views = sidebar.getByTestId("acp-sidebar-views");
    const view = (id: "inbox" | "threads" | "projects") => views.locator(`[data-acp-view="${id}"]`);
    const pressed = () => views.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-pressed")));
    assert.deepEqual(await pressed(), ["false", "false", "true"], "Direkte API starts in Prosjekter");
    assert.equal(await views.getAttribute("aria-label"), "Sidepanelets visning");

    // A thread that finishes while nobody looks at it is unread: it needs you, like the approval.
    await h.api("POST", `/api/threads/${unread.id}/messages`, { text: "Hei" });
    await h.finished(unread.id);

    // Innboks: the choice is saved, and the list splits into Trenger deg and Nylig.
    await view("inbox").click();
    assert.deepEqual(await pressed(), ["true", "false", "false"]);
    await waitFor(() => h.app.store.settings().sidebarGroupBy === "inbox", "the view is saved");
    const inbox = sidebar.getByTestId("sidebar-inbox");
    await view("inbox").locator(".acp-sidebar-count").getByText("2", { exact: true }).waitFor();
    assert.deepEqual(await inboxSections(inbox), [["Trenger deg", [waiting.id, unread.id].sort()], ["Nylig", [done.id]]]);
    assert.equal(await inbox.locator(".acp-inbox-label").first().locator(".acp-sidebar-count").textContent(), "2");

    // Kode | Chat | Studio and the three views are two switches of one shape, at one pair of edges.
    const modeSwitch = sidebar.locator(".sidebar-mode");
    assert.deepEqual(await modeSwitch.locator(".mode-label").allTextContents(), ["Chat", "Kode", "Studio"]);
    assert.deepEqual(await modeSwitch.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-pressed"))), ["false", "true", "false"]);
    await page.mouse.move(900, 500);
    const modeBox = await box(modeSwitch);
    const switchBox = await box(views);
    assert.deepEqual([modeBox.left, modeBox.right, modeBox.height], [switchBox.left, switchBox.right, switchBox.height]);
    assert.ok(inside(switchBox, await box(sidebar)));
    const shape = (locator: Locator) => locator.evaluate((element) => { const style = getComputedStyle(element); return [style.borderRadius, style.borderTopWidth, style.backgroundColor, style.padding]; });
    assert.deepEqual(await shape(modeSwitch), await shape(views));
    // The chosen view fades in over 150 ms; after that it is drawn as the chosen mode is.
    await waitFor(async () => JSON.stringify(await shape(view("inbox"))) === JSON.stringify(await shape(modeSwitch.locator('[aria-pressed="true"]'))), "the chosen mode and the chosen view are drawn alike", 3000);
    const viewBoxes = await boxes(views.getByRole("button"));
    assert.ok(same(viewBoxes.map((item) => item.top)), "the three views share one row");
    for (const item of [...viewBoxes, ...await boxes(modeSwitch.getByRole("button"))]) assert.ok(item.left >= switchBox.left && item.right <= switchBox.right, "every button is inside its switch");
    assert.deepEqual(await views.locator(".acp-sidebar-view-label").allTextContents(), ["Innboks", "Tråder", "Prosjekter"]);
    for (const label of await views.locator(".acp-sidebar-view-label").all()) assert.ok(!await cut(label), `«${await label.textContent()}» is not cut`);

    // Bruk, Leverandører, Artifacts and Skills under it: one row height, one rhythm, icons in one
    // column, and counts in pills of one shape that end at one edge.
    const usage = sidebar.getByTestId("api-nav-usage");
    const providers = sidebar.getByTestId("api-nav-providers");
    const artifacts = sidebar.locator(".sidebar-nav > .artifacts-row");
    const skills = sidebar.locator(".sidebar-nav > .nav-item", { hasText: "Skills" });
    const rows = [usage, providers, artifacts, skills];
    assert.deepEqual(await Promise.all(rows.map((row) => text(row.locator("span").first()))), ["Bruk", "Leverandører", "Artifacts", "Skills"]);
    const rowBoxes = await Promise.all(rows.map(box));
    assert.ok(same(rowBoxes.map((item) => item.height)), `the four rows are equally tall: ${rowBoxes.map((item) => item.height)}`);
    assert.ok(same([rowBoxes[1].top - rowBoxes[0].top, rowBoxes[2].top - rowBoxes[1].top, rowBoxes[3].top - rowBoxes[2].top]), "and stand at one distance from each other");
    assert.deepEqual([rowBoxes[0].left, rowBoxes[0].right], [switchBox.left, switchBox.right], "at the edges of the switch above them");
    const icons = await Promise.all(rows.map((row) => box(row.locator("svg").first())));
    assert.ok(same(icons.map((icon) => icon.left + icon.width / 2)), "the icons stand in one column");
    const pills = [usage.locator(".acp-sidebar-count"), providers.locator(".acp-sidebar-count"), artifacts.locator(".nav-count")];
    const pillBoxes = await Promise.all(pills.map(box));
    assert.ok(same(pillBoxes.map((pill) => pill.right)) && same(pillBoxes.map((pill) => pill.height)), "the pills end at one edge and are equally tall");
    const pillShape = (pill: Locator) => pill.evaluate((element) => { const style = getComputedStyle(element); return [style.borderRadius, style.borderTopWidth, style.fontSize, style.paddingLeft]; });
    assert.deepEqual(await pillShape(pills[2]), await pillShape(pills[0]), "Artifacts counts in the same pill as Bruk");
    assert.equal(await usage.locator(".acp-sidebar-count").getAttribute("title"), "Siste 7 dager");
    assert.deepEqual([await text(pills[1]), await pills[1].getAttribute("data-tone")], ["0", "warn"], "no provider has a key in this test");
    // The rows light up alike under the pointer, once the colour has faded in (150 ms at most).
    const idle = await background(artifacts);
    const lit = async (row: Locator) => {
      await row.hover();
      await page.waitForTimeout(400);
      const colour = await background(row);
      assert.notEqual(colour, idle, "the row under the pointer is marked");
      return colour;
    };
    assert.equal(await lit(artifacts), await lit(usage));
    assert.equal(await lit(skills), await lit(providers));
    await page.mouse.move(900, 500);

    // A row: the title has the line to itself, then where it runs and the provider's mark. The
    // worktree's thread shows the icon it inherits from the main repository.
    const row = threadItem(page, waiting.id);
    assert.equal(await row.locator(".thread-title").textContent(), "Deploy til staging");
    assert.ok(!await cut(row.locator(".thread-title")), "a short title is shown whole");
    assert.equal(await text(row.locator(".thread-line .badge")), "1");
    const rowIcon = row.locator(".thread-where img.project-favicon");
    await waitFor(() => loaded(rowIcon), "the inherited icon has loaded in the row");
    assert.match((await rowIcon.getAttribute("src"))!, new RegExp(`^/api/projects/(${worktree.id}|${main.id})/favicon\\?v=`));
    assert.equal(await row.locator(".thread-provider svg.provider-glyph").getAttribute("data-provider"), "demo");
    const doneRow = threadItem(page, done.id);
    await waitFor(() => loaded(doneRow.locator(".thread-where img.project-favicon")), "the repository's own icon has loaded");
    const age = await box(doneRow.locator(".acp-inbox-age"));
    const longTitle = await box(doneRow.locator(".thread-title"));
    assert.ok(await cut(doneRow.locator(".thread-title")), "a long title ends in an ellipsis");
    assert.ok(longTitle.right <= age.left && age.left - longTitle.right <= 12, "and uses the line up to the age");
    // A finished thread has a check before its age, a gap away from it and inside the row.
    const check = await box(doneRow.locator(".acp-inbox-age .thread-done"));
    const time = await box(doneRow.locator(".acp-inbox-age .thread-time"));
    assert.ok(time.left - check.right >= 3, `the check does not touch the age: ${time.left - check.right}px`);
    assert.ok(time.right <= (await box(doneRow)).right);

    // Hover: the triage buttons come over the end of the line. Nothing in the row moves, and the
    // text under the buttons fades out instead of showing through them.
    const parts = [".thread-title", ".thread-line .badge", ".thread-meta", ".thread-provider", ".thread-dot"];
    const mask = () => row.locator(".thread-line").evaluate((line) => getComputedStyle(line).maskImage);
    assert.deepEqual(await visibleActions(row), []);
    assert.equal(await mask(), "none");
    const before = await geometry(row, parts);
    const listBefore = await box(inbox);
    await row.hover();
    assert.deepEqual(await visibleActions(row), TRIAGE);
    assert.deepEqual(await geometry(row, parts), before, "nothing in the row moves when the buttons show");
    assert.deepEqual(await box(inbox), listBefore, "and the list keeps its height");
    assert.match(await mask(), /^linear-gradient\(/);
    const rowBox = await box(row);
    const buttonBoxes = await boxes(row.locator(".thread-actions button"));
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
    assert.deepEqual(await visibleActions(row), TRIAGE);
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
    await waitFor(async () => JSON.stringify(await inboxSections(inbox)) === JSON.stringify([["Trenger deg", [waiting.id]], ["Nylig", [done.id]]]), "the snoozed thread left the inbox");
    await view("inbox").locator(".acp-sidebar-count").getByText("1", { exact: true }).waitFor();

    // ✓ archives the finished thread, with a way to undo it.
    await doneRow.hover();
    await doneRow.getByRole("button", { name: "Merk som ferdig og arkiver", exact: true }).click();
    await waitFor(() => h.app.store.thread(done.id)?.archived === true, "the thread is archived");
    await page.locator(".toast").filter({ hasText: `Arkiverte «${done.title}».` }).waitFor();
    await waitFor(async () => JSON.stringify(await inboxSections(inbox)) === JSON.stringify([["Trenger deg", [waiting.id]]]), "only the waiting thread is left");
    assert.equal(await inbox.locator(`[data-thread-item="${done.id}"]`).count(), 0);

    // Tråder: one list across the projects.
    await view("threads").click();
    assert.deepEqual(await pressed(), ["false", "true", "false"]);
    await inbox.waitFor({ state: "detached" });
    await sidebar.getByTestId("project-list").waitFor();
    await threadItem(page, waiting.id).waitFor();
    assert.equal(await sidebar.locator(".acp-worktree").count(), 0, "no project groups in the thread list");
    assert.equal(h.app.store.settings().sidebarGroupBy, "project");

    // Prosjekter: the worktree stands under its repository, named by its branch, with the
    // repository's icon and a small worktree badge on its corner.
    await view("projects").click();
    assert.deepEqual(await pressed(), ["false", "false", "true"]);
    await sidebar.getByTestId("project-list").waitFor({ state: "detached" });
    const group = sidebar.locator(`.acp-repo-worktrees .acp-worktree[data-project="${worktree.name}"]`);
    await group.waitFor();
    assert.equal(await group.locator(".group-title").textContent(), "feature/innboks");
    const inherited = group.locator(".acp-worktree-glyph img.project-favicon");
    await waitFor(() => loaded(inherited), "the worktree shows the repository's icon");
    assert.match((await inherited.getAttribute("src"))!, new RegExp(`^/api/projects/(${worktree.id}|${main.id})/favicon\\?v=`));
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
    assert.ok(icon.left > (await box(own)).left, "the worktree is indented under its repository");
    await waitFor(() => loaded(threadItem(page, waiting.id).locator(".thread-where img.project-favicon")), "the worktree's thread shows the inherited icon too");

    // ⋯ on a row this far down: the menu is taller than the room under and over the button, so it
    // opens beside it, whole, and never on the button under the pointer that pressed it.
    const more = threadItem(page, waiting.id).getByRole("button", { name: "Valg for tråden" });
    await threadItem(page, waiting.id).hover();
    await more.click();
    const menu = page.locator(".thread-context-menu");
    await menu.getByRole("menuitem", { name: /^Gi nytt navn/ }).waitFor();
    const menuBox = await box(menu);
    const moreBox = await box(more);
    assert.ok(menuBox.left >= moreBox.right || menuBox.right <= moreBox.left || menuBox.top >= moreBox.bottom || menuBox.bottom <= moreBox.top, "the menu does not cover its button");
    assert.ok(menuBox.left >= 0 && menuBox.top >= 0 && menuBox.right <= 1280 && menuBox.bottom <= 800, "the menu is whole inside the window");
    assert.equal(await menu.locator(".menu-item:hover").count(), 0, "no choice is under the pointer when the menu opens");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.ok(await focused(more), "Escape gives the focus back to ⋯");

    // The top bar of a thread: the project's icon and name, a slash, the provider's mark, the title.
    await threadItem(page, waiting.id).locator(".thread-text").focus();
    await page.keyboard.press("Enter");
    await pane(page, waiting.id).waitFor();
    const crumb = page.getByTestId("topbar-thread-crumb");
    const crumbName = crumb.locator(".crumb-name");
    await crumbName.getByText(worktree.name, { exact: true }).waitFor();
    const crumbIcon = crumb.locator("img.project-favicon");
    await waitFor(() => loaded(crumbIcon), "the top bar shows the inherited icon");
    const provider = crumb.locator(".topbar-api-provider");
    assert.equal(await provider.getAttribute("title"), "Demo · Demo-modell (uten API)");
    assert.equal(await provider.locator("svg.provider-glyph").getAttribute("data-provider"), "demo");
    assert.deepEqual(await crumb.evaluate((element) => [...element.children].map((child) => child.className.split(" ")[0])), ["project-glyph", "crumb-name", "crumb-slash", "topbar-acp-agent"]);
    const crumbParts = async () => ({ icon: await box(crumbIcon), name: await box(crumbName), slash: await box(crumb.locator(".crumb-slash")), provider: await box(provider.locator("svg")) });
    let at = await crumbParts();
    assert.deepEqual([at.icon.width, at.icon.height, at.provider.width, at.provider.height], [14, 14, 14, 14], "both marks are drawn whole");
    assert.ok(Math.abs(middle(at.icon) - middle(at.provider)) <= 0.5 && Math.abs(middle(at.icon) - middle(at.name)) <= 1, "the icon, the name and the mark share a centre line");
    assert.ok(Math.abs((at.slash.left - at.name.right) - (at.provider.left - at.slash.right)) <= 0.5, "the slash stands midway between the project and the provider");
    const title = page.getByTestId("topbar-title");
    assert.equal(await title.textContent(), "Deploy til staging");
    assert.ok(!await cut(crumbName) && !await cut(title), "the project and the title are whole beside the open sidebar");
    const tools = await box(page.locator(".topbar-sidebar-tools"));
    assert.ok(tools.right <= (await box(sidebar)).right && tools.right <= at.icon.left, "the tools above the narrow sidebar do not reach the crumb");

    // The sidebar closed, in a wide window: the crumb stands in the middle beside the title, and the
    // project's name is still whole. It is never cut while there is room beside it.
    const toggle = page.getByRole("button", { name: "Vis eller skjul sidefanen" });
    const order = async () => {
      const row = [await box(crumb), await box(title), await box(page.locator(".topbar-title-more")), await box(page.locator(".topbar-right"))];
      return row.every((item, index) => !index || item.left >= row[index - 1].right - 6.5);
    };
    await toggle.click();
    await sidebar.waitFor({ state: "detached" });
    assert.ok(!await cut(crumbName) && !await cut(title), "the project and the title are whole with the sidebar closed");
    assert.ok(await order(), "the crumb, the title and the tools stand after each other");

    // A narrow window: Chat | Kode | Studio takes its place in the top bar as icons, the project is
    // its icon alone, and nothing runs in under the tools at the right.
    await page.setViewportSize({ width: 760, height: 720 });
    const topMode = page.locator(".topbar-mode");
    await topMode.waitFor();
    await waitFor(async () => (await box(crumbName)).width <= 1, "the project's name gives its place to the title");
    assert.equal(await crumbName.textContent(), worktree.name, "and is still there to be read out");
    assert.deepEqual(await topMode.locator(".mode-label").evaluateAll((labels) => labels.map((label) => getComputedStyle(label).display)), ["none", "none", "none"]);
    assert.deepEqual(await topMode.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), ["Chat", "Kode", "Studio"]);
    at = await crumbParts();
    assert.deepEqual([at.icon.width, at.icon.height, at.provider.width, at.provider.height], [14, 14, 14, 14], "both marks are still whole");
    assert.ok(at.icon.left >= (await box(topMode)).right && at.icon.right <= at.slash.left && at.slash.right <= at.provider.left, "the switch, the icon, the slash and the mark in a row");
    assert.ok(at.provider.right <= (await box(title)).left + 6.5, "the provider's mark stands before the title");
    assert.ok(await order(), "nothing overlaps in the narrow top bar");
    assert.ok((await box(title)).width >= 30, "the title keeps a readable start");
    const edge = await box(page.locator(".topbar"));
    for (const button of await page.locator(".topbar-right .icon-button:visible").all()) assert.ok(inside(await box(button), edge), "every tool at the right is whole");

    // Answering the approval ends the turn; the thread no longer waits for anybody.
    await page.setViewportSize({ width: 1280, height: 800 });
    await pane(page, waiting.id).getByRole("button", { name: "Tillat", exact: true }).click();
    await waitFor(() => h.app.store.thread(waiting.id)?.running === false, "the waiting turn finished");
    assert.equal(h.app.store.thread(waiting.id)?.pendingApprovals, 0);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
    await h.app.close();
  }
});

test("Direkte API Bruk and Leverandører: totals, provider shares with their marks, the charts by keyboard, models, Escape and the way to settings", { timeout: 120_000 }, async (context) => {
  const { h, main } = await workspace(context);
  const store = h.app.store;
  await h.api("PATCH", "/api/settings", { profileName: "Test Bruker" });
  // Two providers without keys, and what their models have used on three days: 100 000 tokens.
  const anthropic = store.createProvider({ kind: "anthropic", name: "Anthropic", presetId: "anthropic", baseUrl: "https://api.anthropic.com" });
  const openai = store.createProvider({ kind: "openai-compatible", name: "OpenAI", presetId: "openai", baseUrl: "https://api.openai.com/v1" });
  store.saveModel({ id: "m-opus", providerId: anthropic.id, name: "Claude Opus 5.5", model: "claude-opus-5-5", contextWindow: 200_000 });
  store.saveModel({ id: "m-codex", providerId: openai.id, name: "GPT-5.3 Codex", model: "gpt-5.3-codex", contextWindow: 200_000 });
  store.saveModel({ id: "m-sonnet", providerId: anthropic.id, name: "Claude Sonnet 5.5", model: "claude-sonnet-5-5", contextWindow: 200_000 });
  const history = store.createThread(main.id, "code", "m-opus");
  const db = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
  const noon = (daysBack: number) => { const day = new Date(); day.setDate(day.getDate() - daysBack); day.setHours(12, 0, 0, 0); return day.getTime(); };
  const total = { input: 0, output: 0 };
  const runs = [
    { modelId: "m-codex", daysBack: 3, input: 16_000, output: 4_000, seconds: 40 },
    { modelId: "m-opus", daysBack: 1, input: 15_000, output: 5_000, seconds: 754 },
    { modelId: "m-codex", daysBack: 1, input: 8_000, output: 2_000, seconds: 30 },
    { modelId: "m-opus", daysBack: 0, input: 30_000, output: 10_000, seconds: 60 },
    { modelId: "m-sonnet", daysBack: 0, input: 8_000, output: 2_000, seconds: 20 },
  ];
  for (const [index, run] of runs.entries()) {
    const id = `seed-${index}`;
    store.createRun({ id, threadId: history.id, modelId: run.modelId, turnId: `turn-${index}`, startSeq: index + 1 });
    total.input += run.input;
    total.output += run.output;
    const envelope = store.appendEvent(history.id, { type: "usage", runId: id, usage: { inputTokens: total.input, outputTokens: total.output, cachedInputTokens: 0, contextTokens: 1_000, costUsd: null } });
    store.finishRun(id, "done");
    // Earlier days at noon; today a little while ago, so that the day is the same whenever this runs.
    const started = run.daysBack ? noon(run.daysBack) : Date.now() - run.seconds * 1000;
    db.prepare("UPDATE runs SET started_at = ?, finished_at = ? WHERE id = ?").run(started, started + run.seconds * 1000, id);
    db.prepare("UPDATE events SET at = ? WHERE thread_id = ? AND seq = ?").run(run.daysBack ? started : Date.now(), history.id, envelope.seq);
  }
  await h.api("PATCH", `/api/threads/${history.id}`, { title: "Historikk" });

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors, { mode: "code", theme: "dark" });
    const sidebar = page.locator(".sidebar");
    const usage = sidebar.getByTestId("api-nav-usage");
    // The sidebar reads the last seven days before the page is opened.
    await usage.locator(".acp-sidebar-count").getByText("100k", { exact: true }).waitFor();
    assert.equal(await usage.getAttribute("aria-current"), null);

    // Bruk opens the page, marks its row, and puts the focus on the page's heading.
    await usage.click();
    const profile = page.getByTestId("profile-page");
    const heading = profile.getByRole("heading", { level: 1, name: "Test Bruker" });
    await heading.waitFor();
    assert.equal(await usage.getAttribute("aria-current"), "page");
    await waitFor(() => focused(heading), "the focus is on the heading");
    assert.equal(await text(profile.locator(".profile-local")), "Lokal profil på denne maskinen");

    // The head stays at the top of the page while the body scrolls under it.
    const bar = profile.locator(".profile-page-bar");
    const body = profile.locator(".profile-page-body");
    const barBox = await box(bar);
    assert.ok(inside(await box(profile.getByRole("button", { name: "Bruk og navn" })), barBox) && inside(await box(profile.getByRole("button", { name: "Tilbake til tråder" })), barBox));
    assert.ok(barBox.bottom <= (await box(body)).top + 0.5, "the head is above the scrolling body");

    // Five totals in one row, each with its label over its number, all starting at the tile's edge.
    const tiles = profile.getByTestId("profile-tiles").locator(".profile-tile");
    await waitFor(async () => await tiles.count() === 5, "the five totals");
    assert.deepEqual(await texts(tiles.locator(".profile-tile-label")), ["Totalt antall tokens", "Høyeste antall tokens på en dag", "Lengste oppgave", "Lengste rekke", "Nåværende rekke"]);
    assert.deepEqual(await texts(tiles.locator(".profile-tile-value")), ["100k", "50k", "12 min 34 s", "2 dager", "2 dager"]);
    assert.equal(plain(await tiles.first().getAttribute("title")), "100 000 tokens");
    const tileBoxes = await boxes(tiles);
    assert.ok(same(tileBoxes.map((tile) => tile.top)) && same(tileBoxes.map((tile) => tile.height)) && same(tileBoxes.map((tile) => tile.width)), "five equal tiles in one row");
    const values = await boxes(tiles.locator(".profile-tile-value"));
    const labels = await boxes(tiles.locator(".profile-tile-label"));
    assert.ok(same(values.map((value) => value.bottom)), "the numbers stand on one line across the tiles");
    for (const [index, tile] of tileBoxes.entries()) {
      assert.ok(same([labels[index].left, values[index].left]) && labels[index].left - tile.left <= 20, `tile ${index} starts its label and its number at its own edge`);
      assert.ok(inside(values[index], tile) && inside(labels[index], tile));
    }
    const oneLine = (value: Locator) => value.evaluate((element) => element.getBoundingClientRect().height < 1.5 * parseFloat(getComputedStyle(element).lineHeight));
    for (const value of await tiles.locator(".profile-tile-value").all()) assert.ok(await oneLine(value), `«${await value.textContent()}» is on one line`);

    // The shares: one bar divided by provider in the provider's colour, and a legend with its mark.
    const share = profile.getByRole("region", { name: "Fordeling per leverandør" });
    const legend = share.locator(".profile-share-legend li");
    assert.deepEqual(await texts(legend), ["Anthropic70 000 tokens70 %", "OpenAI30 000 tokens30 %"]);
    assert.deepEqual(await legend.locator("svg.provider-glyph").evaluateAll((marks) => marks.map((mark) => mark.getAttribute("data-provider"))), ["anthropic", "openai"]);
    for (const mark of await boxes(legend.locator("svg.provider-glyph"))) assert.deepEqual([mark.width, mark.height], [14, 14], "every mark is drawn at its full size");
    const track = await box(share.locator(".profile-share-track"));
    const segments = share.locator(".profile-share-track > span");
    const segmentBoxes = await boxes(segments);
    assert.ok(Math.abs(segmentBoxes[0].width / track.width - 0.7) < 0.005 && Math.abs(segmentBoxes[1].width / track.width - 0.3) < 0.005, "the bar is divided 70 to 30");
    assert.ok(same([segmentBoxes[0].left, track.left]) && same([segmentBoxes[1].right, track.right]) && same([segmentBoxes[0].right, segmentBoxes[1].left]), "and filled from edge to edge");
    assert.deepEqual([await background(segments.nth(0)), await background(segments.nth(1))], [rgb("#D97757"), rgb("#10A37F")]);
    assert.deepEqual(await legend.locator(".profile-share-dot").evaluateAll((dots) => dots.map((dot) => getComputedStyle(dot).backgroundColor)), [rgb("#D97757"), rgb("#10A37F")]);

    // The sections stand at one distance from each other, each as wide as the page.
    const sections = await boxes(body.locator(":scope > *"));
    assert.equal(sections.length, 4);
    assert.ok(same(sections.slice(1).map((section, index) => section.top - sections[index].bottom)), `one gap between the sections: ${sections.slice(1).map((section, index) => section.top - sections[index].bottom)}`);
    assert.ok(same(sections.map((section) => section.left)) && same(sections.map((section) => section.right)));

    // The charts: three tabs for the keyboard, the day's tooltip, and Escape that closes the tooltip first.
    const activity = profile.getByRole("region", { name: "Tokenaktivitet" });
    const tabs = activity.getByRole("tablist", { name: "Visning" }).getByRole("tab");
    const tab = (name: string) => activity.getByRole("tab", { name, exact: true });
    const selected = () => tabs.evaluateAll((list) => list.map((item) => item.getAttribute("aria-selected")));
    assert.deepEqual(await tabs.allTextContents(), ["Daglig", "Ukentlig", "Akkumulert"]);
    assert.deepEqual(await selected(), ["true", "false", "false"]);
    assert.equal(await text(activity.locator(".profile-foot")), "5 kjøringer i 1 tråder, 3 dager i bruk. Tellingen kommer fra databasen på denne maskinen.");
    const daily = activity.getByTestId("profile-daily");
    const today = daily.locator("rect").last();
    assert.match(plain(await today.getAttribute("aria-label")), /: 50 000 tokens$/);
    assert.deepEqual(await daily.locator("rect:not(.heat-0)").evaluateAll((cells) => cells.map((cell) => cell.getAttribute("class")).sort()), ["heat-1", "heat-2", "heat-3"], "three days are coloured, by how much they used");
    await tab("Daglig").focus();
    await page.keyboard.press("ArrowRight");
    assert.deepEqual(await selected(), ["false", "true", "false"]);
    assert.ok(await focused(tab("Ukentlig")), "the focus follows the chosen tab");
    const weekly = activity.getByTestId("profile-weekly");
    await weekly.waitFor();
    assert.match(plain(await weekly.locator("rect").last().getAttribute("aria-label")), /^Uken fra .*: \d+ 000 tokens$/);
    await page.keyboard.press("End");
    assert.deepEqual(await selected(), ["false", "false", "true"]);
    assert.equal(plain(await activity.getByTestId("profile-cumulative").getAttribute("aria-label")), "Tokens lagt sammen det siste året: 100k");
    assert.equal(await activity.getByRole("tabpanel").getAttribute("tabindex"), "0", "a chart without cells can be reached by itself");
    await page.keyboard.press("ArrowRight");
    assert.ok(await focused(tab("Daglig")), "the arrows wrap around");
    assert.deepEqual(await selected(), ["true", "false", "false"]);
    await page.keyboard.press("ArrowLeft");
    assert.ok(await focused(tab("Akkumulert")));
    await page.keyboard.press("Home");
    assert.deepEqual(await selected(), ["true", "false", "false"]);
    assert.deepEqual(await tabs.evaluateAll((list) => list.map((item) => (item as HTMLElement).tabIndex)), [0, -1, -1], "one tab stop for the three tabs");
    const chart = await box(daily);
    assert.ok(inside(chart, await box(activity)), "the chart is inside its card");

    const tooltip = page.getByTestId("token-tooltip");
    await today.focus();
    await tooltip.waitFor();
    assert.equal(await text(tooltip.locator("span")), "50 000 tokens");
    assert.equal(await today.getAttribute("aria-describedby"), await tooltip.getAttribute("id"));
    const tip = await box(tooltip);
    assert.ok(tip.left >= 0 && tip.right <= 1280 && tip.top >= 0 && tip.bottom <= 800, "the tooltip is inside the window");
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "detached" });
    assert.ok(await profile.isVisible(), "the first Escape only closes the tooltip");
    assert.ok(await focused(today));

    // Models: the provider's mark, the name, a bar in the provider's colour, the tokens and the share.
    // Every row shares the columns, so the bars start at one edge and have one scale.
    const models = profile.getByRole("region", { name: "Modeller" }).locator(".profile-model");
    assert.deepEqual(await texts(models.locator(".profile-model-name")), ["Claude Opus 5.5", "GPT-5.3 Codex", "Claude Sonnet 5.5"]);
    assert.deepEqual(await models.locator(".profile-model-identity svg.provider-glyph").evaluateAll((marks) => marks.map((mark) => mark.getAttribute("data-provider"))), ["anthropic", "openai", "anthropic"]);
    assert.deepEqual(await texts(models.locator(".profile-model-value")), ["60 000 tokens", "30 000 tokens", "10 000 tokens"]);
    assert.deepEqual(await texts(models.locator(".profile-model-share")), ["60 %", "30 %", "10 %"]);
    const modelTracks = await boxes(models.locator(".profile-model-bar"));
    const fills = models.locator(".profile-model-bar > span");
    assert.ok(same(modelTracks.map((bar) => bar.left)) && same(modelTracks.map((bar) => bar.width)), `the bars share one edge and one scale: ${modelTracks.map((bar) => [bar.left, bar.width])}`);
    await waitFor(async () => Math.abs((await box(fills.first())).width / modelTracks[0].width - 0.6) < 0.01, "the bars have grown to their shares");
    for (const [index, part] of [0.6, 0.3, 0.1].entries()) {
      const fill = await box(fills.nth(index));
      assert.ok(Math.abs(fill.width / modelTracks[index].width - part) < 0.01 && same([fill.left, modelTracks[index].left]), `bar ${index} is ${part} of its track`);
    }
    assert.deepEqual(await fills.evaluateAll((bars) => bars.map((bar) => getComputedStyle(bar).backgroundColor)), [rgb("#D97757"), rgb("#10A37F"), rgb("#D97757")]);
    assert.ok(same((await boxes(models.locator(".profile-model-value"))).map((value) => value.right)) && same((await boxes(models.locator(".profile-model-share"))).map((value) => value.right)), "the numbers end under each other");
    for (const mark of await boxes(models.locator(".profile-model-identity svg.provider-glyph"))) assert.deepEqual([mark.width, mark.height], [15, 15]);

    // The second Escape closes the page and gives the focus back to Bruk; so does Tilbake til tråder.
    await page.keyboard.press("Escape");
    await profile.waitFor({ state: "detached" });
    assert.ok(await focused(usage), "Escape gives the focus back to Bruk");
    assert.equal(await usage.getAttribute("aria-current"), null);
    await page.keyboard.press("Enter");
    await heading.waitFor();
    await profile.getByRole("button", { name: "Tilbake til tråder" }).click();
    await profile.waitFor({ state: "detached" });
    assert.ok(await focused(usage));

    // Leverandører opens the settings on Modeller og leverandører, over whatever was open.
    const providers = sidebar.getByTestId("api-nav-providers");
    assert.deepEqual([await text(providers.locator(".acp-sidebar-count")), await providers.locator(".acp-sidebar-count").getAttribute("data-tone")], ["0", "warn"], "no provider has a key");
    await providers.click();
    const settings = page.getByRole("region", { name: "Innstillinger", exact: true });
    await settings.waitFor();
    assert.equal(await text(settings.locator('.settings-nav [aria-current="page"]')), "Modeller og leverandører");
    const panel = settings.locator('[data-settings-panel="providers"]');
    for (const name of ["Anthropic", "OpenAI"]) await panel.getByText(name, { exact: true }).filter({ visible: true }).first().waitFor();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });

    // A narrow window: the totals stand two and two, a model's bar goes under its name with the
    // same edge and scale for every row, nothing scrolls sideways, and Escape puts the focus in
    // the message field, since the sidebar closed behind the page and took Bruk with it.
    await page.setViewportSize({ width: 760, height: 720 });
    await sidebar.waitFor({ state: "detached" }); // below 860 px the sidebar is an overlay, and starts closed
    await page.getByRole("button", { name: "Vis eller skjul sidefanen" }).click();
    await usage.click();
    await heading.waitFor();
    await sidebar.waitFor({ state: "detached" });
    await waitFor(async () => new Set((await boxes(tiles)).map((tile) => tile.left)).size === 2, "two columns of totals");
    for (const value of await tiles.locator(".profile-tile-value").all()) assert.ok(await oneLine(value));
    const narrow = await box(body);
    for (const section of await boxes(body.locator(":scope > *"))) assert.ok(section.left >= narrow.left && section.right <= narrow.right + 0.5, "no section is wider than the page");
    assert.ok(!await cut(body) && !await cut(profile), "the narrow page does not scroll sideways");
    assert.ok(inside(await box(profile.getByRole("button", { name: "Tilbake til tråder" })), await box(bar)), "the way back is inside the head");
    const narrowTracks = await boxes(models.locator(".profile-model-bar"));
    const names = await boxes(models.locator(".profile-model-identity"));
    assert.ok(same(narrowTracks.map((item) => item.left)) && same(narrowTracks.map((item) => item.width)));
    for (const [index, item] of narrowTracks.entries()) assert.ok(item.top >= names[index].bottom, `bar ${index} is under its name`);
    assert.ok(same((await boxes(models.locator(".profile-model-value"))).map((value) => value.right)), "the token counts still end under each other");
    await tab("Daglig").focus();
    await page.keyboard.press("Escape");
    await profile.waitFor({ state: "detached" });
    await waitFor(() => focused(page.locator(".main-panes textarea").first()), "the focus lands in the message field");
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
    await h.app.close();
  }
});

test("Direkte API Chat: the same three views, inbox rows in title, mark and age order, quick triage and the top bar", { timeout: 120_000 }, async (context) => {
  const { h, thread } = await workspace(context);
  const read = await thread(null, "Hva er en monade, forklart for en som aldri har sett Haskell?");
  const fresh = await thread(null, "Middagsforslag");
  await h.api("POST", `/api/threads/${read.id}/messages`, { text: "Hei" });
  await h.finished(read.id);

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await openApp(browser, h.app.link, errors, { mode: "chat", sidebarWidth: 240 });
    const sidebar = page.locator(".sidebar");
    const views = sidebar.getByTestId("acp-sidebar-views");
    const view = (id: "inbox" | "threads" | "projects") => views.locator(`[data-acp-view="${id}"]`);
    const pressed = () => views.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-pressed")));
    assert.deepEqual(await sidebar.locator(".sidebar-mode").getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-pressed"))), ["true", "false", "false"]);
    assert.deepEqual(await pressed(), ["false", "false", "true"]);
    for (const testId of ["api-nav-usage", "api-nav-providers"]) await sidebar.getByTestId(testId).waitFor();

    // A chat that answers while nobody looks at it needs you; the one already answered is recent.
    await h.api("POST", `/api/threads/${fresh.id}/messages`, { text: "Hei" });
    await h.finished(fresh.id);
    await view("inbox").click();
    assert.deepEqual(await pressed(), ["true", "false", "false"]);
    const inbox = sidebar.getByTestId("sidebar-inbox");
    await view("inbox").locator(".acp-sidebar-count").getByText("1", { exact: true }).waitFor();
    assert.deepEqual(await inboxSections(inbox), [["Trenger deg", [fresh.id]], ["Nylig", [read.id]]]);

    // A Chat row is one line: the title, the model's mark, then the age at the end, as in any list.
    const row = threadItem(page, read.id);
    const parts = [".thread-title", ".thread-provider-chat", ".acp-inbox-age"];
    const line = async () => ({ title: await box(row.locator(".thread-title")), mark: await box(row.locator(".thread-provider-chat svg.provider-glyph")), age: await box(row.locator(".acp-inbox-age")) });
    const at = await line();
    assert.ok(at.title.right <= at.mark.left && at.mark.right <= at.age.left, "the title, the mark and the age follow each other");
    assert.ok(at.age.left - at.mark.right <= 12 && at.age.right <= (await box(row)).right, "the age ends the line");
    assert.ok(Math.abs(middle(at.mark) - middle(at.title)) <= 1 && Math.abs(middle(at.age) - middle(at.title)) <= 1, "on one centre line");
    assert.ok(await cut(row.locator(".thread-title")), "a long title ends in an ellipsis instead of pushing the mark out");
    assert.equal(await row.locator(".thread-provider-chat svg.provider-glyph").getAttribute("data-provider"), "demo");

    // Hover: the same four buttons as in Kode, over the end of the line, and nothing moves.
    assert.deepEqual(await visibleActions(row), []);
    const before = await geometry(row, parts);
    const listBefore = await box(inbox);
    await row.hover();
    assert.deepEqual(await visibleActions(row), TRIAGE);
    assert.deepEqual(await geometry(row, parts), before, "nothing in the row moves when the buttons show");
    assert.deepEqual(await box(inbox), listBefore);
    assert.match(await row.locator(".thread-text").evaluate((element) => getComputedStyle(element).maskImage), /^linear-gradient\(/);
    const rowBox = await box(row);
    const buttonBoxes = await boxes(row.locator(".thread-actions button"));
    for (const [index, button] of buttonBoxes.entries()) {
      assert.ok(inside(button, rowBox), `button ${index} is inside the row`);
      if (index) assert.ok(button.left >= buttonBoxes[index - 1].right - 0.5, `buttons ${index - 1} and ${index} do not overlap`);
    }

    // ⏰ and ✓ work as in Kode.
    await threadItem(page, fresh.id).hover();
    await threadItem(page, fresh.id).getByRole("button", { name: "Utsett i 2 timer", exact: true }).click();
    await waitFor(() => (h.app.store.thread(fresh.id)?.snoozedUntil ?? 0) > Date.now() + 2 * 3_600_000 - 5000, "the chat is snoozed for two hours");
    await waitFor(async () => JSON.stringify(await inboxSections(inbox)) === JSON.stringify([["Nylig", [read.id]]]), "the snoozed chat left the inbox");
    await view("inbox").locator(".acp-sidebar-count").waitFor({ state: "detached" });
    await row.hover();
    await row.getByRole("button", { name: "Merk som ferdig og arkiver", exact: true }).click();
    await waitFor(() => h.app.store.thread(read.id)?.archived === true, "the chat is archived");
    await page.locator(".toast").filter({ hasText: `Arkiverte «${read.title}».` }).waitFor();
    await inbox.getByText("Innboksen er tom").waitFor();

    // Tråder and Prosjekter, and back: the snoozed chat is in the list again when it is brought back.
    await view("threads").click();
    assert.deepEqual(await pressed(), ["false", "true", "false"]);
    await inbox.waitFor({ state: "detached" });
    await view("projects").click();
    assert.deepEqual(await pressed(), ["false", "false", "true"]);
    await h.api("PATCH", `/api/threads/${fresh.id}`, { snoozedUntil: null });
    await threadItem(page, fresh.id).waitFor();

    // The top bar of a chat: Chat, a slash, the provider's mark, the title.
    await threadItem(page, fresh.id).locator(".thread-text").focus();
    await page.keyboard.press("Enter");
    await pane(page, fresh.id).waitFor();
    const crumb = page.getByTestId("topbar-thread-crumb");
    assert.equal(await crumb.locator(".crumb-name").textContent(), "Chat");
    assert.equal(await crumb.locator(".topbar-api-provider svg.provider-glyph").getAttribute("data-provider"), "demo");
    assert.equal(await crumb.locator(".topbar-api-provider").getAttribute("title"), "Demo · Demo-modell (uten API)");
    assert.equal(await page.getByTestId("topbar-title").textContent(), "Middagsforslag");
    const name = await box(crumb.locator(".crumb-name"));
    const slash = await box(crumb.locator(".crumb-slash"));
    const mark = await box(crumb.locator(".topbar-api-provider svg"));
    assert.ok(Math.abs((slash.left - name.right) - (mark.left - slash.right)) <= 0.5, "the slash stands midway between Chat and the provider");
    assert.ok(mark.right <= (await box(page.getByTestId("topbar-title"))).left + 6.5);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
    await h.app.close();
  }
});
