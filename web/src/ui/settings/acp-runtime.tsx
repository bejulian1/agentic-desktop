import { createSignal, For, Show } from "solid-js";
import type { AcpDriverOverride, Settings } from "../../../../shared/protocol";
import { patch, post } from "../../lib/api";
import { t } from "../../lib/i18n";
import { app, report, setApp, toast } from "../../state/app";
import { discoverDrivers, drivers, readyDrivers } from "../../state/workspace-kind";
import { Choice, Group, Page, Row, Toggle } from "./parts";
import "../../styles/acp-runtime-settings.css";

// Apply server-confirmed values only, so a failed save never looks successful.
async function persist(changes: Partial<Settings>): Promise<void> {
  const saved = await patch<Settings>("/api/settings", changes);
  for (const key of Object.keys(changes) as Array<keyof Settings>) setApp("settings", { [key]: saved[key] });
}

function DriverOverrideCard(props: { id: string; name: string; mcp: boolean }) {
  const initial = () => app.settings.acpDriverOverrides?.[props.id] ?? {};
  const [command, setCommand] = createSignal(initial().command ?? "");
  const [args, setArgs] = createSignal((initial().extraArgs ?? []).join("\n"));
  const [env, setEnv] = createSignal(Object.entries(initial().extraEnv ?? {}).map(([key, value]) => `${key}=${value}`).join("\n"));
  const [model, setModel] = createSignal(initial().defaultModel ?? "");
  const [idle, setIdle] = createSignal(initial().idleTimeoutMin?.toString() ?? "");
  const [forward, setForward] = createSignal(initial().forwardMcp === undefined ? "default" : initial().forwardMcp ? "on" : "off");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [feedback, setFeedback] = createSignal("");
  const clear = () => { setCommand(""); setArgs(""); setEnv(""); setModel(""); setIdle(""); setForward("default"); };

  const save = async (reset = false) => {
    if (busy()) return;
    setError(""); setFeedback("");
    const value: AcpDriverOverride = {};
    if (!reset) {
      const extraArgs = args() ? args().split(/\r?\n/) : [];
      const envLines = env().split(/\r?\n/).filter((line) => line.trim());
      if (command().length > 4096 || model().length > 512 || [command(), model(), args(), env()].some((text) => text.includes("\0"))) {
        setError(t("Kommando eller modellnavn er for langt, eller inneholder ugyldige tegn.")); return;
      }
      if (extraArgs.length > 20 || extraArgs.some((arg) => arg.length > 4096) || envLines.length > 20) {
        setError(t("Bruk høyst 20 argumenter og 20 miljøvariabler. Hvert argument kan ha opptil 4096 tegn.")); return;
      }
      const extraEnv: Record<string, string> = {};
      for (const line of envLines) {
        const equal = line.indexOf("=");
        const key = line.slice(0, equal).trim();
        if (equal < 1 || !/^[a-zA-Z_][a-zA-Z0-9_]{0,255}$/.test(key) || line.slice(equal + 1).length > 32_768 || Object.hasOwn(extraEnv, key)) {
          setError(t("Skriv én unik miljøvariabel per linje som KEY=VALUE, med gyldig variabelnavn.")); return;
        }
        Object.defineProperty(extraEnv, key, { value: line.slice(equal + 1), enumerable: true });
      }
      if (idle() && (!Number.isFinite(Number(idle())) || Number(idle()) < 1 || Number(idle()) > 120)) {
        setError(t("Tidsgrensen må være mellom 1 og 120 minutter.")); return;
      }
      if (command().trim()) value.command = command().trim();
      if (extraArgs.length) value.extraArgs = extraArgs;
      if (envLines.length) value.extraEnv = extraEnv;
      if (model().trim()) value.defaultModel = model().trim();
      if (idle()) value.idleTimeoutMin = Number(idle());
      if (props.mcp && forward() !== "default") value.forwardMcp = forward() === "on";
    }
    setBusy(true);
    try {
      const overrides = { ...app.settings.acpDriverOverrides };
      if (reset) delete overrides[props.id]; else overrides[props.id] = value;
      await persist({ acpDriverOverrides: overrides });
      if (reset) clear();
      toast(t("Innstillingene for {agent} er lagret.", { agent: props.name }), "info");
      void discoverDrivers();
      setFeedback(reset ? t("Overstyringene er tilbakestilt.") : t("Lagret. Prosessendringer gjelder fra neste tur."));
    } catch (err) {
      setError(t("Kunne ikke lagre. Prøv igjen.")); report(err);
    } finally { setBusy(false); }
  };

  return <details class="acp-runtime-agent">
    <summary>{props.name}<span class="muted">{t("Avanserte overstyringer")}</span></summary>
    <form class="acp-runtime-form" onSubmit={(event) => { event.preventDefault(); void save(); }} aria-busy={busy()}>
      <fieldset disabled={busy()}>
        <label>{t("Egendefinert binærsti / kommando")}
          <input type="text" value={command()} maxLength={4096} onInput={(e) => setCommand(e.currentTarget.value)} spellcheck={false} autocomplete="off" />
          <span class="muted">{t("La feltet stå tomt for å bruke den installerte agenten. Kommandoen kjøres direkte, uten et kommandoskall.")}</span>
        </label>
        <label>{t("Ekstra argumenter")}
          <textarea value={args()} rows={3} onInput={(e) => setArgs(e.currentTarget.value)} spellcheck={false} />
          <span class="muted">{t("Ett argument per linje, opptil 20. Ikke legg til anførselstegn rundt argumentene.")}</span>
        </label>
        <label>{t("Ekstra miljøvariabler")}
          <textarea value={env()} rows={3} onInput={(e) => setEnv(e.currentTarget.value)} spellcheck={false} autocomplete="off" />
          <span class="muted">{t("KEY=VALUE per linje, opptil 20. Verdiene lagres i innstillingene; ikke legg inn hemmeligheter. Appens miljøbeskyttelse gjelder fortsatt.")}</span>
        </label>
        <label>{t("Standardmodell for denne agenten")}
          <input type="text" value={model()} maxLength={512} onInput={(e) => setModel(e.currentTarget.value)} spellcheck={false} />
          <span class="muted">{t("Brukes når tråden ikke har valgt en modell. Modell-ID-en må finnes hos agenten.")}</span>
        </label>
        <label>{t("Inaktiv tidsgrense før prosessen lukkes (minutter)")}
          <input type="number" min="1" max="120" step="any" value={idle()} onInput={(e) => setIdle(e.currentTarget.value)} />
          <span class="muted">{t("1–120 minutter. Tomt felt bruker agentens standard. Aktive kjøringer avbrytes ikke.")}</span>
        </label>
        <Show when={props.mcp} fallback={<p class="muted">{t("Pi støtter ikke videresending av MCP-servere.")}</p>}>
          <Row label={t("Videresend MCP-servere")}>
            <Choice label={t("Videresend MCP-servere")} value={forward()} onChange={setForward} options={[
              { value: "default", label: t("Standard") }, { value: "on", label: t("På") }, { value: "off", label: t("Av") },
            ]} />
          </Row>
        </Show>
        <div class="acp-runtime-actions">
          <button type="submit" class="btn btn-primary">{busy() ? t("Lagrer…") : t("Lagre")}</button>
          <button type="button" class="btn" onClick={() => void save(true)}>{t("Tilbakestill")}</button>
        </div>
      </fieldset>
      <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
      <p class="acp-runtime-feedback" role="status">{feedback()}</p>
    </form>
  </details>;
}

export function AcpRuntimeSettings() {
  const [closing, setClosing] = createSignal(false);
  const [closedText, setClosedText] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  const save = async (changes: Partial<Settings>) => {
    if (saving()) return;
    setSaving(true); setError("");
    const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, app.settings[key as keyof Settings]]));
    setApp("settings", changes);
    try { await persist(changes); }
    catch (err) { setApp("settings", previous); setError(t("Kunne ikke lagre. Prøv igjen.")); report(err); }
    finally { setSaving(false); }
  };
  const closeIdle = async () => {
    if (closing()) return;
    setClosing(true); setClosedText("");
    try {
      const { closed } = await post<{ closed: number }>("/api/drivers/close-idle", {});
      const message = t("Lukket {count} ledige agentprosesser.", { count: closed });
      setClosedText(message); toast(message, "info");
    } catch (err) { report(err); }
    finally { setClosing(false); }
  };
  const defaultOptions = () => {
    const available = readyDrivers();
    const options = [{ value: "", label: t("Automatisk") }, ...available.map((driver) => ({ value: driver.id, label: driver.name }))];
    const selected = app.settings.acpDefaultDriverId;
    if (selected && !available.some(({ id }) => id === selected)) options.push({ value: selected, label: t("{agent} (utilgjengelig)", { agent: drivers().find(({ id }) => id === selected)?.name ?? selected }) });
    return options;
  };
  const builtIns = () => drivers().filter(({ id }) => ["acp:claude-code", "acp:codex", "acp:gemini", "acp:opencode", "pi"].includes(id));
  return <Page title={t("Kjøring & økter")} class="acp-runtime-settings" intro={t("Velg standardagent og styr økter, ytelse og prosesser for ACP og Pi.")}>
    <fieldset class="acp-runtime-general" disabled={saving()}>
      <Group title={t("Standardmotor")}>
        <Row label={t("Standard agent")} text={t("Brukes for nye tråder i ACP-modus. Automatisk velger den første aktiverte agenten som er klar.")}>
          <Choice label={t("Standard agent")} value={app.settings.acpDefaultDriverId ?? ""} options={defaultOptions()} onChange={(value) => void save({ acpDefaultDriverId: value || null })} />
        </Row>
      </Group>
      <Group title={t("Økter og ytelse")}>
        <Toggle label={t("Hold maskinen våken under kjøring")} text={t("Hindrer automatisk hvile mens en tråd kjører i skrivebordsappen. Skjermen kan fortsatt slås av. Gjelder ikke i nettleseren.")} checked={app.settings.acpKeepAwakeWhileRunning === true} onChange={value => void save({ acpKeepAwakeWhileRunning: value })} />
        <Toggle label={t("Begrens harness-telemetri")} text={t("Nye prosesser: Claude Code slår av ikke-nødvendig trafikk og telemetri; Gemini CLI slår av telemetri; OpenCode slår av automatisk oppdatering. Alle får DO_NOT_TRACK=1, også Pi, men støtten varierer. Egne miljøvariabler overstyrer dette. Ingen garanti for fullstendig blokkering.")} checked={app.settings.acpDisableHarnessTelemetry === true} onChange={value => void save({ acpDisableHarnessTelemetry: value })} />
        <Toggle label={t("Gjenoppta økter automatisk")} text={t("Fortsett agentens forrige økt. Når valget er av, starter hver tur en ny økt med samtalehistorikken.")} checked={app.settings.acpAutoResumeSessions !== false} onChange={(value) => void save({ acpAutoResumeSessions: value })} />
        <Toggle label={t("Lag Git-sjekkpunkter per tur")} text={t("Gjør det mulig å spole tilbake filendringer. Slå av for raskere turer i svært store Git-repoer; nye turer får da ikke sjekkpunkter.")} checked={app.settings.acpCaptureCheckpoints !== false} onChange={(value) => void save({ acpCaptureCheckpoints: value })} />
        <Toggle label={t("Videresend MCP-servere til ACP-agenter som standard")} text={t("Kun servere som oppfyller appens sikkerhetskrav videresendes, og bare med Full tilgang uten planmodus. Pi støtter ikke dette.")} checked={app.settings.acpForwardMcpDefault !== false} onChange={(value) => void save({ acpForwardMcpDefault: value })} />
        <Row label={t("Lukk ledige agentprosesser")} text={t("Frigjør minne nå. Neste tur starter agentprosessen igjen. Aktive kjøringer fortsetter.")}>
          <button type="button" class="btn btn-small" disabled={closing()} onClick={() => void closeIdle()}>{closing() ? t("Lukker…") : t("Lukk ledige agentprosesser")}</button>
        </Row>
        <Show when={closedText()}><p class="acp-runtime-note" role="status">{closedText()}</p></Show>
      </Group>
    </fieldset>
    <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
    <Group title={t("Avanserte overstyringer per agent")}>
      <p class="acp-runtime-note muted">{t("Valgene gjelder fra neste tur. En annen kommando, andre argumenter eller miljøvariabler starter en ny prosess. La felt stå tomme for å beholde standardene.")}</p>
      <For each={builtIns()}>{(driver) => <DriverOverrideCard id={driver.id} name={driver.name} mcp={driver.capabilities.mcpForwarding} />}</For>
      <Show when={!builtIns().length}><p class="acp-runtime-note muted">{t("Henter agenter…")}</p></Show>
    </Group>
  </Page>;
}
