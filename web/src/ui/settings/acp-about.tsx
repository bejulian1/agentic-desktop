import { createResource, Show } from "solid-js";
import { desktop } from "../../lib/desktop";
import { formatBuildDate } from "../../lib/format";
import { lookupMessage, t } from "../../lib/i18n";
import { app, toast } from "../../state/app";
import { driverError, drivers, workspaceKind } from "../../state/workspace-kind";
import { setInfoDialog } from "../dialogs";
import { Group, Page, Row } from "./parts";
import "../../styles/acp-settings-pages.css";

export function AcpAboutSettings() {
  const [sandbox] = createResource(async () => {
    try { return await desktop?.sandbox?.() ?? null; }
    catch { return null; }
  });
  const electron = () => navigator.userAgent.match(/Electron\/([\d.]+)/)?.[1];
  const chromium = () => navigator.userAgent.match(/(?:Chrome|Chromium)\/([\d.]+)/)?.[1];
  const unknown = () => t("Ikke tilgjengelig");
  const installed = () => drivers().filter(driver => driver.availability?.installed);
  // Only aggregate driver kinds and installation state. Never copy configuration, executable
  // paths, custom agent names, auth hints, environment variables or provider data.
  const driverSummary = () => t("{acp} ACP · {pi} Pi", {
    acp: installed().filter(driver => driver.kind === "acp").length,
    pi: installed().filter(driver => driver.kind === "pi").length,
  });
  const discoveryReady = () => drivers().length > 0 && !driverError();
  const sandboxStatus = () => sandbox.loading ? t("Kontrollerer …") : sandbox()?.on === true ? t("På") : sandbox()?.on === false ? t("Av") : unknown();
  const copyText = async (text: string, success: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      toast(success, "info");
    } catch { toast(t("Kunne ikke kopiere. Marker teksten og kopier den manuelt."), "info"); }
  };
  const diagnostics = () => [
    `Agentic Desktop ${app.build?.version ?? unknown()} (${t("Byggnummer")}: ${app.build?.build ?? unknown()})`,
    `${t("Byggdato")}: ${app.build?.builtAt ?? unknown()}`,
    `workspaceKind: ${workspaceKind()}`,
    `${t("Operativsystem")}: ${navigator.platform || unknown()}`,
    ...(desktop ? [`Electron: ${electron() ?? unknown()}`, `Chromium: ${chromium() ?? unknown()}`, `${t("Chromium-sandkasse")}: ${sandboxStatus()}`] : []),
    `${t("Installerte agenter")}: ${discoveryReady() ? driverSummary() : unknown()}`,
  ].join("\n");
  return <Page title={t("Om Agentic Desktop")} class="acp-settings-page about" intro={t("Versjon, systeminformasjon og feilsøking for ACP & Pi.")}>
    <Group title={t("Agentic Desktop")}>
      <Row label={t("Versjon")}><span data-testid="acp-about-version">{app.build ? `v${app.build.version}` : unknown()}</span></Row>
      <Row label={t("Byggnummer")}><span data-testid="acp-about-build">{app.build?.build ?? unknown()}</span></Row>
      <Row label={t("Byggdato")}><span>{app.build ? formatBuildDate(app.build.builtAt) : unknown()}</span></Row>
      <Row label={t("Arbeidsflate")}><span>{t("ACP & Pi")}</span></Row>
      <Row label={t("Installerte agenter")}><span>{discoveryReady() ? driverSummary() : unknown()}</span></Row>
    </Group>
    <Group title={t("Systeminformasjon")}>
      <Row label={t("Operativsystem")}><span>{navigator.platform || unknown()}</span></Row>
      <Row label={t("Vertsnavn")}><span class="acp-settings-hostname">{app.hostname || unknown()}</span></Row>
      <Show when={desktop}>
        <Row label="Electron"><span>{electron() ?? unknown()}</span></Row>
        <Row label="Chromium"><span>{chromium() ?? unknown()}</span></Row>
        <Row label={t("Chromium-sandkasse")} text={sandbox()?.reason ? lookupMessage(sandbox()!.reason!) : undefined}>
          <span class="pill" role="status">{sandboxStatus()}</span>
        </Row>
        <Show when={sandbox()?.on === false}>
          <div class="setting setting-block"><span class="muted">{t("Nettleserpanelet bruker derfor Chrome, med sin egen sandkasse.")}</span></div>
        </Show>
        <Show when={sandbox()?.command}>{command => <div class="setting setting-block acp-settings-sandbox">
          <div class="setting-text"><strong>{t("AppArmor-oppsett")}</strong><span class="muted">{t("Kjør kommandoene i en terminal og start appen på nytt for å bruke Chromium-sandkassen.")}</span></div>
          <pre tabindex="0"><code>{command()}</code></pre>
          <button type="button" class="btn btn-small" onClick={() => void copyText(command(), t("Kommandoen er kopiert."))}>{t("Kopier kommandoer")}</button>
        </div>}</Show>
      </Show>
    </Group>
    <Group title={t("Lenker og feilsøking")}>
      <Row label={t("Kildekode")}><a class="btn btn-small" href="https://github.com/bejulian1/agentic-desktop" target="_blank" rel="noopener noreferrer">GitHub</a></Row>
      <Row label={t("Versjonslogg")}>
        <button type="button" class="btn btn-small" aria-haspopup="dialog" onClick={() => setInfoDialog("releases")}>{t("Åpne versjonsloggen")}</button>
        <a class="btn btn-small" href="https://github.com/bejulian1/agentic-desktop/releases" target="_blank" rel="noopener noreferrer">{t("GitHub-utgivelser")}</a>
      </Row>
      <Row label={t("Feilsøkingsinfo")} text={t("Kopierer versjon, bygg, arbeidsflate, system og antall installerte ACP- og Pi-agenter. Nøkler, konfigurasjon og vertsnavn tas ikke med.")}>
        <button type="button" class="btn btn-small" onClick={() => void copyText(diagnostics(), t("Kopiert."))}>{t("Kopier feilsøkingsinfo")}</button>
      </Row>
      <details class="acp-settings-diagnostics"><summary>{t("Vis feilsøkingsinfo")}</summary><pre tabindex="0">{diagnostics()}</pre></details>
    </Group>
  </Page>;
}
