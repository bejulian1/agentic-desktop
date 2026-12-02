import { t } from "../../lib/i18n";

export type AcpSettingsGroupId = "agents" | "workspace" | "code" | "system";
export type AcpSettingsTabId =
  | "drivers" | "runtime" | "usage" | "permissions"
  | "general" | "appearance" | "projects" | "shortcuts"
  | "git" | "diffs" | "github" | "mcp" | "browser"
  | "updates" | "storage" | "about";

export interface AcpSettingsGroup {
  id: AcpSettingsGroupId;
  readonly label: string;
}

export interface AcpSettingsEntry {
  id: AcpSettingsTabId;
  group: AcpSettingsGroupId;
  readonly label: string;
  readonly keywords: string;
}

// Getters keep the catalog reactive when the app language changes while Settings is open.
export const ACP_SETTINGS_GROUPS: readonly AcpSettingsGroup[] = [
  { id: "agents", get label() { return t("Agenter"); } },
  { id: "workspace", get label() { return t("Arbeidsflate"); } },
  { id: "code", get label() { return t("Kode & integrasjoner"); } },
  { id: "system", get label() { return t("System"); } },
];

// One result per page: related controls are indexed together so Enter always opens a clear
// destination. Norwegian search terms are translatable; English aliases also cover agent jargon.
export const ACP_SETTINGS_ENTRIES: readonly AcpSettingsEntry[] = [
  {
    id: "drivers", group: "agents",
    get label() { return t("Agenter & motorer"); },
    get keywords() { return t("agenter motorer modell modeller leverandør leverandører installer oppsett innlogging autentisering egendefinert kommando argumenter aktiver oppdag") + " agents engines drivers providers models install setup login auth custom command arguments enable discover ACP Pi Claude Codex Gemini OpenCode Cursor Copilot Anthropic OpenAI"; },
  },
  {
    id: "runtime", group: "agents",
    get label() { return t("Kjøring & økter"); },
    get keywords() { return t("kjøring økter samtaler tenkning resonnering innsats kontekst komprimering kø meldinger styring avbryt gjenoppta instruksjoner skills utvidelser hooks") + " " + t("Begrens harness-telemetri") + " " + t("Hold maskinen våken under kjøring") + " " + t("Lag Git-sjekkpunkter per tur") + " sjekkpunkt checkpoints telemetri telemetry keep awake våken strøm power runtime sessions threads code chat reasoning thinking effort context compaction queue steer interrupt resume config harness personalization memory extensions skills hooks"; },
  },
  {
    id: "usage", group: "agents",
    get label() { return t("Bruk"); },
    get keywords() { return t("bruk statistikk kostnad kostnader pris forbruk budsjett aktivitet meldinger økter grense hurtigbuffer") + " usage tokens token costs cost pricing spend budget statistics activity messages sessions limits cache input output"; },
  },
  {
    id: "permissions", group: "agents",
    get label() { return t("Tillatelser"); },
    get keywords() { return t("tillatelser godkjenning spør godta redigeringer full tilgang sandkasse sikkerhet personvern beskyttede filer regler nettverk") + " permissions approval ask accept edits full access sandbox security privacy protected files rules network"; },
  },
  {
    id: "general", group: "workspace",
    get label() { return t("Generelt"); },
    get keywords() { return t("generelt språk oppstart velkomst startskjerm varsler lyd varsel meldingsfelt send enter lukk bekreft importer") + " " + t("Skjul trådtitler i systemvarsler") + " personvern privacy title tittel general language startup welcome start screen notifications sound audio composer send enter close confirm import"; },
  },
  {
    id: "appearance", group: "workspace",
    get label() { return t("Utseende"); },
    get keywords() { return t("utseende tema fargetema aksentfarge lys mørk system skrift skrifttype tekststørrelse tetthet sidefane sidepanel innboks trådgruppering topplinje ruter bevegelse") + " " + t("Skallutdata utvidet") + " " + t("Vis tenkesammendrag") + " verktøyutdata shell thinking collapse expand appearance theme color colour accent light dark font typography size density sidebar inbox grouping panels layout motion"; },
  },
  {
    id: "projects", group: "workspace",
    get label() { return t("Prosjekter"); },
    get keywords() { return t("prosjekter prosjekt mappe arbeidsområde ikon fest standardmodell instruksjoner handlinger prosjektskript utsjekking tillatelsesmodus") + " projects project folder workspace icon pin defaults model instructions AGENTS.md actions scripts checkout permission"; },
  },
  {
    id: "shortcuts", group: "workspace",
    get label() { return t("Hurtigtaster"); },
    get keywords() { return t("hurtigtaster snarvei snarveier taster tastatur tastebindinger kommandopalett") + " shortcuts shortcut hotkeys keyboard keybindings keymap command palette"; },
  },
  {
    id: "git", group: "code",
    get label() { return t("Git & arbeidstrær"); },
    get keywords() { return t("git arbeidstre arbeidstrær grener gren utsjekking depot kildekontroll commit push pull hent flett ombaser ferdigstilling kroker") + " sjekkpunkt checkpoint git worktree worktrees branch branches checkout repository repo source control commit push pull fetch merge rebase completion hooks"; },
  },
  {
    id: "diffs", group: "code",
    get label() { return t("Differ"); },
    get keywords() { return t("differ diff endringer sammenlign side ved side stablet mellomrom innrykk fargeblind tillegg slettinger filvisning kodeutseende syntaks linjebryting") + " diffs diff changes compare split stacked whitespace indentation colors additions deletions files code syntax wrapping"; },
  },
  {
    id: "github", group: "code",
    get label() { return t("GitHub"); },
    get keywords() { return t("github konto innlogging tilgangstoken agenttilgang saker gjennomgang sjekker varsler overvåking") + " github gh account login authentication token pull request PR issues review CI checks notifications monitoring"; },
  },
  {
    id: "mcp", group: "code",
    get label() { return t("MCP-servere"); },
    get keywords() { return t("mcp server servere tjenere verktøy integrasjoner legg til tilkobling godkjenning") + " mcp servers tools integrations add connect connection model context protocol stdio http npx environment"; },
  },
  {
    id: "browser", group: "code",
    get label() { return t("Nettleser"); },
    get keywords() { return t("nettleser agenttilgang lenker søkemotor zoom bokmerker historikk informasjonskapsler innloggede nettsteder forhåndsvisning importer") + " browser access links search engine zoom bookmarks history cookies logged websites preview import Chrome Chromium Firefox headless Playwright"; },
  },
  {
    id: "updates", group: "system",
    get label() { return t("Oppdateringer"); },
    get keywords() { return t("oppdater oppdateringer oppdatering se etter automatisk last ned installer ny versjon utgivelse versjonslogg") + " updates update check automatic download install upgrade release changelog AppImage deb"; },
  },
  {
    id: "storage", group: "system",
    get label() { return t("Lagring & arkiv"); },
    get keywords() { return t("lagring arkiv arkiverte tråder gjenopprett slett rydd disk plass database datamappe sikkerhetskopi buffer logger historikk") + " storage archive archived threads restore delete cleanup disk space database data folder backup cache logs history vacuum"; },
  },
  {
    id: "about", group: "system",
    get label() { return t("Om"); },
    get keywords() { return t("om versjon bygg byggnummer lisens åpen kildekode kreditering hjelp dokumentasjon") + " about version build license licence open source credits help documentation Agentic Desktop"; },
  },
];

const ALIASES: Readonly<Record<string, AcpSettingsTabId>> = {
  providers: "drivers", models: "drivers", agents: "drivers", engines: "drivers", acp: "drivers", pi: "drivers",
  code: "runtime", chat: "runtime", sessions: "runtime", config: "runtime", harness: "runtime",
  personalization: "runtime", "chat-personal": "runtime", memory: "runtime", skills: "runtime", hooks: "runtime",
  privacy: "permissions", sandbox: "permissions", approvals: "permissions",
  notifications: "general", language: "general", startup: "general",
  theme: "appearance", themes: "appearance", inbox: "appearance",
  project: "projects", keyboard: "shortcuts", keybindings: "shortcuts",
  worktrees: "git", worktree: "git", branches: "git", diff: "diffs",
  update: "updates", archived: "storage", archive: "storage", data: "storage",
  version: "about", credits: "about", help: "about",
};

/** Canonical ids and legacy settings links share one resolver; unknown links open Agenter. */
export function resolveAcpSettingsTab(requested: string | null): AcpSettingsTabId {
  const id = requested?.trim().toLowerCase() ?? "";
  return ACP_SETTINGS_ENTRIES.find((entry) => entry.id === id)?.id ??
    (Object.hasOwn(ALIASES, id) ? ALIASES[id] : "drivers");
}

const fold = (value: string) => value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("ø", "o").replaceAll("æ", "ae");
const tokens = (value: string) => fold(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Every query word must match. Short words use word prefixes, so Pi doesn't match API. */
export function searchAcpSettings(query: string): AcpSettingsEntry[] {
  const words = tokens(query);
  if (!words.length) return [];
  return ACP_SETTINGS_ENTRIES.map((entry) => {
    const label = tokens(entry.label);
    const group = tokens(`${entry.group} ${ACP_SETTINGS_GROUPS.find((item) => item.id === entry.group)?.label ?? ""}`);
    const keywords = tokens(entry.keywords);
    const matches = (haystack: string[], word: string) => haystack.some((token) => word.length <= 2 ? token.startsWith(word) : token.includes(word));
    const haystack = [entry.id, ...label, ...group, ...keywords];
    if (!words.every((word) => matches(haystack, word))) return { entry, score: -1 };
    const score = words.reduce((total, word) => total + (label.includes(word) ? 12 : matches(label, word) ? 8 : keywords.includes(word) ? 4 : matches(group, word) ? 2 : 1), 0);
    return { entry, score };
  }).filter(({ score }) => score >= 0).sort((a, b) => b.score - a.score).map(({ entry }) => entry);
}
