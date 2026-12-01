import { createResource, createSignal, For, Show } from "solid-js";
import type { LinkedPr, PrReviewGuide } from "../../../shared/protocol";
import { get, post } from "../lib/api";
import { lookupMessage, t } from "../lib/i18n";
import "../styles/pr-review.css";

function riskLabel(risk: PrReviewGuide["riskLevel"]): string {
  switch (risk) {
    case "low": return t("Lav");
    case "medium": return t("Middels");
    case "high": return t("Høy");
  }
}

export default function GitHubPrReviewGuide(props: { pull: LinkedPr }) {
  const [busy, setBusy] = createSignal(false);
  const [generationError, setGenerationError] = createSignal("");
  const [cached, { mutate, refetch }] = createResource(
    () => ({ repo: props.pull.repo, number: String(props.pull.number) }),
    async query => {
      try { return await get<{ guide: PrReviewGuide | null }>(`/api/github/pr-guide?${new URLSearchParams(query)}`); }
      catch (error) { return { guide: null, error: lookupMessage((error as Error).message) }; }
    },
  );
  const guide = () => cached.latest?.guide;
  const loadError = () => {
    const result = cached.latest;
    return result && "error" in result ? result.error : "";
  };
  const generate = async () => {
    setBusy(true);
    setGenerationError("");
    try {
      mutate(await post<{ guide: PrReviewGuide }>("/api/github/pr-guide", {
        repo: props.pull.repo, number: props.pull.number, force: !!guide(),
      }));
    } catch (problem) {
      setGenerationError(lookupMessage((problem as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return <section class="github-pr-guide" aria-label={t("Gjennomgangsguide")} data-testid="pr-review-guide">
    <div class="github-pr-guide-actions">
      <button type="button" class="btn btn-small" classList={{ "btn-primary": !guide() }} disabled={cached.loading || busy()} onClick={() => void generate()}>
        {busy() ? t("Lager gjennomgangsguide…") : guide() ? t("Lag på nytt") : t("Lag gjennomgangsguide")}
      </button>
      <Show when={cached.loading}><span class="muted" role="status">{t("Henter…")}</span></Show>
      <Show when={loadError()}>
        <button type="button" class="btn btn-small" disabled={cached.loading || busy()} onClick={() => void refetch()}>{t("Hent på nytt")}</button>
      </Show>
    </div>
    <Show when={generationError() || loadError()}>{error => <p class="form-error" role="alert">{error()}</p>}</Show>
    <Show when={guide()}>{value => <>
      <div class="github-pr-guide-meta">
        <span class="github-pr-badge" data-risk={value().riskLevel}>{t("Risiko")} · {riskLabel(value().riskLevel)}</span>
        <code title={value().headSha}>{value().headSha.slice(0, 7)}</code>
      </div>
      <p class="github-pr-guide-summary">{value().summary}</p>
      <For each={value().sections}>{section => <section class="github-pr-guide-section">
        <h3>{section.title}</h3>
        <Show when={section.rationale}><p>{section.rationale}</p></Show>
        <ul><For each={section.files}>{file => <li>
          <div class="github-pr-guide-file"><code>{file.path}</code><Show when={file.role}><span>{file.role}</span></Show></div>
          <Show when={file.focusLines}>{lines => <span class="muted">{t("Se på linjene {lines}", { lines: lines() })}</span>}</Show>
          <Show when={file.notes}><p>{file.notes}</p></Show>
        </li>}</For></ul>
      </section>}</For>
      <Show when={value().checklist.length}>
        <section class="github-pr-guide-section"><h3>{t("Sjekkliste")}</h3>
          <ul><For each={value().checklist}>{item => <li>{item}</li>}</For></ul>
        </section>
      </Show>
    </>}</Show>
  </section>;
}
