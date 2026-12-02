import { Show } from "solid-js";
import type { ChatWidth, Density } from "../../../../shared/protocol";
import { t } from "../../lib/i18n";
import { app, setApp } from "../../state/app";
import { applyLook } from "../../state/look";
import { ThemePicker } from "../ThemePicker";
import { ColorSchemeCards, Typography } from "./appearance-controls";
import { Group, Page, reset, Row, save, Segmented, Toggle } from "./parts";
import { WallpaperSettings } from "./wallpaper";
import "../../styles/acp-settings-pages.css";

export function AcpAppearanceSettings() {
  const contrast = () => app.settings.uiContrast ?? 100;
  return <Page title={t("Utseende og arbeidsflate")} class="acp-settings-page" intro={t("Tilpass tema, lesbarhet og paneler for arbeidet med ACP & Pi.")}>
    <Group title={t("Tema og kontrast")}>
      <ColorSchemeCards />
      <ThemePicker />
      <Row label={t("Kontrast i grensesnittet")} text={t("Hvor tydelige kantlinjer og hover-flater er. 100 % er temaets egen styrke. Selve tekstfargene endres ikke.")}>
        <label class="range-field">
          <input type="range" aria-label={t("Kontrast i grensesnittet")} min="85" max="115" step="5" value={contrast()} aria-valuetext={`${contrast()} %`}
            onInput={event => { setApp("settings", "uiContrast", event.currentTarget.valueAsNumber); applyLook({ ...app.settings }); }}
            onChange={event => event.currentTarget.valueAsNumber === 100 ? reset("uiContrast") : save({ uiContrast: event.currentTarget.valueAsNumber })} />
          <output>{contrast()} %</output>
        </label>
      </Row>
    </Group>
    <Group title={t("Samtale og verktøy")}>
      <Toggle label={t("Vis tenkesammendrag")} text={t("Viser modellens sammendrag av tenkningen i tråden, når modellen gir et.")} checked={app.settings.thinkingSummary !== false} onChange={thinkingSummary => save({ thinkingSummary })} />
      <Toggle label={t("Skallutdata utvidet")} text={t("Utdata fra kommandoer i skallet vises utvidet i tråden, ikke sammenlagt.")} checked={app.settings.expandShell === true} onChange={expandShell => save({ expandShell })} />
      <Row label={t("Standard samtalevisning")} text={t("Gjelder nye visninger i Kode. Normal folder trinnene sammen. Tenkning åpner tenkesammendrag, og Detaljert åpner også verktøyutdata og bakgrunnsarbeid. Du kan fortsatt folde hvert trinn selv. Chat påvirkes ikke.")}>
        <Segmented<"normal" | "thinking" | "detailed"> label={t("Standard samtalevisning")} value={app.settings.codeTranscriptView ?? "normal"} options={[{ value: "normal", label: t("Normal") }, { value: "thinking", label: t("Tenkning") }, { value: "detailed", label: t("Detaljert") }]} onChange={codeTranscriptView => save({ codeTranscriptView })} />
      </Row>
    </Group>
    <Typography />
    <WallpaperSettings />
    <Group title={t("Arbeidsflate og paneler")}>
      <Row label={t("Meldingsfelt-stil")} text={t("Romslig (T3-stil) gir et høyere og roligere meldingsfelt med verktøyene samlet.")}>
        <Segmented<"standard" | "large"> label={t("Meldingsfelt-stil")} value={app.settings.composerStyle ?? "standard"}
          options={[{ value: "standard", label: t("Standard") }, { value: "large", label: t("Romslig (T3-stil)") }]} onChange={composerStyle => save({ composerStyle })} />
      </Row>
      <Toggle label={t("Enkelt meldingsfelt")} text={t("Skjul prosjekt-, miljø- og grenraden over meldingsfeltet når tråden er i gang.")}
        checked={app.settings.composerSimple === true} onChange={composerSimple => save({ composerSimple })} />
      <Row label={t("Bredde på samtalen")} text={t("Hvor mye plass tråden og meldingsfeltet får i arbeidsflaten.")}>
        <Segmented<ChatWidth> label={t("Bredde på samtalen")} value={app.settings.chatWidth ?? "comfortable"}
          options={[{ value: "compact", label: t("Kompakt") }, { value: "comfortable", label: t("Komfortabel") }, { value: "wide", label: t("Bred") }]}
          onChange={chatWidth => chatWidth === "comfortable" ? reset("chatWidth") : save({ chatWidth })} />
      </Row>
      <Row label={t("Topplinje")} text={t("Enkel (T3-stil) samler prosjekt og tråd til venstre og arbeidsverktøyene til høyre.")}>
        <Segmented<"full" | "minimal"> label={t("Topplinje")} value={app.settings.topbarLayout ?? "full"}
          options={[{ value: "full", label: t("Full") }, { value: "minimal", label: t("Enkel (T3-stil)") }]} onChange={topbarLayout => save({ topbarLayout })} />
      </Row>
      <Show when={app.settings.topbarLayout === "minimal"}>
        <Toggle label={t("Knapper for flere ruter")} text={t("Vis Del til høyre og Del nedover i den enkle topplinjen.")}
          checked={app.settings.topbarShowPanes !== false} onChange={topbarShowPanes => save({ topbarShowPanes })} />
      </Show>
      <Toggle label={t("Enkel sidefane")} text={t("Et søkefelt og knapper for nytt prosjekt og ny tråd øverst, med kompakte ikoner nederst.")}
        checked={app.settings.sidebarSimple === true} onChange={sidebarSimple => save({ sidebarSimple })} />
      <Row label={t("Sidefane")} text={t("Standard viser prosjekt- og trådlister. Smart fremhever det som trenger deg og samler Jobber, Utsatt og Avsluttet.")}>
        <Segmented<"standard" | "smart"> label={t("Sidefane")} value={app.settings.sidebarLayout ?? "standard"}
          options={[{ value: "standard", label: t("Standard") }, { value: "smart", label: t("Smart") }]} onChange={sidebarLayout => save({ sidebarLayout })} />
      </Row>
      <Row label={t("Skjult sidefane")} text={t("Velg om sidefanen skal beholde en tynn ikonrad når den skjules.")}>
        <Segmented<"rail" | "hidden"> label={t("Skjult sidefane")} value={app.settings.sidebarCollapsed ?? "rail"}
          options={[{ value: "rail", label: t("Tynn ikonrad") }, { value: "hidden", label: t("Helt borte") }]} onChange={sidebarCollapsed => save({ sidebarCollapsed })} />
      </Row>
      <Row label={t("Panelknapper")} text={t("Samlet viser én knapp for sidepanelet og en plussknapp. Hver for seg viser én knapp per panel.")}>
        <Segmented<"together" | "separate"> label={t("Panelknapper")} value={app.settings.panelButtons ?? "together"}
          options={[{ value: "together", label: t("Samlet") }, { value: "separate", label: t("Hver for seg") }]} onChange={panelButtons => save({ panelButtons })} />
      </Row>
      <Row label={t("Sidepanel")} text={t("Velg hva panelet viser når det åpnes. Plussknappen åpner alltid startsiden med verktøy.")}>
        <Segmented<"tools" | "tabs"> label={t("Sidepanel")} value={app.settings.panelStart ?? "tools"}
          options={[{ value: "tools", label: t("Startside med verktøy") }, { value: "tabs", label: t("Faner øverst") }]} onChange={panelStart => save({ panelStart })} />
      </Row>
      <Row label={t("Faner i sidepanelet")} text={t("Felles topprad samler filer, endringer, nettleser og terminal. Separate rader grupperer nettleser og terminal under hver sin verktøyfane. Øktene beholdes.")}>
        <Segmented<"unified" | "grouped"> label={t("Faner i sidepanelet")} value={app.settings.panelTabLayout ?? "unified"}
          options={[{ value: "unified", label: t("Felles topprad") }, { value: "grouped", label: t("Separate rader") }]} onChange={panelTabLayout => save({ panelTabLayout })} />
      </Row>
      <Row label={t("Pluss i sidepanelet")} text={t("Åpne verktøystartsiden eller en ny nettleserfane direkte.")}>
        <Segmented<"tools" | "browser"> label={t("Pluss i sidepanelet")} value={app.settings.panelNewTab ?? "tools"}
          options={[{ value: "tools", label: t("Verktøystartside") }, { value: "browser", label: t("Bare nettleser") }]} onChange={panelNewTab => save({ panelNewTab })} />
      </Row>
    </Group>
    <Group title={t("Tetthet og bevegelse")}>
      <Row label={t("Tetthet")} text={t("Høyden på rader og knapper i sidefanen, menyene og her.")}>
        <Segmented<Density> label={t("Tetthet")} value={app.settings.density ?? "normal"}
          options={[{ value: "compact", label: t("Kompakt") }, { value: "normal", label: t("Normal") }, { value: "comfortable", label: t("Luftig") }]} onChange={density => save({ density })} />
      </Row>
      <Toggle label={t("Reduser bevegelse")} text={t("Slår av overganger og animasjoner, også når operativsystemet tillater dem. Står systemet på redusert bevegelse, gjelder det uansett.")}
        checked={app.settings.reduceMotion ?? false} onChange={reduceMotion => save({ reduceMotion })} />
    </Group>
  </Page>;
}
