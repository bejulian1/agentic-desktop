import assert from "node:assert/strict";
import { flow, pane, threadItem } from "./harness.ts";

flow("flat inbox opens either thread type and keeps its selected project", async (h) => {
  const { page } = h;
  const project = await h.createProject("Workbench");
  const code = await h.createThread(project.id);
  const chatProject = await h.api("POST", "/api/chat-projects", { name: "Notebook" });
  const chat = await h.api("POST", "/api/threads", { mode: "chat", chatProjectId: chatProject.id, title: "Chat notes" });
  const list = page.getByTestId("sidebar-inbox-list");
  const codeRow = threadItem(page, code.id);
  const chatRow = threadItem(page, chat.id);
  await list.locator(`[data-thread-item="${code.id}"]`).waitFor();
  await list.locator(`[data-thread-item="${chat.id}"]`).waitFor();
  const dimensions = await codeRow.evaluate((row) => {
    const style = (selector: string) => getComputedStyle(row.querySelector(selector)!);
    return {
      title: style(".thread-title").fontSize, weight: style(".thread-title").fontWeight,
      project: style(".thread-where").fontSize, time: style(".thread-time").fontSize,
      glyph: style(".thread-provider svg").width, projectIcon: style(".thread-where svg").width,
      padding: getComputedStyle(row).padding, margin: getComputedStyle(row).margin,
    };
  });
  assert.deepEqual(dimensions, { title: "13.5px", weight: "500", project: "12px", time: "11.5px", glyph: "15px", projectIcon: "14px", padding: "8px 10px", margin: "2px 6px" });
  const head = page.getByTestId("sidebar-inbox-head");
  for (const control of [head.locator("label"), head.getByRole("button"), page.getByTestId("sidebar-project-filter")]) {
    assert.equal((await control.boundingBox())!.height, 32);
  }

  const filter = page.getByTestId("sidebar-project-filter");
  const menu = page.locator(".sidebar-filter-menu");
  await filter.click();
  await menu.getByRole("menuitemradio", { name: chatProject.name }).waitFor();
  await menu.getByRole("menuitemradio", { name: project.name }).click();
  await chatRow.waitFor({ state: "detached" });
  await codeRow.locator(".thread-text").click();
  await pane(page, code.id).waitFor();
  await filter.getByText(project.name).waitFor();
  assert.equal(await codeRow.locator(".thread-title").evaluate((el) => getComputedStyle(el).fontWeight), "600");
  await h.reload();
  await filter.getByText(project.name).waitFor();
  await filter.click();
  await menu.getByRole("menuitemradio", { name: chatProject.name }).click();
  await codeRow.waitFor({ state: "detached" });
  await chatRow.locator(".thread-text").click();
  await pane(page, chat.id).waitFor();
  await filter.getByText(chatProject.name).waitFor();

  // Upgrade a v1.6.0 browser that had different project filters for Chat and Kode.
  await page.evaluate(({ chatId, codeId }) => {
    localStorage.setItem("ad-sidebar-project-filter", JSON.stringify({ chat: `project:${chatId}`, code: `project:${codeId}` }));
  }, { chatId: chatProject.id, codeId: project.id });
  await h.reload();
  await filter.getByText(chatProject.name).waitFor();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("ad-sidebar-project-filter")!)), {
    inbox: { mode: "chat", project: `project:${chatProject.id}` },
  });
}, { groupByProject: false });

flow("custom provider badges match the selected model chip and the rail only scrolls vertically", async (h) => {
  const { page } = h;
  for (let i = 0; i < 12; i++) {
    await h.api("POST", "/api/providers", { kind: "openai-compatible", name: `Endpoint ${i}`, baseUrl: `https://endpoint-${i}.invalid/v1` });
  }
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "abliteration.ai", baseUrl: "https://api.abliteration.invalid/v1" });
  const abModel = await h.api("POST", "/api/models", { providerId: provider.id, model: "abliterated-large", name: "Abliterated Large", contextWindow: 100000 });
  await h.api("POST", "/api/models", { providerId: provider.id, model: "kimi-k2", name: "Kimi", contextWindow: 100000 });
  const chip = page.getByTestId("model-button");
  await chip.click();
  const menu = page.getByTestId("model-menu");
  const tab = menu.getByRole("button", { name: "abliteration.ai", exact: true });
  await tab.click();
  assert.equal(await tab.locator("svg text").textContent(), "AB");
  for (const width of [1280, 540]) {
    await page.setViewportSize({ width, height: 650 });
    const rail = await menu.locator(".model-provider-list").evaluate((el) => ({
      x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight,
      overflowX: getComputedStyle(el).overflowX, overflowY: getComputedStyle(el).overflowY,
    }));
    assert.equal(rail.x, 0);
    assert.ok(rail.y > 0);
    assert.equal(rail.overflowX, "hidden");
    assert.equal(rail.overflowY, "auto");
  }
  await menu.getByRole("option").filter({ hasText: "Kimi" }).locator('[data-brand="moonshot"]').waitFor();
  const unknown = menu.getByRole("option").filter({ hasText: "Abliterated Large" });
  assert.equal(await unknown.locator("svg text").textContent(), "AB");
  const color = await tab.locator("svg rect").getAttribute("fill");
  assert.equal(await unknown.locator("svg rect").getAttribute("fill"), color);
  await unknown.click();
  await chip.getByText("Abliterated Large").waitFor();
  assert.equal(await chip.locator("svg text").textContent(), "AB");
  assert.equal(await chip.locator("svg rect").getAttribute("fill"), color);

  // The top-bar crumb and sidebar row must show the same AB badge, never generic AP.
  await page.setViewportSize({ width: 1280, height: 800 });
  const project = await h.createProject("BadgeCheck");
  const thread = await h.api("POST", "/api/threads", { mode: "code", projectId: project.id, title: "Badge check", modelId: abModel.id });
  await threadItem(page, thread.id).locator(".thread-text").click();
  await pane(page, thread.id).waitFor();
  const crumbBadge = page.getByTestId("topbar-thread-crumb").locator(".topbar-api-provider svg");
  assert.equal(await crumbBadge.locator("text").textContent(), "AB");
  assert.equal(await crumbBadge.locator("rect").getAttribute("fill"), color);
}, { groupByProject: false });

flow("grouped sidebar exposes both Kode and Chat, and Studio stays open when switching Kode threads", async (h) => {
  const { page } = h;
  const project = await h.createProject("StudioProj");
  const codeA = await h.api("POST", "/api/threads", { mode: "code", projectId: project.id, title: "Kode A" });
  const codeB = await h.api("POST", "/api/threads", { mode: "code", projectId: project.id, title: "Kode B" });
  const chat = await h.api("POST", "/api/threads", { mode: "chat", title: "Chat C" });

  // Open Chat first in grouped sidebar: Kode project and Chat thread must both be visible.
  await threadItem(page, chat.id).locator(".thread-text").click();
  await pane(page, chat.id).waitFor();
  await page.locator(".sidebar").getByText("StudioProj").waitFor();
  await threadItem(page, codeA.id).locator(".thread-text").click();
  await pane(page, codeA.id).waitFor();
  // Switching back to Kode keeps Chat threads visible in grouped sidebar too.
  await threadItem(page, chat.id).waitFor();

  // Open Studio and switch to Kode B from the sidebar without exiting Studio.
  await page.locator(".topbar-mode").getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByTestId("code-studio").waitFor();
  await threadItem(page, codeB.id).locator(".thread-text").click();
  await page.getByTestId("code-studio").waitFor();
  assert.equal(await page.locator(".topbar-mode").getByRole("button", { name: "Studio", exact: true }).getAttribute("aria-pressed"), "true");
}, { groupByProject: true });
