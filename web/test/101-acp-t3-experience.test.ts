import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { AcpToolDetail, ApprovalDecision, DriverAuthState, Thread } from "../../shared/protocol.ts";
import { agentTerminalHub } from "../../server/src/drivers/acp/terminal-hub.ts";
import type { AcpTerminal } from "../../server/src/drivers/acp/terminal.ts";
import { DriverError } from "../../server/src/drivers/failure.ts";
import type { AgentDriver, DriverEventSink, DriverTurnRequest } from "../../server/src/drivers/types.ts";
import { startHarness, tempDir } from "../../server/test/helpers.ts";
import { closeChrome, launchChrome, pane, ROOT, send, threadItem, waitFor, watchErrors } from "./harness.ts";

type Turn = (request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal) => Promise<void>;

// Stands in for a built-in ACP adapter. Nothing is spawned: each turn is a script against the
// same event sink a real agent process reports through.
function fixtureDriver(id: string, name: string, authState: DriverAuthState, turn: Turn, setMode: (modeId: string) => void = () => {}): AgentDriver {
  const capabilities = { streaming: true, thinking: true, planMode: true, steer: false, resumeSession: true, mcpForwarding: false, multiModel: true };
  return {
    id, name, kind: "acp", capabilities,
    async discover() {
      return {
        id, name, kind: "acp", capabilities, authState, installed: authState !== "not-installed", checkedAt: Date.now(),
        command: "acp-fixture", models: authState === "ready" ? [{ id: "fixture-model", name: "Fixture Model", reasoningSteps: ["high"] }] : [],
      };
    },
    async startTurn(request, sink, signal) {
      await turn(request, sink, signal);
      return {};
    },
    async setMode(_threadId, modeId) { setMode(modeId); },
    close() {},
  };
}

// A command the agent runs, without a process: the hub only listens to what it is told.
function fakeTerminal(id: string, command: string, args: string[], cwd: string) {
  const data = new Set<(chunk: string) => void>();
  const exit = new Set<(status: { exitCode: number | null; signal: NodeJS.Signals | null }) => void>();
  let stopped = false;
  const end = (exitCode: number | null, signal: NodeJS.Signals | null = null) => { for (const listener of [...exit]) listener({ exitCode, signal }); };
  const terminal = {
    metadata: { id, command, args, cwd, startedAt: Date.now() },
    onData(listener: (chunk: string) => void) { data.add(listener); return () => data.delete(listener); },
    onExit(listener: (status: { exitCode: number | null; signal: NodeJS.Signals | null }) => void) { exit.add(listener); return () => exit.delete(listener); },
    stop() { stopped = true; end(null, "SIGTERM"); },
  } as unknown as AcpTerminal;
  return { terminal, emit: (text: string) => { for (const listener of data) listener(text); }, end, stopped: () => stopped };
}

const detail = (kind: AcpToolDetail["kind"], extra: Partial<AcpToolDetail> = {}): AcpToolDetail =>
  ({ kind, locations: [], diffs: [], terminalIds: [], ...extra });

test("ACP T3 experience: draft hero, plan turn with tools and diff, agent commands, modes, approval, failure, sidebar and agent terminals", { timeout: 120_000 }, async (context) => {
  const folder = tempDir(context, "ad-ui-acp-t3-project-");
  const home = tempDir(context, "ad-ui-acp-t3-home-");
  const webDist = process.env.AD_WEB_DIST ?? path.join(ROOT, "web/dist");
  assert.ok(existsSync(path.join(webDist, "build-info.json")), "Build the web UI first");
  // The server runs in this process, and the terminal drawer starts a shell from its environment.
  // The shell gets the temporary home, never the real one with its history and profile.
  const realHome = process.env.HOME;
  process.env.HOME = home;
  context.after(() => {
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
  });
  const h = await startHarness(context, { webDist, homeDir: home });
  const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { env: gitEnv });
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/app.ts"), "export const greeting = \"hei\";\n");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Initial commit");
  const project = await h.project(folder);
  await h.api("PATCH", "/api/settings", { workspaceKind: "acp", workspaceChosen: true, welcomeDone: true, enabledExternalDrivers: ["acp:codex"] });

  const decisions: Array<ApprovalDecision | "cancelled"> = [];
  const modeChanges: string[] = [];
  const turns: DriverTurnRequest[] = [];
  const release = Promise.withResolvers<void>();
  for (const id of ["acp:codex", "acp:gemini"]) await h.app.drivers.unregister(id);
  h.app.drivers.register(fixtureDriver("acp:codex", "Codex fixture", "ready", async (request, sink, signal) => {
    turns.push(request);
    sink.onSessionState?.({
      phase: "running", sessionId: "fixture-session",
      modes: [
        { id: "default", name: "Standard", description: "Spør før endringer" },
        { id: "accept-edits", name: "Godta endringer", description: "Redigerer filer uten å spørre" },
      ],
      currentModeId: modeChanges.at(-1) ?? "default",
      commands: [
        { name: "compact", description: "Komprimer samtalen", source: "agent" },
        { name: "review", description: "Gå gjennom endringene", hint: "[gren]", source: "agent" },
      ],
      context: { used: 42_000, size: 200_000 },
    });
    if (request.text.startsWith("Lag en plan")) {
      sink.onPlanEntries?.([
        { content: "Les koden", status: "completed", priority: "high" },
        { content: "Oppdater hilsenen", status: "in_progress", priority: "medium" },
        { content: "Kjør testene", status: "pending" },
      ]);
      sink.onToolStart({ id: "read", name: "acp.read", summary: "Read src/app.ts" });
      sink.onToolDetail?.("read", detail("read", { locations: [{ path: "src/app.ts" }] }));
      sink.onToolFinish({ id: "read", status: "done", result: "export const greeting" });
      sink.onTextDelta("Jeg leste koden. ");
      writeFileSync(path.join(folder, "src/app.ts"), "export const greeting = \"hallo\";\n");
      sink.onToolStart({ id: "edit", name: "acp.edit", summary: "Edit src/app.ts" });
      sink.onToolDetail?.("edit", detail("edit", {
        locations: [{ path: "src/app.ts" }],
        diffs: [{ path: "src/app.ts", oldText: "export const greeting = \"hei\";\n", newText: "export const greeting = \"hallo\";\n" }],
      }));
      sink.onToolFinish({ id: "edit", status: "done" });
      sink.onTextDelta("Hilsenen er oppdatert. ");
      sink.onToolStart({ id: "run", name: "acp.execute", summary: "Run npm test" });
      sink.onToolDetail?.("run", detail("execute", { command: "npm test", exitCode: 0 }));
      sink.onToolFinish({ id: "run", status: "done", result: "ok" });
      await Promise.race([release.promise, new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
      sink.onTextDelta("Planen er klar.");
      return;
    }
    if (request.text.startsWith("Gjennomfør planen")) {
      decisions.push(await sink.onRequestApproval({
        callId: "deploy", title: "Run deploy", detail: JSON.stringify({ rawSecretShape: true, command: "npm run deploy" }), canAllowAlways: true,
        preview: {
          toolKind: "execute", locations: [], command: "npm run deploy", cwd: "src",
          options: [
            { id: "once", kind: "allow_once", label: "Allow once" },
            { id: "always", kind: "allow_always", label: "Always allow npm run" },
            { id: "no", kind: "reject_once", label: "Reject" },
          ],
        },
      }));
      sink.onTextDelta("Ferdig.");
      return;
    }
    throw new DriverError({
      kind: "crashed", message: "Agentprosessen stoppet uventet.", detail: "fixture: segfault in worker 3", retryable: false, action: "restart",
    });
  }, (modeId) => modeChanges.push(modeId)));
  h.app.drivers.register(fixtureDriver("acp:gemini", "Gemini fixture", "needs-auth", async () => {}));
  await h.api("POST", "/api/drivers/discover");

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ locale: "nb-NO", viewport: { width: 1480, height: 900 } });
    watchErrors(page, errors);
    await page.goto(h.app.link);
    await page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });
    const sidebar = page.locator(".sidebar");
    await sidebar.getByRole("button", { name: "Ny tråd", exact: true }).click();
    await page.getByTestId("new-thread-project-picker").getByRole("option", { name: new RegExp(project.name) }).click();

    // 1. The draft hero: project, agent readiness and where the turn runs.
    const hero = page.locator(".acp-draft-hero");
    await hero.getByRole("heading", { name: `Hva skal Codex fixture gjøre i ${project.name}?` }).waitFor();
    await hero.getByRole("group", { name: "Prosjekt" }).getByRole("button", { name: project.name }).waitFor();
    const agents = hero.getByRole("group", { name: "Agent" });
    const codex = agents.getByRole("button", { name: /^Codex fixture/ });
    assert.equal(await codex.getAttribute("aria-pressed"), "true");
    assert.equal(await codex.locator(".acp-draft-status").textContent(), "Klar");
    const gemini = agents.locator(".acp-draft-chip").filter({ hasText: "Gemini fixture" });
    assert.equal(await gemini.locator(".acp-draft-status").textContent(), "Krever innlogging");
    await gemini.getByRole("button", { name: "Logg inn på Gemini fixture" }).waitFor();
    // Agents that can take the turn come first, then the ones that only need a login.
    const names = await agents.locator(".acp-draft-chip > span[title]").allTextContents();
    assert.deepEqual(names.slice(0, 2), ["Codex fixture", "Gemini fixture"]);
    const environment = hero.getByRole("group", { name: "Miljø" });
    const local = environment.getByRole("button", { name: "Lokalt", exact: true });
    const worktree = environment.getByRole("button", { name: "Nytt arbeidstre", exact: true });
    assert.equal(await local.getAttribute("aria-pressed"), "true");
    await worktree.click();
    const branch = environment.getByRole("textbox", { name: "Nytt grennavn" });
    assert.equal(await branch.inputValue(), "ad/ny-oppgave");
    await environment.getByText("Lages fra main når du sender", { exact: true }).waitFor();
    assert.equal(await worktree.getAttribute("aria-pressed"), "true");
    await local.click();
    await branch.waitFor({ state: "detached" });

    // The agent has reported no commands yet, so the field does not offer any.
    const composer = page.locator(".pane-inner.focused .composer, .solo .pane-inner .composer").first();
    const field = composer.locator("textarea");
    const hint = page.getByTestId("composer-hint");
    assert.equal(await hint.textContent(), "Spør om hva som helst");

    // 2. Shift+Tab turns plan mode on, and the turn shows what the agent did in Norwegian.
    await field.focus();
    await page.keyboard.press("Shift+Tab");
    await page.getByTestId("model-button-effort").getByText("Plan", { exact: true }).waitFor();
    await page.locator(".toast").filter({ hasText: "Planmodus på" }).waitFor();
    assert.ok(await field.evaluate((element) => element === document.activeElement), "Shift+Tab keeps the focus in the message field");
    await send(page, "Lag en plan for hilsenen");
    await waitFor(() => turns.length === 1, "plan turn started");
    assert.equal(turns[0].planMode, true);
    const thread = h.app.store.thread(turns[0].threadId)!;
    assert.equal(thread.engineId, "acp:codex");
    const view = pane(page, thread.id);
    await view.waitFor();
    const step = (kind: string) => view.locator(`[data-row="tool"][data-kind="${kind}"] .step-verb`);
    await step("command").waitFor();
    assert.equal(await step("read").textContent(), "Leste src/app.ts");
    assert.equal(await step("edit").textContent(), "Redigerte src/app.ts");
    assert.equal(await step("command").textContent(), "Kjørte npm test");

    const diffToggle = view.getByRole("button", { name: /^Vis diff/ });
    assert.equal(await diffToggle.getAttribute("aria-expanded"), "false");
    assert.match((await diffToggle.textContent())!, /1 fil\s*\+1\s*−1/);
    await diffToggle.click();
    const diff = view.getByRole("region", { name: "Filendringer" });
    await diff.locator(".acp-diff-path", { hasText: "src/app.ts" }).waitFor();
    assert.match((await diff.locator(".diff-line.del").textContent())!, /export const greeting = "hei";/);
    assert.match((await diff.locator(".diff-line.add").textContent())!, /export const greeting = "hallo";/);
    // Old and new line numbers stand in their own columns of the same width.
    const columns = await diff.locator(".diff-line").evaluateAll((lines) => lines.map((line) =>
      [...line.querySelectorAll<HTMLElement>(".diff-no")].map((cell) => Math.round(cell.getBoundingClientRect().width))));
    assert.deepEqual(columns, [[32, 32], [32, 32]]);
    await view.getByRole("button", { name: /^Skjul diff/ }).waitFor();

    // The live checklist follows the agent's plan; the handoff waits until the turn is done.
    const plan = view.getByRole("region", { name: "Plan", exact: true });
    const planHeader = plan.getByRole("button", { name: /^Plan · 1 av 3 ferdig/ });
    await plan.getByText("Nå: Oppdater hilsenen", { exact: true }).waitFor();
    await planHeader.click();
    assert.equal(await planHeader.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await plan.getByRole("listitem").locator(".acp-plan-content").allTextContents(), ["Les koden", "Oppdater hilsenen", "Kjør testene"]);
    assert.deepEqual(await plan.getByRole("listitem").evaluateAll((items) => items.map((item) => item.querySelector('[role="img"]')!.getAttribute("aria-label"))), ["Ferdig", "Pågår", "Venter"]);
    assert.equal(await plan.getByRole("button", { name: "Gjennomfør planen", exact: true }).count(), 0);
    assert.equal(await view.getByTestId("acp-context-ring").getAttribute("aria-label"), "Kontekst: 42k av 200k tokens (21 %)");
    // Nothing waits in the queue, so there is nothing to «send now».
    await view.getByText("Agenten tar imot nye meldinger når turen er ferdig", { exact: true }).waitFor();
    assert.equal(await view.getByRole("button", { name: "Stopp og send nå", exact: true }).count(), 0);

    // 6. The sidebar row: the agent's icon, the branch and a live status.
    const row = threadItem(page, thread.id);
    await row.getByRole("img", { name: "Codex fixture" }).waitFor();
    assert.equal(await row.locator(".thread-branch").textContent(), "main");
    assert.match((await row.locator('.acp-row-status[data-kind="running"]').textContent())!, /^Jobber · \d+:\d\d$/);

    release.resolve();
    await waitFor(() => !h.app.store.thread(thread.id)?.running, "plan turn finished");
    const changes = view.getByTestId("changes-card");
    await changes.getByText("Endret 1 fil", { exact: true }).waitFor();
    assert.equal(await changes.locator(".changes-file").getAttribute("title"), "src/app.ts");
    const handoff = plan.getByRole("button", { name: "Gjennomfør planen", exact: true });
    await handoff.waitFor();
    assert.equal(await handoff.getAttribute("aria-keyshortcuts"), "Control+Enter Meta+Enter");
    await plan.getByRole("button", { name: "Fortsett å planlegge", exact: true }).waitFor();
    await plan.getByRole("button", { name: "Kopier planen", exact: true }).waitFor();

    // 3. The slash menu lists what the agent reported, and the field now says so.
    assert.equal(await hint.textContent(), "Spør om hva som helst. / for agentkommandoer");
    await field.focus();
    await page.keyboard.type("/");
    const menu = page.getByTestId("composer-menu");
    assert.deepEqual(await menu.getByRole("option").locator(".menu-name").allTextContents(), ["/compact", "/review"]);
    await menu.getByRole("option", { name: /Komprimer samtalen/ }).waitFor();
    await page.keyboard.type("rev");
    assert.deepEqual(await menu.getByRole("option").locator(".menu-name").allTextContents(), ["/review"]);
    await page.keyboard.press("Enter");
    assert.equal(await field.inputValue(), "/review ");
    assert.equal(await composer.locator(".acp-command-hint").textContent(), "[gren]");
    assert.equal(turns.length, 1, "picking a command does not send it");
    await field.fill("");

    // Mod+Enter in the empty field carries the plan out: plan mode goes off and the turn starts.
    const modeChip = composer.locator(".acp-mode-chip");
    assert.ok(await modeChip.isDisabled(), "plan mode owns the mode chip");
    await field.focus();
    await page.keyboard.press("Control+Enter");
    await waitFor(() => turns.length === 2, "handoff turn started");
    assert.equal(turns[1].text, "Gjennomfør planen.");
    assert.equal(turns[1].planMode, false);

    // 4. The approval card says what will happen in plain words, never the raw request.
    const approval = view.getByRole("group", { name: "Godkjenning" });
    await approval.getByText("Vil kjøre npm run deploy", { exact: true }).waitFor();
    await approval.getByText("i src", { exact: true }).waitFor();
    const approvalText = await approval.innerText();
    assert.ok(!/rawSecretShape|[{}]/.test(approvalText), `no raw JSON in the card: ${approvalText}`);
    assert.equal(await approval.locator(".acp-approval-cmd").count(), 0, "a short command is not repeated in a block");
    assert.deepEqual(await approval.getByRole("button").evaluateAll((buttons) => buttons.map((button) =>
      [button.childNodes[0].textContent, button.getAttribute("aria-keyshortcuts"), button.getAttribute("title")])), [
      ["Avslå", "Escape", "Reject"],
      ["Tillat alltid i denne økten", "A", "Always allow npm run"],
      ["Tillat én gang", "Enter", "Allow once"],
    ]);
    await row.locator('.acp-row-status[data-kind="waiting"]').getByText("Venter på deg", { exact: true }).waitFor();
    // A answers only from the card, and its hint shows only there.
    const hints = () => approval.locator(".approval-key:visible").allTextContents();
    assert.deepEqual(await hints(), ["Esc", "Enter"]);
    await approval.focus();
    assert.deepEqual(await hints(), ["Esc", "A", "Enter"]);
    // Typing in the message field never answers the card: not with text in it, and a first letter
    // in the empty field starts a message instead of allowing for the whole session.
    await field.focus();
    await page.keyboard.type("a");
    assert.equal(await field.inputValue(), "a");
    await page.keyboard.type("b");
    await page.keyboard.press("Escape");
    assert.equal(await field.inputValue(), "ab");
    assert.deepEqual(decisions, []);
    assert.equal(h.app.store.thread(thread.id)?.pendingApprovals, 1);
    await field.fill("");
    await approval.getByRole("button", { name: /^Tillat alltid i denne økten/ }).click();
    await waitFor(() => decisions.length === 1, "approval answered");
    assert.deepEqual(decisions, ["allow-always"]);
    await approval.waitFor({ state: "detached" });
    await waitFor(() => field.evaluate((element) => element === document.activeElement), "the focus lands in the message field when the card goes");
    await waitFor(() => !h.app.store.thread(thread.id)?.running, "handoff turn finished");

    // The mode chip: one tab stop, arrows between the modes, and the agent is told.
    await modeChip.getByText("Standard", { exact: true }).waitFor();
    await modeChip.click();
    const modes = page.getByRole("dialog", { name: "Velg agentmodus" }).getByRole("radiogroup", { name: "Agentmodus" });
    const standard = modes.getByRole("radio", { name: /^Standard/ });
    await waitFor(() => standard.evaluate((element) => element === document.activeElement), "current mode has the focus");
    assert.equal(await standard.getAttribute("aria-checked"), "true");
    await page.keyboard.press("ArrowDown");
    const acceptEdits = modes.getByRole("radio", { name: /^Godta endringer/ });
    assert.ok(await acceptEdits.evaluate((element) => element === document.activeElement));
    await page.keyboard.press("Enter");
    await waitFor(() => modeChanges.length === 1, "mode sent to the agent");
    assert.deepEqual(modeChanges, ["accept-edits"]);
    await modeChip.getByText("Godta endringer", { exact: true }).waitFor();
    await waitFor(() => modeChip.evaluate((element) => element === document.activeElement), "focus returns to the chip");

    // 5. A failed turn: what happened, and the ways out of it.
    await send(page, "Krasj nå");
    await waitFor(() => turns.length === 3, "failing turn started");
    const failure = view.getByRole("alert").filter({ hasText: "Agenten stoppet uventet" });
    await failure.getByText("Codex fixture stoppet før svaret var ferdig.", { exact: true }).waitFor();
    assert.deepEqual(await failure.locator(".acp-failure-actions").getByRole("button").allTextContents(), ["Start agenten på nytt", "Prøv igjen", "Vis detaljer"]);
    const details = failure.getByRole("button", { name: "Vis detaljer", exact: true });
    assert.equal(await details.getAttribute("aria-expanded"), "false");
    assert.ok(await failure.locator(".acp-failure-detail").isHidden());
    await details.click();
    assert.equal(await failure.locator(".acp-failure-detail").textContent(), "fixture: segfault in worker 3");
    await failure.getByRole("button", { name: "Skjul detaljer", exact: true }).waitFor();
    await failure.getByRole("button", { name: "Lukk feilmeldingen", exact: true }).waitFor();
    await row.locator('.acp-row-status[data-kind="error"]').getByText("Feilet", { exact: true }).waitFor();
    await modeChip.getByText("Godta endringer", { exact: true }).waitFor();
    // The banner keeps its own air: it never touches the plan card under it.
    const gap = await failure.evaluate((banner) => {
      const next = banner.parentElement!.querySelector(".acp-plan-card")!;
      return Math.round(next.getBoundingClientRect().top - banner.getBoundingClientRect().bottom);
    });
    assert.ok(gap >= 6, `gap between the banner and the plan card: ${gap}px`);
    const restart = page.waitForResponse((response) => response.url().endsWith(`/api/threads/${thread.id}/acp-session/restart`) && response.ok());
    await failure.getByRole("button", { name: "Start agenten på nytt", exact: true }).click();
    await restart;
    await page.locator(".toast").filter({ hasText: "Agenten startes ved neste melding" }).waitFor();
    await failure.waitFor({ state: "detached" });

    // 7. The agent's own commands have a section in the terminal drawer.
    const running = fakeTerminal("dev", "npm", ["run", "dev"], folder);
    const failed = fakeTerminal("test", "npm", ["test"], folder);
    agentTerminalHub.register(thread.id, failed.terminal);
    agentTerminalHub.register(thread.id, running.terminal);
    failed.emit("\u001b[31m1 failing\u001b[0m\n");
    failed.end(1);
    await page.keyboard.press("Control+J");
    const terminals = page.getByTestId("agent-terminals");
    await terminals.getByRole("heading", { name: "Agentens kommandoer" }).waitFor();
    const commands = terminals.getByRole("listitem");
    await commands.first().waitFor();
    assert.deepEqual(await commands.locator(".agent-terminal-command").allTextContents(), ["npm run dev", "npm test"]);
    const dev = commands.filter({ hasText: "npm run dev" });
    const tests = commands.filter({ hasText: "npm test" });
    assert.match((await dev.locator(".agent-terminal-clock").textContent())!, /^\d+:\d\d$/);
    assert.equal(await tests.locator(".agent-terminal-clock").textContent(), "kode 1");
    assert.equal(await tests.getByRole("button", { name: "Stopp", exact: true }).count(), 0);
    await tests.getByRole("button", { name: "Vis utdata", exact: true }).click();
    assert.equal((await tests.getByRole("region", { name: "Utdata fra kommandoen" }).textContent())!.trim(), "1 failing");
    await dev.getByRole("button", { name: "Stopp", exact: true }).click();
    await waitFor(() => running.stopped(), "the running command was stopped");
    await dev.locator(".agent-terminal-clock").getByText("Stoppet", { exact: true }).waitFor();
    assert.equal(await dev.getByRole("button", { name: "Stopp", exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    release.resolve();
    for (const { threadId } of turns) agentTerminalHub.clear(threadId);
    await closeChrome(browser);
    await h.app.close();
  }
});

test("ACP keyboard: thread cycling, stop, the agent menu, and lists that name this workspace's shortcuts", { timeout: 90_000 }, async (context) => {
  const home = tempDir(context, "ad-ui-acp-keys-home-");
  const webDist = process.env.AD_WEB_DIST ?? path.join(ROOT, "web/dist");
  assert.ok(existsSync(path.join(webDist, "build-info.json")), "Build the web UI first");
  const h = await startHarness(context, { webDist, homeDir: home });
  const project = await h.project(tempDir(context, "ad-ui-acp-keys-project-"));
  await h.api("PATCH", "/api/settings", { workspaceKind: "acp", workspaceChosen: true, welcomeDone: true, enabledExternalDrivers: ["acp:codex"] });
  const started = Promise.withResolvers<void>();
  let aborted = false;
  await h.app.drivers.unregister("acp:codex");
  h.app.drivers.register(fixtureDriver("acp:codex", "Codex fixture", "ready", async (_request, sink, signal) => {
    sink.onTextDelta("Jobber med saken.");
    started.resolve();
    // Like a real agent, the turn ends only when it is stopped.
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true }));
  }));
  await h.api("POST", "/api/drivers/discover");
  const first = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, engineId: "acp:codex", title: "Første oppgave" });
  const second = await h.api<Thread>("POST", "/api/threads", { projectId: project.id, engineId: "acp:codex", title: "Andre oppgave" });

  const browser = await launchChrome();
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ locale: "nb-NO", viewport: { width: 1280, height: 800 } });
    watchErrors(page, errors);
    await page.goto(h.app.link);
    await page.locator('[data-testid="connection"][data-state="online"]').first().waitFor({ state: "attached" });
    await threadItem(page, first.id).click();
    await pane(page, first.id).waitFor();

    // Mod+Shift+] and Mod+Shift+[ walk the project's agent threads, on the physical bracket keys.
    await page.keyboard.press("Control+Shift+BracketRight");
    await pane(page, second.id).waitFor();
    await page.keyboard.press("Control+Shift+BracketLeft");
    await pane(page, first.id).waitFor();

    // Mod+Shift+M opens the agent and model menu here, not the Chat/Kode switch of the other workspace.
    await page.keyboard.press("Control+Shift+M");
    const models = page.getByTestId("model-menu");
    await models.getByText("Codex fixture", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await models.waitFor({ state: "detached" });
    assert.equal(h.app.store.settings().workspaceKind, "acp");

    // Mod+. stops the turn of the focused thread, and only while it runs.
    await page.keyboard.press("Control+Period");
    await send(page, "Start");
    await started.promise;
    await waitFor(() => h.app.store.thread(first.id)?.running === true, "turn running");
    await pane(page, first.id).getByText("Jobber med saken.", { exact: true }).waitFor();
    await page.keyboard.press("Control+Period");
    await waitFor(() => aborted && h.app.store.thread(first.id)?.running === false, "turn stopped from the keyboard");
    assert.equal(h.app.store.thread(first.id)?.lastStatus, "stopped");

    // The help lists what the keys do in this workspace: one entry per combination.
    await page.keyboard.press("Control+/");
    const help = page.getByRole("dialog").filter({ hasText: "Hurtigtaster" });
    await help.getByText("Velg agent og modell", { exact: true }).waitFor();
    assert.equal(await help.getByText("Bytt mellom Chat, Kode og Kode Studio", { exact: true }).count(), 0);
    for (const label of ["Neste tråd i prosjektet", "Forrige tråd i prosjektet", "Stopp tråden"]) await help.getByText(label, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "detached" });

    // The palette offers the session actions with the same words as the failure banner.
    await page.keyboard.press("Control+K");
    const palette = page.getByRole("dialog", { name: "Kommandopalett" });
    await palette.getByLabel("Søk i paletten").fill("agentøkt");
    await palette.getByRole("option", { name: "Ny agentøkt…" }).waitFor();
    assert.equal(await palette.getByRole("option", { name: /glemmer samtalen/ }).count(), 0);
    await palette.getByRole("option", { name: "Ny agentøkt…" }).click();
    const confirm = page.getByRole("dialog").filter({ hasText: "Start ny agentøkt?" });
    await confirm.getByText("Trådens meldinger beholdes og brukes som kontekst i den nye økten.", { exact: true }).waitFor();
    await confirm.getByRole("button", { name: "Avbryt", exact: true }).click();
    await confirm.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  } finally {
    started.resolve();
    await closeChrome(browser);
    await h.app.close();
  }
});
