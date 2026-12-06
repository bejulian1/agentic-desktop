# Bidragsytere og AI-assistanse

Agentic Desktop eies og vedlikeholdes av [bejulian1](https://github.com/bejulian1), som bestemmer retning, funksjoner, designreferanser og publisering, og tester appen på egen maskin.

## Prosjektskript og oppdateringssjekk

**OpenAI GPT 6.2 Sol (Codex)** implementerte lagrede prosjektskript og arbeidstre- og ferdigstillingskroker, den utvidbare oppdateringssjekken for GitHub Releases, grensesnittet, oversettelsene og testene.

## Modeller brukt i utviklingen

Prosjekteieren krediterer disse modellene for AI-assistanse i utviklingen:

| Leverandør | Modell |
|---|---|
| Anthropic | Claude Opus 5.5 (koordinator for 1.0.0, 1.1.0 og flettingen av 1.5.0; hovedimplementering av T3-innboks, ekte merkevareikoner, 1-til-1 meldingsfelt med Tillatelser, `Åpne en flate`, Mermaid, LaTeX-bryter og filtype-ikoner i 1.6.0; uavhengig gjennomgang av appen i bruk med rettelser, katalogmonogram, README-er og 2×-skjermbilder i 1.6.1) og Claude Sonnet 5.5 |
| OpenAI | GPT 6.1 Sol |
| OpenAI | GPT 6.2 Sol (fjerning av ACP-server, to moduser, innstillings-API, reservemodeller, 6+utvidbar leverandørkatalog og 9 Git-tjenester i 1.6.0) og GPT 6.2 Astra (arbeidsflatene Chat & Kode og Studio, felles innboks, skriftskala i sidefanen, modellskinne og monogrammer i 1.6.1) |
| Anthropic | Claude Fable 5.2 (blind designrevisjon og visuell QA) |
| Google | Gemini 4 Neon (koordinator i Google Antigravity for 1.2.0–1.3.1 og 1.6.0; orkestrering, integrasjon og kontroll før utgivelse av 1.6.1) |

## Claude Code – Anthropic

Prosjektets opprinnelige implementering frem til v0.11.0 ble laget med Claude Code og Claude Opus 5.5. Den opprinnelige v0.11.0-commiten inneholder allerede en `Co-Authored-By`-kreditering til Claude. Denne historikken beholdes.

Fra v0.24.1 er Claude Code brukt igjen, med **Claude Fable 5.2** som koordinerende modell:

- **v0.24.1:** glassbakgrunnen bak hele samtalen, gradvis uskarphet mot meldingsfeltet og halvgjennomsiktig meldingsfelt og brukermeldinger.
- **v0.25.0:** MCP-servere og hooks. Fable 5.2 la opp designet og grensene, to **Claude Opus 5.5**-underagenter skrev hver sin del, og to nye Opus 5.5-underagenter sto for uavhengig kodegjennomgang og UI-tester. Fable 5.2 gikk gjennom resultatet, prøvde funksjonene i appen (blant annet mot den ekte Playwright MCP-serveren), laget valget mellom glass-stiler og sto for bygg, utgivelse og installasjon.
- **v0.26.0:** ny harness for Kode og Chat (grunnprompt, verktøybeskrivelser og standardinstrukser), 15 innebygde skills, og åtte personligheter med stilvalg i Chat, skrevet av Fable 5.2. Tre **Claude Opus 5.5**-underagenter sto for en uavhengig, kritisk gjennomgang av harnessen, opprydding i 25 utdaterte UI-tester med to feilrettinger i appen, og nye skjermbilder.

- **Todelt arbeidsflate (Direkte API og ACP & Pi):** Fable 5.2 gikk gjennom og pusset Codex' implementering: startskjermvalget lagres med en gang, arbeidsflatebytteren viser gjeldende valg og finnes i den smale ikonraden, tilkoblingsstatus vises også i ACP & Pi, modellvelgeren har en tom-tilstand med vei til agentinnstillingene, tomme argumentlinjer sendes ikke til egendefinerte agenter, og agentstatus har fargede prikker. Kontrasten ble målt i lyst og mørkt tema.

- **Oppsett av agenter og Bruk (ACP & Pi):** En **Claude Opus 5.5**-underagent i Claude Code bygde oppsettet i tre steg for de innebygde agentene (katalog, trinnvise kontroller, administrert installasjon, innlogging i en privat terminal, test og aktivering, sperre for turer som mangler oppsett) og fanen Bruk med normalisert tokenbruk, prisliste for API-ekvivalent verdi og SQLite-sammenstilling som ikke teller forgreninger to ganger. Underagenten skrev også isolerte server- og grensesnitttester og oversettelser til alle elleve språk, etter en plan fra GPT 6.2 Sol.

- **Ekte merker, meldingsfelt og tillatelser:** En **Claude Opus 5.5**-underagent i Claude Code byttet de håndtegnede leverandør- og Git-vertsmerkene med de offisielle merkene fra `@lobehub/icons-static-svg` og `simple-icons` (lokalt i appen, med egne ID-er per forekomst), koblet katalogens leverandører til sine merker, og gjorde meldingsfeltet, modellvelgeren og den kompakte Tillatelser-popoveren lik T3 Code, med oversettelser til alle elleve språk og oppdaterte UI-tester.

Commits fra dette arbeidet har en `Co-Authored-By`-linje til Claude.

## Codex – OpenAI

GPT 6.2 Astra implementerte isolering av API-nøkler og leverandørspesifikk samtalehistorikk, gjenoppretting av hendelsesstrømmer og isolerte regresjonstester for disse endringene.

Claude Fable 5.2 gjennomgikk endringene uavhengig. GPT 6.2 Sol rettet funnene og la til regresjonstester for blant annet strømming, privat samtalehistorikk ved omstart, terminalgjenkobling og gjenoppretting etter feil ved avslutning av en kjøring.

GPT 6.2 Astra utviklet trådoversikten med underagenter, repo og pull requests, rutekontrollene i topplinjen og kommandoknappene i meldingsfeltet.

Codex med GPT 6.2 Sol implementerte den todelte startskjermen, arbeidsflaten og innstillingene for ACP og Pi, og tilbakespoling til Git-sjekkpunkter i Endringer-panelet. Bidraget omfatter elleve oversettelser og en isolert grensesnitttest med testdriver og Git-arbeidsmappe.

Codex med GPT 6.2 Sol implementerte drivergrensesnittet for eksterne Kode-agenter, toveis JSON-RPC over stdio og Git-sjekkpunkter per tur, med isolerte integrasjonstester.

Codex med GPT 6.2 Sol implementerte GitHub CLI-innlogging, pull request- og issue-visningene og de isolerte testene (v1.1.0), og i en egen underagent velkomstskjermen og importen av prosjekter og samtaler fra Claude Code, Codex CLI, Gemini CLI og Pi.

Codex med GPT 6.2 Sol implementerte modell- og prosjektvelgerne, vertsnavn i Kode-sidefanen og sidepanelverktøyene for diff, pull requests og agenter (utviklet som 1.4.1, utgitt i 1.5.0), med isolerte UI- og serverkontroller.

Codex med GPT 6.2 Sol implementerte Git-diff for arbeidsmappe og gren, linjeforankrede gjennomgangskommentarer og isolerte server- og grensesnittester for Endringer-panelet.

Codex med GPT 6.2 Sol implementerte vedvarende PR-overvåking med Auto-vekk og PR-gjennomgangsguider lagret per commit, med oversettelser og isolerte server- og grensesnittester.

**Claude Fable 5.2** (Claude Code) gjennomgikk PR #25 og rettet Auto-vekk som gikk tapt når tråden var opptatt, trådens egne PR-kommentarer som ble meldt som nye tilbakemeldinger, og en mulig tett spørreløkke mot GitHub etter en lokal feil. Gjennomgangsguiden tåler nå svar med tekst rundt JSON-objektet og enkeltfiler modellen har funnet på eller gjentatt, statusmerkene holder kontrastkravet i lyse temaer, og feilmeldinger vises som feil.

**Claude Fable 5.2** (Claude Code) gjennomgikk PR #22 og rettet plasseringen av kommentarer i side ved side-visningen, pluss-knappen som la seg over linjenumrene, rullefeltene under lange linjer og kommentartekst som gikk tapt når redigeringsfeltet ble åpnet på en annen linje. Hver fil i diffen leses nå med én Git-prosess i stedet for to.

GPT 6.2 Astra implementerte diktering med valgt taleleverandør og planlagte Chat- og Kode-tråder, og fjernet uvirksomme betjeningselementer.

Videreutviklingen fra v0.11.0 til v0.24.0, samt v0.24.2 og v0.24.3, er gjort med Codex, blant annet med GPT 6.1 Sol og underagenter: Chat-/Kode-flyt, harness og kontekst, skills, meldingsfelt, sidepanel, annotering, Git-grener/arbeidstrær, gjennomgang og feilrettinger. Codex har også hjulpet med dokumentasjon, skjermbilder, bygg og publisering til GitHub.

Codex med GPT 6.2 Sol samlet slash-kommandoene i en søkbar guide og integrerte dem i Chat og Kode. GPT 6.2 Astra-underagenter implementerte samtale- og prosjektkommandoer og gjennomgikk tastaturbruk, rutevalg og samtidige endringer.

**v0.27.0:** Codex koblet skills til Chat og bevarte prosjektgrenser og verktøyvalg. En GPT 6.1 Sol-agent utformet fire fil-skills for Excel, Word, PowerPoint og tekst/data og gjennomgikk integrasjonen. Lokale falske modeller brukes i kontrollene; skillenes effekt på ekte modellsvar er ikke målt.

Codex skrev fem skills for kildearbeid, oppfølging fra notater, dataanalyse, ytelsesmåling og CI-diagnose. GPT 6.2 Sol og GPT 6.2 Astra vurderte dagens katalog og prøvde skillene på oppgaver med blant annet manglende data og avbrutte kjøringer.

**v0.28.0:** Codex implementerte midlertidige sidespørsmål, parallelle bakgrunnsøkter og eksplisitt kø/styring. Separate agenter bidro med grensesnitt, isolerte ende-til-ende-tester og uavhengig gjennomgang av kontekstgrenser, historikk og tillatelser.

**v0.29.0:** Codex implementerte lesestatus og kommandosnarveier. GPT 6.1 Sol-underagenter undersøkte og rettet agentkommunikasjon, tenkeinnsats og foreldrekjeder, skrev isolerte regresjonstester og gjennomgikk køgrenser og stoppatferd. Claude Fable 5.2 la til arbeid på «Denne datamaskinen» uten valgt prosjekt, med beskyttelse av nøkler og innlogginger i hjemmemappen.

Codex implementerte stolpe- og linjediagrammer i chatmeldinger og kontrollerte strømming og gjenåpning av samtaler med en lokal testmodell.

**Utviklingsgrenen `feat/ask-user`:** Codex implementerte modellverktøyet `request_user_input`/`ask_user`, spørrekort med valg og fritekst, avbrudd og svarruting til riktig kjøring, samt isolerte tester og dokumentasjon.

Codex med GPT 6.2 Sol implementerte `request_secret` i Kode, med maskerte inndatafelt, midlertidig fillevering, maskering av hemmelige verdier i kommandoutdata og isolerte ende-til-ende-tester.

For leverandørkatalogen undersøkte en GPT 6.2 Sol-underagent leverandørenes dokumentasjon og skrev katalogoppføringene. En GPT 6.2 Astra-underagent bygde det søkbare grensesnittet og tilkoblingsflyten. Codex integrerte og kontrollerte adapterne og migreringen av eksisterende oppsett.

For lokale modellservere bidro GPT 6.2 Sol med serverprofiler, oppdagelse av modeller, maskinvarebaserte anbefalinger, oppsett i Innstillinger og integrasjon med den eksisterende agentkjøringen. Codex samlet disse funksjonene i katalogflyten og la til isolerte tester.

Codex implementerte modellsøk, godkjenning av leverandørbytte ved delegering og visning av tildelt modell på underagentkortene.

Codex implementerte minneforslag, oppfølging av prosjektkontroller og målrettede skill-endringer med godkjenning.

Codex med GPT 6.2 Sol implementerte trådinnboksen, automatisk ferdigstilling, utsettelsesvalgene og `/grill-me` for Chat og Kode, med isolerte server- og grensesnittester.

Codex med GPT 6.2 Sol implementerte det justerbare terminalfeltet under meldingsfeltet i Kode, med flere faner, snarvei og isolerte grensesnittester.

## Gemini – Google

Gemini bidro med den første implementeringen av reservasjon av datamappen, gjenkobling etter omskriving og åpning i standardnettleseren. Codex med GPT 6.2 Sol gjennomgikk og integrerte endringene, rettet oppstarts- og gjenkoblingskappløp og la til regresjonstester.

Fra v1.2.0 til v1.3.1 var **Gemini 4 Neon** i Google Antigravity koordinator: fordelte oppgaver til Claude-agentene, gjennomgikk og flettet PR #4, #6, #7, #8 og #9, laget v1.2.1 selv, fullførte oversettelsene og sto for kontroll, bygg, utgivelse og lokal installasjon. Se versjonsavsnittene under.

## Språk og 1.0.0

Codex (GPT 6.2 Astra) implementerte språkvalget, katalogverktøyene og de første oversatte flatene i nettgrensesnittet og Electron. Codex gjorde også meldingsfeltet, agentvisningene, sidepanelene og skallet oversettbare, integrerte endringene og testet språkbytte og responsiv layout. Claude Fable 5.2 gjorde blant annet innstillingene, Git- og GitHub-visningene oversettbare og la til `Rich` for setninger med innebygde elementer. Codex rettet senere oppdelte kildesetninger, oppdaterte de elleve katalogene og laget de engelske README-bildene.

Katalogene for de elleve språkene ble oversatt av underagenter, hvert språk lest gjennom i utvalg før fletting:

| Språk | Modell |
|---|---|
| Engelsk, svensk, dansk, japansk og forenklet kinesisk | GPT 6.2 Sol (Codex) |
| Tysk, nederlandsk, fransk, italiensk, spansk og brasiliansk portugisisk | Claude Fable 5.2 (Claude Code) |

To Gemini 4 Neon-underagenter ble satt på tysk, nederlandsk, fransk og italiensk, men stoppet på kvotegrensen før de hadde levert noe, så det arbeidet ble gjort på nytt av Fable 5.2. GPT 6.2 Astra flettet de fire konverteringsgruppene og oversettelsene, ryddet tekst ingen gruppe eide og la inn den strenge oversettelsessjekken i CI.

**Claude Opus 5.5** koordinerte 1.0.0 i Claude Code: fordelte arbeidet på issues, pull requests og oversettelser mellom underagentene, gjennomgikk og flettet resultatene, rettet en testfeil etter flettingen, og sto for versjonsloggen, bygg, utgivelse, overgangen til åpen kildekode og installasjonen.

## Kvalitets- og designløft etter 1.6.2

- **GPT 6.2 Astra og GPT 6.2 Sol (Codex):** Herdet API-nøkkel- og leverandørisolering i serveren (strømmebevisst maskering på tvers av chunks og blokker for både OpenAI-kompatibel og Anthropic, generasjonssporing med HMAC-fingeravtrykk i SQLite, nøkkelring-samtidighet, avgrenset SSE-/JSON-lesing, miljøvariabel-rensing for hjelpeprosesser og WebSocket-/pagineringsvalidering) med tilhørende regresjonstester (PR #42).
- **Claude Opus 5.5 (Claude Code):** Implementerte UI/UX-polering, tastaturnavigasjon, tilgjengelighet, handlingsrettede feilkort med gjenoppretting, «Ingen nøkkel»-merking og forbedret leverandøroppsett (PR #43), samt den nye rolige og tilpassbare arbeidsflaten (`Rolig` / `Enkel (Kode-fokus)` / `Full`, færre knapper som standard, individuelle brytere under **Innstillinger → Utseende → Arbeidsflate** og oppdaterte 11-språkskataloger).
- **Claude Fable 5.2 (Claude Code):** Gjennomførte uavhengige kode-, sikkerhets-, UX- og tilgjengelighetsgjennomganger på alle tre PR-ene i flere runder, samt en avsluttende fullstack-revisjon.
- **Gemini 4 Neon (Google):** Koordinerte arbeidet i Google Antigravity, integrerte og rettet funn fra gjennomgangene, kjørte visuell Playwright-QA på tvers av temaer og skjermbredder, og bygget den stablede PR-rekken.

## 1.6.1

- **GPT 6.2 Astra (Codex):** Gjorde **Chat & Kode** og **Studio** til de to arbeidsflatene, med bryteren først i topplinjen og fast plassering, Studio som kan åpnes fra begge moduser og beholder utkast, samlet den flate innboksen for Chat og Kode med felles prosjektfilter, ga sidefanen ny skriftskala (13,5 px titler, 12 px prosjekt), lot modellskinnen bare rulle loddrett og ga egendefinerte leverandører egne monogrammer som matcher modellknappen. Commitene har en `Co-authored-by`-linje til Codex.
- **Claude Opus 5.5 (Claude Code):** Gjennomgikk 1.6.1 uavhengig i den kjørende appen. Rettelsene av funnene (commit med `Co-Authored-By` til Claude) sender leverandørens identitet videre til alle merker, så egendefinerte leverandører viser sitt eget monogram i topplinjen, sidefanen, hoverkort, Tråddetaljer, favorittene, Profil og prosjektinnstillingene; gruppert sidefane viser både Kode-prosjekter og Chat-tråder; menyvalgene heter Studio; og Studio-verktøylinjen viser prosjektnavnet. Rettet også monogrammet i leverandørkatalogen (abliteration.ai viste «AP»), skrev nye README-er på engelsk og norsk, tok seks nye skjermbilder i 2× oppløsning med midlertidige data og oppdaterte versjonsloggen, status, CHANGELOG og denne filen.
- **Gemini 4 Neon (Google):** Orkestrerte 1.6.1: fordelte oppgavene, integrerte bidragene og sto for kontroll før utgivelse.

## 1.6.0

- **Claude Opus 5.5 (Claude Code):** Hovedimplementering av T3-innboksen, de offisielle merkene for leverandører og Git-tjenester, 1-til-1 meldingsfeltet med modellvelgeren i to kolonner og Tillatelser-popoveren, `Åpne en flate`, Mermaid-diagrammer, LaTeX-bryteren og filtype-ikonene.
- **GPT 6.2 Sol (Codex):** Fjernet ACP-serveren, laget de to modusene, innstillings-API-et, reservemodeller, leverandørkatalogen med seks primærleverandører og utvidbar liste, og ni Git-tjenester.
- **Claude Fable 5.2 (Claude Code):** Blind designrevisjon og visuell QA.
- **Gemini 4 Neon (Google):** Koordinator i Google Antigravity.

## 1.5.0

- **Claude Opus 5.5 (Claude Code):** Bygde PR #14 (nøytralt meldingsfelt, stilen Romslig, samlet modellmeny og roligere kontroller) og PR #30 (oppsett av agenter i tre steg og fanen Bruk med API-ekvivalent verdi). Gjennomgikk og rettet PR #21 (tråder med et ventende hemmelighetskort vises som ventende), PR #23 (prosjektdialogen forblir modal, og ikke-godkjente skript i repoet må bekreftes), PR #24 (drivergrensesnittet), PR #27 (gjenopptatte Pi-økter, styring og dialoger) og PR #28 (ACP-terminaler, gjenopptatte økter og sene godkjenningsforespørsler). Koblet PR #25–#29 sammen med Claude-adapteren og sperren mellom kjøringer og oppdateringer. Flettet PR #30–#33 for 1.5.0, løste flettekonfliktene i Git-arbeidsområdet og de elleve språkkatalogene, tok nye skjermbilder med midlertidige demodata og oppdaterte README, versjonsloggen, status, bidragsguiden og denne filen.
- **Claude Fable 5.2 (Claude Code):** Bygde PR #19 (nettleserpanelet beholder skalaen under størrelsesendring) og PR #33 (utforskning på én linje, statuslinje med klokke, tenking som folder seg, filnavn som hopper til Filer og hurtigknapper i køen). Gjennomgikk og pusset PR #22 (linjekommentarer i Diff), PR #25 (PR-overvåking og gjennomgangsguider), PR #26 (oppdateringer som ikke henger på aktive kjøringer, og Pis nye pakkenavn) og PR #29 (den todelte arbeidsflaten).
- **GPT 6.2 Sol (Codex):** Implementerte modell- og prosjektvelgerne og sidepanelverktøyene (PR #20), `request_secret` (PR #21), Diff-visningene med linjekommentarer (PR #22), prosjektskript og oppdateringssjekken (PR #23), drivergrensesnittet med Git-sjekkpunkter (PR #24), PR-overvåking og gjennomgangsguider (PR #25) og startskjermen, arbeidsflatene og ACP- og Pi-innstillingene (PR #29), og la planen for PR #30.
- **Codex (OpenAI):** Implementerte stabiliseringen av agentløkken (PR #13), GitHub-verktøyene i Kode (PR #15), sammenligning av modeller med Shift+klikk (PR #17), hjelpetråder og orkestrering (PR #18), samlet oppdatering av app og harnesses (PR #26), Pi-driveren (PR #27), ACP-klienten (PR #28), kommandopaletten med filer, skript og handlinger, flytting av tråder til nye Git-arbeidstrær og lydvarsler (PR #31), og commit, push og PR fra Diff (PR #32). Commitene oppgir bare Codex, ikke hvilken modell (GPT 6.2 Sol eller GPT 6.2 Astra) som gjorde arbeidet.
- **Gemini 4 Neon (Google):** Bygde PR #16: nye standardinstrukser for Kode og Chat (harness 17.0) med trygg oppgradering av uendrede standarder, og mer pålitelig nettsøk og `web_fetch` for alle modeller i Kode.

## 1.4.0

- **GPT 6.2 Sol (Codex):** Implementerte grunnlaget for handlingsrettet tråd-innboks og `/grill-me`-skillen (PR #11) samt den sammenleggbare, justerbare terminalskuffen nederst under meldingsfeltet (`feat/bottom-terminal-drawer`, med `Ctrl+J`, flere faner, arbeidsmappe/arbeidstre-oppslag og oversettelser på alle 11 språk).
- **Claude Opus 5.5 (Claude Code):** Gjennomførte en grundig skrivebeskyttet kode- og designgjennomgang av PR #11 (avdekket bl.a. manglende `updated_at`-oppdatering ved gjenoppretting, utløpt utsettelse mot auto-arkivering, standard sidefane-oppførsel, beskyttelse av åpne/festede tråder og CSS-avkutting), og bygde PR #12: automatisk fargede og auto-hentede prosjektikoner (`index.html`, manifest, `package.json`, `.webp`), tolinjers Kode-trådrader med leverandørikon under alder, flytting av søk/varsler/`⋯` opp i topplinjen, brødsmulesti (`Prosjekt / Tråd`) og **Arbeidsflate: Full / Enkel (Kode-fokus)** med individuelle brytere og alle 11 språk.
- **Gemini 4 Neon (Google, koordinator i Antigravity):** Koordinerte utgivelsen, rettet alle funnene fra Opus 5.5 sin gjennomgang av PR #11 med regresjonstester og oversettelser på alle 11 språk, hentet og ferdigkontrollerte terminalskuffen og koblet den inn i både Full og Enkel topplinje, og sto for sluttkontroll, versjonslogg, bygg, GitHub Release og lokal installasjon.

## Dokumentasjon etter 1.3.1

En **Claude Opus 5.5**-underagent i Claude Code oppdaterte `README.md`, `README.nb.md` og denne filen til å beskrive v1.2.0–v1.3.1, det offentlige repoet og krediteringen. Ingen appversjon eller ny binærutgivelse.

## 1.3.1

En **Claude Opus 5.5**-agent (`effort: high`) bygde PR #9 (`f48832f`: klikkbare fil-, MD- og tråd-lenker, tydelige fargede inline-SVG-favicons på alle web-lenker, `$skill`-brikker og kontrastløft). En egen skrivebeskyttet **Claude Opus 5.5**-kritiker (`effort: high`) gjennomførte en uavhengig `$review`- og `$frontend-design`-gjennomgang av v1.3.0 mot T3 Code-referansene og fant blant annet hurtigtaster med bare Shift, ikke-interaktivt skall for handlinger, manglende Angre ved sletting og avvik i avstand, typografi, sidefane og GitHub-farger. **Gemini 4 Neon** (Google, koordinator i Antigravity) flettet PR #9, implementerte kritikerens feilrettinger (Shift-only hurtigtast-sperre, interaktivt skall, Angre ved sletting, arbeidstre-feilhåndtering) og designpolering, oversatte alle nye tekster til alle elleve språk, og sto for kontroll, bygg og utgivelse.

## 1.3.0

To **Claude Opus 5.5**-agenter (`effort: high`) bygde oppdateringen parallelt: PR #8 (`10bc98b`) bygde opp hele **Innstillinger → Prosjekter** med *Ingen prosjekt (Denne datamaskinen)*, Chat-prosjekter, arkivering, ikonmodal, modell + tenkeinnsats, arbeidsområde, kjørbare handlinger/prosjektskript (også i Tråddetaljer og ved opprettelse av arbeidstrær) og skrifttypevalg under Typografi; PR #7 (`0eeb855`) oppgraderte fargede leverandør- og modell-favicons i Chat-hoverkort, modellbytte-linjer, svarmodell-knappen/kortet, Chat-rader i sidefanen og tenkevisning, la til ekte GitHub-ikon og statusfarger, og innførte automatisk «Mine på GitHub» over alle repoer via `gh` CLI. **Gemini 4 Neon** (Google, koordinator i Antigravity) koordinerte oppgavene, gjennomgikk og flettet PR #7 og PR #8, oppdaterte oversettelsene til alle elleve språk, rettet en utdatert testforventning i `20-innstillinger-runde5.test.ts`, og sto for kontroll, bygg, utgivelse og lokal installasjon.

## 1.2.1

**Gemini 4 Neon** (Google, i Antigravity) gjorde Ocean-temaet lysere i mørk variant (WCAG AA) og oppgraderte leverandør-, VS Code-, lenke- og filtype-ikoner til ekte fargede SVG-favicons i hele appen, samt sto for kontroll, bygg, utgivelse og lokal installasjon.

## 1.2.0

**Claude Opus 5.5** implementerte PR #4 (`b8a7b1a`): prefiksregler for «Tillat alltid», felles nettlesergodkjenning, «Bruk på alle prosjekter» og regeloversikt, «API-adresse (Base URL)» og valgfritt modellfelt i egendefinert leverandøroppsett, underagenter mot valgt API-leverandør med oppgraderte underagentkort, «Kontekstoverføring venter», navngiving og bildestøtte for innlimte bilder, leverandørmerker i modellvelgeren og automatisk GitHub CLI-oppdagelse. **Claude Sonnet 5.5** implementerte PR #6 (`edb0d55`): de fem nye fargetemaene (Ocean, Rosa, Skog, Glød, Iris) med WCAG AA-kontroll, System/Lys/Mørk-kort, kontrast- og breddeinnstillinger, live typografi- og kodeforhåndsvisning, den nye Prosjekter-siden i Innstillinger, 18 prosjektfarger, monogram- og bildeopplasting for prosjektikoner, utvidet favicon-søk, oppdatert sidefane og hover-kort, smarte lenke- og filbrikker i meldinger, innebygd GitHub-detaljvisning i sidepanelet og den flytende Tråddetaljer-menyen. **Gemini 4 Neon** (Google, koordinator i Antigravity) koordinerte utgivelsen, fordelte og flettet de to PR-ene, oversatte alle 131 nye tekster til de elleve språkene, og sto for kontroll, bygg, utgivelse og lokal installasjon.

## 1.1.0

GPT 6.2 Sol (Codex) bygde GitHub-integrasjonen med GitHub CLI og velkomstskjermen med import, i hver sin underagent. Gemini 4 Neon bygde innstillingene for differ (side om side, mellomrom, filtilstand og farger), nettleser (søkemotor, agenttilgang, lenker, zoom og utseende), varsler og rekkefølgen i sidefanen. **Claude Opus 5.5** koordinerte i Claude Code: skrev oppgavene, gjennomgikk og flettet de tre pull requestene, løste flettekonflikter, rettet en utdatert test, og sto for versjonsloggen, bygg, utgivelse og installasjon.

## Om GitHubs Contributors-graf

README og denne filen krediterer modellene og AI-verktøyene som prosjekteieren oppgir. GitHubs graf beregnes fra commit-historikk og e-postadresser som GitHub kan knytte til kontoer; en tekstoppføring her registrerer ikke en konto i grafen. Historikken er ikke omskrevet for å endre statistikken. Da repoet ble offentlig, ble prosjekteierens private e-postadresse i to eldre commits byttet til GitHubs noreply-adresse, og tre falske Stripe-lignende testnøkler ble delt opp så GitHubs hemmelighetsskanner ikke tar dem for ekte. Ellers er innholdet likt. Nye Codex- og Claude-assisterte commits kan ha en tydelig `Co-authored-by`-linje.

Verktøyene oppføres som AI-assistanse, ikke som mennesker, prosjekteiere eller garantister. Krediteringen innebærer ingen offisiell støtte eller tilknytning til Anthropic, OpenAI eller Google. Lisensvilkår endres ikke av denne filen.

## Kode Studio

Codex og underagenter utformet og implementerte det opprinnelige grunnlaget for Kode Studio (filfaner, CodeMirror-editor, direkte prosjektfilovervåking, konflikthåndtering og gjenbruk av kodeagent/verktøy). Gemini 4 Neon fullførte funksjonen etter rebase mot v0.29.1, delte språklasteren med eksisterende editor, koblet Filer-panelet og kommandopaletten til Studio, rettet terminal- og manglende-mappe-håndtering, forbedret tastaturnavigasjon, søk og konfliktreparasjon, samt la til server- og UI-tester.

## Merker fra tredjeparter

Leverandør- og Git-vertsmerkene i `web/src/ui/brand-icons.generated.ts` er hentet med `scripts/brand-icons.ts` og ligger lokalt i appen:

- [@lobehub/icons-static-svg](https://github.com/lobehub/lobe-icons) – MIT-lisens, © LobeHub. Lisensen tillater bruk, kopiering, endring og videredistribusjon så lenge opphavsretts- og lisensmerknaden følger med; programvaren leveres «som den er», uten garanti.
- [simple-icons](https://github.com/simple-icons/simple-icons) – CC0 1.0 (fri bruk).

Merkene er varemerker for sine eiere. De brukes bare for å vise hvilken tjeneste eller modellfamilie et valg hører til, og innebærer ingen tilknytning eller støtte.
