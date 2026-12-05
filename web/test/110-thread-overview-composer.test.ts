import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Locator } from "playwright-core";
import { parseLinkedPr } from "../../shared/linked-pr.ts";
import { SIMPLE_WORKSPACE } from "../../shared/protocol.ts";
import { flow, pane, threadItem, waitFor } from "./harness.ts";

async function checkControls(form: Locator, code: boolean) {
  const rect = async (item: Locator) => {
    const box = await item.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0);
    return box;
  };
  const outer = await rect(form);
  const foot = await rect(form.locator(".composer-foot"));
  const triggers = form.locator(".composer-trigger");
  assert.deepEqual(await triggers.allTextContents(), ["/Kommandoer", "$Skills", "@Filer"]);
  for (const button of await triggers.all()) {
    const b = await rect(button);
    assert.ok(b.y + b.height <= foot.y && b.x >= outer.x && b.x + b.width <= outer.x + outer.width);
  }
  const controls = [form.getByTestId("model-button")];
  if (code) controls.push(form.getByTestId("permission-button"));
  controls.push(form.getByRole("button", { name: "Send", exact: true }));
  let edge = outer.x;
  for (const button of controls) {
    const b = await rect(button);
    assert.ok(b.x >= edge && b.x + b.width <= outer.x + outer.width && b.y >= foot.y);
    edge = b.x + b.width;
  }
}

flow("Trådoversikten følger fokus i Chat og Kode og viser repo, PR og underagenter", async h => {
  const { page } = h;
  execFileSync("git", ["init", "-q", "-b", "trunk", h.projectDir]);
  execFileSync("git", ["-C", h.projectDir, "remote", "add", "origin", "https://gitlab.com/example/workshop.git"]);
  const project = await h.createProject("Verksted");
  const chat = await h.createThread(null);
  const code = await h.createThread(project.id);
  await h.api("PATCH", `/api/threads/${code.id}`, { linkedPr: parseLinkedPr("https://gitlab.com/example/workshop/-/merge_requests/17") });
  const child = await h.api("POST", "/api/threads", { mode: "code", projectId: project.id, sideOf: code.id, title: "Sjekk dokumentasjon" });
  await h.api("PATCH", "/api/settings", SIMPLE_WORKSPACE);

  const bar = page.getByTestId("topbar-minimal");
  const details = bar.getByTestId("thread-details-button");
  const card = page.getByTestId("thread-details-card");
  const modes = page.locator(".topbar-mode");
  const left = () => modes.evaluate(el => el.getBoundingClientRect().left);
  const start = await left();
  for (const item of [chat, code]) {
    await threadItem(page, item.id).getByText(item.title, { exact: true }).click();
    await pane(page, item.id).waitFor();
    const panes = bar.getByRole("group", { name: "Ruter" });
    await panes.getByRole("button", { name: "Del nedover" }).waitFor();
    await panes.getByRole("button", { name: "Del til høyre" }).click();
    await waitFor(async () => await page.locator(".pane-inner").count() === 2, "to ruter");
    assert.equal(await left(), start);
    await panes.getByRole("button", { name: "Lukk ruten" }).click();
    await pane(page, item.id).waitFor();
    await details.click();
    await card.getByRole("heading", { name: "Trådoversikt" }).waitFor();
    await card.getByTestId("details-model").locator(".provider-glyph").waitFor();
    if (item.mode === "chat") {
      await card.getByText("Chat uten prosjekt").waitFor();
      await card.getByRole("button", { name: "Åpne mappe…" }).waitFor();
      assert.equal(await card.locator('[data-group="git"]').count(), 0);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+Shift+D");
      await card.waitFor();
      await page.keyboard.press("Escape");
    } else {
      await details.locator(".details-indicator").waitFor();
      await card.getByTestId("details-repo").getByText("example/workshop").waitFor();
      await card.getByTestId("details-repo").getByText("GitLab").waitFor();
      await card.getByTestId("details-linked-pr").getByText("#17").waitFor();
      await card.getByTestId("details-agent").getByText("Sjekk dokumentasjon").waitFor();
      await h.api("POST", `/api/threads/${child.id}/messages`, { text: "godkjenning" });
      await details.locator(".details-indicator.running").waitFor();
      await card.getByTestId("details-agent").locator('.thread-dot:is([data-state="running"], [data-state="waiting"])').waitFor();
      await card.getByRole("button", { name: "Agenter", exact: true }).click();
      await page.getByTestId("agents-panel").waitFor();
      await details.click();
      await card.getByTestId("details-linked-pr").click();
      const linked = page.getByTestId("linked-pull-requests-panel");
      await linked.getByText("example/workshop #17").waitFor();
      await h.api("PATCH", `/api/threads/${code.id}`, { linkedPr: { repo: "example/workshop", number: 21 } });
      await linked.getByText("example/workshop #21").waitFor();
      await linked.getByText("Koble til GitHub i Innstillinger for å se pull requests og issues.").waitFor();
    }
    assert.equal(await left(), start);
  }
  const chatProject = await h.api("POST", "/api/chat-projects", { name: "Notatbok" });
  const groupedChat = await h.api("POST", "/api/threads", { mode: "chat", chatProjectId: chatProject.id, title: "Planlegging" });
  await threadItem(page, groupedChat.id).getByText("Planlegging").click();
  await details.click();
  await card.getByText("Notatbok", { exact: true }).waitFor();
  assert.equal(await card.getByTestId("details-repo").count(), 0);
  await page.keyboard.press("Escape");
  await modes.getByRole("button", { name: "Studio" }).click();
  assert.equal(await left(), start);
  assert.equal(await details.count(), 0);
}, { groupByProject: false, viewport: { width: 1280, height: 800 } });

flow("Meldingsfeltets kommandoknapper åpner riktig liste og lar kontrollraden stå fri", async h => {
  const { page } = h;
  writeFileSync(path.join(h.projectDir, "notater.txt"), "Hei");
  const project = await h.createProject("Verksted");
  const code = await h.createThread(project.id);
  const form = page.locator(".pane-inner.focused form.composer");
  const input = form.getByRole("textbox", { name: "Melding" });
  const list = form.getByRole("listbox");
  const trigger = (id: string) => form.getByTestId(`composer-trigger-${id}`);

  for (const inProject of [false, true]) {
    if (inProject) {
      await threadItem(page, code.id).getByText(code.title, { exact: true }).click();
      await pane(page, code.id).waitFor();
    }
    await input.fill("Utkast");
    await trigger("command").click();
    await list.getByRole("option").first().waitFor();
    assert.equal(await input.inputValue(), "/ Utkast");
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await trigger("skill").click();
    await list.getByRole("option").filter({ hasText: /\$/ }).first().waitFor();
    assert.equal(await input.inputValue(), "$ Utkast");
    await input.press("Escape");
    await input.fill("");
    await trigger("mention").click();
    if (inProject) {
      await list.getByRole("option", { name: "notater.txt" }).waitFor();
      await input.press("Escape");
    } else {
      await page.getByText("Velg et prosjekt for å referere til filer med @", { exact: true }).waitFor();
      assert.equal(await input.inputValue(), "");
    }
    for (const style of ["standard", "large"]) {
      await h.api("PATCH", "/api/settings", { composerStyle: style });
      await waitFor(async () => await form.evaluate(el => el.classList.contains("composer-large")) === (style === "large"), "meldingsfelt-stil");
      await checkControls(form, inProject);
    }
    if (inProject) {
      const panel = page.locator(".topbar .panel-toggle");
      if (await panel.getAttribute("aria-pressed") !== "true") await panel.click();
      await page.locator(".right-panel").waitFor();
      await checkControls(form, true);
      await panel.click();
      await page.locator(".right-panel").waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 760, height: 720 });
      await checkControls(form, true);
    }
  }
}, { groupByProject: false, viewport: { width: 1280, height: 800 } });
