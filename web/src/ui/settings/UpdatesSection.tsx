import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { UPDATE_LOG_LIMIT, type ServerMessage, type UpdateItemStatus } from "../../../../shared/protocol";
import { get, post } from "../../lib/api";
import { localizedFormat, lookupMessage, t } from "../../lib/i18n";
import { connection, on, onOpen } from "../../lib/socket";
import { app, report } from "../../state/app";
import { IconDownload, IconReload } from "../icons";
import { Group, Row, save, Toggle } from "./parts";

const dateTime = localizedFormat((locale) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }));
type UpdateLog = Extract<ServerMessage, { type: "updates.log" }>;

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

function HarnessUpdate(props: { item: UpdateItemStatus; busy: boolean; update: () => void }) {
  const item = () => props.item;
  // The log follows new lines until the reader scrolls up to look at earlier ones.
  let log: HTMLPreElement | undefined;
  let following = true;
  const follow = () => {
    if (log && following) log.scrollTop = log.scrollHeight;
  };
  createEffect(() => {
    void item().logSequence;
    if (!item().logs?.length) following = true; // A new run starts at the end again.
    follow();
  });
  return (
    <div class="update-harness">
      <Row label={item().name} text={
        <>
          <span class="pill">{item().installedVersion}</span>
          <Show when={item().updateAvailable && item().latestVersion}>{(latest) => (
            <> → <span class="pill">{latest()}</span></>
          )}</Show>
          {checkedAt(item())}
        </>
      }>
        {statusPill(item())}
        <Show when={item().updateAvailable && item().canAutoUpdate}>
          <button type="button" class="btn btn-small" disabled={props.busy} onClick={props.update}>{t("Oppdater")}</button>
        </Show>
      </Row>
      <Show when={item().error}>{(error) => <p class="update-error">{lookupMessage(error())}</p>}</Show>
      <Show when={item().reason}>{(reason) => <p class="update-release" role="status">{lookupMessage(reason())}</p>}</Show>
      <Show when={item().updateAvailable && !item().canAutoUpdate && item().releaseUrl}>
        {(url) => <div class="update-release"><a href={url()} target="_blank" rel="noopener noreferrer">{t("Åpne utgivelsen")}</a></div>}
      </Show>
      <Show when={item().status === "updating" || item().logs?.length}>
        <details class="update-release" onToggle={follow}>
          <summary>{t("Vis logg")}</summary>
          <pre class="update-release-notes" ref={log}
            onScroll={(event) => {
              const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
              following = scrollHeight - scrollTop - clientHeight < 24;
            }}>{item().logs?.join("\n")}</pre>
        </details>
      </Show>
    </div>
  );
}

export function UpdatesSection() {
  const [items, setItems] = createStore<UpdateItemStatus[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [loadError, setLoadError] = createSignal(false);
  let revision = 0;
  let disposed = false;
  let pendingLogs: Map<string, UpdateLog[]> | undefined;

  const appUpdate = () => items.find(({ kind }) => kind === "app");
  const harnesses = () => items.filter(({ kind, installedVersion }) => kind !== "app" && installedVersion);
  const canApply = () => harnesses().some(({ canAutoUpdate, updateAvailable }) => canAutoUpdate && updateAvailable);
  const blocked = () => busy() || items.some(({ status }) => status === "checking" || status === "updating");

  const appendLog = ({ id, line, sequence }: UpdateLog) => {
    const index = items.findIndex((item) => item.id === id);
    if (index < 0 || (items[index].logSequence ?? 0) >= sequence) return;
    const logs = [...(items[index].logs ?? []).slice(1 - UPDATE_LOG_LIMIT), line];
    setItems(index, { logs, logSequence: sequence });
  };

  const load = async () => {
    const request = ++revision;
    const logs = pendingLogs = new Map();
    try {
      const next = await get<UpdateItemStatus[]>("/api/updates");
      if (!disposed && request === revision) {
        setItems(reconcile(next, { key: "id" }));
        for (const updates of logs.values()) updates.forEach(appendLog);
        setLoadError(false);
      }
    } catch {
      if (!disposed && request === revision) setLoadError(true);
    } finally {
      if (pendingLogs === logs) pendingLogs = undefined;
    }
  };

  onMount(() => {
    onCleanup(on("updates.changed", ({ items: next }) => {
      revision++;
      pendingLogs = undefined;
      setItems(reconcile(next, { key: "id" }));
      setLoadError(false);
    }));
    onCleanup(on("updates.log", (log) => {
      if (pendingLogs) {
        const entries = pendingLogs.get(log.id) ?? [];
        if (entries.length >= UPDATE_LOG_LIMIT) entries.shift();
        entries.push(log);
        pendingLogs.set(log.id, entries);
      }
      appendLog(log);
    }));
    if (connection() !== "online") void load();
    onCleanup(onOpen(() => void load()));
  });
  onCleanup(() => { disposed = true; });

  const request = async (endpoint: "check" | "apply", body: object) => {
    setBusy(true);
    const initial = ++revision;
    try {
      const next = await post<UpdateItemStatus[]>(`/api/updates/${endpoint}`, body);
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
          <button type="button" class="btn btn-small" disabled={blocked()} onClick={() => void request("check", { force: true })}>
            <IconReload size={14} />{t("Sjekk for oppdateringer")}
          </button>
          <Show when={canApply()}>
            <button type="button" class="btn btn-small" disabled={blocked()} onClick={() => void request("apply", {})}>{t("Oppdater alle")}</button>
          </Show>
        </div>
      }>
        <Show when={loadError()}><Row label={<span role="status">{t("Kunne ikke hente oppdateringer.")}</span>} /></Show>
        <Show when={appUpdate()} fallback={
          <Show when={app.build}>{(build) => <Row label={build().name} text={t("v{version} (bygg {build})", { version: build().version, build: build().build })} />}</Show>
        }>{(item) => <AppUpdate item={item()} />}</Show>
      </Group>
      <Group title={t("Eksterne agenter og harnesses (ACP / Pi)")}>
        <For each={harnesses()} fallback={
          <Show when={items.length && !blocked()}><Row label={t("Ingen installerte eksterne agenter funnet.")} /></Show>
        }>
          {(item) => <HarnessUpdate item={item} busy={blocked()} update={() => void request("apply", { ids: [item.id] })} />}
        </For>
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
