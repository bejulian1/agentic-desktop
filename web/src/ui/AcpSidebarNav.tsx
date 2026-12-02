import { createMemo, createSignal, For, onMount, Show, type JSX } from "solid-js";
import type { ProviderConfig, Thread } from "../../../shared/protocol";
import { formatTokens } from "../lib/format";
import { t } from "../lib/i18n";
import { acpView, openAcpSetup, openAcpUsage, summarizeDriverReadiness } from "../state/acp-setup-state";
import { app, projectGroup, report, saveSettings, setProjectGroup, setSettingsOpen } from "../state/app";
import { closeArtifacts, room } from "../state/artifacts";
import { openProfile, profileOpen } from "../state/nav";
import { closeSkills } from "../state/skills-workspace";
import { setSnoozed, toggleArchived } from "../state/thread-actions";
import { drivers } from "../state/workspace-kind";
import { AcpSidebarUsagePill } from "./AcpUsageView";
import { IconCheck, IconGauge, IconSettings, IconSliders } from "./icons";
import { IconSnooze } from "./nav-icons";
import "../styles/acp-taste.css";

if (!import.meta.env.SSR) void import("../styles/api-taste.css");

type SidebarMode = "inbox" | "threads" | "projects";

export function acpSidebarMode(inbox: boolean, projectGroup: "project" | "list"): SidebarMode {
  if (inbox) return "inbox";
  return projectGroup === "list" ? "threads" : "projects";
}

export function partitionInboxAttention(threads: readonly Thread[], unread: ReadonlySet<string>) {
  const attention: Thread[] = [];
  const recent: Thread[] = [];
  for (const thread of threads) {
    const needsAttention = thread.pendingApprovals > 0 || (thread.pendingQuestions ?? 0) > 0
      || thread.lastStatus === "error" || unread.has(thread.id);
    (needsAttention ? attention : recent).push(thread);
  }
  return { attention, recent };
}

export function SidebarViewSwitch(props: { inbox: boolean; attentionCount: number }) {
  const mode = () => acpSidebarMode(props.inbox, projectGroup());
  const views = [
    { id: "inbox", label: () => t("Innboks") },
    { id: "threads", label: () => t("Tråder") },
    { id: "projects", label: () => t("Prosjekter") },
  ] as const;
  const pick = (view: SidebarMode) => {
    if (view === mode()) return;
    if (view === "inbox") {
      void saveSettings({ sidebarGroupBy: "inbox" }).catch(report);
    } else {
      setProjectGroup(view === "threads" ? "list" : "project");
      if (props.inbox) void saveSettings({ sidebarGroupBy: "project" }).catch(report);
    }
  };

  return (
    <div class="acp-sidebar-views" data-testid="acp-sidebar-views" role="group" aria-label={t("Sidepanelets visning")}>
      <For each={views}>{(view) => (
        <button type="button" data-acp-view={view.id} aria-pressed={mode() === view.id} onClick={() => pick(view.id)}>
          <span class="acp-sidebar-view-label" title={view.label()}>{view.label()}</span>
          <Show when={view.id === "inbox" && props.attentionCount > 0}>
            <span class="acp-sidebar-count">{props.attentionCount}</span>
          </Show>
        </button>
      )}</For>
    </div>
  );
}

export function AcpSidebarNav(props: { inbox: boolean; attentionCount: number; afterPick: () => void }) {
  const readiness = createMemo(() => summarizeDriverReadiness(drivers(), app.settings.enabledExternalDrivers ?? []));
  return (
    <div class="acp-sidebar-nav">
      <SidebarViewSwitch inbox={props.inbox} attentionCount={props.attentionCount} />
      <AcpSidebarUsagePill active={acpView() === "usage"} onClick={() => { openAcpUsage(); props.afterPick(); }} />
      <button type="button" class="nav-item acp-nav-setup" data-testid="acp-nav-setup" aria-current={acpView() === "setup" ? "page" : undefined}
        onClick={() => { openAcpSetup(); props.afterPick(); }}>
        <IconSettings size={16} />
        <span>{t("Oppsett")}</span>
        <span class="nav-count acp-sidebar-count" data-tone={readiness().ready > 0 ? "ok" : "warn"}>
          {readiness().ready}/{readiness().total}
        </span>
      </button>
    </div>
  );
}

export function countConfiguredApiProviders(providers: readonly Pick<ProviderConfig, "kind" | "hasKey" | "localKind">[]): number {
  return providers.filter((provider) => provider.kind !== "mock" && (provider.hasKey || provider.localKind)).length;
}

export function ApiSidebarNav(props: { inbox: boolean; attentionCount: number; afterPick: () => void }) {
  const [usage, setUsage] = createSignal<typeof import("../state/home")>();
  const tokenCount = createMemo(() => {
    const tokens = usage()?.homeStats("7d")?.totalTokens;
    return tokens ? formatTokens(tokens) : "–";
  });
  const readyProviders = createMemo(() => countConfiguredApiProviders(app.providers));
  onMount(() => {
    void import("../state/home").then((home) => {
      setUsage(home);
      home.loadHomeStats("7d");
    }).catch(report);
  });

  return (
    <div class="acp-sidebar-nav">
      <SidebarViewSwitch inbox={props.inbox} attentionCount={props.attentionCount} />
      <button type="button" class="nav-item api-nav-usage" data-testid="api-nav-usage"
        aria-current={profileOpen() && !room() ? "page" : undefined}
        onClick={() => { closeArtifacts(); closeSkills(); openProfile(); props.afterPick(); }}>
        <IconGauge size={16} />
        <span>{t("Bruk")}</span>
        <span class="nav-count acp-sidebar-count" title={t("Siste 7 dager")}>{tokenCount()}</span>
      </button>
      <button type="button" class="nav-item api-nav-providers" data-testid="api-nav-providers"
        onClick={() => { setSettingsOpen("providers"); props.afterPick(); }}>
        <IconSliders size={16} />
        <span>{t("Leverandører")}</span>
        <span class="nav-count acp-sidebar-count" data-tone={readyProviders() > 0 ? "ok" : "warn"}>{readyProviders()}</span>
      </button>
    </div>
  );
}

export function AcpInboxRows(props: { threads: Thread[]; unread: ReadonlySet<string>; renderThread: (thread: Thread) => JSX.Element }) {
  const sections = createMemo(() => partitionInboxAttention(props.threads, props.unread));
  return (
    <Show when={props.threads.length} fallback={<div class="sidebar-empty">{t("Innboksen er tom")}</div>}>
      <Show when={sections().attention.length}>
        <h3 class="acp-inbox-label"><span>{t("Trenger deg")}</span><span class="acp-sidebar-count">{sections().attention.length}</span></h3>
        <For each={sections().attention}>{props.renderThread}</For>
      </Show>
      <Show when={sections().recent.length}>
        <h3 class="acp-inbox-label">{t("Nylig")}</h3>
        <For each={sections().recent}>{props.renderThread}</For>
      </Show>
    </Show>
  );
}

export function AcpInboxTriage(props: { thread: Thread }) {
  return <>
    <button type="button" class="icon-button thread-triage-done" aria-label={t("Merk som ferdig og arkiver")}
      title={t("Merk som ferdig og arkiver")} onClick={() => void toggleArchived(props.thread)}>
      <IconCheck size={14} />
    </button>
    <button type="button" class="icon-button thread-triage-snooze" aria-label={t("Utsett i 2 timer")}
      title={t("Utsett i 2 timer")} onClick={() => void setSnoozed(props.thread, Date.now() + 2 * 3_600_000)}>
      <IconSnooze size={13} />
    </button>
  </>;
}
