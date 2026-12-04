import { createEffect, createMemo, createResource, createSignal, createUniqueId, For, on, onMount, Show } from "solid-js";
import type { ProfileStats } from "../../../shared/protocol";
import { get } from "../lib/api";
import { formatTokens } from "../lib/format";
import { language, localizedFormat, plural, t } from "../lib/i18n.ts";
import { app, setSettingsOpen } from "../state/app";
import { aggregateProviderShares, apiProviderColor, type ApiProviderShare } from "../state/api-profile-usage.ts";
import { runsFinished } from "../state/home";
import { closeProfile } from "../state/nav";
import { restorePageFocus } from "./restore-page-focus";
import { IconBack } from "./icons";
import { providerFamily, ProviderGlyph, providerLabel } from "./ProviderGlyph";
import { providerBrand } from "./ProviderIcon";
import { initials } from "./Sidebar";
import { useTokenTooltip } from "./TokenTooltip";
import "../styles/api-profile-taste.css";

const CELL = 11;
const GAP = 3;
const PLOT_HEIGHT = 7 * (CELL + GAP);
const AXIS_HEIGHT = 26;
const AXIS_BASELINE = PLOT_HEIGHT + 19;
const MONTHS = ["jan", "feb", "mar", "apr", "mai", "jun", "jul", "aug", "sep", "okt", "nov", "des"];
const monthFormat = localizedFormat(locale => new Intl.DateTimeFormat(locale, { month: "short" }));
const number = localizedFormat(locale => new Intl.NumberFormat(locale));
const percent = localizedFormat(locale => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }));
type Day = ProfileStats["year"][number];
const usd = localizedFormat(locale => new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 2 }));

// v1.6: the page has three views, like the usage pages it follows: what it cost, the tokens, and
// the providers' limits. Tokens is the default and holds the charts.
type UsageView = "cost" | "tokens" | "limits";
const usageViews: Array<{ value: UsageView; label: () => string }> = [
  { value: "cost", label: () => t("Kostnad") },
  { value: "tokens", label: () => t("Tokens") },
  { value: "limits", label: () => t("Grenser") },
];

const activityViews = [
  { value: "daily", label: () => t("Daglig") },
  { value: "weekly", label: () => t("Ukentlig") },
  { value: "cumulative", label: () => t("Akkumulert") },
] as const;

export function formatLongDuration(ms: number | null): string {
  if (ms === null || ms <= 0) return "–";
  if (ms < 1000) return t("under 1 s");
  const s = Math.round(ms / 1000);
  if (s < 60) return t("{seconds} s", { seconds: s });
  const m = Math.floor(s / 60);
  if (m < 60) return t("{minutes} min {seconds} s", { minutes: m, seconds: s % 60 });
  const h = Math.floor(m / 60);
  return t("{hours} t {minutes} min", { hours: h, minutes: m % 60 });
}

const days = (count: number) => plural(count, "{count} dag", "{count} dager");
const dateLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(language(), { day: "numeric", month: "short", year: "numeric" });

// Months along the bottom, at the first week that starts in a new month.
function monthMarks(year: Day[]): Array<{ week: number; label: string }> {
  const marks: Array<{ week: number; label: string }> = [];
  let last = -1;
  for (let i = 0; i < year.length; i += 7) {
    const month = Number(year[i].date.slice(5, 7)) - 1;
    if (month !== last) {
      // Not in the last two weeks, where the label would be cut off.
      if (i / 7 < year.length / 7 - 2) marks.push({ week: i / 7, label: language() === "nb" ? MONTHS[month] : monthFormat.format(new Date(2000, month, 1)) });
      last = month;
    }
  }
  return marks;
}

function Daily(props: { year: Day[] }) {
  const tip=useTokenTooltip();
  const levels = createMemo(() => {
    const used = props.year.map((d) => d.tokens).filter((v) => v > 0).sort((a, b) => a - b);
    const at = (q: number) => used[Math.min(used.length - 1, Math.floor(q * used.length))] ?? 0;
    return [at(0.25), at(0.5), at(0.75)];
  });
  const level = (d: Day) => {
    const value = d.tokens || (d.runs ? 1 : 0);
    if (value <= 0) return 0;
    const [a, b, c] = levels();
    return value <= a ? 1 : value <= b ? 2 : value <= c ? 3 : 4;
  };
  const weeks = () => Math.ceil(props.year.length / 7);
  const width = () => weeks() * (CELL + GAP) - GAP;
  return (
    <>{tip.tooltip()}<svg class="profile-chart" viewBox={`0 0 ${width()} ${PLOT_HEIGHT + AXIS_HEIGHT}`} role="img" aria-label={t("Tokens per dag det siste året")} data-testid="profile-daily">
      <For each={props.year}>
        {(day, i) => (
          <rect x={Math.floor(i() / 7) * (CELL + GAP)} y={(i() % 7) * (CELL + GAP)} width={CELL} height={CELL} rx={2.5} class={`heat-${level(day)}`} {...tip.bind(day.date,day.tokens,false,i()===0)} />
        )}
      </For>
      <For each={monthMarks(props.year)}>
        {(m) => <text class="profile-axis" x={m.week * (CELL + GAP)} y={AXIS_BASELINE}>{m.label}</text>}
      </For>
    </svg></>
  );
}

function Weekly(props: { year: Day[] }) {
  const tip=useTokenTooltip();
  const weeks = createMemo(() => {
    const out: Array<{ start: string; tokens: number }> = [];
    for (let i = 0; i < props.year.length; i += 7) {
      const slice = props.year.slice(i, i + 7);
      out.push({ start: slice[0].date, tokens: slice.reduce((sum, d) => sum + d.tokens, 0) });
    }
    return out;
  });
  const max = () => Math.max(1, ...weeks().map((w) => w.tokens));
  return (
    <>{tip.tooltip()}<svg class="profile-chart" viewBox={`0 0 ${weeks().length * (CELL + GAP) - GAP} ${PLOT_HEIGHT + AXIS_HEIGHT}`} role="img" aria-label={t("Tokens per uke det siste året")} data-testid="profile-weekly">
      <For each={weeks()}>
        {(w, i) => {
          const h = () => (w.tokens ? Math.max(2, (w.tokens / max()) * PLOT_HEIGHT) : 1);
          return (
            <rect x={i() * (CELL + GAP)} y={PLOT_HEIGHT - h()} width={CELL} height={h()} rx={2} class={w.tokens ? "heat-3" : "heat-0"} {...tip.bind(w.start,w.tokens,true,i()===0)} />
          );
        }}
      </For>
      <For each={monthMarks(props.year)}>
        {(m) => <text class="profile-axis" x={m.week * (CELL + GAP)} y={AXIS_BASELINE}>{m.label}</text>}
      </For>
    </svg></>
  );
}

function Cumulative(props: { year: Day[] }) {
  const width = () => Math.ceil(props.year.length / 7) * (CELL + GAP) - GAP;
  const points = createMemo(() => {
    let sum = 0;
    const totals = props.year.map((d) => (sum += d.tokens));
    const max = Math.max(1, sum);
    const step = width() / Math.max(1, totals.length - 1);
    return totals.map((t, i) => [i * step, PLOT_HEIGHT - (t / max) * (PLOT_HEIGHT - 2)] as const);
  });
  const line = () => points().map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  const total = () => props.year.reduce((s, d) => s + d.tokens, 0);
  return (
    <svg class="profile-chart" viewBox={`0 0 ${width()} ${PLOT_HEIGHT + AXIS_HEIGHT}`} role="img" aria-label={t("Tokens lagt sammen det siste året: {tokens}", { tokens: formatTokens(total()) })} data-testid="profile-cumulative">
      <path class="profile-area" d={`${line()}L${width()} ${PLOT_HEIGHT}L0 ${PLOT_HEIGHT}Z`} />
      <path class="profile-line" d={line()} />
      <For each={monthMarks(props.year)}>
        {(m) => <text class="profile-axis" x={m.week * (CELL + GAP)} y={AXIS_BASELINE}>{m.label}</text>}
      </For>
    </svg>
  );
}

function Activity(props: { stats: ProfileStats }) {
  const [view, setView] = createSignal<(typeof activityViews)[number]["value"]>("daily");
  const headingId = createUniqueId();
  const panelId = createUniqueId();
  const tabs: HTMLButtonElement[] = [];
  const selectTab = (event: KeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const last = activityViews.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = index === 0 ? last : index - 1; break;
      case "ArrowRight": next = index === last ? 0 : index + 1; break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }
    event.preventDefault();
    setView(activityViews[next].value);
    tabs[next].focus();
  };

  return (
    <section class="profile-card" aria-labelledby={headingId}>
      <div class="profile-section-head">
        <h2 id={headingId}>{t("Tokenaktivitet")}</h2>
        <div class="profile-views" role="tablist" aria-label={t("Visning")}>
          <For each={activityViews}>{(option, index) =>
            <button ref={(button) => { tabs[index()] = button; }} type="button" role="tab"
              id={`${panelId}-${option.value}`} aria-controls={panelId}
              aria-selected={view() === option.value} tabIndex={view() === option.value ? 0 : -1}
              onClick={() => setView(option.value)} onKeyDown={(event) => selectTab(event, index())}>
              {option.label()}
            </button>
          }</For>
        </div>
      </div>
      <div class="profile-activity" id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${view()}`}
        tabIndex={view() === "cumulative" ? 0 : undefined}>
        {view() === "daily" ? <Daily year={props.stats.year} /> : view() === "weekly" ? <Weekly year={props.stats.year} /> : <Cumulative year={props.stats.year} />}
      </div>
      <p class="profile-foot">
        {plural(props.stats.activeDays,
          "{runs} kjøringer i {threads} tråder, {count} dag i bruk. Tellingen kommer fra databasen på denne maskinen.",
          "{runs} kjøringer i {threads} tråder, {count} dager i bruk. Tellingen kommer fra databasen på denne maskinen.",
          { runs: props.stats.runs, threads: props.stats.threads })}
      </p>
    </section>
  );
}

function resolveModelProvider({ modelId, name }: { modelId: string; name: string }) {
  const model = app.models.find((item) => item.id === modelId);
  const provider = model && app.providers.find((item) => item.id === model.providerId);
  const family = model ? providerFamily(model, provider) : providerBrand(undefined, { model: modelId, name });
  return { family, label: providerLabel(family, provider?.name), provider };
}

function ProviderShare(props: { shares: ApiProviderShare[] }) {
  const headingId = createUniqueId();
  return (
    <section class="profile-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t("Fordeling per leverandør")}</h2>
      <div class="profile-share-track" aria-hidden="true">
        <For each={props.shares}>{(item) =>
          <span style={{ width: `${item.share * 100}%`, "background-color": item.color }} />
        }</For>
      </div>
      <ul class="profile-share-legend">
        <For each={props.shares}>{(item) =>
          <li>
            <span class="profile-share-dot" style={{ "background-color": item.color }} aria-hidden="true" />
            <ProviderGlyph family={item.family} provider={item.provider} size={14} />
            <span>{item.label}</span>
            <span class="profile-share-tokens">{t("{tokens} tokens", { tokens: number.format(item.tokens) })}</span>
            <strong>{percent.format(item.share)}</strong>
          </li>
        }</For>
      </ul>
    </section>
  );
}

function Models(props: { stats: ProfileStats }) {
  const headingId = createUniqueId();
  return (
    <section class="profile-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t("Modeller")}</h2>
      <ul class="profile-models">
        <For each={props.stats.byModel.slice(0, 8)}>{(model) => {
          const resolved = createMemo(() => resolveModelProvider(model));
          const share = () => Math.max(0, model.tokens) / Math.max(1, props.stats.totalTokens);
          return (
            <li class="profile-model">
              <span class="profile-model-identity">
                <ProviderGlyph family={resolved().family} provider={resolved().provider} size={15} />
                <span class="profile-model-name">{model.name}</span>
              </span>
              <span class="profile-model-bar" aria-hidden="true">
                <span style={{ transform: `scaleX(${Math.min(1, share())})`, "background-color": apiProviderColor(resolved().family) }} />
              </span>
              <span class="profile-model-value">{t("{tokens} tokens", { tokens: number.format(model.tokens) })}</span>
              <strong class="profile-model-share">{percent.format(share())}</strong>
            </li>
          );
        }}</For>
      </ul>
    </section>
  );
}

function Cost(props: { stats: ProfileStats }) {
  const headingId = createUniqueId();
  const kpis = () => [
    { label: t("Kostnad"), value: props.stats.costUsd === null ? "–" : usd.format(props.stats.costUsd), title: t("Summert over tråder med modellpris. Sett pris per million tokens i Leverandører.") },
    { label: t("Tokens inn"), value: formatTokens(props.stats.inputTokens), title: t("{tokens} tokens", { tokens: number.format(props.stats.inputTokens) }) },
    { label: t("Tokens ut"), value: formatTokens(props.stats.outputTokens), title: t("{tokens} tokens", { tokens: number.format(props.stats.outputTokens) }) },
    { label: t("Kjøringer"), value: number.format(props.stats.runs), title: undefined },
  ];
  return (
    <>
      <div class="profile-kpis" data-testid="profile-cost">
        <For each={kpis()}>{(kpi) => (
          <div class="profile-kpi" title={kpi.title}>
            <span class="profile-tile-label">{kpi.label}</span>
            <strong class="profile-kpi-value">{kpi.value}</strong>
          </div>
        )}</For>
      </div>
      <section class="profile-card" aria-labelledby={headingId}>
        <h2 id={headingId}>{t("Fordeling")}</h2>
        <Show when={props.stats.byModel.length} fallback={<p class="profile-foot">{t("Ingen bruk ennå.")}</p>}>
          <table class="profile-table">
            <thead><tr><th scope="col">{t("Modell")}</th><th scope="col">{t("Andel")}</th><th scope="col">{t("Kjøringer")}</th><th scope="col">{t("Tokens")}</th></tr></thead>
            <tbody>
              <For each={props.stats.byModel}>{(model) => {
                const resolved = createMemo(() => resolveModelProvider(model));
                return (
                  <tr>
                    <th scope="row"><span class="profile-model-identity"><ProviderGlyph family={resolved().family} provider={resolved().provider} size={14} /><span class="profile-model-name">{model.name}</span></span></th>
                    <td>{percent.format(Math.max(0, model.tokens) / Math.max(1, props.stats.totalTokens))}</td>
                    <td>{number.format(model.runs)}</td>
                    <td>{formatTokens(model.tokens)}</td>
                  </tr>
                );
              }}</For>
            </tbody>
          </table>
        </Show>
        <p class="profile-foot">{props.stats.costUsd === null
          ? t("Ingen av modellene har pris ennå. Sett pris per million tokens i Leverandører for å se kostnaden.")
          : t("Kostnaden regnes bare for modeller med pris, med prisene du har satt i Leverandører.")}</p>
      </section>
    </>
  );
}

function Limits() {
  const headingId = createUniqueId();
  const ready = () => app.providers.filter((provider) => provider.kind !== "mock" && (provider.hasKey || provider.localKind));
  return (
    <section class="profile-card" aria-labelledby={headingId} data-testid="profile-limits">
      <h2 id={headingId}>{t("Grenser")}</h2>
      <p class="profile-foot">{t("Leverandørene sender ikke kvoter eller grenser til appen. Grensene for kontoen din står hos hver leverandør.")}</p>
      <Show when={ready().length} fallback={<p class="profile-foot">{t("Ingen leverandører er koblet til ennå.")}</p>}>
        <ul class="profile-limit-list">
          <For each={ready()}>{(provider) => (
            <li>
              <span class="profile-model-identity"><ProviderGlyph family={providerBrand(provider)} provider={provider} size={14} /><span class="profile-model-name">{provider.name}</span></span>
              <span class="profile-limit-state">{t("Ikke rapportert")}</span>
            </li>
          )}</For>
        </ul>
      </Show>
      <div><button type="button" class="btn btn-small" onClick={() => setSettingsOpen("providers")}>{t("Åpne Leverandører")}</button></div>
    </section>
  );
}

function rememberPageOpener(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

export default function ProfilePage() {
  const [stats, { refetch }] = createResource(() => get<ProfileStats>("/api/profile"));
  const providerShares = createMemo(() => aggregateProviderShares(stats()?.byModel ?? [], resolveModelProvider));
  let heading!: HTMLHeadingElement;
  let opener: HTMLElement | null = null;
  onMount(() => {
    opener = rememberPageOpener();
    heading.focus({ preventScroll: true });
  });
  const close = () => {
    closeProfile();
    restorePageFocus(opener);
  };
  // Counted again when a run ends while the page is open, never on a timer.
  createEffect(on(runsFinished, () => void refetch(), { defer: true }));
  const name = () => app.settings.profileName?.trim() || t("Profil");
  const [usageView, setUsageView] = createSignal<UsageView>("tokens");
  const usageTabs: HTMLButtonElement[] = [];
  const usagePanelId = createUniqueId();
  const pickView = (event: KeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const last = usageViews.length - 1;
    const next = event.key === "ArrowLeft" ? (index === 0 ? last : index - 1) : event.key === "ArrowRight" ? (index === last ? 0 : index + 1) : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
    if (next < 0) return;
    event.preventDefault();
    setUsageView(usageViews[next].value);
    usageTabs[next].focus();
  };

  const tiles = (s: ProfileStats) => [
    { label: t("Totalt antall tokens"), value: formatTokens(s.totalTokens), title: t("{tokens} tokens", { tokens: s.totalTokens.toLocaleString(language()) }) },
    { label: t("Høyeste antall tokens på en dag"), value: s.peakDay ? formatTokens(s.peakDay.tokens) : "–", title: s.peakDay ? dateLabel(s.peakDay.date) : undefined },
    { label: t("Lengste oppgave"), value: formatLongDuration(s.longestRunMs), title: t("Den lengste kjøringen fra start til slutt") },
    { label: t("Lengste rekke"), value: days(s.longestStreak), title: t("Flest dager på rad med bruk") },
    { label: t("Nåværende rekke"), value: days(s.currentStreak), title: t("Dager på rad til i dag") },
  ];

  return (
    <section class="profile-page" aria-label={t("Profil")} data-testid="profile-page" on:keydown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // Let the chart's tooltip handle the first Escape while it describes the focused cell.
      if (event.target instanceof SVGRectElement && document.getElementById(event.target.getAttribute("aria-describedby") ?? "")) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <header class="profile-page-bar">
        <div class="profile-identity">
          <span class="avatar profile-avatar" aria-hidden="true">{initials(app.settings.profileName)}</span>
          <div>
            <h1 class="profile-page-name" ref={heading} tabIndex={-1}>{name()}</h1>
            <p class="profile-local">{t("Lokal profil på denne maskinen")}</p>
          </div>
        </div>
        <div class="profile-actions">
          <div class="profile-segments" role="tablist" aria-label={t("Bruksvisning")} data-testid="profile-segments">
            <For each={usageViews}>{(option, index) => (
              <button ref={(button) => { usageTabs[index()] = button; }} type="button" role="tab" id={`${usagePanelId}-${option.value}`}
                aria-controls={usagePanelId} aria-selected={usageView() === option.value} tabIndex={usageView() === option.value ? 0 : -1}
                onClick={() => setUsageView(option.value)} onKeyDown={(event) => pickView(event, index())}>{option.label()}</button>
            )}</For>
          </div>
          <button type="button" class="btn btn-small" onClick={() => setSettingsOpen("usage")}>{t("Bruk og navn")}</button>
          <button type="button" class="profile-back" title={t("Lukk profilen")} onClick={close}><IconBack size={16} />{t("Tilbake til tråder")}</button>
        </div>
      </header>
      <div class="profile-page-body" id={usagePanelId} role="tabpanel" aria-labelledby={`${usagePanelId}-${usageView()}`}>
        <Show when={usageView() === "tokens"} fallback={
          <Show when={stats()} fallback={<div class="profile-tiles profile-loading" role="status"><span class="sr-only">{t("Teller…")}</span></div>}>
            {(s) => usageView() === "cost" ? <Cost stats={s()} /> : <Limits />}
          </Show>
        }>
        <Show
          when={stats()}
          fallback={
            <div class="profile-tiles profile-loading" role="status">
              <span class="sr-only">{t("Teller…")}</span>
              <For each={Array.from({ length: 5 })}>
                {() => <div class="profile-tile" aria-hidden="true"><span class="skeleton skeleton-line" /><span class="skeleton skeleton-line short" /></div>}
              </For>
            </div>
          }
        >
          {(s) => (
            <>
              <div class="profile-tiles" data-testid="profile-tiles">
                <For each={tiles(s())}>
                  {(tile) => (
                    <div class="profile-tile" title={tile.title}>
                      <span class="profile-tile-label">{tile.label}</span>
                      <strong class="profile-tile-value">{tile.value}</strong>
                    </div>
                  )}
                </For>
              </div>
              <Show when={providerShares().length > 0}>
                <ProviderShare shares={providerShares()} />
              </Show>
              <Activity stats={s()} />
              <Show when={s().byModel.length}>
                <Models stats={s()} />
              </Show>
            </>
          )}
        </Show>
        </Show>
      </div>
    </section>
  );
}
