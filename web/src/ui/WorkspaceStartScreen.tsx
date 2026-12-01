import { createSignal, For, Show } from "solid-js";
import type { WorkspaceKind } from "../../../shared/protocol";
import { t } from "../lib/i18n";
import { app } from "../state/app";
import { chooseWorkspace, drivers, driverStatus, switchingWorkspace } from "../state/workspace-kind";
import { IconCode, IconTerminal } from "./icons";

export function WorkspaceStartScreen(props: { dismiss?: () => void; disabled?: boolean }) {
  const [launch, setLaunch] = createSignal(app.settings.showStartScreenOnLaunch ?? false);
  const [error, setError] = createSignal("");
  const select = async (kind: WorkspaceKind) => {
    setError("");
    try {
      await chooseWorkspace(kind, launch());
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const busy = () => switchingWorkspace() || props.disabled;
  return (
    <div class="workspace-start">
      <div class="workspace-cards">
        <section class="workspace-card">
          <span class="welcome-mark"><IconCode size={22} /></span>
          <header><h2>{t("Direkte API")}</h2><p>{t("Kode, Chat og Studio")}</p></header>
          <p class="workspace-description">{t("Bruk det innebygde agentmiljøet med egne API-nøkler eller lokale modeller. Her finner du også Chat, Artifacts og Studio.")}</p>
          <button type="button" class="btn btn-primary" disabled={busy()} onClick={() => void select("api")}>{t("Åpne Direkte API")}</button>
        </section>
        <section class="workspace-card">
          <span class="welcome-mark"><IconTerminal size={22} /></span>
          <header><h2>{t("Agent-kontrollplan (ACP & Pi)")}</h2><p>{t("Offisielle CLI- og ACP-agenter")}</p></header>
          <p class="workspace-description">{t("Jobb med Claude Code, Codex, Gemini CLI, OpenCode og Pi med innloggingen i hver agent. Administrer agentene i egne innstillinger.")}</p>
          <Show when={drivers().length} fallback={<p class="workspace-driver-status" role="status">{t("Ingen eksterne agenter funnet.")}</p>}>
            <ul class="workspace-driver-status" aria-live="polite">
              <For each={drivers().slice(0, 5)}>{(driver) =>
                <li><strong>{driver.name}</strong><span>{driverStatus(driver)}</span></li>
              }</For>
            </ul>
          </Show>
          <button type="button" class="btn btn-primary" disabled={busy()} onClick={() => void select("acp")}>{t("Åpne ACP & Pi")}</button>
        </section>
      </div>
      <footer class="workspace-start-footer">
        <label><input type="checkbox" checked={launch()} disabled={busy()} onChange={(event) => setLaunch(event.currentTarget.checked)} />{t("Vis denne startskjermen ved oppstart")}</label>
        <Show when={props.dismiss}>
          <button type="button" class="btn btn-quiet" disabled={busy()} onClick={props.dismiss}>{t("Tilbake til appen")}</button>
        </Show>
      </footer>
      <Show when={error()}><p class="welcome-result" role="alert">{error()}</p></Show>
    </div>
  );
}
