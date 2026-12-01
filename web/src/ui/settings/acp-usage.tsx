// Innstillinger → Bruk in the ACP & Pi workspace: tokens, sessions and the API-equivalent value of
// the external agents. The value is what the tokens would cost at the providers' standard API
// prices (server/src/pricing.ts). External agents often run on a subscription, so it is never shown
// as a bill; a cost an agent reported itself stands apart, with where it came from.
import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from "solid-js";
import type { ExternalUsageGroup, ExternalUsageRange, ExternalUsageReport, ExternalUsageTotals } from "../../../../shared/protocol";
import { get } from "../../lib/api";
import { formatCost, formatTokens } from "../../lib/format";
import { localizedFormat, t } from "../../lib/i18n";
import { runsFinished } from "../../state/home";
import { Group, Page, Segmented } from "./parts";

type Grouping = "driver" | "model";
type SortKey = "name" | "sessions" | "totalTokens" | "apiEquivalentUsd" | "reportedCostUsd";

const percent = localizedFormat((locale) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }));

const ranges = (): Array<{ value: ExternalUsageRange; label: string }> => [
  { value: "today", label: t("I dag") },
  { value: "7d", label: t("7 dager") },
  { value: "30d", label: t("30 dager") },
  { value: "all", label: t("Totalt") },
];

function costKind(kind: ExternalUsageTotals["reportedCostKind"]): string {
  switch (kind) {
    case "cli-estimate": return t("CLI-estimat");
    case "provider": return t("Leverandør");
    case "mixed": return t("CLI-estimat og leverandør");
    default: return t("Kilde ukjent");
  }
}

const cache = (row: ExternalUsageTotals) => row.cacheReadTokens + row.cacheWriteTokens;
const usd = (value: number | null) => value === null ? "–" : formatCost(value);

function Stat(props: { label: string; value: string; testid: string; children?: JSX.Element }) {
  return (
    <div class="acp-usage-stat" data-testid={props.testid}>
      <span class="acp-usage-label">{props.label}</span>
      <span class="acp-usage-value" title={props.value}>{props.value}</span>
      <div class="acp-usage-sub">{props.children}</div>
    </div>
  );
}

export function AcpUsage() {
  const [range, setRange] = createSignal<ExternalUsageRange>("7d");
  const [grouping, setGrouping] = createSignal<Grouping>("driver");
  const [sort, setSort] = createSignal<{ key: SortKey; desc: boolean }>({ key: "totalTokens", desc: true });
  const [report, setReport] = createSignal<ExternalUsageReport>();
  const [error, setError] = createSignal("");
  let request = 0;
  // Fetched while the page is shown, again for another period and when a run has finished.
  createEffect(on([range, runsFinished], ([period]) => {
    const current = ++request;
    get<ExternalUsageReport>(`/api/drivers/usage?range=${period}`).then((found) => {
      if (current !== request) return;
      setReport(found);
      setError("");
    }, (err: Error) => { if (current === request) setError(err.message); });
  }));

  const name = (row: ExternalUsageGroup) => row.name || (grouping() === "model" ? t("Ukjent modell") : row.key);
  const rows = createMemo(() => {
    const found = report();
    if (!found) return [];
    const { key, desc } = sort();
    const list = [...(grouping() === "driver" ? found.byDriver : found.byModel)];
    const value = (row: ExternalUsageGroup) => key === "name" ? name(row).toLowerCase() : row[key] ?? -1;
    return list.sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      const order = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
      return desc ? -order : order;
    });
  });
  const maxUsd = () => Math.max(0, ...rows().map((row) => row.apiEquivalentUsd ?? 0));
  const header = (key: SortKey, label: string) => {
    const active = () => sort().key === key;
    return (
      <th scope="col" aria-sort={active() ? (sort().desc ? "descending" : "ascending") : "none"}>
        <button type="button" class="acp-usage-sort" onClick={() => setSort({ key, desc: active() ? !sort().desc : key !== "name" })}>
          {label}<span aria-hidden="true">{active() ? (sort().desc ? " ↓" : " ↑") : ""}</span>
        </button>
      </th>
    );
  };

  return (
    <Page title={t("Bruk")} class="acp-usage" intro={t("Tokens og verdi for eksterne agenter (ACP / Pi). API-ekvivalent verdi er hva de samme tokenene ville kostet med leverandørenes standard API-priser, ikke det et abonnement koster.")}>
      <div class="acp-usage-toolbar">
        <Segmented label={t("Periode")} value={range()} options={ranges()} onChange={setRange} />
      </div>
      <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
      <Show when={report()} fallback={<p class="muted" role="status">{t("Henter statistikk…")}</p>}>
        {(found) => {
          const summary = () => found().summary;
          return <>
            <div class="acp-usage-stats" data-testid="acp-usage-summary">
              <Stat testid="acp-usage-tokens" label={t("Tokens totalt")} value={formatTokens(summary().totalTokens)}>
                {t("Inn {input} · Ut {output} · Hurtigbuffer {cache}", {
                  input: formatTokens(summary().uncachedInputTokens), output: formatTokens(summary().outputTokens), cache: formatTokens(cache(summary())),
                })}
              </Stat>
              <Stat testid="acp-usage-sessions" label={t("Økter og meldinger")} value={String(summary().sessions)}>
                {t("Meldinger mottatt av agenten: {count}", { count: summary().messages })}
              </Stat>
              <Stat testid="acp-usage-value" label={t("API-ekvivalent verdi (USD)")} value={usd(summary().apiEquivalentUsd)}>
                <span>{t("Estimat etter standard API-priser ({version}).", { version: found().pricingVersion })}</span>
                <Show when={summary().totalTokens > 0 && summary().pricedTokenShare < 1}>
                  <span class="acp-usage-coverage">{t("{share} av tokenene har kjent pris.", { share: percent.format(summary().pricedTokenShare) })}</span>
                </Show>
              </Stat>
              <Show when={summary().reportedCostUsd !== null}>
                <Stat testid="acp-usage-reported" label={t("Rapportert kostnad")} value={usd(summary().reportedCostUsd)}>
                  {t("Kilde: {source}", { source: costKind(summary().reportedCostKind) })}
                </Stat>
              </Show>
            </div>
            <Group title={t("Fordeling")} action={
              <Segmented label={t("Grupper etter")} value={grouping()} onChange={setGrouping}
                options={[{ value: "driver", label: t("Agent / leverandør") }, { value: "model", label: t("Modell") }]} />
            }>
              <Show when={rows().length} fallback={<p class="setting muted">{t("Ingen bruk i perioden.")}</p>}>
                <div class="acp-usage-scroll">
                  <table class="acp-usage-table" data-testid="acp-usage-table">
                    <thead>
                      <tr>
                        {header("name", grouping() === "driver" ? t("Agent") : t("Modell"))}
                        {header("sessions", t("Økter / turer"))}
                        {header("totalTokens", t("Tokens (inn / ut / cache)"))}
                        {header("apiEquivalentUsd", t("API-ekvivalent"))}
                        {header("reportedCostUsd", t("Rapportert"))}
                      </tr>
                    </thead>
                    <tbody>
                      <For each={rows()}>{(row) =>
                        <tr>
                          <th scope="row" class="acp-usage-name" title={row.key}>{name(row)}</th>
                          <td>{row.sessions} / {row.turns}</td>
                          <td>
                            <span class="acp-usage-num">{formatTokens(row.totalTokens)}</span>
                            <span class="muted acp-usage-split">{formatTokens(row.uncachedInputTokens)} / {formatTokens(row.outputTokens)} / {formatTokens(cache(row))}</span>
                          </td>
                          <td>
                            <span class="acp-usage-num">{usd(row.apiEquivalentUsd)}</span>
                            <span class="acp-usage-bar" aria-hidden="true">
                              <span style={{ transform: `scaleX(${maxUsd() ? (row.apiEquivalentUsd ?? 0) / maxUsd() : 0})` }} />
                            </span>
                          </td>
                          <td title={row.reportedCostUsd === null ? undefined : costKind(row.reportedCostKind)}>{usd(row.reportedCostUsd)}</td>
                        </tr>
                      }</For>
                    </tbody>
                  </table>
                </div>
              </Show>
            </Group>
          </>;
        }}
      </Show>
    </Page>
  );
}
