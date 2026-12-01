import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import type { Project, Thread } from "../../../shared/protocol";
import { post } from "../lib/api";
import { rememberFocus } from "../lib/focus";
import { t } from "../lib/i18n";
import { scopeOf, setApp } from "../state/app";
import { peekGrid } from "../state/grid";
import { openThread } from "../state/navigate";

export function openWorktreeHandoff(thread: Thread): void {
  const host = document.createElement("div");
  document.body.append(host);
  const close = () => { dispose(); host.remove(); };
  const dispose = render(() => <WorktreeHandoffDialog thread={thread} close={close} />, host);
}

function WorktreeHandoffDialog(props: { thread: Thread; close: () => void }) {
  const slug = props.thread.title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 64).replace(/^-|-$/g, "");
  const [branch, setBranch] = createSignal(`feature/${slug || props.thread.id.slice(0, 8)}`);
  const [carry, setCarry] = createSignal(false);
  const [setup, setSetup] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const sourceScope = scopeOf(props.thread);
  let dialog!: HTMLDialogElement;
  let input!: HTMLInputElement;
  onCleanup(rememberFocus());
  onMount(() => { dialog.showModal(); input.select(); });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!branch().trim() || busy()) return;
    setBusy(true);
    setError("");
    try {
      const { project, thread } = await post<{ project: Project; thread: Thread }>(`/api/threads/${props.thread.id}/handoff-worktree`, {
        branch: branch().trim(), carryChanges: carry(), runSetupScripts: setup(),
      });
      setApp("projects", project.id, project);
      setApp("threads", thread.id, thread);
      peekGrid(sourceScope)?.clearThread(thread.id);
      props.close();
      await openThread(thread);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }
  return <dialog ref={dialog} class="dialog" aria-labelledby="handoff-title"
    onCancel={event => { event.preventDefault(); if (!busy()) props.close(); }}>
    <form onSubmit={submit}>
      <div class="dialog-head"><h2 id="handoff-title">{t("Flytt tråd til nytt Git-arbeidstre")}</h2></div>
      <div style={{ display: "grid", gap: "var(--space-3)", "margin-top": "var(--space-4)" }}>
        <label class="field"><span>{t("Nytt grennavn")}</span>
          <input ref={input} class="input" required maxlength="120" disabled={busy()} value={branch()} onInput={e => setBranch(e.currentTarget.value)} /></label>
        <label class="field-check"><input type="checkbox" checked={carry()} disabled={busy()} onChange={e => setCarry(e.currentTarget.checked)} /> {t("Ta med ucommittede endringer")}</label>
        <label class="field-check"><input type="checkbox" checked={setup()} disabled={busy()} onChange={e => setSetup(e.currentTarget.checked)} /> {t("Kjør oppsettsskript")}</label>
        <Show when={error()}><p class="field-error" role="alert">{error()}</p></Show>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn" disabled={busy()} onClick={props.close}>{t("Avbryt")}</button>
        <button type="submit" class="btn btn-primary" disabled={busy() || !branch().trim()}>{busy() ? t("Arbeider…") : t("Flytt tråd")}</button>
      </div>
    </form>
  </dialog>;
}
