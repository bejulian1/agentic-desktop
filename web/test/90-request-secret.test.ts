import assert from "node:assert/strict";
import { openaiText, openaiToolCall, sse, startFakeLlm } from "../../server/test/fake-llm.ts";
import { flow, openProject, threadItem } from "./harness.ts";

flow("Private card survives reload, masks values, clears the form, and submits or cancels", async (h, t) => {
  const { page } = h;
  const project = await openProject(h);
  const llm = await startFakeLlm(t);
  const provider = await h.api("POST", "/api/providers", { kind: "openai-compatible", name: "Lokal test", baseUrl: `${llm.url}/v1`, apiKey: "test" });
  const model = await h.api("POST", "/api/models", { providerId: provider.id, model: "fake", name: "Lokal test", contextWindow: 100_000 });
  const thread = await h.createThread(project.id);
  const other = await h.createThread(project.id);
  const base = `/api/threads/${thread.id}`;
  await h.api("PATCH", base, { modelId: model.id });
  await threadItem(page, thread.id).locator(".thread-text").click();
  const label = "Testnøkkel";
  const reason = "Koble til den lokale testtjenesten";
  llm.reply(sse(openaiToolCall("request_secret", { label, reason, url: "https://example.test/setup" }, "one")));
  llm.reply(sse(openaiText("Ferdig.")));
  await h.api("POST", `${base}/messages`, { text: "Be om testnøkkel" });
  const card = page.getByRole("region", { name: label, exact: true });
  const field = card.getByLabel(label, { exact: true });
  const secret = "test_sec" + "_7654321001";
  await field.waitFor();
  assert.equal(await field.getAttribute("type"), "password");
  assert.equal(await field.getAttribute("autocomplete"), "off");
  assert.equal(await card.getByRole("button", { name: "Send trygt" }).isDisabled(), true);
  const link = card.getByRole("link", { name: "Åpne oppsettsside" });
  assert.equal(await link.getAttribute("href"), "https://example.test/setup");
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  await field.fill(secret);
  await card.getByRole("button", { name: "Vis verdien" }).click();
  assert.equal(await field.getAttribute("type"), "text");
  await card.getByRole("button", { name: "Skjul verdien" }).click();
  assert.equal(await field.getAttribute("type"), "password");

  await threadItem(page, other.id).locator(".thread-text").click();
  await card.waitFor({ state: "detached" });
  await h.reload();
  await threadItem(page, thread.id).locator(".thread-text").click();
  await field.waitFor();
  assert.equal(await field.inputValue(), "");
  await field.fill(secret);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**${base}/secret/*`, async (route) => {
    await gate;
    await route.continue();
  });
  const posted = page.waitForRequest((req) => req.method() === "POST" && req.url().includes(`${base}/secret/`));
  try {
    await field.press("Enter");
    assert.deepEqual((await posted).postDataJSON(), { values: { value: secret } });
    assert.equal(await field.inputValue(), "");
  } finally {
    release();
  }
  await card.waitFor({ state: "detached" });
  assert.equal((await page.getByText(secret, { exact: true }).count()), 0);
  await page.getByText("Ferdig.", { exact: true }).waitFor();

  llm.reply(sse(openaiToolCall("request_secret", { label: "Innlogging", reason, fields: [
    { name: "email", label: "E-post", secret: false },
    { name: "password", label: "Passord" },
  ] }, "two")));
  llm.reply(sse(openaiText("Avbrutt.")));
  await h.api("POST", `${base}/messages`, { text: "Be om innlogging" });
  const multi = page.getByRole("region", { name: "Innlogging", exact: true });
  const email = multi.getByLabel("E-post", { exact: true });
  await email.waitFor();
  assert.equal(await email.getAttribute("type"), "text");
  assert.equal(await multi.getByLabel("Passord", { exact: true }).getAttribute("type"), "password");
  await email.fill("me@example.test");
  const cancelled = page.waitForRequest((req) => req.method() === "POST" && req.url().includes(`${base}/secret/`));
  await multi.getByRole("button", { name: "Avbryt" }).click();
  assert.deepEqual((await cancelled).postDataJSON(), { cancelled: true });
  await multi.waitFor({ state: "detached" });
  await page.getByText("Avbrutt.", { exact: true }).waitFor();
  assert.ok(!JSON.stringify(llm.requests).includes(secret));
});
