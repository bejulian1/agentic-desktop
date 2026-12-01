import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { openaiText, sse, startFakeLlm } from "../../server/test/fake-llm.ts";
import { flow, openProject, openTool, waitFor } from "./harness.ts";

flow("Diff stages a file, fills a commit message, commits, and switches branches", async (h, t) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = (...args: string[]) => execFileSync("git", ["-C", h.projectDir, ...args], {
    env: { ...env, HOME: h.home, XDG_CONFIG_HOME: h.home, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "core.hooksPath", "/dev/null");
  const file = path.join(h.projectDir, "demo.txt");
  writeFileSync(file, "before\n");
  git("add", "--", "demo.txt");
  git("commit", "-m", "Initial");
  git("switch", "-c", "review");
  git("remote", "add", "origin", "https://github.com/acme/rakett.git");
  writeFileSync(file, "after\n");

  const llm = await startFakeLlm(t);
  llm.reply(sse(openaiText("Update demo")));
  const provider = await h.api("POST", "/api/providers", { name: "Test", kind: "openai-compatible", baseUrl: `${llm.url}/v1` });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, name: "Test", model: "commit-test", contextWindow: 100_000 });
  const project = await openProject(h, "Git actions");
  await h.api("PATCH", `/api/projects/${project.id}`, { defaultModelId: model.id });
  await openTool(h.page, "Diff");

  const panel = h.page.getByTestId("changes-panel");
  await panel.getByRole("button", { name: "Arbeidsmappe", exact: true }).click();
  await panel.getByRole("checkbox", { name: "Klargjør demo.txt", exact: true }).check();
  await waitFor(async () => await panel.getByRole("checkbox", { name: "Avklargjør demo.txt", exact: true }).isChecked(), "filen er klargjort");
  assert.equal(git("diff", "--cached", "--name-only"), "demo.txt");

  await panel.getByRole("button", { name: "Lag melding", exact: true }).click();
  const message = panel.getByRole("textbox", { name: "Commitmelding", exact: true });
  await waitFor(async () => await message.inputValue() === "Update demo", "meldingsfeltet er fylt ut");
  await panel.getByRole("button", { name: "Commit", exact: true }).click();
  await panel.getByText("Ingen endringer", { exact: true }).waitFor();
  assert.equal(git("log", "-1", "--format=%s"), "Update demo");

  const prDraft = { head: "review", base: "main", title: "Update demo", body: "- Update demo" };
  let prBody: unknown;
  await h.page.route("**/git/pr-draft", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: prDraft });
    prBody = route.request().postDataJSON();
    return route.fulfill({ json: { repo: "acme/rakett", number: 77, url: "https://github.com/acme/rakett/pull/77", draft: true } });
  });
  await panel.getByRole("button", { name: "Lag PR…", exact: true }).click();
  const dialog = h.page.getByRole("dialog", { name: "Lag PR", exact: true });
  assert.equal(await dialog.getByLabel("Kildegren").inputValue(), "review");
  assert.equal(await dialog.getByLabel("Tittel").inputValue(), "Update demo");
  await dialog.getByLabel("Opprett som utkast").check();
  await dialog.getByRole("button", { name: "Lag PR", exact: true }).click();
  await panel.getByRole("button", { name: "Åpne PR #77", exact: true }).waitFor();
  assert.deepEqual(prBody, { ...prDraft, draft: true });

  await panel.getByRole("button", { name: "Gren", exact: true }).click();
  await panel.getByRole("button", { name: "Bytt gren (review)", exact: true }).click();
  await panel.getByRole("button", { name: "main", exact: true }).click();
  await panel.getByRole("button", { name: "Bytt gren (main)", exact: true }).waitFor();
  assert.equal(git("branch", "--show-current"), "main");
});
