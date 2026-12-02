import { createEffect, createSignal, For, on, Show, onMount, onCleanup } from "solid-js";
import type { CustomAcpAgentConfig, UpdateItemStatus } from "../../../shared/protocol";
import { get } from "../lib/api";
import { on as onSocket } from "../lib/socket";
import { t } from "../lib/i18n";
import { app, report, setSettingsOpen, settingsOpen } from "../state/app";
import {
  chooseWorkspace, discoverDrivers, discovering, driverEnabled, driverError, driverFor, drivers, driverStatus,
  authHintText, clearSetupRequest, refreshDrivers, saveWorkspaceSettings, setupRequest, setupStep, switchingWorkspace, readyDrivers, openWorkspaceStart,
} from "../state/workspace-kind";
import { confirmDialog } from "./dialogs";
import { GitHubSettings } from "./GitHubSettings";
import {
  IconArchive, IconBranch, IconCpu, IconDiff, IconDownload, IconFolder, IconGauge, IconGitHub, IconGlobe, IconInfo,
  IconKeyboard, IconPalette, IconServer, IconSettings, IconShield, IconSliders,
} from "./icons";
import { AgentIcon } from "./ModelMenu";
import { AcpSettingsShell } from "./AcpSettingsShell";
import { ACP_SETTINGS_ENTRIES, resolveAcpSettingsTab } from "./settings/acp-search";
import { AcpUsage } from "./settings/acp-usage";
import { AcpRuntimeSettings } from "./settings/acp-runtime";
import { AcpPermissionsSettings } from "./settings/acp-permissions";
import { AcpGeneralSettings, AcpUpdatesSettings } from "./settings/acp-general";
import { AcpAppearanceSettings } from "./settings/acp-appearance";
import { AcpAboutSettings } from "./settings/acp-about";
import { AcpProjectsSettings, AcpGitSettings, AcpDiffsSettings, AcpMcpSettings, AcpBrowserSettings, AcpStorageAndArchiveSettings } from "./settings/acp-devtools";
import { Group, Page, Row } from "./settings/parts";
import { ProviderSetupStepper, stepTitles } from "./settings/provider-setup";
import { Shortcuts } from "./settings/shortcuts";
import type { JSX } from "solid-js";
import "../styles/acp-setup.css";

const driversTitle = () => t("Agenter & motorer (ACP / Pi)");

export function AcpSettings(props: { archived: () => JSX.Element }) {
  const [updates, setUpdates] = createSignal<UpdateItemStatus[]>([]);
  onMount(() => {
    let live = true, revision = 0;
    onCleanup(onSocket("updates.changed", ({ items }) => { revision++; setUpdates(items); }));
    const request = revision;
    void get<UpdateItemStatus[]>("/api/updates").then(items => { if (live && request === revision) setUpdates(items); }).catch(() => undefined);
    onCleanup(() => { live = false; });
  });
  const views = {
    drivers: AgentSettings, runtime: AcpRuntimeSettings, usage: AcpUsage, permissions: AcpPermissionsSettings,
    general: AcpGeneralSettings, appearance: AcpAppearanceSettings, projects: AcpProjectsSettings, shortcuts: Shortcuts,
    git: AcpGitSettings, diffs: AcpDiffsSettings, github: GitHubSettings, mcp: AcpMcpSettings, browser: AcpBrowserSettings,
    updates: AcpUpdatesSettings, storage: () => <AcpStorageAndArchiveSettings archived={props.archived} initialArchive={settingsOpen() === "archived" || settingsOpen() === "archive"} />, about: AcpAboutSettings,
  };
  // One icon per tab, so the sidebar can be scanned by shape as well as by label.
  const icons = { drivers: IconCpu, runtime: IconSliders, usage: IconGauge, permissions: IconShield,
    general: IconSettings, appearance: IconPalette, projects: IconFolder, shortcuts: IconKeyboard,
    git: IconBranch, diffs: IconDiff, github: IconGitHub, mcp: IconServer, browser: IconGlobe,
    updates: IconDownload, storage: IconArchive, about: IconInfo };
  const tabs = () => ACP_SETTINGS_ENTRIES.map(entry => ({ id: entry.id, group: entry.group, label: entry.label,
    icon: icons[entry.id], render: views[entry.id],
    ...(entry.id === "drivers" ? { badge: () => readyDrivers().length, badgeTone: () => "ok" as const } : {}),
    ...(entry.id === "updates" ? { badge: () => updates().filter(item => item.updateAvailable).length || null, badgeTone: () => "accent" as const } : {}),
  }));
  return <AcpSettingsShell tabs={tabs()} activeId={resolveAcpSettingsTab(settingsOpen())}
    onSelect={setSettingsOpen} onClose={() => setSettingsOpen(null)}
    onSwitchToApi={() => void chooseWorkspace("api").catch(report)} onOpenStartScreen={() => openWorkspaceStart()}
    switchingWorkspace={switchingWorkspace()} />;
}

type AgentDraft = { original?: CustomAcpAgentConfig; name: string; command: string; args: string };

// One argument per line. A blank line is a stray Enter, not an empty argument for the agent.
const parseArgs = (text: string): string[] => text.split(/\r?\n/).filter((line) => line.trim());

function AgentSettings() {
  const custom = () => app.settings.customAcpAgents ?? [];
  const [draft, setDraft] = createSignal<AgentDraft>();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  const begin = (agent?: CustomAcpAgentConfig) => {
    setError("");
    setDraft({ original: agent, name: agent?.name ?? "", command: agent?.command ?? "", args: agent?.args?.join("\n") ?? "" });
    queueMicrotask(() => document.querySelector<HTMLInputElement>(".acp-agent-form input")?.focus({ preventScroll: true }));
  };
  const save = async (changes: { customAcpAgents?: CustomAcpAgentConfig[]; enabledExternalDrivers?: string[] }) => {
    if (saving()) return false;
    setSaving(true);
    setError("");
    try {
      await saveWorkspaceSettings(changes);
      void refreshDrivers();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const toggle = async (id: string, checked: boolean, input: HTMLInputElement) => {
    const ids = new Set(app.settings.enabledExternalDrivers ?? []);
    if (checked) ids.add(id);
    else ids.delete(id);
    if (!(await save({ enabledExternalDrivers: [...ids] }))) input.checked = driverEnabled(id);
  };
  const submit = async (value: AgentDraft) => {
    const { original, args } = value;
    const name = value.name.trim(), command = value.command.trim();
    if (!name || !command) return;
    const id = original?.id ?? `acp:custom:${crypto.randomUUID()}`;
    const agent: CustomAcpAgentConfig = {
      ...original, id, name, command,
      args: args === original?.args?.join("\n") ? original.args : parseArgs(args),
    };
    const values = original ? custom().map((item) => item.id === id ? agent : item) : [...custom(), agent];
    const enabled = app.settings.enabledExternalDrivers ?? [];
    if (await save({ customAcpAgents: values, ...(!original && { enabledExternalDrivers: [...enabled, id] }) })) setDraft(undefined);
  };
  const remove = async (agent: CustomAcpAgentConfig) => {
    if (!(await confirmDialog({
      title: t("Fjerne {name}?", { name: agent.name }),
      text: t("Agenten fjernes fra modellvelgeren. Trådene beholdes."),
      confirm: t("Fjern"),
      danger: true,
    }))) return;
    const saved = await save({
      customAcpAgents: custom().filter((item) => item.id !== agent.id),
      enabledExternalDrivers: (app.settings.enabledExternalDrivers ?? []).filter((id) => id !== agent.id),
    });
    if (saved && draft()?.original?.id === agent.id) setDraft(undefined);
  };
  const renderToggle = (id: string, name: string) => (
    <input type="checkbox" role="switch" class="switch" aria-label={t("Aktiver {name}", { name })}
      checked={driverEnabled(id)} disabled={saving()} onChange={(event) => void toggle(id, event.currentTarget.checked, event.currentTarget)} />
  );
  const builtIns = () => drivers().filter((driver) => !custom().some((agent) => agent.id === driver.id));
  // One agent's setup steps are open at a time; a link from the model picker or the composer opens them.
  const [setupOpen, setSetupOpen] = createSignal<{ id: string; focus?: { step: 1 | 2 | 3 | null; at: number } }>();
  createEffect(on(setupRequest, (request) => {
    if (!request) return;
    setSetupOpen({ id: request.id, focus: { step: request.step, at: request.at } });
    clearSetupRequest();
    queueMicrotask(() => document.querySelector(`[data-testid="provider-setup"][data-driver="${CSS.escape(request.id)}"]`)
      ?.scrollIntoView({ block: "nearest" }));
  }));
  const toggleSetup = (id: string) => setSetupOpen((open) => open?.id === id ? undefined : { id });
  return (
    <Page title={driversTitle()}>
      <Group title={t("Installerte og tilgjengelige agenter")} action={
        <button type="button" class="btn btn-small" disabled={discovering() || saving()} onClick={() => void discoverDrivers()}>
          {discovering() ? t("Søker etter agenter…") : t("Søk etter agenter")}
        </button>
      }>
        <Show when={driverError()}><p class="setting" role="alert">{driverError()}</p></Show>
        {/* Keyed by id: a new snapshot of an agent keeps its row and its open setup steps. */}
        <For each={builtIns().map(({ id }) => id)} fallback={<p class="setting muted">{t("Ingen eksterne agenter funnet.")}</p>}>{(id) => {
          const driver = () => driverFor(id)!;
          const step = () => setupStep(driver());
          const open = () => setupOpen()?.id === id;
          return <div class="acp-driver-item" data-open={open()}>
            <Row label={driver().name} icon={(icon) => <AgentIcon driver={driver()} size={icon.size} />} class="acp-driver-row"
              badge={<span class="pill" data-state={driver().availability?.authState}>{driverStatus(driver())}</span>}
              text={<>
                <Show when={step()}>{(next) => <span class="acp-setup-next">{t("Steg {step} av 3: {title}", { step: next(), title: stepTitles()[next()] })}</span>}</Show>
                <Show when={driver().availability?.command}>{(command) => <code dir="ltr">{command()}</code>}</Show>
                <Show when={driver().availability?.authHint}>{(hint) => <span>{authHintText(hint())}</span>}</Show>
                <Show when={driver().availability?.error}>{(message) => <span>{message()}</span>}</Show>
              </>}>
              {/* Activation is the last setup step; the switch only turns an activated agent off and on. */}
              <Show when={step() === null}>{renderToggle(id, driver().name)}</Show>
              <button type="button" class="btn btn-small" classList={{ "btn-primary": step() !== null && !open() }} aria-expanded={open()}
                aria-label={open() ? t("Skjul oppsettet for {name}", { name: driver().name })
                  : step() === null ? t("Konfigurer {name}", { name: driver().name }) : t("Sett opp {name}", { name: driver().name })}
                onClick={() => toggleSetup(id)}>
                {/* Open steps close from the same button, so it says so. */}
                {open() ? t("Skjul") : step() === null ? t("Konfigurer") : t("Sett opp")}
              </button>
            </Row>
            <Show when={open()}><ProviderSetupStepper driver={driver()} focus={setupOpen()?.focus} /></Show>
          </div>;
        }}</For>
      </Group>
      <Group title={t("Egendefinerte ACP-agenter")} action={
        <button type="button" class="btn btn-small" disabled={saving() || !!draft()} onClick={() => begin()}>{t("Legg til ACP-agent")}</button>
      }>
        <For each={custom()}>{(agent) =>
          <Row label={agent.name} icon={(icon) => <AgentIcon driver={driverFor(agent.id)} size={icon.size} />} class="acp-driver-row"
            badge={<span class="pill" data-state={driverFor(agent.id)?.availability?.authState}>{driverStatus(driverFor(agent.id))}</span>}
            text={<><code dir="ltr">{[agent.command, ...(agent.args ?? [])].map((part) => /\s/.test(part) ? JSON.stringify(part) : part).join(" ")}</code>
              <Show when={driverFor(agent.id)?.availability?.authHint}>{(hint) => <span>{authHintText(hint())}</span>}</Show>
              <Show when={driverFor(agent.id)?.availability?.error}>{(message) => <span>{message()}</span>}</Show></>}>
            {renderToggle(agent.id, agent.name)}
            <button type="button" class="btn btn-small" disabled={saving()} onClick={() => begin(agent)}>{t("Rediger")}</button>
            <button type="button" class="btn btn-small btn-quiet-danger" disabled={saving()} onClick={() => void remove(agent)}>{t("Fjern")}</button>
          </Row>
        }</For>
        <Show when={!custom().length && !draft()}><p class="setting muted">{t("Ingen ennå.")}</p></Show>
        <Show when={draft()}>{(current) =>
          <form class="acp-agent-form" onSubmit={(event) => { event.preventDefault(); void submit(current()); }}>
            <label class="field">{t("Navn")}<input class="input" required maxLength={200} disabled={saving()} value={current().name} onInput={(event) => setDraft({ ...current(), name: event.currentTarget.value })} /></label>
            <label class="field">{t("Kommando")}<input class="input" required maxLength={4096} spellcheck={false} disabled={saving()} value={current().command} onInput={(event) => setDraft({ ...current(), command: event.currentTarget.value })} /></label>
            <label class="field">{t("Argumenter, ett per linje")}<textarea class="input" rows={3} spellcheck={false} disabled={saving()} value={current().args} onInput={(event) => setDraft({ ...current(), args: event.currentTarget.value })} /></label>
            <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
            <div class="row-actions">
              <button type="submit" class="btn btn-small btn-primary" disabled={saving() || !current().name.trim() || !current().command.trim()}>{t("Lagre")}</button>
              <button type="button" class="btn btn-small btn-quiet" disabled={saving()} onClick={() => { setDraft(undefined); setError(""); }}>{t("Avbryt")}</button>
            </div>
          </form>
        }</Show>
      </Group>
      <Show when={!draft() && error()}><p class="form-error" role="alert">{error()}</p></Show>
    </Page>
  );
}
