import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { flow, openProject, openTool, pane, threadItem, waitFor, type Harness } from "./harness.ts";

function setupGit(h: Harness) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "user.name=Test", "-c", "user.email=test@localhost", "-C", h.projectDir, ...args,
  ], {
    env: { ...env, HOME: h.home, XDG_CONFIG_HOME: h.home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const write = (name: string, text: string) => writeFileSync(path.join(h.projectDir, name), text);
  git("init", "-b", "main");
  write("branch.txt", "before branch\n");
  write("working.txt", "first\nsecond\nthird\nfourth\n");
  git("add", ".");
  git("commit", "-m", "initial");
  git("switch", "-c", "feature");
  write("branch.txt", "after branch\n");
  git("add", ".");
  git("commit", "-m", "branch change");
  write("working.txt", "first\nnew second\nnew third\nfourth\n");
}

flow("Endringer bytter diffvisning og sender linjekommentarer fra flere filer til aktiv tråd", async (h) => {
  setupGit(h);
  const { page } = h;
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("ad-ui") ?? "{}");
    prefs.panelWidth = 720;
    localStorage.setItem("ad-ui", JSON.stringify(prefs));
  });
  await h.reload();
  const project = await openProject(h, "Diffgjennomgang");
  const thread = await h.createThread(project.id);
  await threadItem(page, thread.id).click();
  await pane(page, thread.id).waitFor();
  await openTool(page, "Endringer");

  const panel = page.getByTestId("changes-panel");
  const choose = (name: string) => panel.getByRole("button", { name, exact: true }).click();
  const file = (name: string) => panel.locator(`[data-testid="diff-file"][data-path="${name}"]`);
  const editor = panel.getByRole("textbox", { name: "Kommentar til diff" });
  assert.equal(await panel.getByRole("button", { name: "Tur", exact: true }).getAttribute("aria-pressed"), "true");
  await panel.getByText("Ingen filendringer i denne tråden ennå.").waitFor();

  await choose("Arbeidsmappe");
  const working = file("working.txt");
  await working.waitFor();
  assert.equal(await file("branch.txt").count(), 0);
  await working.locator('[data-review-side="new"][data-review-line="2"]').click();
  await working.locator('[data-review-side="new"][data-review-line="3"]').click({ modifiers: ["Shift"] });
  await working.getByText("L2–L3", { exact: true }).waitFor();
  await editor.fill("Behold samme navnemønster her.");
  await editor.press("Control+Enter");
  await working.getByText("Behold samme navnemønster her.").waitFor();
  writeFileSync(path.join(h.projectDir, "untracked.txt"), "found after refresh\n");
  await choose("Oppfrisk endringene");
  await file("untracked.txt").getByText("found after refresh", { exact: true }).waitFor();

  await choose("Gren");
  await panel.getByText("Basisgren: main", { exact: true }).waitFor();
  const branch = file("branch.txt");
  await branch.waitFor();
  assert.equal(await working.count(), 0);
  await panel.getByTestId("diff-layout-toggle").click();
  await branch.locator('[data-diff-layout="split"]').waitFor();
  const oldLine = branch.locator('.diff-split-left [data-review-side="old"][data-review-line="1"]');
  await oldLine.click();
  await editor.fill("Forkast denne kladden.");
  await editor.press("Escape");
  assert.equal(await editor.count(), 0);
  await oldLine.click();
  await editor.fill("Sjekk om den gamle teksten fortsatt brukes.");
  await choose("Lagre kommentar");
  await choose("Rediger kommentar");
  await editor.fill("Sjekk hvor den gamle teksten brukes.");
  await choose("Lagre kommentar");
  await branch.getByText("Sjekk hvor den gamle teksten brukes.").waitFor();

  const newLine = branch.locator('.diff-split-right [data-review-side="new"][data-review-line="1"]');
  await newLine.click();
  await editor.fill("Fjern denne kommentaren.");
  await choose("Lagre kommentar");
  // Side by side, a note sits under the half it belongs to.
  const note = branch.locator("article").filter({ hasText: "Fjern denne kommentaren." });
  const noteBox = await note.boundingBox(), rightHalf = await branch.locator(".diff-split-right").first().boundingBox();
  assert.ok(noteBox && rightHalf && noteBox.x >= rightHalf.x, "kommentaren står under høyre side");
  await note.getByRole("button", { name: "Slett kommentar" }).click();
  await panel.getByText("2 kommentarer i 2 filer", { exact: true }).waitFor();

  // Text left in the editor is kept as a comment when the editor opens on another line.
  await newLine.click();
  await editor.fill("Skrevet, men ikke lagret.");
  await oldLine.click();
  assert.equal(await editor.inputValue(), "");
  await panel.getByText("3 kommentarer i 2 filer", { exact: true }).waitFor();
  await branch.locator("article").filter({ hasText: "Skrevet, men ikke lagret." }).getByRole("button", { name: "Slett kommentar" }).click();
  await editor.press("Escape");
  await panel.getByText("2 kommentarer i 2 filer", { exact: true }).waitFor();

  // A reload restores both the thread's saved notes and an editor's unsaved text.
  await newLine.click();
  await editor.fill("Fortsatt under arbeid.");
  await h.reload();
  await pane(page, thread.id).waitFor();
  await openTool(page, "Endringer");
  await panel.getByText("2 kommentarer i 2 filer", { exact: true }).waitFor();
  await choose("Gren");
  await waitFor(async () => await editor.inputValue().catch(() => "") === "Fortsatt under arbeid.", "kladden gjenopprettes");
  await choose("Avbryt");

  await choose("Send til agenten");
  const messages = async () => (await h.events(thread.id)).flatMap(({ event }) => event.type === "user.message" ? [event.text] : []);
  await waitFor(async () => (await messages()).length === 1, "samlet gjennomgang sendt som én melding");
  const [review] = await messages();
  assert.match(review, /### `working\.txt`\n\n\*\*L2–L3 · Etter endringen · Arbeidsmappe\*\*/);
  assert.match(review, /new second\nnew third/);
  assert.match(review, /Behold samme navnemønster her\./);
  assert.match(review, /### `branch\.txt`\n\n\*\*L1 · Før endringen · Gren\*\*/);
  assert.match(review, /before branch/);
  assert.match(review, /Sjekk hvor den gamle teksten brukes\./);
  assert.doesNotMatch(review, /Fjern denne kommentaren|Fortsatt under arbeid/);
  await panel.locator(".diff-review-bar").waitFor({ state: "detached" });
}, { viewport: { width: 1480, height: 960 } });

flow("Endringer på en prosjektstartside legger gjennomgangen i det eksisterende meldingsutkastet", async (h) => {
  setupGit(h);
  const { page } = h;
  await openProject(h, "Diff uten tråd");
  await openTool(page, "Endringer");
  const panel = page.getByTestId("changes-panel");
  const composer = page.getByRole("textbox", { name: "Melding", exact: true });
  await composer.fill("Eksisterende utkast");
  await panel.getByRole("button", { name: "Arbeidsmappe", exact: true }).click();
  await panel.locator('[data-review-side="new"][data-review-line="2"]').click();
  await panel.getByRole("textbox", { name: "Kommentar til diff" }).fill("Gjør teksten tydeligere.");
  await panel.getByRole("button", { name: "Lagre kommentar", exact: true }).click();
  await panel.getByRole("button", { name: "Legg i meldingsfelt", exact: true }).click();
  await waitFor(async () => (await composer.inputValue()).includes("Gjør teksten tydeligere."), "meldingsutkastet mottar kommentaren");
  assert.match(await composer.inputValue(), /^Eksisterende utkast\n\n## Kodegjennomgang/);
  assert.deepEqual((await h.api("GET", "/api/bootstrap")).threads, []);
  await panel.locator(".diff-review-bar").waitFor({ state: "detached" });
});
