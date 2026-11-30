import { createSignal, For, onCleanup, Show } from "solid-js";
import { MAX_SECRET_FIELD_LENGTH, type SecretFieldSpec, type SecretRequest } from "../../../shared/protocol";
import { secretSetupUrl } from "../../../shared/secret-url";
import { post } from "../lib/api";
import { t } from "../lib/i18n";
import { setApp } from "../state/app";
import { IconEye, IconEyeOff, IconLock } from "./icons";
import "../styles/secret-card.css";

export function SecretCard(props: { request: SecretRequest }) {
  const request = props.request;
  const fields: SecretFieldSpec[] = request.fields ?? [{ name: "value", label: request.label, placeholder: request.placeholder }];
  const url = request.url && secretSetupUrl(request.url);
  const inputs = new Map<string, HTMLInputElement>();
  const [ready, setReady] = createSignal(false);
  const [revealed, setRevealed] = createSignal(new Set<string>());
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const updateReady = () => setReady(fields.every(({ name }) => !!inputs.get(name)?.value));
  const clear = () => {
    for (const input of inputs.values()) input.value = "";
    setReady(false);
    setRevealed(new Set<string>());
  };
  onCleanup(clear);

  async function answer(cancelled: boolean) {
    if (busy() || (!cancelled && !ready())) return;
    const body = cancelled ? { cancelled: true } : {
      values: Object.fromEntries(fields.map(({ name }) => [name, inputs.get(name)!.value])),
    };
    clear();
    setBusy(true);
    setFailed(false);
    try {
      await post(`/api/threads/${encodeURIComponent(request.threadId)}/secret/${encodeURIComponent(request.id)}`, body);
      setApp("secretRequests", (requests) => requests.filter(({ id }) => id !== request.id));
    } catch {
      // Never show an error body from a request carrying secrets.
      setFailed(true);
      setBusy(false);
    }
  }

  return <section class="secret-card" aria-labelledby={`secret-title-${request.id}`} data-testid="secret-card">
    <header class="secret-heading">
      <IconLock size={18} />
      <strong id={`secret-title-${request.id}`}>{request.label}</strong>
    </header>
    <p class="secret-privacy">{t("Verdien lagres ikke i samtalen og vises ikke for modellen.")}</p>
    <p>{request.reason}</p>
    <Show when={url}>{(href) =>
      <a class="btn btn-small secret-link" href={href()} target="_blank" rel="noopener noreferrer">{t("Åpne oppsettsside")}</a>
    }</Show>
    <form autocomplete="off" onSubmit={(event) => { event.preventDefault(); void answer(false); }}>
      <div class="secret-fields">
        <For each={fields}>{(field) => {
          const id = `secret-${request.id}-${field.name}`;
          const shown = () => revealed().has(field.name);
          const toggle = () => {
            const next = new Set(revealed());
            if (next.has(field.name)) next.delete(field.name);
            else next.add(field.name);
            setRevealed(next);
          };
          return <div class="secret-field">
            <label for={id}>{field.label}</label>
            <div class="secret-input">
              <input id={id} ref={(input) => inputs.set(field.name, input)}
                type={field.secret !== false && !shown() ? "password" : "text"}
                autocomplete="off" autocapitalize="off" spellcheck={false}
                placeholder={field.placeholder} required maxLength={MAX_SECRET_FIELD_LENGTH}
                disabled={busy()} onInput={updateReady} />
              <Show when={field.secret !== false}>
                <button type="button" class="btn btn-icon" aria-controls={id} disabled={busy()} onClick={toggle}
                  aria-label={shown() ? t("Skjul verdien") : t("Vis verdien")}>
                  {shown() ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                </button>
              </Show>
            </div>
          </div>;
        }}</For>
      </div>
      <Show when={failed()}><p class="secret-error" role="alert">{t("Kunne ikke sende. Prøv igjen.")}</p></Show>
      <div class="secret-actions">
        <button class="btn" type="button" disabled={busy()} onClick={() => void answer(true)}>{t("Avbryt")}</button>
        <button class="btn btn-primary" type="submit" disabled={busy() || !ready()}>{busy() ? t("Sender …") : t("Send trygt")}</button>
      </div>
    </form>
  </section>;
}
