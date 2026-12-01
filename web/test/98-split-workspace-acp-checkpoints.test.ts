import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Bootstrap, DriverAuthState, Thread, TurnCheckpoint } from "../../shared/protocol.ts";
import type { AgentDriver, DriverTurnRequest } from "../../server/src/drivers/types.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, openTool, pane, ROOT, send, threadItem, waitFor, watchErrors } from "./harness.ts";

function testDriver(id: string, name: string, authState: DriverAuthState, startTurn: AgentDriver["startTurn"]): AgentDriver {
  const capabilities = { streaming: true, thinking: true, planMode: true, steer: false, resumeSession: true, mcpForwarding: false, multiModel: true };
  return {
    id, name, kind: "acp", capabilities, startTurn,
    async discover() {
      return {
        id, name, kind: "acp", capabilities, authState, installed: authState !== "not-installed", checkedAt: Date.now(),
        command: "acp-fixture", models: authState === "ready" ? [{ id: "fixture-model", name: "Fixture Model", reasoningSteps: ["high"] }] : [],
      };
    },
    close() {},
  };
}

test("separate workspaces, ACP agent setup and model selection, and live checkpoint rewind", { timeout: 120_000 }, async (context) => {
  const folder = tempDir(context, "ad-ui-acp-project-");
  const home = tempDir(context, "ad-ui-acp-home-");
  const webDist = process.env.AD_WEB_DIST ?? path.join(ROOT, "web/dist");
  assert.ok(existsSync(path.join(webDist, "build-info.json")), "Build the web UI first");
  const h = await startHarness(context, { webDist, homeDir: home });
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  execFileSync("git", ["-C", folder, "init", "-q", "-b", "main"], {
    env: { ...gitEnv, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
  });
  const file = path.join(folder, "working.txt");
  const added = path.join(folder, "new.txt");
  writeFileSync(file, "before checkpoint\n");
  const project = await h.project(folder);
  const direct = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, title: "Direct API fixture" });
  const started = Promise.withResolvers<DriverTurnRequest>();
  const finish = Promise.withResolvers<void>();
  // The fixtures stand in for the built-in adapters of the same ids.
  for (const id of ["acp:codex", "acp:gemini"]) await h.app.drivers.unregister(id);
  h.app.drivers.register(testDriver("acp:codex", "Codex fixture", "ready", async (request, sink, signal) => {
    writeFileSync(file, "after checkpoint\n");
    writeFileSync(added, "new file\n");
    started.resolve(request);
    await Promise.race([finish.promise, new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
    sink.onTextDelta("Fixture response.");
    return {};
  }));
  h.app.drivers.register(testDriver("acp:gemini", "Gemini fixture", "not-installed", async () => ({})));

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ locale: "nb-NO", viewport: { width: 1480, height: 900 } });
    watchErrors(page, errors);
    await page.goto(h.app.link);
    await page.locator('[data-testid="connection"][data-state="online"]').waitFor({ state: "attached" });
    const sidebar = page.locator(".sidebar");
    const modes = sidebar.getByRole("group", { name: "Modus" });
    await modes.waitFor();
    assert.equal(await page.getByRole("heading", { name: "Velg arbeidsflate" }).count(), 0);
    await modes.getByRole("button", { name: "Kode", exact: true }).click();
    await threadItem(page, direct.id).waitFor();

    const switcher = page.getByTestId("workspace-switcher");
    await switcher.click();
    assert.equal(await page.getByRole("menuitemradio", { name: "Direkte API", exact: true }).getAttribute("aria-checked"), "true");
    assert.equal(await page.getByRole("menuitemradio", { name: "ACP & Pi", exact: true }).getAttribute("aria-checked"), "false");
    await page.getByRole("menuitem", { name: "Startskjerm", exact: true }).click();
    await page.getByRole("heading", { name: "Direkte API", exact: true }).waitFor();
    await page.getByRole("heading", { name: "Agent-kontrollplan (ACP & Pi)", exact: true }).waitFor();
    assert.equal(await page.locator('.workspace-card[aria-current="true"]').getByRole("heading").textContent(), "Direkte API");
    // The launch preference is saved when it changes, so leaving without choosing keeps it.
    const launch = page.getByRole("checkbox", { name: "Vis denne startskjermen ved oppstart" });
    await launch.check();
    await page.getByRole("button", { name: "Tilbake til appen" }).click();
    await waitFor(() => h.app.store.settings().showStartScreenOnLaunch === true, "launch preference saved without choosing");
    assert.equal(h.app.store.settings().workspaceKind, "api");
    assert.equal(h.app.store.settings().workspaceChosen, false);
    await switcher.click();
    await page.getByRole("menuitem", { name: "Startskjerm", exact: true }).click();
    assert.ok(await launch.isChecked());
    await launch.uncheck();
    await waitFor(() => h.app.store.settings().showStartScreenOnLaunch === false, "launch preference cleared");
    await h.api("POST", "/api/drivers/discover");
    await page.locator(".workspace-driver-status").getByText("Klar", { exact: true }).waitFor();
    // The built-in adapters that are not installed here are listed too.
    await page.locator(".workspace-driver-status").getByText("Ikke installert", { exact: true }).first().waitFor();
    await page.getByRole("checkbox", { name: "Vis denne startskjermen ved oppstart" }).check();
    await page.getByRole("button", { name: "Åpne ACP & Pi" }).click();
    await switcher.getByText("ACP & Pi", { exact: true }).waitFor();
    assert.equal(await modes.count(), 0);
    assert.equal(await sidebar.getByRole("button", { name: /^(Chat|Artifacts|Skills|Studio)$/ }).count(), 0);
    assert.equal(await threadItem(page, direct.id).count(), 0);
    // The profile button is gone here, so the switcher carries the connection state.
    await switcher.locator('[data-testid="connection"][data-state="online"]').waitFor({ state: "attached" });

    await page.reload();
    const start = page.getByRole("heading", { name: "Velg arbeidsflate" });
    await start.waitFor();
    await page.getByRole("checkbox", { name: "Vis denne startskjermen ved oppstart" }).uncheck();
    await page.getByRole("button", { name: "Åpne ACP & Pi" }).click();
    await start.waitFor({ state: "hidden" });

    await page.getByTestId("settings-gear").click();
    const settings = page.getByTestId("acp-settings");
    const nav = settings.locator(".settings-nav-pages");
    await settings.getByRole("heading", { name: "Agenter & motorer (ACP / Pi)" }).waitFor();
    assert.deepEqual(await nav.getByRole("button").allTextContents(), [
      "Agenter & motorer (ACP / Pi)", "Utseende", "Generelt og oppdateringer", "GitHub", "Snarveier",
    ]);
    await nav.getByRole("button", { name: "Generelt og oppdateringer" }).click();
    await settings.getByRole("switch", { name: "Vis startskjerm ved oppstart" }).waitFor();
    // The shared update section: app and external harnesses, with the startup check.
    await settings.getByRole("button", { name: "Sjekk for oppdateringer", exact: true }).waitFor();
    await settings.getByRole("heading", { name: "Eksterne agenter og harnesses (ACP / Pi)" }).waitFor();
    await settings.getByRole("switch", { name: "Sjekk for oppdateringer ved oppstart" }).waitFor();
    assert.equal(await settings.getByRole("button", { name: "Åpne appen i" }).count(), 0);
    await nav.getByRole("button", { name: "Agenter & motorer (ACP / Pi)" }).click();
    const discover = page.waitForResponse((response) => response.url().endsWith("/api/drivers/discover") && response.ok());
    await settings.getByRole("button", { name: "Søk etter agenter", exact: true }).click();
    await discover;
    await settings.getByText("Klar", { exact: true }).waitFor();
    await settings.getByText("Ikke installert", { exact: true }).first().waitFor();
    await settings.getByRole("switch", { name: "Aktiver Codex fixture" }).check();
    await waitFor(() => h.app.store.settings().enabledExternalDrivers?.includes("acp:codex") === true, "driver enabled");

    await settings.getByRole("button", { name: "Legg til ACP-agent" }).click();
    await settings.getByLabel("Navn", { exact: true }).fill("Custom fixture");
    await settings.getByLabel("Kommando", { exact: true }).fill("acp-fixture-custom");
    await settings.getByLabel("Argumenter, ett per linje").fill("--stdio\n\nvalue with spaces\n");
    await settings.getByRole("button", { name: "Lagre", exact: true }).click();
    const custom = settings.locator(".setting").filter({ hasText: "Custom fixture" });
    await custom.waitFor();
    const [created] = h.app.store.settings().customAcpAgents ?? [];
    assert.deepEqual(created.args, ["--stdio", "value with spaces"]);
    await custom.getByRole("button", { name: "Rediger", exact: true }).click();
    await settings.getByLabel("Navn", { exact: true }).fill("Updated fixture");
    await settings.getByRole("button", { name: "Lagre", exact: true }).click();
    const updated = settings.locator(".setting").filter({ hasText: "Updated fixture" });
    await updated.waitFor();
    assert.equal(h.app.store.settings().customAcpAgents?.[0].id, created.id);
    await updated.getByRole("button", { name: "Fjern", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Fjern", exact: true }).click();
    await updated.waitFor({ state: "detached" });
    assert.deepEqual(h.app.store.settings().customAcpAgents, []);
    await settings.getByRole("button", { name: "Tilbake til appen" }).click();

    await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
    const projectPicker = page.getByTestId("new-thread-project-picker");
    assert.equal(await projectPicker.getByRole("option", { name: /Ny chat/ }).count(), 0);
    await projectPicker.getByRole("option", { name: new RegExp(project.name) }).click();
    assert.equal(await page.getByTestId("composer-hint").textContent(), "Spør om hva som helst");
    await page.getByTestId("model-button").click();
    const models = page.getByTestId("model-menu");
    await models.getByText("Codex fixture", { exact: true }).waitFor();
    await models.getByRole("button", { name: "Favoritt: Fixture Model" }).click();
    await models.getByRole("button", { name: "Favoritter", exact: true }).click();
    await models.getByRole("button", { name: "Fixture Model", exact: true }).click();
    await page.getByTestId("model-button").getByText("Fixture Model").waitFor();
    await page.getByTestId("model-button").click();
    await models.getByRole("radio", { name: "Høy", exact: true }).click();
    await page.keyboard.press("Escape");
    await openTool(page, "Diff");
    await page.getByTestId("changes-panel").waitFor();
    await send(page, "Run the fixture");
    await waitFor(() => h.app.store.threads().some((item) => item.engineId === "acp:codex" && item.running), "external run started");
    const request = await started.promise;
    const thread = h.app.store.thread(request.threadId);
    assert.ok(thread);
    assert.equal(request.reasoning, "high");
    assert.equal(thread.engineId, "acp:codex");
    assert.equal(thread.modelId, "fixture-model");
    await pane(page, thread.id).waitFor();

    const checkpoint = page.getByTestId("turn-checkpoint");
    const rewind = checkpoint.getByRole("button", { name: "Spol tilbake", exact: true });
    await checkpoint.waitFor();
    assert.ok(await rewind.isDisabled());
    finish.resolve();
    await waitFor(() => rewind.isEnabled(), "rewind available after turn ends");
    const [saved] = await h.api<TurnCheckpoint[]>("GET", `/api/threads/${thread.id}/checkpoints`);
    await rewind.click();
    await page.getByRole("dialog").getByRole("button", { name: "Avbryt", exact: true }).click();
    assert.equal(readFileSync(file, "utf8"), "after checkpoint\n");
    await rewind.click();
    const rewindResponse = page.waitForResponse((response) => response.url().endsWith(`/checkpoints/${saved.turnId}/rewind`) && response.ok());
    await page.getByRole("dialog").getByRole("button", { name: "Spol tilbake", exact: true }).click();
    await rewindResponse;
    await page.getByText(/Sjekkpunkt gjenopprettet/).waitFor();
    assert.equal(readFileSync(file, "utf8"), "before checkpoint\n");
    assert.ok(!existsSync(added));

    await page.getByTestId("settings-gear").click();
    await settings.getByRole("button", { name: "Bytt til Direkte API (Kode, Chat og Studio)" }).click();
    await modes.getByRole("button", { name: "Chat", exact: true }).waitFor();
    await modes.getByRole("button", { name: "Studio", exact: true }).waitFor();
    await sidebar.getByRole("button", { name: /Artifacts/ }).waitFor();
    await sidebar.getByRole("button", { name: "Skills" }).waitFor();
    await threadItem(page, direct.id).waitFor();
    assert.equal(await threadItem(page, thread.id).count(), 0);
    const { settings: stored } = await h.api<Bootstrap>("GET", "/api/bootstrap");
    assert.equal(stored.workspaceKind, "api");
    assert.equal(stored.workspaceChosen, true);
    assert.equal(stored.showStartScreenOnLaunch, false);
    await threadItem(page, direct.id).click();
    await pane(page, direct.id).waitFor();
    await openTool(page, "Diff");
    await send(page, "Hello from Direct API");
    await page.getByTestId("turn-checkpoint").waitFor();
    await waitFor(() => !h.app.store.thread(direct.id)?.running, "direct run finished");
    assert.deepEqual(errors, []);
  } finally {
    finish.resolve();
    await closeChrome(browser);
    await h.app.close();
  }
});

test("ACP workspace without agents points to the agent settings, and the rail switches workspace", { timeout: 60_000 }, async (context) => {
  const home = tempDir(context, "ad-ui-acp-empty-home-");
  const webDist = process.env.AD_WEB_DIST ?? path.join(ROOT, "web/dist");
  assert.ok(existsSync(path.join(webDist, "build-info.json")), "Build the web UI first");
  const h = await startHarness(context, { webDist, homeDir: home });
  const project = await h.project(tempDir(context, "ad-ui-acp-empty-project-"));
  await h.api("PATCH", "/api/settings", { workspaceKind: "acp", workspaceChosen: true, welcomeDone: true });

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ locale: "nb-NO", viewport: { width: 1480, height: 900 } });
    watchErrors(page, errors);
    await page.goto(h.app.link);
    const sidebar = page.locator(".sidebar");
    await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
    await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(project.name) }).click();
    await page.getByTestId("model-button").click();
    const empty = page.getByTestId("acp-model-empty");
    await empty.getByText("Ingen eksterne agenter funnet.", { exact: true }).waitFor();
    await empty.getByRole("button", { name: "Sett opp agenter i Innstillinger" }).click();
    const settings = page.getByTestId("acp-settings");
    await settings.getByRole("heading", { name: "Agenter & motorer (ACP / Pi)" }).waitFor();
    await settings.getByRole("button", { name: "Tilbake til appen" }).click();

    await page.keyboard.press("Control+b");
    const rail = page.getByTestId("sidebar-rail");
    await rail.waitFor();
    assert.equal(await rail.getByRole("group", { name: "Modus" }).count(), 0);
    await rail.locator('[data-testid="connection"][data-state="online"]').waitFor({ state: "attached" });
    await rail.getByTestId("workspace-switcher").click();
    assert.equal(await page.getByRole("menuitemradio", { name: "ACP & Pi", exact: true }).getAttribute("aria-checked"), "true");
    await page.getByRole("menuitemradio", { name: "Direkte API", exact: true }).click();
    await rail.getByRole("group", { name: "Modus" }).waitFor();
    assert.equal(h.app.store.settings().workspaceKind, "api");
    assert.equal(await rail.locator('[data-testid="connection"]').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await closeChrome(browser);
    await h.app.close();
  }
});
