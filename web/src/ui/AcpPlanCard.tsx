import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { AcpPlanEntry } from "../../../shared/protocol";
import { patch, post } from "../lib/api";
import { t } from "../lib/i18n";
import { app, report, setApp, toast } from "../state/app";
import { planCompletedAt, planFor } from "../state/acp-plan";
import {
  handoffAvailable, PLAN_AUTO_COLLAPSE_MS, planAsPlainText, planProgress, shouldAutoCollapse,
} from "../state/acp-plan-logic";
import { peekModel, type TextRow } from "../state/thread-model";
import { IconCheck, IconChevronDown } from "./icons";
import "../styles/acp-plan.css";

const statuses = {
  pending: () => t("Venter"),
  in_progress: () => t("Pågår"),
  completed: () => t("Ferdig"),
} satisfies Record<AcpPlanEntry["status"], () => string>;

const priorities = {
  high: () => t("Høy prioritet"),
  medium: () => t("Middels prioritet"),
  low: () => t("Lav prioritet"),
} satisfies Record<NonNullable<AcpPlanEntry["priority"]>, () => string>;

// The same thread can be visible in more than one pane.
const [handoffs, setHandoffs] = createStore<Record<string, boolean | undefined>>({});

export function AcpPlanCard(props: { threadId: string; registerShortcut: (handler?: (event: KeyboardEvent) => boolean) => void }) {
  const thread = () => app.threads[props.threadId];
  const entries = () => planFor(props.threadId);
  const progress = createMemo(() => planProgress(entries()));
  const hasEntries = createMemo(() => progress().total > 0);
  const assistantAnswer = createMemo(() => {
    const chunks = peekModel(props.threadId)?.chunks() ?? [];
    for (let index = chunks.length - 1; index >= 0; index--) {
      const answer = chunks[index].rows().findLast((row): row is TextRow => row.kind === "text" && !row.importedNote);
      if (answer) return answer;
    }
  });
  const canHandoff = () => handoffAvailable(thread(), entries(), !!assistantAnswer());
  const submitting = () => !!handoffs[props.threadId];
  const showHandoff = () => canHandoff() || submitting();
  const listId = `acp-plan-list-${createUniqueId()}`;
  const [expanded, setExpanded] = createSignal(false);
  const [manuallyToggled, setManuallyToggled] = createSignal(false);

  createEffect(on(
    [() => props.threadId, hasEntries, () => progress().current?.status],
    ([threadId, hasPlan, status], previous) => {
      if (!hasPlan || threadId !== previous?.[0]) {
        setExpanded(false);
        setManuallyToggled(false);
      } else if (!manuallyToggled() && previous[2] === "pending" && status === "in_progress") {
        // Open when an existing checklist starts, unless the user chose its state.
        setExpanded(true);
      }
    },
  ));

  createEffect(() => {
    if (!expanded() || manuallyToggled()) return;
    const completedAt = planCompletedAt(props.threadId);
    if (completedAt === null) return;
    const steps = entries();
    const remaining = completedAt + PLAN_AUTO_COLLAPSE_MS - Date.now();
    const timer = setTimeout(() => {
      if (shouldAutoCollapse(steps, completedAt, Date.now())) setExpanded(false);
    }, Math.max(0, remaining));
    onCleanup(() => clearTimeout(timer));
  });

  async function implementPlan() {
    if (!canHandoff() || submitting()) return;
    const id = props.threadId;
    const path = `/api/threads/${id}`;
    setHandoffs(id, true);
    try {
      await patch(path, { planMode: false });
      if (app.threads[id]) setApp("threads", id, "planMode", false);
      try {
        await post(`${path}/messages`, { text: t("Gjennomfør planen.") });
      } catch (error) {
        // A lost response can follow an accepted send. Keep the saved mode without sending again.
        toast(t("Planmodus er slått av. Kunne ikke bekrefte at meldingen ble sendt. {error}", {
          error: error instanceof Error ? error.message : t("Noe gikk galt"),
        }));
      }
    } catch (error) {
      report(error);
    } finally {
      setHandoffs(id, undefined);
    }
  }

  async function copyPlan() {
    const markdown = thread()?.plan;
    const text = planAsPlainText(entries(), markdown?.trim() ? markdown : assistantAnswer()?.text);
    try {
      await navigator.clipboard.writeText(text);
      toast(t("Planen er kopiert"), "info");
    } catch {
      toast(t("Kunne ikke kopiere planen."));
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.key !== "Enter"
      || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !showHandoff()) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void implementPlan();
    return true;
  }

  props.registerShortcut(onKeyDown);
  onCleanup(() => props.registerShortcut());

  return (
    <Show when={hasEntries() || showHandoff()}>
      <section class="acp-plan-card" role="region" aria-label={t("Plan")} on:keydown={onKeyDown}>
        <Show when={hasEntries()} fallback={<div class="acp-plan-title acp-plan-ready">{t("Plan klar")}</div>}>
          <button
            type="button" class="acp-plan-header"
            aria-expanded={expanded()} aria-controls={listId}
            onClick={() => {
              setManuallyToggled(true);
              setExpanded((open) => !open);
            }}
          >
            <span class="acp-plan-title">
              {t("Plan · {done} av {total} ferdig", { done: progress().done, total: progress().total })}
            </span>
            <span class="acp-plan-chevron" aria-hidden="true"><IconChevronDown size={14} /></span>
            <span class="acp-plan-progress" aria-hidden="true">
              <span style={{ transform: `scaleX(${progress().percent / 100})` }} />
            </span>
            <Show when={!expanded() && progress().current}>
              {(current) => <span class="acp-plan-current">{t("Nå: {step}", { step: current().content })}</span>}
            </Show>
          </button>
          <ol class="acp-plan-list" id={listId} role="list" hidden={!expanded()}>
            <For each={entries()}>{(step) => (
              <li class="acp-plan-step" data-status={step.status}>
                <span class="acp-plan-status" role="img" aria-label={statuses[step.status]()} title={statuses[step.status]()}>
                  <Show when={step.status === "completed"}><IconCheck size={12} /></Show>
                </span>
                <span class="acp-plan-content">{step.content}</span>
                <Show when={step.priority}>
                  {(priority) => (
                    <span class="acp-plan-priority" data-priority={priority()} role="img"
                      title={priorities[priority()]()} aria-label={priorities[priority()]()} />
                  )}
                </Show>
              </li>
            )}</For>
          </ol>
        </Show>
        <Show when={showHandoff()}>
          <footer class="acp-plan-actions" aria-busy={submitting()}>
            <button type="button" class="btn btn-primary btn-small" disabled={submitting()}
              aria-keyshortcuts="Control+Enter Meta+Enter" onClick={() => void implementPlan()}>
              {t("Gjennomfør planen")}
            </button>
            <button type="button" class="btn btn-small"
              onClick={() => window.dispatchEvent(new CustomEvent("ad:composer-command", { detail: "focus" }))}>
              {t("Fortsett å planlegge")}
            </button>
            <button type="button" class="btn btn-ghost btn-small" onClick={() => void copyPlan()}>
              {t("Kopier planen")}
            </button>
          </footer>
        </Show>
      </section>
    </Show>
  );
}
