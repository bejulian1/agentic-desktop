import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Project, ProjectScriptsSnapshot, Thread } from "../../shared/protocol.ts";
import { flow, threadItem, waitFor } from "./harness.ts";

flow("Omnibox opens files, controls scripts, hands off the current thread and previews sound", async h => {
  const { page } = h;
  const repo = path.join(h.projectDir, "repo");
  mkdirSync(repo);
  writeFileSync(path.join(repo, "palette-demo.ts"), "export const value = 42;\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", ...args], {
    env: { PATH: process.env.PATH, HOME: h.home, XDG_CONFIG_HOME: h.home, GIT_CONFIG_NOSYSTEM: "1" },
  });
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture");
  const project = await h.api<Project>("POST", "/api/projects", { name: "Demo", path: repo });
  const thread = await h.createThread(project.id);
  await h.api("PATCH", `/api/threads/${thread.id}`, { title: "Nordlys editor" });
  const scripts = `/api/projects/${project.id}/scripts`;
  await h.api("PUT", scripts, { scripts: [{ id: "watch", name: "Filvakt", command: "exec sleep 45", icon: "test" }] });
  const palette = page.getByRole("dialog", { name: "Kommandopalett" });
  const search = async (query: string) => {
    await page.keyboard.press("Control+k");
    await palette.getByRole("textbox").fill(query);
  };
  await search("nrdlys");
  await palette.getByRole("option", { name: /Nordlys editor/ }).click();
  await page.getByTestId("topbar-title").getByText("Nordlys editor").waitFor();
  await search("@palette-demo");
  await palette.getByRole("option", { name: /palette-demo\.ts/ }).waitFor();
  await page.keyboard.press("Enter");
  await page.locator('.tree-item.selected[data-path="palette-demo.ts"]').waitFor();
  await search("palette-demo.ts");
  await palette.getByRole("option", { name: /palette-demo\.ts/ }).waitFor();
  await page.keyboard.press("Escape");
  await search("Filvakt");
  await palette.getByRole("option", { name: /Kjør Filvakt/ }).click();
  await waitFor(async () => (await h.api<ProjectScriptsSnapshot>("GET", scripts)).runs.some(run => run.status === "running"), "script started");
  await search("");
  await palette.getByRole("group", { name: "Nylige handlinger" }).getByRole("option", { name: /Stopp Filvakt/ }).click();
  await waitFor(async () => !(await h.api<ProjectScriptsSnapshot>("GET", scripts)).runs.some(run => run.status === "running"), "script stopped");

  await search("ACP");
  await palette.getByRole("option", { name: "Bytt til ACP & Pi" }).click();
  await search("Direkte API");
  await palette.getByRole("option", { name: "Bytt til Direkte API" }).click();
  await search("Nordlys");
  await palette.getByRole("option", { name: /Nordlys editor/ }).click();
  await threadItem(page, thread.id).click({ button: "right" });
  await page.getByRole("menuitem", { name: /Flytt tråd til nytt Git-arbeidstre/ }).click();
  await page.getByRole("dialog", { name: "Flytt tråd til nytt Git-arbeidstre" }).waitFor();
  await page.keyboard.press("Escape");
  await search("worktree");
  await palette.getByRole("option", { name: /Flytt tråd/ }).click();
  const dialog = page.getByRole("dialog", { name: "Flytt tråd til nytt Git-arbeidstre" });
  assert.equal(await dialog.getByLabel("Nytt grennavn").inputValue(), "feature/nordlys-editor");
  await dialog.getByLabel("Ta med ucommittede endringer").check();
  assert.equal(await dialog.getByLabel("Kjør oppsettsskript").isChecked(), false);
  await dialog.getByRole("button", { name: "Flytt tråd", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  const moved = (await h.api<{ threads: Thread[] }>("GET", "/api/bootstrap")).threads.find(t => t.id === thread.id)!;
  assert.notEqual(moved.projectId, project.id);
  await page.getByTestId("topbar-thread-crumb").getByText(/feature\/nordlys-editor/).waitFor();

  await search("Innstillinger");
  await palette.getByRole("option", { name: "Innstillinger", exact: true }).click();
  await page.locator(".settings-nav").getByRole("button", { name: "Generelt", exact: true }).click();
  const sound = page.getByRole("group", { name: "Lydvarsler" });
  assert.equal(await sound.getByRole("button", { name: "Av" }).getAttribute("aria-pressed"), "true");
  await sound.getByRole("button", { name: "Dempet" }).click();
  await waitFor(async () => (await h.api("GET", "/api/bootstrap")).settings.soundChime === "subtle", "sound setting persisted");
  await page.evaluate(() => {
    const original = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      document.body.dataset.tones = String(Number(document.body.dataset.tones ?? 0) + 1);
      return original.call(this);
    };
  });
  await page.getByRole("button", { name: "Test lyd" }).click();
  const tones = () => page.locator("body").getAttribute("data-tones");
  await waitFor(async () => await tones() === "2", "two preview notes");
  await h.api("POST", `/api/threads/${thread.id}/messages`, { text: "", shell: "sleep 8.2" });
  await waitFor(async () => await tones() === "4", "attention chime while waiting for approval");
  const approval = (await h.events(thread.id)).map(row => row.event).find(event => event.type === "approval.requested");
  assert.ok(approval && approval.type === "approval.requested");
  await h.api("POST", `/api/approvals/${approval.approvalId}`, { decision: "allow" });
  await waitFor(async () => await tones() === "6", "completion chime for the long run", 15_000);
});
