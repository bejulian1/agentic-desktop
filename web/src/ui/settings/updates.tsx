import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { UpdateItemStatus } from "../../../../shared/protocol";
import { get, post } from "../../lib/api";
import { localizedFormat, lookupMessage, t } from "../../lib/i18n";
import { on, onOpen } from "../../lib/socket";
import { app, report } from "../../state/app";
import { IconDownload, IconReload } from "../icons";
import { Group, Row, save, Toggle } from "./parts";

const dateTime = localizedFormat((locale) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }));

const statuses = (): Record<UpdateItemStatus["status"], string> => ({
  idle: t("Ikke sjekket"),
  checking: t("Sjekker …"),
  "up-to-date": t("Oppdatert"),
  available: t("Ny versjon tilgjengelig"),
  updating: t("Oppdaterer …"),
  error: t("Oppdateringssjekken feilet"),
});

export function UpdatesSettings() {
  const [items, setItems] = createSignal<UpdateItemStatus[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [loadError, setLoadError] = createSignal(false);
  let revision = 0;
  let disposed = false;
  const checking = () => items().some(({ status }) => status === "checking" || status === "updating");
  const load = async () => {
    const request = ++revision;
    try {
      const next = await get<UpdateItemStatus[]>("/api/updates");
      if (!disposed && request === revision) {
        setItems(next);
        setLoadError(false);
      }
    } catch {
      if (!disposed && request === revision) setLoadError(true);
    }
  };
  onMount(() => {
    void load();
    onCleanup(on("updates.changed", ({ items }) => {
      revision++;
      setItems(items);
      setLoadError(false);
    }));
    onCleanup(onOpen(() => void load()));
  });
  onCleanup(() => { disposed = true; });

  const request = async (endpoint: "check" | "apply", body: object) => {
    setBusy(true);
    const initial = ++revision;
    try {
      const next = await post<UpdateItemStatus[]>(`/api/updates/${endpoint}`, body);
      if (!disposed && initial === revision) setItems(next);
      setLoadError(false);
    } catch (error) {
      report(error);
      setLoadError(true);
    } finally {
      setBusy(false);
    }
  };

  const installed = (item: UpdateItemStatus) => {
    if (item.kind === "app" && app.build) return t("v{version} (bygg {build})", { version: app.build.version, build: app.build.build });
    return item.installedVersion ?? "–";
  };

  return (
    <Group title={t("Oppdateringer")} action={
      <button type="button" class="btn btn-small" disabled={busy() || checking()} onClick={() => void request("check", { force: true })}>
        <IconReload size={14} />{t("Sjekk for oppdateringer")}
      </button>
    }>
      <Show when={loadError()}><Row label={<span role="status">{t("Kunne ikke hente oppdateringer.")}</span>} /></Show>
      <For each={items()} fallback={
        <Show when={app.build}>{(build) => <Row label={build().name} text={t("v{version} (bygg {build})", { version: build().version, build: build().build })} />}</Show>
      }>{(item) => (
        <>
          <Row label={item.name} text={
            <>
              {installed(item)}
              <Show when={item.checkedAt}>{(at) => <span class="update-checked">{t("Sist sjekket {time}", { time: dateTime.format(at()) })}</span>}</Show>
            </>
          }>
            <span class="pill update-status" data-status={item.status} role="status">{statuses()[item.status]}</span>
          </Row>
          <Show when={item.error}><p class="update-error">{lookupMessage(item.error)}</p></Show>
          <Show when={item.updateAvailable}>
            <div class="update-release">
              <details>
                <summary>{t("Utgivelsesnotater for {version}", { version: item.latestVersion ?? "–" })}</summary>
                <Show when={item.releaseNotes}><div class="update-release-notes">{item.releaseNotes}</div></Show>
                <Show when={item.releaseUrl}><a href={item.releaseUrl} target="_blank" rel="noopener noreferrer">{t("Åpne utgivelsen")}</a></Show>
              </details>
              <Show when={item.kind === "app"}>
                <p class="muted">{t("Lukk Agentic Desktop før du installerer den nedlastede oppdateringen.")}</p>
              </Show>
              <Show when={item.assets?.length}>
                <ul>
                  <For each={item.assets}>{(asset) => (
                    <li>
                      <a href={asset.url} target="_blank" rel="noopener noreferrer"><IconDownload size={13} />{asset.name}</a>
                      <Show when={asset.sha256}><small class="muted">SHA-256 <code>{asset.sha256}</code></small></Show>
                    </li>
                  )}</For>
                </ul>
              </Show>
              <Show when={item.canAutoUpdate}>
                <button type="button" class="btn btn-small" disabled={busy() || checking()} onClick={() => void request("apply", { ids: [item.id] })}>{t("Oppdater")}</button>
              </Show>
            </div>
          </Show>
        </>
      )}</For>
      <Toggle label={t("Sjekk etter oppdateringer ved oppstart")}
        text={t("Kontakter GitHub når appen starter.")}
        checked={app.settings.checkUpdatesOnStartup === true}
        onChange={(checkUpdatesOnStartup) => save({ checkUpdatesOnStartup })} />
    </Group>
  );
}
