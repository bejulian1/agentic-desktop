// v1.6: the sidebar opens as the Inbox across projects, with «Arbeider» and «Ferdig» docked at
// the bottom, a project filter, a foot of icons, and the two choices in Innstillinger → Utseende.
// The model menu has the provider rail at the left and Tenkeinnsats at the right, and a started
// Kode thread has one quiet line under the message field.
import assert from "node:assert/strict";
import { flow, pane, send, threadItem } from "./harness.ts";

flow("Innboks: én liste på tvers av prosjekter, Arbeider og Ferdig nederst, filter og innstillinger", async (h) => {
  const { page } = h;
  const project = await h.createProject("Demo");
  const first = await h.createThread(project.id);
  const second = await h.createThread(project.id);
  const sidebar = page.locator(".sidebar");
  await page.locator(".home-actions").getByRole("button", { name: "Velg prosjekt" }).click();
  await page.getByRole("menuitem", { name: "Demo", exact: true }).click();

  // The calm head: search and the project filter, and no mode switch in the sidebar (it is in the top bar).
  await sidebar.getByTestId("sidebar-inbox-head").getByRole("searchbox", { name: "Søk i tråder" }).waitFor();
  await sidebar.getByTestId("sidebar-project-filter").getByText("Alle prosjekter", { exact: true }).waitFor();
  assert.equal(await sidebar.locator(".mode-switch").count(), 0);
  assert.equal(await sidebar.getByTestId("sidebar-views").count(), 0, "no view switch in the Inbox");

  // Three lines: the project on top, then the title.
  const row = threadItem(page, first.id);
  await row.locator(".t3-top .thread-where-name", { hasText: "Demo" }).waitFor();
  await row.locator(".t3-title .thread-title", { hasText: first.title }).waitFor();
  const top = (await row.locator(".t3-top").boundingBox())!;
  const title = (await row.locator(".t3-title").boundingBox())!;
  assert.ok(top.y + top.height <= title.y + 0.5, "the project stands above the title");

  // An archived thread goes to «Ferdig», folded until it is opened, as a single muted line.
  await h.api("PATCH", `/api/threads/${second.id}`, { archived: true });
  const settled = sidebar.getByTestId("sidebar-dock-settled");
  await settled.locator(".t3-dock-count", { hasText: "1" }).waitFor();
  assert.equal(await threadItem(page, second.id).count(), 0, "Ferdig starts folded");
  await settled.locator(".t3-dock-head").click();
  const settledRow = threadItem(page, second.id);
  await settledRow.waitFor();
  assert.equal(await settledRow.getAttribute("data-variant"), "settled");
  const line = (await settledRow.boundingBox())!;
  assert.ok(line.height < 36, `one line (${line.height})`);
  const listBox = (await sidebar.getByTestId("sidebar-inbox-list").boundingBox())!;
  assert.ok(line.y > listBox.y + listBox.height - 0.5, "Ferdig is under the list");

  // The filter: a place without threads empties the list and the dock; «Alle prosjekter» brings them back.
  await sidebar.getByTestId("sidebar-project-filter").click();
  await page.locator(".sidebar-filter-menu").getByRole("menuitemradio", { name: "Denne datamaskinen", exact: true }).click();
  await sidebar.getByTestId("sidebar-inbox-list").getByText("Ingen tråder her").waitFor();
  assert.equal(await sidebar.getByTestId("sidebar-dock").count(), 0);
  await sidebar.getByTestId("sidebar-project-filter").click();
  await page.locator(".sidebar-filter-menu").getByRole("menuitemradio", { name: "Alle prosjekter" }).click();
  await row.waitFor();

  // A running thread moves to «Arbeider» with a live «Jobber» mark.
  await row.locator(".thread-text").click();
  await pane(page, first.id).waitFor();
  await send(page, "Skriv et langt svar");
  const working = sidebar.getByTestId("sidebar-dock-working");
  await working.locator(`[data-thread-item="${first.id}"] [data-testid="thread-working"]`).getByText(/^Jobber \d+s$/).waitFor();
  assert.equal(await sidebar.getByTestId("sidebar-inbox-list").locator(`[data-thread-item="${first.id}"]`).count(), 0);

  // The two choices are in Innstillinger → Utseende. Off: the running thread stays in the list.
  await sidebar.getByTestId("settings-gear").click();
  await page.getByRole("button", { name: "Utseende", exact: true }).click();
  const separate = page.getByRole("switch", { name: "Flytt aktive tråder til «Arbeider»-seksjonen" });
  const grouped = page.getByRole("switch", { name: "Grupper tråder etter prosjekt" });
  assert.equal(await separate.isChecked(), true);
  assert.equal(await grouped.isChecked(), false);
  await separate.click();
  await sidebar.getByTestId("sidebar-inbox-list").locator(`[data-thread-item="${first.id}"] [data-testid="thread-working"]`).waitFor();
  assert.equal(await working.count(), 0);

  // On: the classic sidebar grouped by project, at once.
  await grouped.click();
  await sidebar.locator('.group[data-project="Demo"]').waitFor();
  assert.equal(await sidebar.getByTestId("sidebar-inbox-head").count(), 0);
  await page.keyboard.press("Escape");
  // The choice outlives a reload (saved on the server, and in this browser for a server that does not know it yet).
  await h.reload();
  await sidebar.locator('.group[data-project="Demo"]').waitFor();
  assert.equal(await sidebar.getByTestId("sidebar-inbox-head").count(), 0);
}, { groupByProject: false, mockDelayMs: 250 });

flow("Modellvelgeren: leverandørskinne, Alt+tall og Tenkeinnsats til høyre; linjen under feltet i Kode", async (h) => {
  const { page } = h;
  const provider = await h.api<{ id: string }>("POST", "/api/providers", { kind: "openai-compatible", name: "Skinne test", baseUrl: "http://127.0.0.1:9/v1" });
  await h.api("POST", "/api/models", { providerId: provider.id, name: "Alfa", model: "alfa", contextWindow: 100000 });
  await h.api("POST", "/api/models", { providerId: provider.id, name: "Beta", model: "beta", contextWindow: 100000 });
  const button = page.getByTestId("model-button");
  await button.click();
  const menu = page.getByTestId("model-menu");
  const rail = menu.locator(".model-providers");
  await rail.getByRole("button", { name: "Favoritter" }).waitFor();
  await rail.getByRole("button", { name: "Skinne test" }).click();
  await rail.getByRole("button", { name: "Skinne test", pressed: true }).waitFor();
  const columns = await menu.evaluate((el) => [".model-providers", ".model-middle", ".model-extra"].map((selector) => el.querySelector(selector)!.getBoundingClientRect().left));
  assert.ok(columns[0] < columns[1] && columns[1] < columns[2], "rail, models, settings");
  const options = menu.getByRole("option");
  await options.filter({ hasText: "Beta" }).locator(".model-shortcut").getByText(/2$/).waitFor();
  await page.getByRole("combobox", { name: "Søk etter modeller" }).press("Alt+2");
  await menu.waitFor({ state: "detached" });
  await button.getByText("Beta", { exact: true }).waitFor();

  // In Kode, once the thread has started, one line under the field says where and which branch.
  const project = await h.createProject("Demo");
  const thread = await h.createThread(project.id);
  await page.locator(".home-actions").getByRole("button", { name: "Velg prosjekt" }).click();
  await page.getByRole("menuitem", { name: "Demo", exact: true }).click();
  await threadItem(page, thread.id).locator(".thread-text").click();
  const strip = page.getByTestId("composer-strip");
  await strip.getByText("Gjeldende mappe").waitFor();
  assert.equal(await strip.getByText("Be om godkjenning").count(), 0, "the permission is in the field, not repeated under it");
  await page.getByTestId("permission-button").getByText("Be om godkjenning").waitFor();
  const field = (await page.locator(".pane-inner.focused form.composer, .solo .pane-inner form.composer").first().boundingBox())!;
  const under = (await strip.boundingBox())!;
  assert.ok(under.y >= field.y + field.height - 0.5, "the line is under the field");
}, { groupByProject: false });
