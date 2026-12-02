import { createMemo, For, Show, type JSX } from "solid-js";
import type { Thread } from "../../../shared/protocol";
import { t } from "../lib/i18n";
import { acpView, openAcpSetup, openAcpUsage, summarizeDriverReadiness } from "../state/acp-setup-state";
import { app, projectGroup, report, saveSettings, setProjectGroup } from "../state/app";
import { setSnoozed, toggleArchived } from "../state/thread-actions";
import { drivers } from "../state/workspace-kind";
import { AcpSidebarUsagePill } from "./AcpUsageView";
import { IconCheck, IconSettings } from "./icons";
import { IconSnooze } from "./nav-icons";
import "../styles/acp-taste.css";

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

export function AcpSidebarNav(props: { inbox: boolean; attentionCount: number; afterPick: () => void }) {
  const mode = () => acpSidebarMode(props.inbox, projectGroup());
  const readiness = createMemo(() => summarizeDriverReadiness(drivers(), app.settings.enabledExternalDrivers ?? []));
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
    <div class="acp-sidebar-nav">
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
