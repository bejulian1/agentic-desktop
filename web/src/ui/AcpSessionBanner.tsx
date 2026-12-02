import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import type { DriverFailure } from "../../../shared/acp-session.ts";
import { post } from "../lib/api";
import { lookupMessage, t } from "../lib/i18n";
import { acpSession, dismissFailure, isFailureDismissed, lastFailure, loadAcpSession, setLastFailure } from "../state/acp-session";
import { bannerFor, dismissalKey, resumedStatusDuration, statusLine, type BannerAction } from "../state/acp-session-view";
import { app, report, toast } from "../state/app";
import { peekModel } from "../state/thread-model";
import { driverFor, openDriverSetup } from "../state/workspace-kind";
import { confirmDialog } from "./dialogs";
import { IconClose, IconWarn } from "./icons";
import "../styles/acp-session.css";

type RecoveryAction = Exclude<BannerAction, "details" | "dismiss">;

const recoveryLabels: Record<RecoveryAction, () => string> = {
  login: () => t("Logg inn"),
  setup: () => t("Fullfør oppsettet"),
  restart: () => t("Start agenten på nytt"),
  retry: () => t("Prøv igjen"),
  "new-session": () => t("Ny agentøkt…"),
};

function latestUserMessageId(threadId: string): string | undefined {
  const chunks = peekModel(threadId)?.chunks() ?? [];
  for (let i = chunks.length - 1; i >= 0; i--) {
    const message = chunks[i].rows().findLast((row) => row.kind === "user");
    if (message) return message.key;
  }
  return undefined;
}

function FailureNotice(props: { threadId: string; failure: DriverFailure; engineId?: string; driverName: string }) {
  const [pending, setPending] = createSignal(false);
  const [detailsOpen, setDetailsOpen] = createSignal(false);
  const detailsId = createUniqueId();
  const view = createMemo(() => bannerFor(props.failure, props.driverName));

  const recover = async (action: RecoveryAction) => {
    if (pending()) return;
    if (action === "login" || action === "setup") {
      if (props.engineId) openDriverSetup(props.engineId, action === "login" ? 2 : undefined);
      return;
    }

    const { threadId, failure } = props;
    const url = `/api/threads/${encodeURIComponent(threadId)}`;
    setPending(true);
    try {
      switch (action) {
        case "restart":
          await post(`${url}/acp-session/restart`);
          toast(t("Agenten startes ved neste melding"), "info");
          break;
        case "new-session": {
          const confirmed = await confirmDialog({
            title: t("Start ny agentøkt?"),
            text: t("Agenten glemmer samtalen sin. Historikken i tråden beholdes og sendes med som kontekst."),
            confirm: t("Start ny økt"),
          });
          if (!confirmed || props.threadId !== threadId || lastFailure(threadId) !== failure) return;
          await post(`${url}/acp-session/reset`, { confirm: true });
          break;
        }
        case "retry": {
          const messageId = latestUserMessageId(threadId);
          if (!messageId) {
            toast(t("Det finnes ingen melding å prøve på nytt."), "info");
            return;
          }
          await post(`${url}/rewind`, { messageId, keepFiles: true });
          break;
        }
      }
      if (lastFailure(threadId) === failure) setLastFailure(threadId, undefined);
    } catch (error) {
      report(error);
    } finally {
      setPending(false);
    }
  };

  return (
    <div class="acp-failure-banner" role="alert">
      <span class="acp-failure-icon"><IconWarn size={16} /></span>
      <div class="acp-failure-content">
        <strong>{lookupMessage(view().title, view().values)}</strong>
        <p>{lookupMessage(view().body, view().values)}</p>
        <Show when={view().hint}>{(hint) => <p class="acp-failure-hint">{lookupMessage(hint(), view().values)}</p>}</Show>
        <div class="acp-failure-actions">
          <For each={view().actions.filter((action) => action !== "dismiss")}>
            {(action) => action === "details" ? (
              <button type="button" class="btn" aria-expanded={detailsOpen()} aria-controls={detailsId} onClick={() => setDetailsOpen((open) => !open)}>
                {detailsOpen() ? t("Skjul detaljer") : t("Vis detaljer")}
              </button>
            ) : (
              <button type="button" class="btn" disabled={pending() || ((action === "login" || action === "setup") && !props.engineId)} onClick={() => void recover(action)}>
                {recoveryLabels[action]()}
              </button>
            )}
          </For>
        </div>
        <Show when={props.failure.detail}>
          {(detail) => <pre id={detailsId} class="acp-failure-detail" hidden={!detailsOpen()} tabindex="0">{detail()}</pre>}
        </Show>
      </div>
      <button
        type="button"
        class="icon-button acp-failure-close"
        aria-label={t("Lukk feilmeldingen")}
        onClick={() => dismissFailure(dismissalKey(props.threadId, props.failure))}
      >
        <IconClose size={14} />
      </button>
    </div>
  );
}

export function AcpSessionBanner(props: { threadId: string }) {
  const state = () => acpSession(props.threadId);
  const engineId = () => app.threads[props.threadId]?.engineId ?? state()?.engineId;
  const driverName = () => driverFor(engineId())?.name ?? engineId() ?? t("Agenten");
  const failure = createMemo(() => {
    const threadId = props.threadId;
    const current = lastFailure(threadId);
    return current && !isFailureDismissed(dismissalKey(threadId, current)) ? current : undefined;
  });

  createEffect(() => { void loadAcpSession(props.threadId); });

  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    const session = state();
    const current = Date.now();
    setNow(current);
    if (session?.phase !== "idle" || !session.resumed) return;
    const remaining = session.updatedAt + resumedStatusDuration - current;
    if (remaining < 0) return;
    const timer = setTimeout(() => setNow(Date.now()), remaining + 1);
    onCleanup(() => clearTimeout(timer));
  });
  const status = createMemo(() => statusLine(state(), driverName(), now()));

  return (
    <Show
      when={failure()}
      keyed
      fallback={
        <Show when={status()}>
          {(line) => (
            <div class="acp-session-status" role="status" data-tone={line().tone}>
              <Show when={line().spinner}><span class="acp-session-spinner" aria-hidden="true" /></Show>
              {lookupMessage(line().text, line().values)}
            </div>
          )}
        </Show>
      }
    >
      {(current) => <FailureNotice threadId={props.threadId} failure={current} engineId={engineId()} driverName={driverName()} />}
    </Show>
  );
}
