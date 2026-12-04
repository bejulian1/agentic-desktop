import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ProjectScriptsSnapshot, UpdateItemStatus } from "../../shared/protocol.ts";
import { flow, openProject, waitFor } from "./harness.ts";

flow("Skript kan redigeres og kjøres fra topplinjen", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, ".agentic"));
  writeFileSync(path.join(h.projectDir, ".agentic", "scripts.json"), JSON.stringify({
    scripts: [{ id: "setup", name: "Oppsett", command: "true", icon: "configure", runOnWorktreeCreate: true }],
  }));
  writeFileSync(path.join(h.projectDir, "package.json"), JSON.stringify({ scripts: { lint: "true" } }));
  const project = await openProject(h, "Skriptprosjekt");

  await page.locator('.group[data-project="Skriptprosjekt"] .group-head').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rediger prosjekt…" }).click();
  const dialog = page.getByRole("dialog", { name: "Rediger prosjekt" });
  await dialog.getByRole("tab", { name: "Skript", exact: true }).click();
  await dialog.getByRole("button", { name: "Legg til skript" }).waitFor();
  // Loading the scripts must not take the dialog out of the top layer.
  assert.equal(await dialog.evaluate((element) => element.matches(":modal")), true);
  await dialog.getByRole("combobox", { name: "Legg til fra forslag" }).selectOption({ label: "npm run lint" });
  await dialog.getByRole("button", { name: "Legg til skript" }).click();
  // Lagre points at the unfinished script instead of sending it.
  await dialog.getByRole("button", { name: "Lagre", exact: true }).click();
  await dialog.getByRole("alert").filter({ hasText: "Skriptet mangler navn." }).waitFor();
  assert.equal(await dialog.getByRole("textbox", { name: "Navn", exact: true }).getAttribute("aria-invalid"), "true");
  await dialog.getByRole("textbox", { name: "Navn", exact: true }).fill("Lang jobb");
  await dialog.getByRole("textbox", { name: "Kommando", exact: true }).fill("echo script-ui-output; exec sleep 30");
  await dialog.getByRole("combobox", { name: "Ikon", exact: true }).selectOption("debug");
  await dialog.getByRole("checkbox", { name: "Stopp når siste tråd ferdigstilles" }).check();
  await dialog.locator(".project-script-card").nth(1).getByRole("button", { name: "Flytt opp" }).click();
  await dialog.getByText(".agentic/scripts.json").click();
  await dialog.getByText("Oppsett", { exact: true }).waitFor();
  await dialog.getByRole("checkbox", { name: /Tillat automatisk kjøring/ }).check();
  await dialog.getByRole("button", { name: "Lagre", exact: true }).click();
  await dialog.waitFor({ state: "detached" });

  const snapshot = await h.api<ProjectScriptsSnapshot>("GET", `/api/projects/${project.id}/scripts`);
  assert.deepEqual(snapshot.scripts.map((s) => s.name), ["Lang jobb", "lint", "Oppsett"]);
  assert.equal(snapshot.scripts[0].icon, "debug");
  assert.equal(snapshot.scripts[0].stopOnSettle, true);
  assert.ok(snapshot.repo && "trusted" in snapshot.repo && snapshot.repo.trusted);

  await page.locator(".topbar").getByRole("button", { name: "Skript", exact: true }).click();
  await page.getByRole("button", { name: "Kjør Lang jobb" }).click();
  await page.getByTestId("script-running-dot").waitFor();
  await page.getByTestId("terminal-drawer").getByTestId("terminal-drawer-tab").filter({ hasText: "Lang jobb" }).waitFor();
  await page.getByTestId("drawer-terminal").locator(".xterm-rows").getByText("script-ui-output", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Stopp Lang jobb" }).click();
  await page.getByTestId("script-running-dot").waitFor({ state: "detached" });
});

flow("Et skript fra repoet som ikke er godkjent, viser kommandoen før det kjøres", async (h) => {
  const { page } = h;
  mkdirSync(path.join(h.projectDir, ".agentic"));
  writeFileSync(path.join(h.projectDir, ".agentic", "scripts.json"), JSON.stringify({
    scripts: [{ id: "setup", name: "Oppsett", command: "echo repo-script-ran", icon: "configure" }],
  }));
  const project = await openProject(h, "Repoprosjekt");
  await page.locator(".topbar").getByRole("button", { name: "Skript", exact: true }).click();
  await page.locator(".script-runner-row").filter({ hasText: "Oppsett" }).getByText("Ikke godkjent").waitFor();
  await page.getByRole("button", { name: "Kjør Oppsett" }).click();
  const confirm = page.getByRole("dialog", { name: "Kjøre et skript som ikke er godkjent?" });
  await confirm.getByText("echo repo-script-ran", { exact: true }).waitFor();
  await confirm.getByRole("button", { name: "Avbryt" }).click();
  await confirm.waitFor({ state: "detached" });
  const snapshot = await h.api<ProjectScriptsSnapshot>("GET", `/api/projects/${project.id}/scripts`);
  assert.deepEqual(snapshot.runs, []);
});

flow("Generelt viser sjekkstatus, utgivelsesnotater og SHA-256", async (h) => {
  const { page } = h;
  const checksum = "f".repeat(64);
  let checked = false;
  await page.route("**/api/updates/check", async (route) => {
    assert.equal(route.request().method(), "POST");
    assert.deepEqual(route.request().postDataJSON(), { force: true, ids: ["agentic-desktop"] });
    checked = true;
    const items: UpdateItemStatus[] = [{
      id: "agentic-desktop", kind: "app", name: "Agentic Desktop", installedVersion: "1.4.0", latestVersion: "1.9.0",
      updateAvailable: true, status: "available", canAutoUpdate: false, checkedAt: Date.now(),
      releaseUrl: "https://github.com/example/app/releases/tag/v1.9.0", releaseNotes: "En ny forbedring.",
      assets: [{ name: "Agentic.AppImage", url: "https://github.com/example/app/releases/download/v1.9.0/Agentic.AppImage", sha256: checksum }],
    }];
    await route.fulfill({ json: items });
  });
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "Generelt", exact: true }).click();
  await page.getByText(/v\d+\.\d+\.\d+ \(bygg \d+\)/).first().waitFor();
  const startup = page.getByRole("switch", { name: "Sjekk for oppdateringer ved oppstart" });
  assert.equal(await startup.isChecked(), false);
  await page.getByRole("button", { name: "Sjekk for oppdateringer" }).click();
  await page.getByText("Ny versjon tilgjengelig", { exact: true }).waitFor();
  assert.equal(checked, true);
  await page.getByText(/^Sist sjekket /).waitFor();
  await page.getByText("Utgivelsesnotater for 1.9.0").click();
  await page.getByText("En ny forbedring.").waitFor();
  await page.getByText(checksum, { exact: true }).waitFor();
  assert.match(await page.getByRole("link", { name: "Agentic.AppImage" }).getAttribute("href") ?? "", /\.AppImage$/);
  await startup.check();
  await waitFor(async () => (await h.api("GET", "/api/bootstrap")).settings.checkUpdatesOnStartup === true, "oppstartssjekk er lagret");
}, { env: { PATH: "", AGENTIC_UPDATE_API_URL: "http://127.0.0.1:1/latest" } });
