import assert from "node:assert/strict";
import type { PrWatch, Thread } from "../../shared/protocol.ts";
import { flow, send, threadItem, waitFor } from "./harness.ts";

flow("Kommandoguiden: navngitt tråd, gjenåpning, søk og bekreftet nytt svar", async (h) => {
  const { page } = h;
  await send(page, "/new Søndagsplan");
  await page.getByText("Søndagsplan", { exact: true }).first().waitFor();
  const threads = () => h.api<{ threads: Thread[] }>("GET", "/api/bootstrap").then((data) => data.threads);
  const named = (await threads()).find((thread) => thread.title === "Søndagsplan");
  assert.ok(named);
  await threadItem(page, named.id).waitFor();
  await send(page, "/new Mandagsplan");
  await page.getByText("Mandagsplan", { exact: true }).first().waitFor();
  await send(page, "/resume Søndags");
  const palette = page.getByRole("dialog", { name: "Kommandopalett" });
  await palette.waitFor();
  assert.equal(await palette.getByLabel("Søk i paletten").inputValue(), "Søndags");
  await palette.getByRole("option", { name: /Søndagsplan/ }).click();
  await page.locator(`.pane-inner.focused[data-thread-id="${named.id}"]`).waitFor();
  await send(page, "/tools");
  await page.getByRole("menuitemcheckbox", { name: /Python-analyse/ }).waitFor();
  await page.keyboard.press("Escape");
  await send(page, "Den unike søketeksten");
  const events = () => h.events(named.id).then((entries) => entries.map((entry) => entry.event));
  await waitFor(async () => (await events()).some((event) => event.type === "run.finished"), "første svar ferdig");
  await send(page, "/find");
  await page.getByLabel("Søk i samtalen").waitFor();
  await page.getByRole("button", { name: "Lukk søket" }).click();
  const before = await events();
  await send(page, "/retry");
  const confirm = page.getByRole("dialog", { name: "Lag siste svar på nytt?" });
  await confirm.getByRole("button", { name: "Avbryt" }).click();
  assert.deepEqual(await events(), before);
  await send(page, "/retry");
  await confirm.getByRole("button", { name: "Lag svaret på nytt" }).click();
  const first = before.find((event) => event.type === "run.started");
  await waitFor(async () => (await events()).some((event) => event.type === "run.finished" && event.runId !== first?.runId), "erstatningssvaret er ferdig");
  const after = await events();
  assert.equal(after.filter((event) => event.type === "user.message").length, 1);
  assert.equal((await threads()).find((thread) => thread.id === named.id)?.title, "Søndagsplan");
});

flow("Babysit oppretter, viser og fjerner serverens PR-overvåking", async h => {
  const { page } = h;
  const thread = await h.createThread(null);
  await threadItem(page, thread.id).locator(".thread-text").click();
  const watch: PrWatch = {
    id: "watch-42", threadId: thread.id, projectId: null, repo: "acme/rakett", number: 42,
    url: "https://github.com/acme/rakett/pull/42", mode: "auto-wake", status: "active", createdAt: Date.now(), updatedAt: Date.now(),
  };
  let saved = false;
  const calls: string[] = [];
  await page.route(/\/api\/github\/watches(?:\/[^/?]+)?(?:\?.*)?$/, async route => {
    const method = route.request().method();
    calls.push(method);
    if (method === "POST") {
      assert.deepEqual(route.request().postDataJSON(), { threadId: thread.id, repo: watch.repo, number: watch.number, mode: "auto-wake" });
      saved = true;
      return route.fulfill({ json: watch });
    }
    if (method === "DELETE") {
      assert.ok(new URL(route.request().url()).pathname.endsWith(watch.id));
      saved = false;
      return route.fulfill({ json: { removed: true } });
    }
    assert.equal(new URL(route.request().url()).searchParams.get("threadId"), thread.id);
    return route.fulfill({ json: saved ? [watch] : [] });
  });
  const obsoleteCalls: string[] = [];
  await page.route("**/api/github/pull-watch**", route => {
    obsoleteCalls.push(route.request().url());
    return route.fulfill({ status: 410, json: {} });
  });

  const card = page.getByRole("dialog", { name: "Babysit" });
  const close = () => card.getByRole("button", { name: "Lukk", exact: true }).click();
  await send(page, `/babysit pr ${watch.url} --auto-wake`);
  await card.getByText("Auto-vekk · Aktiv", { exact: true }).waitFor();
  assert.equal(await card.getByRole("link", { name: "Åpne på GitHub" }).getAttribute("href"), watch.url);
  await close();
  await h.reload();
  watch.status = "settled";
  await send(page, "/babysit status");
  await card.getByText("Auto-vekk · Avsluttet", { exact: true }).waitFor();
  await close();
  await send(page, "/babysit stop");
  await card.getByText("Stoppet av deg", { exact: true }).waitFor();
  assert.deepEqual(calls, ["POST", "GET", "GET", "DELETE"]);
  assert.deepEqual(obsoleteCalls, []);
});
