import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { type UpdateItemStatus } from "../../../../shared/protocol";
import { get, post } from "../../lib/api";
import { localizedFormat, lookupMessage, t } from "../../lib/i18n";
import { connection, on, onOpen } from "../../lib/socket";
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
  skipped: t("Hoppet over"),
  error: t("Oppdateringssjekken feilet"),
});

const statusPill = (item: UpdateItemStatus) => (
  <span class="pill update-status" data-status={item.status} role="status">{statuses()[item.status]}</span>
);

const checkedAt = (item: UpdateItemStatus) => (
  <Show when={item.checkedAt}>{(at) => <span class="update-checked">{t("Sist sjekket {time}", { time: dateTime.format(at()) })}</span>}</Show>
);

function AppUpdate(props: { item: UpdateItemStatus }) {
  const item = () => props.item;
  return (
    <>
      <Row label={item().name} text={
        <>
          {app.build ? t("v{version} (bygg {build})", { version: app.build.version, build: app.build.build }) : item().installedVersion}
          {checkedAt(item())}
        </>
      }>
        {statusPill(item())}
      </Row>
      <Show when={item().error}>{(error) => <p class="update-error">{lookupMessage(error())}</p>}</Show>
      <Show when={item().updateAvailable}>
        <div class="update-release">
          <details>
            <summary>{t("Utgivelsesnotater for {version}", { version: item().latestVersion ?? "–" })}</summary>
            <Show when={item().releaseNotes}><div class="update-release-notes">{item().releaseNotes}</div></Show>
            <Show when={item().releaseUrl}><a href={item().releaseUrl} target="_blank" rel="noopener noreferrer">{t("Åpne utgivelsen")}</a></Show>
          </details>
          <p class="muted">{t("Lukk Agentic Desktop før du installerer den nedlastede oppdateringen.")}</p>
          <Show when={item().assets?.length}>
            <ul>
              <For each={item().assets}>{(asset) => (
                <li>
                  <a href={asset.url} target="_blank" rel="noopener noreferrer"><IconDownload size={13} />{asset.name}</a>
                  <Show when={asset.sha256}><small class="muted">SHA-256 <code>{asset.sha256}</code></small></Show>
                </li>
              )}</For>
            </ul>
          </Show>
        </div>
      </Show>
    </>
  );
}

export function UpdatesSection() {
  const [items, setItems] = createStore<UpdateItemStatus[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [loadError, setLoadError] = createSignal(false);
  let revision = 0;
  let disposed = false;

  const appUpdate = () => items.find(({ kind }) => kind === "app");
  const blocked = () => busy() || appUpdate()?.status === "checking";

  const load = async () => {
    const request = ++revision;
    try {
      const next = await get<UpdateItemStatus[]>("/api/updates");
      if (!disposed && request === revision) {
        setItems(reconcile(next, { key: "id" }));
        setLoadError(false);
      }
    } catch {
      if (!disposed && request === revision) setLoadError(true);
    }
  };

  onMount(() => {
    onCleanup(on("updates.changed", ({ items: next }) => {
      revision++;
      setItems(reconcile(next, { key: "id" }));
      setLoadError(false);
    }));
    if (connection() !== "online") void load();
    onCleanup(onOpen(() => void load()));
  });
  onCleanup(() => { disposed = true; });

  const check = async () => {
    setBusy(true);
    const initial = ++revision;
    try {
      const next = await post<UpdateItemStatus[]>("/api/updates/check", { force: true, ids: ["agentic-desktop"] });
      if (!disposed) {
        if (initial === revision) setItems(reconcile(next, { key: "id" }));
        setLoadError(false);
      }
    } catch (error) {
      if (!disposed) {
        report(error);
        setLoadError(true);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Group title={t("Oppdateringer")} action={
        <div class="update-actions">
          <button type="button" class="btn btn-small" disabled={blocked()} onClick={() => void check()}>
            <IconReload size={14} />{t("Sjekk for oppdateringer")}
          </button>
        </div>
      }>
        <Show when={loadError()}><Row label={<span role="status">{t("Kunne ikke hente oppdateringer.")}</span>} /></Show>
        <Show when={appUpdate()} fallback={
          <Show when={app.build}>{(build) => <Row label={build().name} text={t("v{version} (bygg {build})", { version: build().version, build: build().build })} />}</Show>
        }>{(item) => <AppUpdate item={item()} />}</Show>
      </Group>
      <Group>
        <Toggle label={t("Sjekk for oppdateringer ved oppstart")}
          text={t("Kontakter GitHub og npm når appen starter.")}
          checked={app.settings.checkUpdatesOnStartup === true}
          onChange={(checkUpdatesOnStartup) => save({ checkUpdatesOnStartup })} />
      </Group>
    </>
  );
}
