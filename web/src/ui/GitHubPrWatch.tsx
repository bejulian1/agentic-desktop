import { createSignal, Show } from "solid-js";
import { pullKey } from "../../../shared/linked-pr";
import type { LinkedPr, PrWatchMode } from "../../../shared/protocol";
import { language, lookupMessage, t } from "../lib/i18n";
import { prWatchMode, prWatchStatus } from "../lib/pr-watch";
import { app } from "../state/app";
import { removePrWatch, savePrWatch } from "../state/pr-watch";

export default function GitHubPrWatch(props: { threadId: string; pull: LinkedPr }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const watch = () => app.prWatches.find(watch => watch.threadId === props.threadId && pullKey(watch) === pullKey(props.pull));
  const change = async (value: PrWatchMode | "off", select?: HTMLSelectElement) => {
    const current = watch();
    setBusy(true);
    setError("");
    try {
      if (value === "off") {
        if (current) await removePrWatch(current);
      } else await savePrWatch(props.threadId, props.pull, value, current);
    } catch (problem) {
      setError(lookupMessage((problem as Error).message));
    } finally {
      if (select) select.value = watch()?.mode ?? "off";
      setBusy(false);
    }
  };

  return <div class="github-pr-watch">
    <label>
      <span>{t("Overvåk")}</span>
      <select class="input" aria-label={t("Overvåk")} disabled={busy()}
        onChange={event => void change(event.currentTarget.value as PrWatchMode | "off", event.currentTarget)}>
        <option value="off" selected={!watch()}>{t("Av")}</option>
        <option value="notify" selected={watch()?.mode === "notify"}>{prWatchMode("notify")}</option>
        <option value="auto-wake" selected={watch()?.mode === "auto-wake"}>{prWatchMode("auto-wake")}</option>
      </select>
    </label>
    <Show when={watch()}>{value => <>
      <span class="github-pr-badge" data-state={value().status}>{prWatchStatus(value().status)}</span>
      <Show when={value().lastCheckedAt != null ? new Date(value().lastCheckedAt!) : null}>{date =>
        <time class="muted" datetime={date().toISOString()}>
          {t("Sist sjekket {date}", { date: date().toLocaleString(language(), { dateStyle: "short", timeStyle: "short" }) })}
        </time>
      }</Show>
      <Show when={value().status === "paused"}>
        <button type="button" class="btn btn-small" disabled={busy()} onClick={() => void change(value().mode)}>{t("Gjenoppta")}</button>
      </Show>
    </>}</Show>
    <Show when={error() || watch()?.error}>{problem => <span class="github-pr-watch-error" role="status">{lookupMessage(problem())}</span>}</Show>
  </div>;
}
