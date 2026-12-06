import { language, lookupMessage, t } from "../../lib/i18n";
import { sourceText as source } from "../../../../shared/i18n";
// The search field in Innstillinger. Pages are rendered one at a time, so the rows are listed
// here by hand: the page id, the row title as it stands on the page, and extra words people may
// search for. A hit opens the page and points at the row with that title. The shortcuts come
// from their own table.
import { SHORTCUTS } from "../../state/shortcuts";
import { permissionTitle } from "../permission-copy";

export interface Entry {
  page: string;
  label: string;
  words?: string;
  /** The Norwegian source of the label and words, for a search in another language. */
  source?: string;
}

// An entry from source texts: `source()` marks them for the translation catalog, and the getters
// translate them when read, so the labels follow the active language.
const item = (page: string, label: string, words?: string): Entry => ({
  page,
  source: words ? `${label} ${words}` : label,
  get label() { return lookupMessage(label); },
  get words() { return words === undefined ? undefined : lookupMessage(words); },
});

// Older entry points remain valid even though navigation now shows two combined pages.
export function canonicalSettingsPage(id: string): string {
  return id === "worktrees" ? "git" : id === "models" ? "providers" : id === "harness" ? "config" : id === "chat-personal" ? "personalization" : id;
}

export const ENTRIES: Entry[] = [
  item("general", source("Språk"), source("language språk")),
  item("general", source("Velkomstskjerm")),
  item("general", source("Importer fra andre kodeapper")),
  item("code", source("Fargetema for kode"), source("lyst mørkt syntaks tema kodeutseende preview diff farger")),
  item("code", source("Egen kodeskrift"), source("font skrift monospace egendefinert")),
  item("code", source("Standard samtalevisning"), source("transkript normal tenkning detaljert verktøy trinn")),
  ...["config", "personalization"].flatMap((page) => [
    item(page, source("Lokal dato og tid"), source("kontekst context injection ukedag klokkeslett tidssone dato")),
    item(page, source("Modell og leverandør"), source("kontekst context modellnavn modell-id endepunkt provider")),
    item(page, source("Omtrentlig posisjon"), source("kontekst by land sted ip posisjon location")),
  ]),
  item("general", source("Åpne appen i"), source("oppstart start modus chat kode standardmodus")),
  item("general", source("Samtale ved oppstart"), source("blank tom ny samtale fortsett gjenoppta sist brukt start")),
  item("appearance", source("Faner i sidepanelet"), source("felles topprad separate rader nettleser terminal verktøy tabs")),
  item("appearance", source("Pluss i sidepanelet"), source("ny fane startside verktøy bare nettleser plus tabs")),
  item("general", source("Trådvarsler"), source("varsler lyd ferdig feil godkjenning svar notification sound")),
  item("general", source("Varsler i appen"), source("varsel toast annen tråd fokus in-app notification godkjenning")),
  item("general", source("Spør før fanen lukkes"), source("bekreft avslutt lukk quit")),
  item("general", source("Enter i meldingsfeltet"), source("enter send ny linje ctrl shift linjeskift tast")),
  item("general", source("Modell til autofullføring"), source("egen modell autocomplete tab forslag leverandør")),
  item("general", source("Autofullfør meldinger med TAB"), source("autocomplete autofullføring ghost tekstforslag prompt tab modellkall")),
  item("general", source("Vis tenkesammendrag"), source("tenkning resonnering thinking reasoning")),
  item("general", source("Skallutdata utvidet"), source("shell terminal kommandoer verktøy utvid")),
  item("general", source("Meldinger mens agenten jobber"), source("kø styr send med en gang steer queue melding tur")),
  { page: "general", get label() { return permissionTitle(); }, get words() { return t("kode tillatelser godkjenning full tilgang hjemmemappen"); } },
  item("code", source("Kode uten prosjekt"), source("startside hilsen prosjektkort hva skal vi bygge denne datamaskinen")),
  item("code", source("Kode med prosjekt"), source("startside hilsen prosjektkort miljø github hva skal vi jobbe med")),
  item("code", source("Festet sammendrag"), source("mål plan")),
  item("code", source("Åpne agent-tråder i ny rute"), source("rute vindu agent")),
  item("chat", source("Åpne nye artifacts med en gang"), source("artifacts html sandkasse forhåndsvis panel")),
  item("chat", source("Prosjekter i Chat"), source("prosjekt samle chatter mappe")),
  item("projects", source("Prosjektikon"), source("prosjekt ikon emoji monogram favicon bilde fil logo farge")),
  item("projects", source("Fest prosjekt"), source("prosjekt festet pin sidefane")),
  item("projects", source("Utsjekkinger"), source("prosjekt mappe sti bytt mappe folder gren checkout kildemappe")),
  item("projects", source("Arkiver prosjekt"), source("prosjekt arkiv arkiver skjul gjenopprett archive")),
  item("projects", source("Handlinger"), source("prosjekt handlinger prosjektskript skript kommando actions hurtigtast terminal")),
  item("projects", source("Arbeidsområde"), source("prosjekt nye tråder arbeidstre worktree gjeldende mappe")),
  item("projects", source("Tenkeinnsats"), source("prosjekt nye tråder tenkning innsats effort reasoning")),
  item("projects", source("Standardmodell"), source("prosjekt nye tråder modell")),
  item("projects", source("Tillatelsesmodus"), source("prosjekt tillatelser spør godta redigeringer full tilgang")),
  item("projects", source("Agenttilgang til nettleseren"), source("prosjekt nettleser agent tilgang")),
  item("projects", source("Instruksjoner for prosjektet"), source("prosjekt agents.md instruksjoner .agentic")),
  item("projects", source("Fjern prosjektet"), source("prosjekt slett fjern faresone")),
  item("appearance", source("Tema"), source("lys mørk system farge dark light")),
  item("appearance", source("Fargetema"), source("tema palett høy kontrast varm kald fjord solbleket farger arktisk sand")),
  item("appearance", source("Aksentfarge"), source("farge blå fiolett grønn oransje rosa rød grafitt accent")),
  item("appearance", source("Appikon"), source("ikon app-ikon favicon vindu statusfelt appbibliotek snakkeboble monogram terminal")),
  item("appearance", source("Sidefane"), source("standard smart sidefane lister kort")),
  item("appearance", source("Prosjektrekkefølge"), source("sidefane prosjekter sorter rekkefølge siste brukermelding sist opprettet navn alfabetisk kommandopalett")),
  item("appearance", source("Grupper tråder etter prosjekt"), source("sidefane sidepanel innboks prosjekter gruppering inbox alle prosjekter")),
  item("appearance", source("Flytt aktive tråder til «Arbeider»-seksjonen"), source("sidefane sidepanel arbeider jobber kjører working ferdig settled")),
  item("appearance", source("Trådgruppering"), source("innboks og rydding innboks-liste etter prosjekt sidefane")),
  item("appearance", source("Skjul tråder mens de jobber"), source("innboks sidefane jobber kjører skjul")),
  item("appearance", source("Ferdigstill automatisk ved inaktivitet"), source("innboks arkiver gamle tråder dager timer")),
  item("appearance", source("Ferdigstill når PR-en lukkes"), source("innboks arkiver GitHub pull request PR lukket flettet")),
  item("appearance", source("Vekk utsatte tråder ved ny aktivitet"), source("innboks våkne utsett snooze hent tilbake")),
  item("appearance", source("Arbeidsflate"), source("rolig enkel full kode-fokus t3 ren ryddig minimal modus færre knapper forhåndsvalg")),
  item("appearance", source("Topplinje"), source("toppfelt standard enkel t3-stil prosjekt tråd brødsmule tråddetaljer sidepanel")),
  item("appearance", source("Ekstra knapper i topplinjen"), source("topplinje toppfelt tema og mods palett festet sammendrag nål ikoner ekstra")),
  item("appearance", source("Knapper for flere ruter"), source("ruter del til høyre del nedover delt visning instanser topplinje")),
  item("appearance", source("Snarveiknapper i meldingsfeltet"), source("meldingsfelt kommandoer skills filer skråstrek dollar krøllalfa / $ @ knapper composer")),
  item("appearance", source("Enkel sidefane"), source("sidefane søk ny tråd artifacts skills chat kode bryter enkel")),
  item("appearance", source("Enkelt meldingsfelt"), source("meldingsfelt prosjekt miljø gren linje enkel composer")),
  item("appearance", source("Meldingsfelt-stil"), source("meldingsfelt romslig stor høy t3-stil binders vedlegg filvelger modellmeny composer")),
  item("appearance", source("Panelknapper"), source("toppfelt knapper samlet hver for seg panel terminal endringer nettleser filer")),
  item("appearance", source("Sidepanel"), source("panel startside verktøy faner fliser høyre panel")),
  item("appearance", source("Tekststørrelse"), source("skrift skriftstørrelse font størrelse zoom")),
  item("appearance", source("Skrifttype for grensesnittet"), source("typografi skrift font inter ubuntu noto skrifttype")),
  item("appearance", source("Skrift for kode"), source("typografi monospace kodeskrift font liberation jetbrains fira")),
  item("appearance", source("Tetthet"), source("kompakt luftig rader density")),
  item("appearance", source("Reduser bevegelse"), source("animasjoner overganger motion")),
  item("code", source("Kodeskrift"), source("monospace font skrift editor")),
  item("code", source("Skriftstørrelse for kode"), source("kode font editor størrelse")),
  item("code", source("Tabulatorbredde"), source("tab tabulator innrykk editor kode")),
  item("code", source("Bryt lange linjer"), source("linjebryting wrap editor kode")),
  item("providers", source("Standardmodell"), source("modell standard default")),
  item("providers", source("Komprimering"), source("kontekst kontekstvindu compact komprimer automatisk autoCompact historikk sammendrag av på")),
  item("providers", source("Steg per tur"), source("verktøykall grense maks tur maxsteps maxStepsPerTurn modellsteg")),
  item("providers", source("Tilkoblede leverandører"), source("modeller per leverandør api-nøkkel nøkkel koble fra test tilkobling rediger modell hent modeller legg til modell")),
  item("providers", source("Leverandørkatalog"), source("søk koble til inferens sky gateway lokal drift openrouter abliteration anthropic openai modell-id api nøkkel")),
  item("providers", source("Lokale modellservere"), source("finn oppdag ollama lm studio lmstudio llama.cpp vllm localhost lan lokalnett openai-kompatibel verktøykall")),
  item("providers", source("Modellanbefaling"), source("anbefal modell maskinvare ram gpu ledig minne")),
  item("providers", source("Egendefinert oppsett"), source("openai-kompatibel anthropic adresse egen lokal modellserver")),
  item("git", source("Grener og arbeidstrær"), source("git branch main gren bytt opprett arbeidstre worktree lokalt repo")),
  item("git", source("Git-leverandører"), source("gitlab bitbucket codeberg gitea forgejo azure devops gerrit github enterprise gitlab self-managed selvdriftet merge request pull request vert instans glab tea az")),
  item("github", source("Åpne pull request-lenker i Agentic Desktop")),
  item("github", source("Konto"), source("github token tilgangstoken personlig pull request issues koble til gh cli")),
  item("github", source("Agenttilgang til GitHub"), source("github agent kode lese skrive klone ci godkjenning")),
  item("usage", source("Bruk"), source("tokens profil navn")),
  item("usage", source("Statistikk"), source("statistikk tokens økter meldinger rekke aktivitet aktivitetskart startside")),
  item("usage", source("Kostnad"), source("kostnad pris dollar")),
  item("storage", source("Fordeling"), source("lagring plass disk størrelse database bilder nettleser storage")),
  item("storage", source("Rydd opp"), source("lagring slett buffer cache foreldreløse komprimer vacuum logger arkiverte")),
  item("storage", source("Datamappe"), source("lagring sti mappe nedlastinger")),
  item("privacy", source("Telemetri"), source("personvern data sporing")),
  item("privacy", source("Nettverk"), source("personvern localhost")),
  item("privacy", source("API-nøkler og GitHub-token"), source("nøkler nøkkelring keyring keys.json kryptert passord")),
  item("privacy", source("Arkiverte tråder"), source("slett data historikk")),
  item("config", source("Global settings.json"), source("settings.json konfigurasjon")),
  item("chat", source("Personlighet"), source("svar tone personality personlighet stil standard profesjonell vennlig ærlig spesiell nerdete effektiv skeptisk varm entusiastisk overskrifter lister emoji mer mindre aktiv chat utkast")),
  item("personalization", source("Minner på tvers av tråder"), source("minne memory husk remember av på")),
  item("personalization", source("Lagrede minner"), source("minne memory søk endre slett alle legg til memory.md")),
  // Round 9b (SPEC 22): the harness, Chat's own personalisation, the memory upgrade and skill import.
  item("config", source("Spør før store endringer"), source("harness grunn systemprompt store endringer spør først godkjenning")),
  item("config", source("Kjør tester etter endringer"), source("harness verifisering test typesjekk bygg påminnelse")),
  item("config", source("Grunn-harness"), source("kode-harness harness grunnregler")),
  item("config", source("Global AGENTS.md"), source("instruksjoner alle prosjekter konfigurasjon harness agents.md gjenopprett standard tilbakestill sikkerhetskopi backup diff forskjell")),
  item("config", source("Forhåndsvisning"), source("systemprompt lag tokens prompt harness identitet miljø")),
  item("personalization", source("Systeminstruks"), source("chat-personalisering chat personalisering instruks system prompt egendefinert")),
  item("personalization", source("Om deg"), source("chat personalisering om meg profil")),
  item("personalization", source("Personlighet"), source("chat stil kort vennlig grundig formell uformell")),
  item("personalization", source("Oppdater minnet av seg selv"), source("chat minne automatisk husk memory")),
  item("personalization", source("Lagrede Chat-minner"), source("chat minner slett endre legg til")),
  item("personalization", source("Foreslå opprydding av seg selv"), source("minneoppgradering rydd slå sammen duplikater utdaterte memory upgrade")),
  item("personalization", source("Rydd i minnene nå"), source("minneoppgradering rydd slå sammen duplikater utdaterte forslag")),
  item("skills", source("Når agenten foreslår en skill"), source("skills selvforbedring propose_skill spør auto av hermes")),
  item("skills", source("Alle skills"), source("skill.md ny lag endre fjern slå av på mappe importer import mange filer dra slipp")),
  item("shortcuts", source("Hurtigtaster"), source("taster tastatur snarveier keybindings")),
  ...SHORTCUTS.map((s) => ({ page: "shortcuts", get label() { return s.label; }, get words() { return t("hurtigtast snarvei taster"); } })),
  item("mcp", source("MCP-servere"), source("mcp verktøy tjenere servere github playwright model context protocol koble til")),
  item("mcp", source("Legg til server"), source("mcp github playwright token stdio http npx egen server")),
  item("mcp", source("Servere"), source("mcp verktøy fra mcp-servere av på grense godkjenning automatisk")),
  item("hooks", source("Hooks"), source("skript hooks kommando før etter verktøykall pretooluse posttooluse userpromptsubmit stop formater varsel notify-send blokker")),
  item("hooks", source("Ny hook"), source("hook lag legg til kommando bash eksempel")),
  item("diffs", source("Diff-oppsett"), source("diff differ endringer stablet side ved side stacked split layout")),
  item("diffs", source("Skjul mellomromsendringer"), source("diff differ mellomrom innrykk whitespace endringer")),
  item("diffs", source("Standard filvisning"), source("diff differ filer utvidet sammenslått expanded collapsed")),
  item("diffs", source("Diff-farger"), source("diff differ farger rød grønn blå oransje fargeblind tillegg slettinger")),
  item("browser", source("Agenttilgang til nettleseren"), source("nettleser agent tilgang delt nettleser prosjekt")),
  item("browser", source("Åpne lenker i"), source("lenker links standardnettleser nettleser chat terminal ctrl cmd")),
  item("browser", source("Søkemotor"), source("søk søkeside nettsøk duckduckgo google bing brave kagi ecosia egendefinert adressefelt")),
  item("browser", source("Standard nettleserzoom"), source("nettleser zoom forstørrelse avansert standard")),
  item("browser", source("Standard utseende i nettleseren"), source("nettleser utseende tema lys mørk system prefers-color-scheme avansert")),
  item("browser", source("Kjører headless"), source("chrome nettleser")),
  item("browser", source("Playtest"), source("spill test")),
  item("browser", source("Importer fra Chrome"), source("bokmerker historikk import chromium")),
  item("browser", source("Informasjonskapsler"), source("cookies innlogget logg inn importer firefox chromium glem")), // round 12
  item("browser", source("Spør før agenter bruker innloggede nettsteder"), source("agent godkjenning cookies innlogget")), // round 12
  item("providers", source("Diktering"), source("mikrofon lyd tale til tekst transkripsjon whisper")),
  { page: "permissions", get label() { return permissionTitle(); }, get words() { return t("tillatelser spør godta redigeringer full tilgang godkjenning hjemmemappen"); } },
  item("permissions", source("Prosjekter"), source("tillatelser per prosjekt")),
  item("archived", source("Arkiverte tråder"), source("gjenopprett arkiv")),
  item("about", source("Versjon"), source("om versjon byggnummer")),
];

const fold = (text: string) => text.toLocaleLowerCase(language()).normalize("NFC");

// Every word in the query must be found in the page name, the row title or the extra words, in
// the active language or in the Norwegian source. Hits in the title come first.
export function search(query: string, pageLabel: (id: string) => string): Entry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: Array<{ entry: Entry; score: number }> = [];
  for (const entry of ENTRIES) {
    const label = fold(entry.label);
    const haystack = `${fold(pageLabel(entry.page))} ${label} ${fold(entry.words ?? "")} ${language() === "nb" ? "" : fold(entry.source ?? "")}`;
    if (!words.every((w) => haystack.includes(w))) continue;
    scored.push({ entry, score: words.filter((w) => label.includes(w)).length });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.entry);
}

// The pages with at least one hit, or whose name matches.
export function matchingPages(query: string, pages: Array<{ id: string; label: string }>): Set<string> {
  const hits = new Set(search(query, (id) => pages.find((p) => p.id === id)?.label ?? "").map((e) => e.page));
  const words = fold(query).split(/\s+/).filter(Boolean);
  for (const page of pages) if (words.length && words.every((w) => fold(page.label).includes(w))) hits.add(page.id);
  return hits;
}
