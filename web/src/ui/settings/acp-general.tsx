import { createSignal } from "solid-js";
import { AUTO_SETTLE_HOURS, threadNotificationsOf, type BusyMessages, type EnterKey, type ThreadNotifications } from "../../../../shared/protocol";
import { get } from "../../lib/api";
import { plural, t } from "../../lib/i18n";
import { playChime, prepareSound } from "../../lib/sound";
import { app, report, saveSettings, toast } from "../../state/app";
import { restoreMany } from "../../state/archive";
import { allowNotifications } from "../../state/look";
import { DEFAULT_DRAWER_HEIGHT, maxDrawerHeight, MIN_DRAWER_HEIGHT, saveTerminalDrawerHeight, terminalDrawerHeight } from "../../state/terminal-drawer";
import { openWorkspaceStart } from "../../state/workspace-kind";
import { confirmDialog } from "../dialogs";
import { IconPlay } from "../icons";
import { MonoFontControls } from "./code-appearance";
import { LanguageRow, StartScreenPreference } from "./general";
import { Choice, Group, Page, Row, save, Segmented, Toggle } from "./parts";
import { UpdatesSection } from "./UpdatesSection";
import "../../styles/acp-settings-pages.css";

export function AcpGeneralSettings() {
  const soundLevel = () => app.settings.soundChime ?? (threadNotificationsOf(app.settings) === "sound" ? "clear" : "off");
  const notifyChoice = async (value: ThreadNotifications) => {
    try {
      if (value !== "off" && !(await allowNotifications())) {
        toast(t("Nettleseren tillater ikke varsler for denne siden. Varsler kan slås på i nettleserens innstillinger for nettstedet."), "info");
      }
      save({ threadNotifications: value, ...(value === "sound" && app.settings.soundChime === "off" ? { soundChime: "clear" } : {}) });
    } catch (error) { report(error); }
  };
  return <Page title={t("Generelt")} class="acp-settings-page" intro={t("Språk, meldinger og arbeidsflyt for ACP & Pi.")}>
    <Group title={t("Språk og oppstart")}>
      <LanguageRow />
      <StartScreenPreference />
      <Row label={t("Arbeidsflate")} text={t("ACP & Pi")}>
        <button type="button" class="btn btn-small" onClick={event => openWorkspaceStart(event.currentTarget)}>{t("Åpne startskjermen")}</button>
      </Row>
    </Group>
    <Group title={t("Meldinger og sending")}>
      <Row label={t("Meldinger mens agenten jobber")} text={t("Kø venter til turen er ferdig. Styr aktiv kjøring sender meldingen videre når agenten støtter det.")}>
        <Choice<BusyMessages> label={t("Meldinger mens agenten jobber")} value={app.settings.busyMessages ?? "queue"}
          options={[{ value: "queue", label: t("Kø") }, { value: "steer", label: t("Styr aktiv kjøring") }]}
          onChange={busyMessages => save({ busyMessages })} />
      </Row>
      <Row label={t("Enter i meldingsfeltet")} text={t("Shift+Enter gir ny linje når Enter sender. Med Enter som ny linje sender Ctrl+Enter eller ⌘+Enter meldingen.")}>
        <Segmented<EnterKey> label={t("Enter i meldingsfeltet")} value={app.settings.enterKey ?? "send"}
          options={[{ value: "send", label: t("Enter sender") }, { value: "newline", label: t("Ctrl/⌘+Enter sender") }]}
          onChange={enterKey => save({ enterKey })} />
      </Row>
    </Group>
    <AcpInboxSettings />
    <Group title={t("Varsler og lyd")}>
      <Row label={t("Lydvarsler")}>
        <Segmented<"off" | "subtle" | "clear"> label={t("Lydvarsler")} value={soundLevel()}
          options={[{ value: "off", label: t("Av") }, { value: "subtle", label: t("Dempet") }, { value: "clear", label: t("Tydelig") }]}
          onChange={soundChime => {
            if (soundChime !== "off") prepareSound();
            save({ soundChime, ...(soundChime === "off" && threadNotificationsOf(app.settings) === "sound" ? { threadNotifications: "notify" } : {}) });
          }} />
        <button type="button" class="btn btn-small try-sound" onClick={() => playChime("done", soundLevel() === "clear" ? "clear" : "subtle")}>
          <IconPlay size={12} />{t("Test lyd")}
        </button>
      </Row>
      <Row label={t("Trådvarsler")} text={t("Varsle når en tråd er ferdig, feiler eller trenger svar eller godkjenning.")}>
        <Choice<ThreadNotifications> label={t("Trådvarsler")} value={threadNotificationsOf(app.settings)}
          options={[{ value: "off", label: t("Av") }, { value: "notify", label: t("Varsler") }, { value: "sound", label: t("Varsler med lyd") }]}
          onChange={value => void notifyChoice(value)} />
      </Row>
      <Toggle label={t("Varsle ved godkjenning")} text="" checked={app.settings.notifyOnApproval !== false} onChange={notifyOnApproval => save({ notifyOnApproval })} />
      <Toggle label={t("Varsle ved spørsmål")} text="" checked={app.settings.notifyOnQuestion !== false} onChange={notifyOnQuestion => save({ notifyOnQuestion })} />
      <Toggle label={t("Varsle når ferdig")} text="" checked={app.settings.notifyOnDone !== false} onChange={notifyOnDone => save({ notifyOnDone })} />
      <Toggle label={t("Varsle ved feil")} text="" checked={app.settings.notifyOnError !== false} onChange={notifyOnError => save({ notifyOnError })} />
      <Toggle label={t("Skjul trådtitler i systemvarsler")} text={t("Vis bare hendelsen i operativsystemets varsler. Trådtitler vises fortsatt inne i appen.")} checked={app.settings.hideNotificationTitle === true} onChange={hideNotificationTitle => save({ hideNotificationTitle })} />
      <Toggle label={t("Varsler i appen")} text={t("Vis et varsel i appen når en annen tråd er ferdig, feiler eller trenger svar eller godkjenning mens appen er i fokus.")}
        checked={app.settings.inAppNotifications === true} onChange={inAppNotifications => save({ inAppNotifications })} />
    </Group>
    <Group title={t("Terminal")}>
      <Row label={t("Skrift og størrelse")} text={t("Terminalen deler skrift og størrelse med kodeblokker, filvisning og differanser.")}><MonoFontControls /></Row>
      <Row label={t("Høyde på terminalfeltet")} text={t("Lagres i dette vinduets nettleser. Du kan også dra kanten på terminalfeltet for å endre høyden.")}>
        <label class="acp-settings-range">
          <input type="range" aria-label={t("Høyde på terminalfeltet")} min={MIN_DRAWER_HEIGHT} max={Math.max(MIN_DRAWER_HEIGHT, maxDrawerHeight())} step="1"
            value={terminalDrawerHeight()} onInput={event => saveTerminalDrawerHeight(event.currentTarget.valueAsNumber)} />
          <output>{terminalDrawerHeight()} px</output>
        </label>
        <button type="button" class="btn btn-small" onClick={() => saveTerminalDrawerHeight(DEFAULT_DRAWER_HEIGHT)}>{t("Tilbakestill")}</button>
      </Row>
    </Group>
  </Page>;
}

// Keep the preview and undo behavior of the existing inbox settings. Await persistence before
// announcing that older threads were archived; the server performs the actual settlement.
function AcpInboxSettings() {
  const [busy, setBusy] = createSignal(false);
  const inactivityOptions = () => {
    const labels = { 24: t("24 timer"), 72: t("3 dager"), 168: t("7 dager"), 336: t("14 dager"), 720: t("30 dager") };
    return [{ value: "off" as const, label: t("Av") }, ...AUTO_SETTLE_HOURS.map(value => ({ value, label: labels[value] }))];
  };
  const changeInactivity = async (value: number | "off") => {
    if (busy()) return;
    setBusy(true);
    try {
      if (value === "off") { await saveSettings({ autoSettleAfterHours: null }); return; }
      const preview = await get<{ ids: string[]; count: number }>(`/api/threads/inbox-preview?hours=${value}`);
      if (preview.count > 0 && !(await confirmDialog({
        title: plural(preview.count, "Ferdigstille {count} eldre tråd nå?", "Ferdigstille {count} eldre tråder nå?"),
        text: t("Trådene arkiveres – ingenting slettes, og du kan angre eller hente dem tilbake fra Arkiverte."),
        confirm: t("Ferdigstill"),
      }))) return;
      await saveSettings({ autoSettleAfterHours: value });
      if (preview.ids.length) toast(plural(preview.ids.length, "Arkiverte {count} eldre tråd.", "Arkiverte {count} eldre tråder."), "info", {
        label: t("Angre"), run: () => void restoreMany(preview.ids),
      });
    } catch (error) { report(error); }
    finally { setBusy(false); }
  };
  return <Group title={t("Innboks og tråder")}>
    <Row label={t("Trådgruppering")} text={t("Velg prosjekter med egne lister, eller én prioritert innboks-liste på tvers av prosjekter.")}>
      <Segmented<"project" | "inbox"> label={t("Trådgruppering")} value={app.settings.sidebarGroupBy ?? "project"}
        options={[{ value: "project", label: t("Etter prosjekt") }, { value: "inbox", label: t("Innboks-liste") }]}
        onChange={sidebarGroupBy => save({ sidebarGroupBy })} />
    </Row>
    <Toggle label={t("Skjul tråder mens de jobber")} text={t("Samle bakgrunnstråder i Jobber frem til de er ferdige eller trenger deg. Åpne og festede tråder beholdes synlige.")}
      checked={app.settings.hideWorkingThreads === true} onChange={hideWorkingThreads => save({ hideWorkingThreads })} />
    <Row label={t("Ferdigstill automatisk ved inaktivitet")} text={t("Arkiverer eldre tråder automatisk – ingenting slettes. Festede, kjørende, ventende og utsatte tråder røres ikke.")}>
      <fieldset class="acp-settings-fieldset" disabled={busy()} aria-busy={busy()} aria-label={t("Ferdigstill automatisk ved inaktivitet")}>
        <Choice<number | "off"> label={t("Ferdigstill automatisk ved inaktivitet")} value={app.settings.autoSettleAfterHours ?? "off"}
          options={inactivityOptions()} onChange={value => void changeInactivity(value)} />
      </fieldset>
    </Row>
    <Toggle label={t("Ferdigstill når PR-en lukkes")} text={t("Arkiverer tråden automatisk når en tilknyttet GitHub-PR flettes eller lukkes. Krever tilkoblet GitHub; bruk trådmenyen eller /babysit pr for å knytte en PR.")}
      checked={app.settings.autoSettleOnPrClose === true} onChange={autoSettleOnPrClose => save({ autoSettleOnPrClose })} />
    <Toggle label={t("Vekk utsatte tråder ved ny aktivitet")} text={t("Hent tilbake tråder når de får en ny melding, blir ferdige eller trenger deg.")}
      checked={app.settings.snoozeWakeOnActivity !== false} onChange={snoozeWakeOnActivity => save({ snoozeWakeOnActivity })} />
  </Group>;
}

export function AcpUpdatesSettings() {
  return <Page title={t("Oppdateringer")} class="acp-settings-page" intro={t("Sjekk Agentic Desktop og alle installerte ACP- og Pi-harnesser samtidig. Her ser du tilgjengelige versjoner og kan følge oppdateringene.")}>
    <UpdatesSection />
  </Page>;
}
