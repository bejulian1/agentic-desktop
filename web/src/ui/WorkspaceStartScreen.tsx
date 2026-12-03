import { createMemo, createSignal, For, Show } from "solid-js";
import type { DriverListing, WorkspaceKind } from "../../../shared/protocol";
import { t } from "../lib/i18n";
import { app } from "../state/app";
import { splitAcpDrivers } from "../state/provider-tiers";
import { chooseWorkspace, drivers, driverReady, driverStatus, saveWorkspaceSettings, switchingWorkspace, workspaceKind } from "../state/workspace-kind";
import { IconChevron, IconCode, IconTerminal } from "./icons";
import { AgentIcon } from "./ModelMenu";
import "../styles/provider-disclosure.css";

const START_SCREEN_DRIVER_LIMIT = 6;

function driverPriority(driver: DriverListing): number {
  if (driverReady(driver)) return 0;
  if (driver.availability?.installed) return 1;
  return 2;
}

// dismiss: the screen stands alone over a workspace that is already in use, so it names the current
// one and can be left without choosing. Without it the cards are a step in the first-run welcome.
export function WorkspaceStartScreen(props: { dismiss?: () => void; disabled?: boolean }) {
  const [launch, setLaunch] = createSignal(app.settings.showStartScreenOnLaunch ?? false);
  const [saving, setSaving] = createSignal(0);
  const [error, setError] = createSignal("");
  const [showMore, setShowMore] = createSignal(false);
  const select = async (kind: WorkspaceKind) => {
    setError("");
    try {
      await chooseWorkspace(kind, launch());
    } catch (err) {
      setError((err as Error).message);
    }
  };
  // Saved at once, one request at a time: leaving with Tilbake til appen or Escape must not drop the
  // choice, and two quick clicks must end on the last one.
  let queue = Promise.resolve();
  const saveLaunch = (input: HTMLInputElement) => {
    const next = input.checked;
    setLaunch(next);
    setError("");
    setSaving((count) => count + 1);
    queue = queue.then(async () => {
      try {
        await saveWorkspaceSettings({ showStartScreenOnLaunch: next });
      } catch (err) {
        setLaunch(app.settings.showStartScreenOnLaunch ?? false);
        input.checked = launch();
        setError((err as Error).message);
      } finally {
        setSaving((count) => count - 1);
      }
    });
  };
  const busy = () => switchingWorkspace() || saving() > 0 || props.disabled;
  const orderedDrivers = createMemo(() => {
    const ordered = [...drivers()].sort((a, b) => driverPriority(a) - driverPriority(b));
    const { primary, extra } = splitAcpDrivers(ordered, new Set(app.settings.enabledExternalDrivers));
    return [...primary, ...extra];
  });
  const shownDrivers = () => orderedDrivers().slice(0, START_SCREEN_DRIVER_LIMIT);
  const extraCount = () => Math.max(0, orderedDrivers().length - START_SCREEN_DRIVER_LIMIT);
  const driverChip = (driver: DriverListing) => (
    <li data-state={driver.availability?.authState}><AgentIcon driver={driver} size={14} /><strong>{driver.name}</strong><span>{driverStatus(driver)}</span></li>
  );
  const current = (kind: WorkspaceKind) => !!props.dismiss && workspaceKind() === kind;
  const active = (kind: WorkspaceKind) => <Show when={current(kind)}><span class="pill pill-accent">{t("Aktiv")}</span></Show>;
  return (
    <div class="workspace-start">
      <div class="workspace-cards">
        <section class="workspace-card" aria-current={current("api") ? "true" : undefined}>
          <div class="workspace-card-top"><span class="welcome-mark"><IconCode size={22} /></span>{active("api")}</div>
          <header><h2>{t("Direkte API")}</h2><p>{t("Kode, Chat og Studio")}</p></header>
          <p class="workspace-description">{t("Bruk det innebygde agentmiljøet med egne API-nøkler eller lokale modeller. Her finner du også Chat, Artifacts og Studio.")}</p>
          <button type="button" class="btn btn-primary" disabled={busy()} onClick={() => void select("api")}>{t("Åpne Direkte API")}</button>
        </section>
        <section class="workspace-card" aria-current={current("acp") ? "true" : undefined}>
          <div class="workspace-card-top"><span class="welcome-mark"><IconTerminal size={22} /></span>{active("acp")}</div>
          <header><h2>{t("Agent-kontrollplan (ACP & Pi)")}</h2><p>{t("Offisielle CLI- og ACP-agenter")}</p></header>
          <p class="workspace-description">{t("Jobb med Claude Code, Codex, Gemini CLI, OpenCode og Pi med innloggingen i hver agent. Administrer agentene i egne innstillinger.")}</p>
          <Show when={shownDrivers().length} fallback={<p class="workspace-driver-status" role="status">{t("Ingen eksterne agenter funnet.")}</p>}>
            <ul class="workspace-driver-status" aria-live="polite">
              <For each={shownDrivers()}>{driverChip}</For>
              <Show when={extraCount()}>
                <li class="workspace-driver-more">
                  <button type="button" class="provider-disclosure provider-disclosure-compact" data-testid="workspace-start-more-agents" aria-expanded={showMore()}
                    title={showMore() ? undefined : t("Flere agenter ({count})", { count: extraCount() })}
                    onClick={() => setShowMore((open) => !open)}>
                    <IconChevron size={12} />{showMore() ? t("Skjul ekstra agenter") : t("+{count} flere", { count: extraCount() })}
                  </button>
                </li>
                <Show when={showMore()}><For each={orderedDrivers().slice(START_SCREEN_DRIVER_LIMIT)}>{driverChip}</For></Show>
              </Show>
            </ul>
          </Show>
          <button type="button" class="btn btn-primary" disabled={busy()} onClick={() => void select("acp")}>{t("Åpne ACP & Pi")}</button>
        </section>
      </div>
      <footer class="workspace-start-footer">
        <label><input type="checkbox" checked={launch()} disabled={switchingWorkspace() || props.disabled} onChange={(event) => saveLaunch(event.currentTarget)} />{t("Vis denne startskjermen ved oppstart")}</label>
        <Show when={props.dismiss}>
          <button type="button" class="btn btn-quiet" disabled={switchingWorkspace() || props.disabled} onClick={props.dismiss}>{t("Tilbake til appen")}</button>
        </Show>
      </footer>
      <Show when={error()}><p class="welcome-result" role="alert">{error()}</p></Show>
    </div>
  );
}
