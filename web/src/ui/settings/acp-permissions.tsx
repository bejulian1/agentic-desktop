import { createSignal, For } from "solid-js";
import { reconcile } from "solid-js/store";
import type { PermissionMode, Project, Settings } from "../../../../shared/protocol";
import { patch } from "../../lib/api";
import { t } from "../../lib/i18n";
import { app, report, setApp, sortedProjects } from "../../state/app";
import { ApplyPermissionToProjects, SavedAllowRules } from "./permission-rules";
import { Choice, Group, Page, Row } from "./parts";
import "../../styles/acp-runtime-settings.css";

const modes = (): Array<{ value: PermissionMode; label: string }> => [
  { value: "ask", label: t("Be om godkjenning") },
  { value: "accept-edits", label: t("Godkjenn for meg") },
  { value: "full", label: t("Full tilgang") },
];

function ProjectPermission(props: { project: Project }) {
  const [busy, setBusy] = createSignal(false);
  const change = async (permissionMode: PermissionMode) => {
    if (busy()) return;
    setBusy(true);
    try {
      const project = await patch<Project>(`/api/projects/${encodeURIComponent(props.project.id)}`, { permissionMode });
      setApp("projects", project.id, reconcile(project));
    } catch (err) { report(err); }
    finally { setBusy(false); }
  };
  return <fieldset class="acp-runtime-general" disabled={busy()}>
    <Row label={props.project.name}>
      <Choice label={t("Tillatelsesmodus for {project}", { project: props.project.name })} value={props.project.permissionMode} options={modes()} onChange={(mode) => void change(mode)} />
    </Row>
  </fieldset>;
}

export function AcpPermissionsSettings() {
  const [busy, setBusy] = createSignal(false);
  const choose = async (defaultPermissionMode: PermissionMode) => {
    if (busy()) return;
    setBusy(true);
    try {
      const saved = await patch<Settings>("/api/settings", { defaultPermissionMode });
      setApp("settings", "defaultPermissionMode", saved.defaultPermissionMode);
    } catch (err) { report(err); }
    finally { setBusy(false); }
  };
  return <Page title={t("Tillatelser og sikkerhet")} class="acp-runtime-settings" intro={t("Bestem når eksterne agenter skal be om godkjenning. Prosjekter beholder sitt eget valg til du endrer det.")}>
    <Group title={t("Standardtillatelser")}>
      <fieldset class="acp-runtime-general" disabled={busy()}>
        <Row label={t("Standard tillatelsesmodus")} text={t("Gjelder nye prosjekter og Kode uten prosjekt. Godkjenn for meg tillater filendringer; Full tilgang tillater også kommandoer uten å spørre.")}>
          <Choice label={t("Standard tillatelsesmodus")} value={app.settings.defaultPermissionMode} options={modes()} onChange={(mode) => void choose(mode)} />
        </Row>
      </fieldset>
      <ApplyPermissionToProjects />
    </Group>
    <Group title={t("Tillatelser per prosjekt")}>
      <For each={sortedProjects()} fallback={<p class="acp-runtime-note muted">{t("Ingen prosjekter ennå. Nye prosjekter bruker standardtillatelsen.")}</p>}>
        {(project) => <ProjectPermission project={project} />}
      </For>
    </Group>
    <SavedAllowRules />
    <Group title={t("Om lagrede regler")}>
      <p class="acp-runtime-note muted">{t("Lagrede Tillat alltid-regler kan fjernes over. Avslag gjelder den enkelte forespørselen og lagres ikke som permanente regler. En ekstern agent kan også ha egne godkjenninger i sin CLI.")}</p>
    </Group>
    <Group title={t("Sikkerhetsgarantier i ACP & Pi")}>
      <div class="acp-runtime-protections">
        <p>{t("Appens ACP-filhandlinger avgrenser til arbeidsmappen og beskytter blant annet .env og .git/hooks. Underagenter får aldri høyere permissionCap enn verten har gitt dem.")}</p>
        <p>{t("Prosessmiljøet renses for appens kjente hemmeligheter og interne variabler før ACP og Pi starter.")}</p>
        <p class="muted">{t("Eksterne CLI-er kjører lokalt med din brukerkonto og kan bruke egne verktøy. Appens ACP-kontroller er ikke en operativsystem-sandkasse. Pi håndterer sine egne verktøy og godkjenninger; velg en agent du stoler på.")}</p>
      </div>
    </Group>
  </Page>;
}
