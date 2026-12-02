import assert from "node:assert/strict";
import { hostname } from "node:os";
import { flow, waitFor } from "./harness.ts";

flow("ACP settings: sixteen destinations, live search, persisted controls and Direct API", async (h) => {
  const { page } = h;
  await h.api("PATCH", "/api/settings", { workspaceKind: "acp", workspaceChosen: true, showStartScreenOnLaunch: false });
  await h.reload();
  // The chip above the field names the machine, as the sidebar does.
  await page.getByTestId("host-chip").getByText(hostname(), { exact: true }).waitFor();
  await page.getByTestId("settings-gear").click();
  const settings = page.getByTestId("acp-settings");
  const nav = settings.locator(".acp-shell-navigation");
  await nav.waitFor();
  assert.deepEqual(await nav.locator(".acp-shell-group-title").allTextContents(), ["Agenter", "Arbeidsflate", "Kode & integrasjoner", "System"]);
  const ids = ["drivers", "runtime", "usage", "permissions", "general", "appearance", "projects", "shortcuts", "git", "diffs", "github", "mcp", "browser", "updates", "storage", "about"];
  assert.equal(await nav.locator(".acp-shell-tab").count(), ids.length);
  const icons = await nav.locator(".acp-shell-tab > svg").evaluateAll((nodes) => nodes.map((node) => node.innerHTML));
  assert.equal(new Set(icons).size, ids.length, "every tab has its own icon");
  for (const id of ids) {
    await nav.locator(`[data-acp-tab="${id}"]`).click();
    assert.equal(await nav.locator('[aria-current="page"]').getAttribute("data-acp-tab"), id);
    await settings.locator(".settings-content").waitFor();
  }
  const search = settings.getByRole("combobox", { name: "Søk i innstillinger" });
  for (const [query, id] of [["telemetri", "runtime"], ["lyd", "general"], ["mcp", "mcp"], ["sjekkpunkt", "runtime"]]) {
    await settings.locator(".acp-shell-body").focus();
    await page.keyboard.press("/");
    assert.ok(await search.evaluate(element => element === document.activeElement));
    await search.fill(query);
    await settings.getByRole("option").first().waitFor();
    await page.keyboard.press("Enter");
    assert.equal(await nav.locator('[aria-current="page"]').getAttribute("data-acp-tab"), id);
  }
  await nav.locator('[data-acp-tab="runtime"]').click();
  await settings.getByRole("heading", { name: "Kjøring & økter", exact: true }).waitFor();
  for (const label of ["Hold maskinen våken under kjøring", "Begrens harness-telemetri"]) await settings.getByRole("switch", { name: label, exact: true }).check();
  const card = settings.locator("details").filter({ hasText: "Codex" }).first();
  await card.locator("summary").click();
  await card.getByLabel(/^Egendefinert binærsti \/ kommando/).fill("acp-test-command");
  await card.getByRole("button", { name: "Lagre", exact: true }).click();
  await nav.locator('[data-acp-tab="general"]').click();
  await settings.getByRole("switch", { name: "Varsle ved spørsmål", exact: true }).uncheck();
  await settings.getByRole("switch", { name: "Varsle når ferdig", exact: true }).uncheck();
  await settings.getByRole("switch", { name: "Skjul trådtitler i systemvarsler", exact: true }).check();
  await waitFor(async () => {
    const { settings: saved } = await h.api("GET", "/api/bootstrap");
    return saved.acpKeepAwakeWhileRunning && saved.acpDisableHarnessTelemetry && saved.hideNotificationTitle && saved.notifyOnQuestion === false && saved.notifyOnDone === false && saved.acpDriverOverrides?.["acp:codex"]?.command === "acp-test-command";
  }, "settings persisted");
  await h.reload();
  await page.getByTestId("settings-gear").click();
  await nav.locator('[data-acp-tab="general"]').click();
  assert.equal(await settings.getByRole("switch", { name: "Varsle ved spørsmål", exact: true }).isChecked(), false);
  assert.ok(await settings.getByRole("switch", { name: "Skjul trådtitler i systemvarsler", exact: true }).isChecked());
  await settings.getByRole("button", { name: "Bytt til Direkte API", exact: true }).click();
  await page.getByTestId("settings-gear").click();
  const directNav = page.locator(".settings-nav");
  await directNav.getByRole("button", { name: "Modeller og leverandører", exact: true }).click();
  await page.getByRole("heading", { name: "Modeller og leverandører", exact: true }).waitFor();
  await directNav.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("heading", { name: "Chat", exact: true }).waitFor();
  assert.equal(await page.getByTestId("acp-settings").count(), 0);
});
