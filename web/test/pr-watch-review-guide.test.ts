import assert from "node:assert/strict";
import type { GitHubDetail, PrReviewGuide, PrWatch } from "../../shared/protocol.ts";
import { flow, openProject, openTool, pane, send, threadItem, waitFor } from "./harness.ts";

flow("Lenket PR overvåkes fra panelet og guiden er synlig i begge PR-visningene", async h => {
  const { page } = h;
  const project = await openProject(h, "PR-prosjekt");
  const thread = await h.createThread(project.id);
  const pull = { repo: "acme/rakett", number: 42, url: "https://github.com/acme/rakett/pull/42" };
  const sha = "a".repeat(40);
  const item: GitHubDetail = {
    ...pull, kind: "pull", state: "open", title: "Oppdater valideringen", author: null, avatarId: null,
    labels: [], comments: 0, body: "Beskrivelse", checks: null, createdAt: "2026-04-01T12:00:00Z", updatedAt: "2026-04-01T12:00:00Z",
    projectIds: [project.id], assignees: [], pull: { base: "main", head: "feature", headSha: sha, review: null, checks: [] },
  };
  await h.api("PATCH", `/api/threads/${thread.id}`, { linkedPr: pull });
  await threadItem(page, thread.id).locator(".thread-text").click();
  await pane(page, thread.id).waitFor();
  await page.route("**/api/github/detail/pull?*", route => route.fulfill({ json: item }));
  await page.route("**/api/github/comments/pull?*", route => route.fulfill({ json: { items: [], next: null } }));
  await page.route(/\/api\/github$/, route => route.fulfill({ json: { connected: true, login: "test" } }));

  let watch: PrWatch | null = null;
  const methods: string[] = [];
  await page.route(/\/api\/github\/watches(?:\/watch-42)?$/, route => {
    const method = route.request().method();
    methods.push(method);
    if (method === "POST") {
      assert.deepEqual(route.request().postDataJSON(), { repo: pull.repo, number: pull.number, threadId: thread.id, mode: "notify" });
      watch = { ...pull, id: "watch-42", projectId: project.id, threadId: thread.id, mode: "notify", status: "active",
        createdAt: 1, updatedAt: 1, lastCheckedAt: Date.now() };
      return route.fulfill({ json: watch });
    }
    if (method === "PATCH") {
      assert.ok(watch);
      assert.deepEqual(route.request().postDataJSON(), { mode: "auto-wake", status: "active" });
      watch = { ...watch, mode: "auto-wake", updatedAt: 2 };
      return route.fulfill({ json: watch });
    }
    assert.equal(method, "DELETE");
    watch = null;
    return route.fulfill({ json: { removed: true } });
  });

  const guide: PrReviewGuide = {
    repo: pull.repo, number: pull.number, headSha: sha, riskLevel: "high", createdAt: 1,
    summary: "Validering flyttes til serveren.",
    sections: [{ title: "Validering", rationale: "Begynn ved API-et.", files: [{
      path: "src/input.ts", role: "Inndata", focusLines: "17–22", notes: "Sjekk feilveien for tom input.",
    }] }],
    checklist: ["Test ugyldig verdi"],
  };
  let cached: PrReviewGuide | null = null;
  const generations: boolean[] = [];
  const gate = Promise.withResolvers<void>();
  await page.route(/\/api\/github\/pr-guide(?:\?.*)?$/, async route => {
    if (route.request().method() === "GET") {
      assert.equal(new URL(route.request().url()).searchParams.get("repo"), pull.repo);
      return route.fulfill({ json: { guide: cached } });
    }
    const request = route.request().postDataJSON();
    assert.deepEqual(request, { repo: pull.repo, number: pull.number, force: !!cached });
    generations.push(request.force);
    await gate.promise;
    cached = guide;
    return route.fulfill({ json: { guide } });
  });

  await openTool(page, "Tilknyttede pull requests");
  const linked = page.getByTestId("linked-pull-requests-panel");
  const control = linked.getByRole("combobox", { name: "Overvåk" });
  assert.equal(await control.inputValue(), "off");
  await control.selectOption("notify");
  await linked.getByText("Aktiv", { exact: true }).waitFor();
  await linked.getByText(/Sist sjekket/).waitFor();
  await control.selectOption("auto-wake");
  await waitFor(async () => (await control.inputValue()) === "auto-wake" && methods.length === 2, "Auto-vekk lagret");

  await linked.getByRole("button", { name: "Gjennomgangsguide", exact: true }).click();
  const quick = linked.getByTestId("pr-review-guide");
  await quick.getByRole("button", { name: "Lag gjennomgangsguide", exact: true }).click();
  await quick.getByRole("button", { name: "Lager gjennomgangsguide…" }).waitFor();
  gate.resolve();
  await quick.getByText("Validering flyttes til serveren.").waitFor();
  await quick.getByText("Risiko · Høy").waitFor();
  await quick.getByText("src/input.ts").waitFor();
  await quick.getByText("Se på linjene 17–22").waitFor();
  await quick.getByText("Test ugyldig verdi").waitFor();
  await quick.getByRole("button", { name: "Lag på nytt" }).click();
  await waitFor(() => generations.length === 2, "guiden genereres på nytt");
  assert.deepEqual(generations, [false, true]);

  await send(page, `Se ${pull.url}`);
  await pane(page, thread.id).locator(".row-user").getByRole("link", { name: pull.url }).click();
  const room = page.getByTestId("github-room");
  await room.getByRole("tab", { name: "Gjennomgangsguide" }).click();
  await room.getByTestId("pr-review-guide").getByText(guide.summary).waitFor();
  const detailControl = room.getByRole("combobox", { name: "Overvåk" });
  assert.equal(await detailControl.inputValue(), "auto-wake");
  await detailControl.selectOption("off");
  await waitFor(() => methods.length === 3, "overvåkingen er fjernet");
  assert.deepEqual(methods, ["POST", "PATCH", "DELETE"]);
  await room.getByRole("button", { name: "Lukk", exact: true }).click();
  assert.equal(await control.inputValue(), "off");
});
