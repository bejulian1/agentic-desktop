import { createSignal, onCleanup, Show } from "solid-js";
import { post } from "../lib/api";
import { t } from "../lib/i18n";
import { report } from "../state/app";
import { confirmDialog } from "./dialogs";
import "../styles/acp-approval.css";

export function AcpQueueHint(props: { threadId: string; running: boolean; queued: number; hasPendingApproval?: boolean }) {
  const [busy, setBusy] = createSignal(false);
  let disposed = false;
  onCleanup(() => { disposed = true; });

  const stop = async () => {
    if (busy() || !props.running || !props.queued) return;
    const threadId = props.threadId;
    setBusy(true);
    try {
      if (props.hasPendingApproval && !await confirmDialog({
        title: t("Stoppe turen?"),
        text: t("Tråden venter på godkjenning. Vil du stoppe turen og sende kømeldingen nå?"),
        confirm: t("Stopp og send nå"),
        danger: true,
      })) return;
      if (disposed || !props.running || props.threadId !== threadId) return;
      await post(`/api/threads/${threadId}/stop`);
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="acp-queue-hint">
      <span>{t("Agenten tar imot nye meldinger når turen er ferdig")}</span>
      {/* With nothing in the queue there is nothing to send: the stop button in the field stops the turn. */}
      <Show when={props.running && props.queued > 0}>
        <button type="button" class="btn btn-small acp-queue-stop" disabled={busy()} onClick={() => void stop()}>
          {t("Stopp og send nå")}
        </button>
      </Show>
    </div>
  );
}
