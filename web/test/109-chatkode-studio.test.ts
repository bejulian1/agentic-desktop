import assert from "node:assert/strict";
import { flow, pane, threadItem } from "./harness.ts";

flow("Arbeidsflatevelgeren står stille fra tom chat til Studio, prosjekt og samtale", async (h) => {
  const { page } = h;
  const bar = page.locator(".topbar");
  const modes = bar.getByRole("group", { name: "Arbeidsflate", exact: true });
  const chat = modes.getByRole("button", { name: "Chat & Kode", exact: true });
  const studio = modes.getByRole("button", { name: "Studio", exact: true });
  const position = () => modes.evaluate((element) => element.getBoundingClientRect().left);
  const start = await position();
  assert.equal(await chat.getAttribute("aria-pressed"), "true");
  assert.equal(await bar.locator("nav.topbar-crumb, .topbar-thread-crumb").count(), 0);
  const project = await h.createProject("Arbeidsmappe med et langt navn");

  await studio.click();
  const landing = page.getByTestId("studio-landing");
  await landing.getByRole("heading", { name: "Utforsk og rediger filer side om side med agenten" }).waitFor();
  assert.equal(await studio.getAttribute("aria-pressed"), "true");
  assert.equal(await position(), start);
  await landing.getByRole("button", { name: project.name }).click();
  await page.getByTestId("studio-files").waitFor();
  await bar.getByTestId("topbar-project-picker").getByText(project.name, { exact: true }).waitFor();
  assert.equal(await position(), start);
  await chat.click();
  const thread = await h.createThread(project.id);
  await threadItem(page, thread.id).locator(".thread-text").click();
  await bar.getByTestId("topbar-title").getByText(thread.title, { exact: true }).waitFor();
  const crumb = bar.getByTestId("topbar-thread-crumb");
  assert.equal(await crumb.locator(".crumb-name").textContent(), project.name);
  assert.equal(await bar.locator(".topbar-crumb, .crumb-mode").count(), 0);
  assert.equal(await position(), start);

  // Both top bar layouts must keep their left edge with the sidebar closed, too.
  await bar.getByRole("button", { name: "Vis eller skjul sidefanen" }).click();
  await page.locator(".sidebar").waitFor({ state: "detached" });
  for (const layout of ["minimal", "full"]) {
    await h.api("PATCH", "/api/settings", { topbarLayout: layout });
    await page.locator(`.topbar[data-layout="${layout}"]`).waitFor();
    const closed = await position();
    await studio.click();
    await page.getByTestId("code-studio").waitFor();
    assert.equal(await position(), closed);
    await chat.click();
    assert.equal(await position(), closed);
    await pane(page, thread.id).waitFor();
  }

  await page.setViewportSize({ width: 420, height: 720 });
  const narrow = await position();
  await studio.locator(".mode-label").waitFor();
  await studio.click();
  assert.equal(await position(), narrow);
  await chat.click();
  assert.equal(await position(), narrow);
}, { groupByProject: false });

flow("Felles innboks åpner både chat og kode med trådens opprinnelige verktøy", async (h) => {
  const { page } = h;
  const project = await h.createProject("Verksted");
  const chat = await h.createThread(null);
  const code = await h.createThread(project.id);
  const list = page.getByTestId("sidebar-inbox-list");
  const row = (id: string) => list.locator(`[data-thread-item="${id}"] .thread-text`);
  const primary = page.locator(".topbar-mode").getByRole("button", { name: "Chat & Kode", exact: true });

  for (const thread of [code, chat]) {
    await row(chat.id).waitFor();
    await row(code.id).waitFor();
    await row(thread.id).click();
    const current = pane(page, thread.id);
    await current.waitFor();
    assert.equal(await primary.getAttribute("aria-pressed"), "true");
    assert.equal(await current.getByTestId("permission-button").isVisible(), thread.mode === "code");
  }
}, { groupByProject: false });
