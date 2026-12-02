import { createEffect, createSignal, lazy, Show, Suspense, type JSX } from "solid-js";
import { t } from "../../lib/i18n";
import { setSettingsOpen } from "../../state/app";
import { IconInfo } from "../icons";
import { Segmented, SkeletonRows } from "./parts";
import "../../styles/acp-devtools-settings.css";

const Projects = lazy(() => import("./projects").then((module) => ({ default: module.ProjectsPage })));
const Git = lazy(() => import("../GitWorkspace").then((module) => ({ default: module.GitSettings })));
const Diffs = lazy(() => import("./diffs").then((module) => ({ default: module.DiffsPage })));
const Mcp = lazy(() => import("./mcp").then((module) => ({ default: module.McpPage })));
const Browser = lazy(() => import("./browser").then((module) => ({ default: module.BrowserPage })));
const Storage = lazy(() => import("./storage").then((module) => ({ default: module.StoragePage })));

// Keep each existing page's data loading, saving and confirmation flows in one place.
function Loading() {
  return <SkeletonRows label={t("Laster innstillinger…")} />;
}

export function AcpProjectsSettings() {
  return <Suspense fallback={<Loading />}><Projects acp /></Suspense>;
}

export function AcpGitSettings() {
  return (
    <div class="acp-devtools-page">
      <aside class="acp-devtools-note" aria-label={t("Git i ACP")}>
        <IconInfo size={16} />
        <div>
          <p>{t("Grener og arbeidstrær hører til prosjektet og kan brukes med ACP-agenter. Velg prosjektet i arbeidsflaten før du åpner Git-innstillingene.")}</p>
          <button type="button" class="link-button" onClick={() => setSettingsOpen("projects")}>{t("Åpne prosjektinnstillinger")}</button>
        </div>
      </aside>
      <Suspense fallback={<Loading />}><Git /></Suspense>
    </div>
  );
}

export function AcpDiffsSettings() {
  return <Suspense fallback={<Loading />}><Diffs /></Suspense>;
}

export function AcpMcpSettings() {
  return (
    <div class="acp-devtools-page">
      <aside class="acp-devtools-note" aria-label={t("MCP i ACP")}>
        <IconInfo size={16} />
        <div>
          <strong>{t("Del MCP-servere med kompatible ACP-agenter")}</strong>
          <p>{t("Aktiverte servere for ACP kan videresendes ved oppstart av en agentøkt. Agenten må støtte serverens tilkoblingstype. Kjøring & økter har overstyringer for hver agent.")}</p>
          <p>{t("Videresending krever Full tilgang uten planmodus, automatisk godkjenning og at alle serverens verktøy er slått på. Servere med hemmelige miljøvariabler eller headere videresendes ikke.")}</p>
          <button type="button" class="link-button" onClick={() => setSettingsOpen("runtime")}>{t("Åpne Kjøring & økter")}</button>
        </div>
      </aside>
      <Suspense fallback={<Loading />}><Mcp acp /></Suspense>
    </div>
  );
}

export function AcpBrowserSettings() {
  return <Suspense fallback={<Loading />}><Browser /></Suspense>;
}

export function AcpStorageAndArchiveSettings(props: { archived: () => JSX.Element; initialArchive?: boolean }) {
  const [section, setSection] = createSignal<"storage" | "archived">(props.initialArchive ? "archived" : "storage");
  createEffect(() => { if (props.initialArchive) setSection("archived"); });
  return (
    <div class="acp-devtools-page">
      <div class="acp-devtools-switcher">
        <Segmented
          label={t("Lagring og arkiv")}
          value={section()}
          options={[{ value: "storage", label: t("Lagring") }, { value: "archived", label: t("Arkiverte tråder") }]}
          onChange={setSection}
        />
      </div>
      <Suspense fallback={<Loading />}>
        <Show when={section() === "storage"} fallback={props.archived()}>
          <Storage />
        </Show>
      </Suspense>
    </div>
  );
}
