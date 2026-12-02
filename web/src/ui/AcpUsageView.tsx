import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { UsageMeterRange, UsageMeterReport, UsageProviderMeter, UsageWindowMeter } from "../../../shared/acp-usage-meter";
import { formatTokens } from "../lib/format";
import { language, localizedFormat, t } from "../lib/i18n";
import {
  applyLocalBudget, chartAxisMaximum, driverAccentColor, formatResetCountdown, localUsageBudget, parseUsageBudget,
  refreshUsageMeter, setLocalUsageBudget, setUsageRange, todayUsageSummary, usageError,
  usageLoading, usageRange, usageReport,
} from "../state/acp-usage-meter";
import { runsFinished } from "../state/home";
import { driverFor } from "../state/workspace-kind";
import { restorePageFocus } from "./acp-page-focus";
import { IconArrowDown, IconArrowUp, IconBack, IconGauge, IconReload } from "./icons";
import { AgentIcon } from "./ModelMenu";
import { Segmented } from "./settings/parts";
import "../styles/acp-usage-view.css";

type Metric = "tokens" | "usd";
const dash = "–";
const number = localizedFormat((locale) => new Intl.NumberFormat(locale));
const percent = localizedFormat((locale) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }));
const currency = localizedFormat((locale) => new Intl.NumberFormat(locale, {
  style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 2, maximumFractionDigits: 8,
}));
const shortCurrency = localizedFormat((locale) => new Intl.NumberFormat(locale, {
  style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", notation: "compact", maximumSignificantDigits: 3,
}));
const shortHour = localizedFormat((locale) => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }));
const shortDate = localizedFormat((locale) => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }));
const fullDate = localizedFormat((locale) => new Intl.DateTimeFormat(locale, { dateStyle: "long" }));

const usd = (value: number | null) => value === null ? dash : currency.format(value);
const metricLabel = (metric: Metric) => metric === "tokens" ? t("Tokens") : t("API-ekvivalent");
const metricValue = (metric: Metric, tokens: number, cost: number | null) => metric === "tokens" ? tokens : cost;
const exactMetric = (metric: Metric, value: number | null) => metric === "usd" ? usd(value) : number.format(value ?? 0);
const windowLabel = (id: UsageWindowMeter["id"]) => id === "5h" ? t("5-timers vindu") : t("7-dagers vindu");
const cacheTokens = (row: { cacheReadTokens: number; cacheWriteTokens: number }) => row.cacheReadTokens + row.cacheWriteTokens;
const rateLimited = (provider: UsageProviderMeter) => provider.windows.some((window) => window.rateLimited);

function Stat(props: { label: string; value: string; exact?: string; children: JSX.Element }) {
  return (
    <div class="usage-meter-card">
      <h2>{props.label}</h2>
      <strong class="usage-meter-stat" title={props.exact}>{props.value}</strong>
      <div class="usage-meter-muted usage-meter-stat-note">{props.children}</div>
    </div>
  );
}

function Summary(props: { report: UsageMeterReport }) {
  const summary = () => props.report.summary;
  return (
    <div class="usage-meter-stats">
      <Stat label={t("Tokens totalt")} value={formatTokens(summary().totalTokens)} exact={number.format(summary().totalTokens)}>
        {t("Inn {input} · Ut {output} · Hurtigbuffer {cache}", {
          input: formatTokens(summary().uncachedInputTokens), output: formatTokens(summary().outputTokens), cache: formatTokens(cacheTokens(summary())),
        })}
      </Stat>
      <Stat label={t("Hurtigbuffer-treff")} value={percent.format(summary().cacheHitRatio)}>
        {t("{tokens} tokens lest fra hurtigbufferen", { tokens: number.format(summary().cacheReadTokens) })}
      </Stat>
      <Stat label={t("API-ekvivalent")} value={summary().apiEquivalentUsd === null ? dash : shortCurrency.format(summary().apiEquivalentUsd!)}
        exact={usd(summary().apiEquivalentUsd)}>
        <span>{t("Estimat i USD etter standard API-priser.")}</span>
        <Show when={summary().totalTokens > 0}>
          <span>{t("{share} av tokenene har kjent pris.", { share: percent.format(summary().pricedTokenShare) })}</span>
        </Show>
      </Stat>
      <Stat label={t("Økter og turer")} value={number.format(summary().sessions)}>
        {t("{turns} turer · {days} aktive dager", { turns: number.format(summary().turns), days: number.format(summary().activeDays) })}
      </Stat>
    </div>
  );
}

function WindowMeter(props: { window: UsageWindowMeter; reference: number | null; maxTokens: number; now: number; color: string }) {
  const meter = createMemo(() => applyLocalBudget(props.window, props.reference));
  const used = () => meter().usedPercent;
  const hasBudget = () => used() !== null;
  const fill = () => hasBudget() ? used()! : props.maxTokens ? 100 * meter().tokens / props.maxTokens : 0;
  const fillColor = () => (used() ?? 0) >= 100 ? "var(--danger)" : (used() ?? 0) >= 85 ? "var(--warn)" : props.color;
  const marker = () => Math.max(0, Math.min(100, meter().elapsedPercent));
  const countdown = () => formatResetCountdown(meter().resetsAt, props.now);
  const label = () => windowLabel(meter().id);
  const remaining = () => t("{remaining} igjen", { remaining: percent.format((meter().remainingPercent ?? 0) / 100) });
  const activity = () => t("{tokens} tokens · {turns} turer", { tokens: number.format(meter().tokens), turns: number.format(meter().turns) });
  const paceLabel = () => {
    switch (meter().pace) {
      case "ahead": return t("Foran tempo");
      case "on": return t("På tempo");
      case "under": return t("Under tempo");
    }
  };

  return (
    <div class="usage-meter-window">
      <div class="usage-meter-window-row">
        <strong>{label()}</strong>
        <Show when={hasBudget()}><strong>{remaining()}</strong></Show>
      </div>
      <div class="usage-meter-track" aria-hidden="true">
        <span class="usage-meter-fill" classList={{ "usage-meter-fill-relative": !hasBudget() }} style={{ width: `${fill()}%`, "background-color": fillColor() }} />
        <Show when={hasBudget()}>
          {/* The tick stays inside the track at 0 % and 100 %. */}
          <span class="usage-meter-marker" style={{ left: `clamp(1px, ${marker()}%, 100% - 1px)` }} />
        </Show>
      </div>
      <div class="usage-meter-window-row usage-meter-muted">
        <span>{activity()}</span>
        <span>{countdown()}</span>
      </div>
      <Show when={paceLabel()} fallback={<span class="usage-meter-muted">{t("Valgfri grense")}</span>}>
        {(pace) => <span class="usage-meter-pace" classList={{ "usage-meter-pace-ahead": meter().pace === "ahead" }}>{pace()}</span>}
      </Show>
    </div>
  );
}

function ProviderWindows(props: { provider: UsageProviderMeter; now: number; maxTokens: Record<UsageWindowMeter["id"], number> }) {
  const budget = () => localUsageBudget(props.provider.driverId);
  const color = () => driverAccentColor(props.provider.driverId);
  const limited = () => rateLimited(props.provider);
  const [editing, setEditing] = createSignal(false);
  const [fiveHours, setFiveHours] = createSignal("");
  const [sevenDays, setSevenDays] = createSignal("");
  const [invalid, setInvalid] = createSignal(false);
  const formId = createUniqueId();
  let toggle: HTMLButtonElement | undefined;

  const close = () => {
    setEditing(false);
    toggle?.focus();
  };
  const open = () => {
    setFiveHours(budget()?.window5hTokens?.toString() ?? "");
    setSevenDays(budget()?.window7dTokens?.toString() ?? "");
    setInvalid(false);
    setEditing(true);
  };
  const save: JSX.EventHandler<HTMLFormElement, SubmitEvent> = (event) => {
    event.preventDefault();
    const window5hTokens = parseUsageBudget(fiveHours());
    const window7dTokens = parseUsageBudget(sevenDays());
    if ((fiveHours().trim() && window5hTokens === null) || (sevenDays().trim() && window7dTokens === null)) {
      setInvalid(true);
      return;
    }
    setLocalUsageBudget(props.provider.driverId, { window5hTokens: window5hTokens ?? undefined, window7dTokens: window7dTokens ?? undefined });
    close();
  };

  return (
    <article class="usage-meter-card usage-meter-provider">
      <div class="usage-meter-provider-head">
        <div class="usage-meter-provider-name">
          <span class="usage-meter-provider-icon"><AgentIcon driver={driverFor(props.provider.driverId)} size={18} /></span>
          <h3>{props.provider.name}</h3>
          <span class="usage-meter-status">
            <span class="usage-meter-dot" classList={{ "usage-meter-dot-warn": limited(), "usage-meter-dot-ok": !limited() && props.provider.ready }} aria-hidden="true" />
            {limited() ? t("Begrenset") : props.provider.ready ? t("Klar") : t("Ikke klar")}
          </span>
        </div>
        <button ref={toggle} type="button" class="btn btn-small" aria-expanded={editing()} aria-controls={editing() ? formId : undefined} onClick={() => editing() ? close() : open()}>
          {budget() ? t("Endre grense") : t("Sett grense")}
        </button>
      </div>
      <Show when={editing()}>
        {/* A native listener: it must stop Escape before the page's own listener closes the page. */}
        <form id={formId} class="usage-meter-budget" onSubmit={save} on:keydown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            close();
          }
        }}>
          <div class="usage-meter-budget-fields">
            <label>
              <span>{windowLabel("5h")}</span>
              <input type="text" ref={(input) => queueMicrotask(() => { if (input.isConnected) input.focus(); })}
                value={fiveHours()} placeholder="5M" aria-invalid={invalid() && !!fiveHours().trim() && parseUsageBudget(fiveHours()) === null}
                onInput={(event) => { setFiveHours(event.currentTarget.value); setInvalid(false); }} />
            </label>
            <label>
              <span>{windowLabel("7d")}</span>
              <input type="text" value={sevenDays()} placeholder="50M"
                aria-invalid={invalid() && !!sevenDays().trim() && parseUsageBudget(sevenDays()) === null}
                onInput={(event) => { setSevenDays(event.currentTarget.value); setInvalid(false); }} />
            </label>
          </div>
          <p class="usage-meter-muted">{t("Personlige referansegrenser i tokens. La et felt stå tomt for å fjerne grensen.")}</p>
          <Show when={invalid()}><p class="usage-meter-error" role="alert">{t("Skriv et positivt antall tokens, for eksempel 500000 eller 5M.")}</p></Show>
          <div class="usage-meter-actions">
            <button type="submit" class="btn btn-small btn-primary">{t("Lagre")}</button>
            <Show when={budget()}>
              <button type="button" class="btn btn-small" onClick={() => { setLocalUsageBudget(props.provider.driverId, {}); close(); }}>{t("Fjern grensene")}</button>
            </Show>
            <button type="button" class="btn btn-small" onClick={close}>{t("Avbryt")}</button>
          </div>
        </form>
      </Show>
      <div class="usage-meter-windows">
        <For each={props.provider.windows}>
          {(window) => <WindowMeter window={window} color={color()} now={props.now} maxTokens={props.maxTokens[window.id]}
            reference={(window.id === "5h" ? budget()?.window5hTokens : budget()?.window7dTokens) ?? null} />}
        </For>
      </div>
    </article>
  );
}

function WindowSection(props: { providers: UsageProviderMeter[]; now: number; onOpenSetup?: () => void }) {
  const byId = createMemo(() => new Map(props.providers.map((provider) => [provider.driverId, provider])));
  const maxima = createMemo(() => {
    const max = { "5h": 0, "7d": 0 };
    for (const provider of props.providers) {
      for (const window of provider.windows) max[window.id] = Math.max(max[window.id], window.tokens);
    }
    return max;
  });

  return (
    <section class="usage-meter-section">
      <h2>{t("Vinduer og tempo")}</h2>
      <Show when={props.providers.length} fallback={
        <div class="usage-meter-card usage-meter-empty">
          <p>{t("Ingen leverandører å vise.")}</p>
          <Show when={props.onOpenSetup}>
            <button type="button" class="btn btn-small" onClick={() => props.onOpenSetup?.()}>{t("Åpne agentoppsett")}</button>
          </Show>
        </div>
      }>
        <div class="usage-meter-providers">
          <For each={[...byId().keys()]}>
            {(id) => <ProviderWindows provider={byId().get(id)!} maxTokens={maxima()} now={props.now} />}
          </For>
        </div>
      </Show>
    </section>
  );
}

const chart = { width: 840, height: 216, left: 91, right: 12, top: 14, bottom: 184 };
const plotWidth = chart.width - chart.left - chart.right;
const plotHeight = chart.bottom - chart.top;
const axisSteps = [1, 0.75, 0.5, 0.25, 0];

function ActivityChart(props: { report: UsageMeterReport; metric: Metric }) {
  const [hovered, setHovered] = createSignal<number>();
  const [focused, setFocused] = createSignal<number>();
  const highlighted = () => hovered() ?? focused();
  const providers = createMemo(() => new Map(props.report.providers.map((provider) => [provider.driverId, provider.name])));
  const hourRangeFormat = createMemo(() => new Intl.DateTimeFormat(language(), { dateStyle: "medium", timeStyle: "short" }));
  const weekRangeFormat = createMemo(() => new Intl.DateTimeFormat(language(), { dateStyle: "medium" }));
  const bins = createMemo(() => props.report.series.map((bucket) => {
    let offset = 0;
    const parts = Object.entries(bucket.byDriver).map(([id, value]) => {
      const amount = metricValue(props.metric, value.tokens, value.apiEquivalentUsd);
      const start = offset;
      offset += amount ?? 0;
      return { id, amount, start, end: offset };
    });
    return { bucket, parts, total: metricValue(props.metric, bucket.totalTokens, bucket.apiEquivalentUsd) };
  }));
  const peak = () => Math.max(0, ...bins().map(({ total }) => total ?? 0));
  const maximum = () => chartAxisMaximum(peak(), props.metric === "tokens");
  const step = () => plotWidth / Math.max(1, bins().length);
  const barWidth = () => Math.min(64, step() * 0.72);
  const xAt = (index: number) => chart.left + (index + 0.5) * step();
  const yAt = (value: number) => chart.bottom - (value / maximum()) * plotHeight;
  const active = () => bins()[highlighted() ?? -1];
  // One tab stop for the whole chart: the arrow keys, Home and End move between the columns.
  const [cursor, setCursor] = createSignal(Number.POSITIVE_INFINITY);
  const tabStop = () => Math.min(cursor(), bins().length - 1);
  const targets: SVGRectElement[] = [];
  const moveTo = (index: number) => {
    const next = Math.max(0, Math.min(bins().length - 1, index));
    setCursor(next);
    targets[next]?.focus();
  };
  // The tooltip stands beside its column, on the side with more room, so it never covers the
  // column it describes and never leaves the chart.
  const tooltipPlace = () => {
    const index = highlighted()!;
    const center = xAt(index) / chart.width * 100;
    const offset = (barWidth() / 2 + 8) / chart.width * 100;
    const room = "100% - min(15rem, 100%)";
    return index >= bins().length / 2
      ? { left: "auto", right: `clamp(0px, ${100 - center + offset}%, ${room})` }
      : { left: `clamp(0px, ${center + offset}%, ${room})`, right: "auto" };
  };
  const displayDate = (bin: (ReturnType<typeof bins>)[number]) => {
    const { startAt, endAt } = bin.bucket;
    const start = new Date(startAt);
    if (props.report.range === "24h") return hourRangeFormat().formatRange(start, new Date(endAt));
    if (props.report.range === "all") return weekRangeFormat().formatRange(start, new Date(endAt - 1));
    return fullDate.format(start);
  };
  const axisLabel = (bin: (ReturnType<typeof bins>)[number]) =>
    (props.report.range === "24h" ? shortHour : shortDate).format(new Date(bin.bucket.startAt));
  const breakdown = (bin: (ReturnType<typeof bins>)[number]) =>
    [displayDate(bin), exactMetric(props.metric, bin.total), ...bin.parts.map((part) =>
      `${providers().get(part.id) ?? part.id} ${exactMetric(props.metric, part.amount)}`)].join(" · ");

  return (
    <section class="usage-meter-section">
      <div class="usage-meter-section-head">
        <h2>{t("Aktivitet")}</h2>
        <Show when={props.report.range === "all"}><span class="usage-meter-muted">{t("Opptil 26 uker")}</span></Show>
      </div>
      <div class="usage-meter-card usage-meter-chart">
        <Show when={peak() > 0} fallback={<p class="usage-meter-empty">{props.metric === "usd" && props.report.summary.apiEquivalentUsd === null
          ? t("Ingen kjent API-pris i perioden.") : t("Ingen aktivitet å vise i perioden.")}</p>}>
          <div class="usage-meter-chart-scroll">
            <div class="usage-meter-chart-canvas">
              <svg viewBox={`0 0 ${chart.width} ${chart.height}`} role="group" aria-label={t("Aktivitet per leverandør")}>
                <For each={axisSteps}>{(fraction) => {
                  const y = chart.bottom - fraction * plotHeight;
                  return <>
                    <line x1={chart.left} x2={chart.width - chart.right} y1={y} y2={y} class="usage-meter-gridline" aria-hidden="true" />
                    <text x={chart.left - 10} y={y} text-anchor="end" dominant-baseline="middle" aria-hidden="true">
                      {props.metric === "tokens" ? formatTokens(fraction * maximum()) : shortCurrency.format(fraction * maximum())}
                    </text>
                  </>;
                }}</For>
                <For each={bins()}>{(bin, index) =>
                  <g>
                    <For each={bin.parts}>{(part) =>
                      <Show when={part.end > part.start}>
                        <rect x={xAt(index()) - barWidth() / 2} y={yAt(part.end)} width={barWidth()} height={yAt(part.start) - yAt(part.end)}
                          fill={driverAccentColor(part.id)} class="usage-meter-chart-bar" aria-hidden="true" />
                      </Show>
                    }</For>
                    <Show when={index() % Math.max(1, Math.ceil(bins().length / 7)) === 0}>
                      <text x={xAt(index())} y={chart.bottom + 22} text-anchor="middle" aria-hidden="true">{axisLabel(bin)}</text>
                    </Show>
                    <rect x={xAt(index()) - step() / 2 + 1} y={chart.top} width={step() - 2} height={plotHeight}
                      rx={4} class="usage-meter-chart-target" classList={{ "usage-meter-chart-highlight": highlighted() === index() }}
                      ref={(target) => { targets[index()] = target; }}
                      tabindex={tabStop() === index() ? 0 : -1} role="img" aria-label={breakdown(bin)}
                      onPointerEnter={() => setHovered(index())} onPointerLeave={() => setHovered(undefined)}
                      onFocus={() => { setCursor(index()); setFocused(index()); }} onBlur={() => setFocused(undefined)}
                      on:keydown={(event) => {
                        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                        switch (event.key) {
                          case "ArrowRight": moveTo(index() + 1); break;
                          case "ArrowLeft": moveTo(index() - 1); break;
                          case "Home": moveTo(0); break;
                          case "End": moveTo(bins().length - 1); break;
                          case "Escape":
                            // The first Escape puts the tooltip away; the next one leaves the page.
                            if (highlighted() === undefined) return;
                            setHovered(undefined);
                            setFocused(undefined);
                            event.stopPropagation();
                            return;
                          default: return;
                        }
                        event.preventDefault();
                      }} />
                  </g>
                }</For>
              </svg>
              <Show when={active()}>{(bin) =>
                <div class="usage-meter-tooltip" aria-hidden="true" style={tooltipPlace()}>
                  <strong>{displayDate(bin())}</strong>
                  <span>{metricLabel(props.metric)} · {exactMetric(props.metric, bin().total)}</span>
                  <For each={bin().parts}>{(part) =>
                    <div class="usage-meter-tooltip-row">
                      <span class="usage-meter-dot" style={{ "background-color": driverAccentColor(part.id) }} />
                      <span>{providers().get(part.id) ?? part.id}</span>
                      <strong>{exactMetric(props.metric, part.amount)}</strong>
                    </div>
                  }</For>
                </div>
              }</Show>
            </div>
          </div>
        </Show>
      </div>
    </section>
  );
}

function ProviderShare(props: { report: UsageMeterReport; metric: Metric }) {
  const shares = createMemo(() => {
    if (props.metric === "tokens") return props.report.providers.filter((provider) => provider.share > 0)
      .map((provider) => ({ provider, share: provider.share }));
    const total = props.report.summary.apiEquivalentUsd ?? 0;
    return total > 0 ? props.report.providers.filter((provider) => (provider.apiEquivalentUsd ?? 0) > 0)
      .map((provider) => ({ provider, share: provider.apiEquivalentUsd! / total }))
      .sort((a, b) => b.share - a.share) : [];
  });

  return (
    <section class="usage-meter-section">
      <h2>{t("Fordeling per leverandør")}</h2>
      <div class="usage-meter-card">
        <Show when={shares().length} fallback={<p class="usage-meter-empty">{t("Ingen verdier å fordele i perioden.")}</p>}>
          <div class="usage-meter-share-track" aria-hidden="true">
            <For each={shares()}>{({ provider, share }) =>
              <span style={{ "flex-grow": share, "background-color": driverAccentColor(provider.driverId) }} />
            }</For>
          </div>
          <ul class="usage-meter-legend">
            <For each={shares()}>{({ provider, share }) =>
              <li>
                <span class="usage-meter-dot" style={{ "background-color": driverAccentColor(provider.driverId) }} aria-hidden="true" />
                <AgentIcon driver={driverFor(provider.driverId)} size={14} />
                <span>{provider.name}</span>
                <strong>{percent.format(share)}</strong>
              </li>
            }</For>
          </ul>
        </Show>
      </div>
    </section>
  );
}

type Grouping = "driver" | "model";
type BreakdownRow = {
  name: string;
  driverId: string;
  driverName: string;
  tokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cache: number;
  cacheHitRatio: number;
  sessions: number;
  turns: number;
  apiEquivalentUsd: number | null;
  reportedCostUsd: number | null;
};
type SortKey = Exclude<keyof BreakdownRow, "driverId" | "driverName">;
type NumericColumn = { key: Exclude<SortKey, "name">; label: string; format?: (value: number) => string };

function Breakdown(props: { report: UsageMeterReport }) {
  const [group, setGroup] = createSignal<Grouping>("driver");
  const [sort, setSort] = createSignal<{ key: SortKey; desc: boolean }>({ key: "tokens", desc: true });
  const numericColumns = createMemo<NumericColumn[]>(() => [
    { key: "tokens", label: t("Tokens") },
    { key: "uncachedInputTokens", label: t("Inn uten hurtigbuffer") },
    { key: "outputTokens", label: t("Ut") },
    { key: "cache", label: t("Hurtigbuffer") },
    { key: "cacheHitRatio", label: t("Hurtigbuffer-treff"), format: percent.format },
    { key: "sessions", label: t("Økter") },
    { key: "turns", label: t("Turer") },
    { key: "apiEquivalentUsd", label: t("API-ekvivalent"), format: usd },
    { key: "reportedCostUsd", label: t("Rapportert kostnad"), format: usd },
  ]);
  const columns = () => [
    { key: "name" as const, label: group() === "driver" ? t("Leverandør") : t("Modell") },
    ...numericColumns(),
  ];
  const rows = createMemo(() => {
    const list: BreakdownRow[] = group() === "driver"
      ? props.report.providers.map((row) => ({ ...row, driverName: row.name, cache: cacheTokens(row) }))
      // A turn is counted under the thread's chosen model and its tokens under the model the agent
      // reports, so «the agent's default» leaves a nameless row without tokens. It says nothing.
      : props.report.models.filter((row) => row.modelId || row.tokens > 0).map((row) => ({
        ...row, name: row.modelId || t("Ukjent modell"), cache: cacheTokens(row),
        cacheHitRatio: row.cacheReadTokens / Math.max(1, row.uncachedInputTokens + row.cacheReadTokens),
      }));
    const { key, desc } = sort();
    const locale = language();
    return list.sort((a, b) => {
      const left = a[key], right = b[key];
      if (left === null) return right === null ? 0 : 1;
      if (right === null) return -1;
      const order = typeof left === "string" ? left.localeCompare(String(right), locale) : left - Number(right);
      return desc ? -order : order;
    });
  });

  return (
    <section class="usage-meter-section">
      <div class="usage-meter-section-head">
        <h2>{t("Detaljer")}</h2>
        <Segmented<Grouping> label={t("Grupper etter")} value={group()} onChange={setGroup}
          options={[{ value: "driver", label: t("Per leverandør") }, { value: "model", label: t("Per modell") }]} />
      </div>
      <div class="usage-meter-card usage-meter-table-card">
        <Show when={rows().length} fallback={<p class="usage-meter-empty">{t("Ingen bruk i perioden.")}</p>}>
          <div class="usage-meter-table-scroll" role="region" tabIndex={0} aria-label={t("Detaljer")}>
            <table class="usage-meter-table">
              <thead>
                <tr>
                  <For each={columns()}>{(column) => {
                    const active = () => sort().key === column.key;
                    return <th scope="col" aria-sort={active() ? sort().desc ? "descending" : "ascending" : undefined}>
                      <button type="button" onClick={() => setSort({ key: column.key, desc: active() ? !sort().desc : column.key !== "name" })}>
                        {column.label}
                        <Show when={active()}>
                          {sort().desc ? <IconArrowDown size={12} /> : <IconArrowUp size={12} />}
                        </Show>
                      </button>
                    </th>;
                  }}</For>
                </tr>
              </thead>
              <tbody>
                <For each={rows()}>{(row) =>
                  <tr>
                    <th scope="row">
                      <div class="usage-meter-table-name">
                        <AgentIcon driver={driverFor(row.driverId)} size={16} />
                        <div>
                          <strong>{row.name}</strong>
                          <Show when={group() === "model"}><span class="usage-meter-muted">{row.driverName}</span></Show>
                        </div>
                      </div>
                    </th>
                    <For each={numericColumns()}>{(column) => {
                      const value = row[column.key];
                      return <td>{value === null ? dash : (column.format ?? number.format)(value)}</td>;
                    }}</For>
                  </tr>
                }</For>
              </tbody>
            </table>
          </div>
        </Show>
      </div>
    </section>
  );
}

export function AcpUsageView(props: { onClose: () => void; onOpenSetup?: () => void }) {
  const [metric, setMetric] = createSignal<Metric>("tokens");
  const [now, setNow] = createSignal(Date.now());
  const headingId = createUniqueId();
  let opener: HTMLElement | null = null;
  const close = () => {
    props.onClose();
    restorePageFocus(opener);
  };
  createEffect(on([usageRange, runsFinished], ([range]) => void refreshUsageMeter(range)));
  onMount(() => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    onCleanup(() => window.clearInterval(timer));
  });

  return (
    <section class="usage-meter-view" aria-labelledby={headingId} data-testid="acp-usage-view"
      on:keydown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}>
      <div class="usage-meter-body">
        <header class="usage-meter-header">
          <button type="button" class="usage-meter-back" onClick={close}><IconBack size={16} />{t("Tilbake til tråder")}</button>
          <div class="usage-meter-heading">
            <div>
              <h1 id={headingId}>{t("Bruk og grenser")}</h1>
              <p class="usage-meter-muted">{t("Tokenbruk og registrerte bruksgrenser for ACP- og Pi-agenter.")}</p>
            </div>
            <div class="usage-meter-toolbar">
              <Segmented<UsageMeterRange> label={t("Periode")} value={usageRange()} onChange={setUsageRange} options={[
                { value: "24h", label: t("24 t") }, { value: "7d", label: t("7 dager") },
                { value: "30d", label: t("30 dager") }, { value: "all", label: t("Totalt") },
              ]} />
              <Segmented<Metric> label={t("Måleenhet")} value={metric()} onChange={setMetric} options={[
                { value: "tokens", label: metricLabel("tokens") }, { value: "usd", label: metricLabel("usd") },
              ]} />
              <button type="button" class="icon-button usage-meter-refresh" disabled={usageLoading()} aria-label={t("Oppdater bruksdata")}
                title={t("Oppdater bruksdata")} onClick={() => void refreshUsageMeter()}><IconReload size={16} /></button>
            </div>
          </div>
        </header>
        <Show when={usageError()}>{(error) => <p class="usage-meter-error" role="alert">{error()}</p>}</Show>
        <div class="usage-meter-content" aria-busy={usageLoading()}>
          <Show when={usageReport()} fallback={<Show when={!usageError()}><p role="status" class="usage-meter-muted">{t("Henter statistikk…")}</p></Show>}>
            {(report) => <>
              <Summary report={report()} />
              <WindowSection providers={report().providers} now={now()} onOpenSetup={props.onOpenSetup} />
              <ActivityChart report={report()} metric={metric()} />
              <ProviderShare report={report()} metric={metric()} />
              <Breakdown report={report()} />
            </>}
          </Show>
        </div>
      </div>
    </section>
  );
}

const compactTokens = localizedFormat((locale) => new Intl.NumberFormat(locale === "nb" ? "en" : locale, {
  notation: "compact", maximumFractionDigits: 1,
}));

export function AcpSidebarUsagePill(props: { active: boolean; onClick: () => void }) {
  const today = createMemo(todayUsageSummary);
  const title = () => {
    const tokens = today().tokens;
    return tokens === undefined ? undefined : t("{tokens} tokens de siste 24 timene", { tokens: number.format(tokens) });
  };
  return (
    <button type="button" class="nav-item usage-meter-sidebar" aria-current={props.active ? "page" : undefined} title={title()}
      data-testid="acp-sidebar-usage" onClick={props.onClick}>
      <IconGauge size={17} />
      <span>{t("Bruk")}</span>
      <span class="sr-only">{title()}</span>
      <span class="nav-count usage-meter-sidebar-readout" aria-hidden="true">
        {today().tokens === undefined ? dash : compactTokens.format(today().tokens!).replace(/K$/, "k")}
      </span>
      <Show when={today().rateLimited}>
        <span class="usage-meter-dot usage-meter-dot-warn" role="img" aria-label={t("En leverandør er bruksbegrenset")} />
      </Show>
    </button>
  );
}
