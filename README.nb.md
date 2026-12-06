# Agentic Desktop

**En rolig, lokal Linux-app for chat og koding med språkmodeller gjennom dine egne API-nøkler.**

[![Lisens: MIT](https://img.shields.io/badge/lisens-MIT-6366f1.svg)](LICENSE)
![Plattform: Linux / Ubuntu](https://img.shields.io/badge/plattform-Linux%20%C2%B7%20Ubuntu-e95420.svg)
![Electron 45 + Node.js 26](https://img.shields.io/badge/Electron%2045-Node.js%2026-47848f.svg)
[![Utgave v1.6.2](https://img.shields.io/badge/utgave-v1.6.2-0ea5e9.svg)](https://github.com/bejulian1/agentic-desktop/releases/latest)

[English README](README.md) · [Last ned](https://github.com/bejulian1/agentic-desktop/releases/latest) · [Versjonslogg](docs/PATCHLOG.md) · [Bidragsytere](CREDITS.md)

Agentic Desktop er en **Direkte API**-app: den snakker med Anthropic, OpenAI, Google Gemini, OpenRouter, xAI, Ollama og alle OpenAI-kompatible adresser med nøkler du tar med selv, eller med en modellserver på din egen maskin. Alt skjer i to arbeidsflater:

- **Chat & Kode** – én innboks for samtaler og kodetråder. Chat svarer med Markdown, Mermaid-diagrammer, LaTeX, diagrammer og artifacts i sandkasse. I Kode får den innebygde kodeagenten en prosjektmappe, der den leser og endrer filer, kjører kommandoer, viser differ og tester nettsider i en innebygd nettleser.
- **Studio** – filtre og redigeringsfaner som i VS Code, med kodeagenten ved siden av og Terminal, Forhåndsvisning og Endringer ett klikk unna.

Tråder, prosjekter og innstillinger lagres lokalt i SQLite. Du trenger ingen Agentic Desktop-konto, appen har ingen telemetri, og en demo-modell lar deg prøve grensesnitt og verktøy uten nøkkel.

> **Vil du kjøre CLI- og ACP-agenter?** Claude Code, Codex, Gemini CLI, OpenCode, Cursor, Copilot og flere kjører i søsterappen **[Agentic Code](https://github.com/bejulian1/agentic-code)**, som også er åpen kildekode. Agentic Desktop holder seg til direkte API-tilgang.

![Agentic Desktop i mørkt tema: Chat & Kode | Studio øverst til venstre, én innboks med Kode- og Chat-tråder, Arbeider og Ferdig nederst, en Kode-tråd som svarer med filbrikker, Mermaid-diagram, LaTeX og kildelenker, det flytende meldingsfeltet med Claude Opus 5.5 og Åpne en flate til høyre](docs/bilder/hero-chat-kode-dark.png)

## Det viktigste

### Chat & Kode med én innboks

- **Én bryter, to arbeidsflater.** `Chat & Kode | Studio` står øverst til venstre og flytter seg ikke, enten du har en startside, et prosjekt eller en tråd åpen.
- **Én innboks på tvers av moduser.** Chat- og Kode-tråder står i samme liste, nyeste først, med prosjekt, gren og modellens merke på hver rad. Tråder som kjører, flyttes til **Arbeider** med løpende tid; ferdige tråder samles under **Ferdig**. Vil du heller ha mapper, holder *Grupper tråder etter prosjekt* alle Kode-prosjekter og Chat-tråder tilgjengelige.
- **Åpne en flate.** Sidepanelet åpner på en rolig liste med én tast per flate: Økt, Oversikt, Filer, Diff, Terminal, Nettleser, Sidechat, Team, Pull requests, Agenter og Tilknyttede pull requests.

### Studio – filer og agent side om side

![Studio i mørkt tema: verktøylinjen for nordlys-web med Terminal, Forhåndsvisning, Endringer og Agent, filtre med fargede filtype-ikoner, to åpne faner med fargelagt TypeScript og kodeagentens svar til høyre](docs/bilder/studio-dark.png)

- **En ekte editor ved samtalen.** Bla i prosjekttreet, åpne filer i faner med fargelegging og linjenumre, og ha kodeagenten ved siden av. Utkast overlever bytte av arbeidsflate, og endringer på disk varsles før de overskriver arbeidet ditt.
- **Prosjektverktøylinje.** *Terminal*, *Forhåndsvisning*, *Endringer* og *Agent* åpnes på stedet, og prosjektnavnet står alltid synlig. Studio åpnes fra Chat & Kode, menylinjen eller kommandopaletten. [Veiledning for Studio](docs/KODE-STUDIO.md)

![Studio i lyst tema med ThemeToggle.tsx åpen ved siden av kodeagenten](docs/bilder/studio-light.png)

### Modellvelger i to kolonner og 55 offisielle merker

![Modellvelger i to kolonner: skinne med ★ Favoritter og offisielle leverandørmerker pluss AB-merket for abliteration.ai, søkefelt med blå fokuslinje, Alt+1 til Alt+4 og kolonnen Tenkeinnsats til høyre](docs/bilder/modellvelger-t3.png)

- **Skinne, liste, innsats.** `★` Favoritter og ett ikon per leverandør til venstre, søk og modeller i midten, *Tenkeinnsats* til høyre. `Alt+1…8` velger en favoritt mens du søker. Skinnen ruller bare loddrett.
- **Merker du kjenner igjen.** 55 offisielle leverandørlogoer og 7 Git-tjenestelogoer fra `@lobehub/icons-static-svg` (MIT) og `simple-icons` (CC0), lagret lokalt i appen. Modeller bak en gateway viser familiens merke (`kimi-k2`, `deepseek-r1`). En egendefinert leverandør får ett stabilt, farget monogram – `abliteration.ai` blir **AB** – i skinnen, på modellknappen, i sidefanen, topplinjen, hoverkort, tråddetaljer, profilsiden og prosjektinnstillingene.

### Kompakte tillatelser og rike svar

![Den kompakte Tillatelser-popoveren over meldingsfeltet i en Kode-tråd, med fire ikoner for godkjenning, plan, godkjenn for meg og full tilgang](docs/bilder/tillatelser-t3.png)

- **Fire moduser, én popover.** *Be om godkjenning*, *Planmodus*, *Godkjenn for meg* og *Full tilgang* som en kompakt ikonrad over meldingsfeltet, med én linje forklaring. Beskyttede stier som `.env*`, `.git/hooks` og `~/.ssh` spør alltid.
- **Svar som er lette å lese.** Strømmende Markdown med tabeller, KaTeX-matte (*Utseende → Vis matematikk*), ` ```mermaid `-diagrammer med `Diagram | Kode` og streng SVG-rensing, filbrikker med filtype-ikon som åpnes i Filer, og lenker med nettstedets merke.

### Leverandører og ni Git-tjenester

![Innstillinger → Modeller og leverandører i lyst tema: de seks primærleverandørene Anthropic, OpenAI, Google Gemini, OpenRouter, xAI og Ollama med offisielle merker, tilkoblet abliteration.ai med AB-merke og Flere leverandører (62) under](docs/bilder/leverandorer-ikoner.png)

- **Seks først, 69 i alt.** Anthropic, OpenAI, Google Gemini, OpenRouter, xAI og Ollama står øverst i katalogen; resten ligger under *Flere leverandører*, og søket finner dem med en gang. *Egendefinert oppsett* tar enhver OpenAI-kompatibel API-adresse og modell-ID. *Finn lokale servere* sjekker Ollama, LM Studio, llama.cpp og vLLM på maskinen. [Leverandørveiledning](docs/PROVIDERS.md)
- **Git der koden din bor.** GitHub, GitLab, Bitbucket, Codeberg, Azure DevOps og Gitea/Forgejo, pluss GitHub Enterprise, GitLab Self-Managed og Gerrit. Se differ per tur, arbeidsmappe eller gren, kommenter linjer, commit, push og opprett en pull request knyttet til tråden. [Git og verktøy](docs/GIT-AND-TOOLS.md) · [GitHub](docs/GITHUB.md)

### Også med

- **Verktøy for kodeagenten:** filer, søk med `ripgrep`, skall, nettsøk og henting, nettleserstyring, planmodus (`/plan`), angre tur, Git-sjekkpunkter med tilbakespoling, arbeidstrær (`/worktree`), hjelpetråder og private forespørsler om nøkler (`request_secret`).
- **I Chat:** åtte personligheter, Chat-prosjekter med minner, HTML- og React-artifacts i en isolert sandkasse, nedlastbare `.docx`, `.xlsx`, `.pptx`, CSV og JSON, valgfri Python i sandkasse, `/btw`-sidespørsmål og bakgrunnsøkter.
- **Utvidbar:** [MCP-servere](docs/MCP.md) (stdio og Streamable HTTP), [hooks](docs/HOOKS.md) som virker som i Claude Code, 25 innebygde [skills](docs/SLASH-SKILLS.md) og dine egne, og kommandopalett på `Ctrl+K`.
- **Ditt utseende:** 11 fargetemaer og 6 aksentfarger i 34 lyse og mørke varianter kontrollert mot WCAG AA, bakgrunnsbilder med glass-stiler og [visuelle mods](docs/UI-MODS.md) per tråd.
- **Språk:** norsk bokmål er kildespråket, med elleve fullstendige oversettelser under *Innstillinger → Generelt*.

Se [hele versjonsloggen](docs/PATCHLOG.md) for alle versjoner. Den finnes også i appen under **Profil → Versjonslogg**.

## Installer

### AppImage eller `.deb` (Linux x86_64)

Last ned fra [GitHub Releases](https://github.com/bejulian1/agentic-desktop/releases/latest); du trenger ingen GitHub-konto. Hver utgave har AppImage, `.deb`, `SHA256SUMS`, full versjonslogg (`VERSJONSLOGG.md`) og `RELEASEINFO.json` med versjon, bygg, plattform og kildecommit. Utgavene er testet på Ubuntu 26.04.

```bash
sha256sum -c SHA256SUMS --ignore-missing   # kontroller filene du lastet ned
chmod +x Agentic-Desktop-*-x86_64.AppImage && ./Agentic-Desktop-*-x86_64.AppImage
# eller: sudo apt install ./agentic-desktop_*_amd64.deb
```

### Bygg fra kildekode

Du trenger Linux med GNOME (laget på Ubuntu 26.04 med Wayland), **Node.js 26+** med npm, og `build-essential` og `python3` for `node-pty`. `ripgrep`, Google Chrome og `bubblewrap` anbefales.

```bash
git clone https://github.com/bejulian1/agentic-desktop.git
cd agentic-desktop
./install.sh
```

`install.sh` sjekker verktøyene, kjører `npm ci`, bygger grensesnittet, pakker Electron og installerer appen for brukeren din i `~/.local/opt/agentic-desktop` med oppføring i appbiblioteket; uten `sudo`. Oppdater med `git pull && ./install.sh`, fjern med `./install.sh --uninstall` (dataene i `~/.local/share/agentic-desktop` og `~/.config/agentic-desktop` blir liggende).

<details>
<summary>Valgfritt: Chromium-sandkassen (Ubuntu 24.04+)</summary>

På maskiner som begrenser brukernavnerom, kan appen starte Electron uten Chromium-sandkassen, og nettleserpanelet bruker da Google Chrome med egen sandkasse. Vil du ha sandkassen i appen, legger du inn den medfølgende AppArmor-profilen én gang:

```bash
sudo install -m 644 ~/.local/opt/agentic-desktop/resources/apparmor/agentic-desktop /etc/apparmor.d/agentic-desktop
sudo apparmor_parser -r /etc/apparmor.d/agentic-desktop
```

Den samme kommandoen står i **Innstillinger → Om**.
</details>

## Kom i gang

**Uten nøkkel.** *Demo-modell (uten API)* er forhåndsvalgt. Den bruker ikke nettet, men går gjennom de ekte verktøyene, diffene og godkjenningene. Åpne en tom mappe i Kode og prøv `lag en side` (lager en side og åpner den i nettleserpanelet), `rediger` (endrer den og viser diffen), `godkjenning` (en godkjenningsforespørsel), `/plan` eller `hjelp` for hele listen.

**Med en leverandør.** Åpne *Innstillinger → Modeller og leverandører*, velg en leverandør eller *Egendefinert oppsett*, lim inn nøkkelen (lagres i GNOME-nøkkelringen når den finnes), trykk *Test tilkobling* og velg modellen i meldingsfeltet. Lokale modeller i Ollama og LM Studio trenger ingen nøkkel.

## For utviklere

| Kommando | Hva den gjør |
|---|---|
| `npm ci` | Henter avhengighetene |
| `npm start` | Bygger grensesnittet ved behov og kjører appen på `http://127.0.0.1:4317` |
| `npm run typecheck` | Typekontroll av `server/`, `web/` og `desktop/` |
| `npm run test:server` | Server- og integrasjonstester |
| `npm run test:ui` | Ende-til-ende-tester i hodeløs Chrome |
| `npm run test:desktop` | Tester av den pakkede Electron-appen |
| `npm run build` | Bygger grensesnittet og øker byggnummeret i `version.json` |
| `npm run dist` | Pakker til `dist-desktop/` (mappe, `.deb` og AppImage) |

Serveren låser datamappen mens den kjører; bruk [det isolerte oppsettet](CONTRIBUTING.md#setup-and-run) for å jobbe ved siden av en installert app. Testene trenger `ripgrep`, fungerende brukernavnerom for `bubblewrap` og Google Chrome; se [kontroller og tester](CONTRIBUTING.md#running-checks-and-tests).

**Teknikk:** Electron 45 · Node.js 26 som kjører TypeScript direkte (`node:sqlite`, `node-pty`, `playwright-core`, `ws`) · SolidJS med Vite, CodeMirror 6 og xterm.js · React 19 i den isolerte artifact-sandkassen.

**Dokumentasjon:** [SPEC](docs/SPEC.md) · [Status](docs/STATUS.md) · [Versjonslogg](docs/PATCHLOG.md) · [Serverens API](docs/SERVER.md) · [Velkomst og import](docs/VELKOMST-OG-IMPORT.md) · [Modellkontekst](docs/MODEL-CONTEXT.md)

## Personvern og sikkerhet

- **Lokalt som standard.** Tråder, prosjekter, innstillinger og bakgrunnsbilder ligger i `~/.local/share/agentic-desktop` og `~/.config/agentic-desktop`. Ingen konto, ingen telemetri.
- **Det som sendes ut.** Leverandøren du velger, får meldingen og den konteksten, vedleggene og verktøyresultatene den trenger. Nettverktøy, GitHub og eksterne MCP-servere gjør egne forespørsler når de brukes.
- **Nøkler i nøkkelringen.** API-nøkler, GitHub-tokener og hemmelige MCP-verdier lagres i Linux Secret Service når den finnes, ellers bare i minnet for økten. De sendes aldri til grensesnittet, holdes utenfor skall, hooks og nettlesere som startes, og maskeres hvis en server gjentar dem.
- **Godkjenninger.** Filendringer, kommandoer og MCP-kall følger tillatelsesmodusen din. Beskyttede stier (`.env*`, `.git/hooks`, `.git/config`, appens egne mapper, `.ssh`, `.gnupg`, `.aws`, nettleserprofiler, nøkkelringer, skallhistorikk med mer) spør alltid og kan ikke godkjennes for godt.
- **Grenser.** Kodeagentens skallkommandoer kjører som din bruker; sjekken av beskyttede stier i kommandolinjer er en tekstsjekk, **ikke en sandkasse i operativsystemet**. Vær nøye med forespørsler i repoer du ikke stoler på. Valgfri Python i Chat kjører i `bubblewrap` uten nett og uten hjemmemappe.

Se [SECURITY.md](SECURITY.md) for å melde fra om sårbarheter.

## Status

Laget og testet på Ubuntu 26.04 med GNOME på Wayland. Gjeldende utgave er **v1.6.1 (bygg 89)**; se [statusnotatene](docs/STATUS.md) for hva som virker og kjente svakheter. Nye ferdigtestede versjoner publiseres som [Releases](https://github.com/bejulian1/agentic-desktop/releases) etter rutinen i [AGENTS.md](AGENTS.md).

Skjermbildene er tatt med en midlertidig datamappe, et eksempelprosjekt som heter `nordlys-web` og en lokal erstatning for modell-API-ene, så navn, tråder og svar i dem er oppdiktet.

## Bidra

Bidrag er velkomne. Les [CONTRIBUTING.md](CONTRIBUTING.md) for oppsett, konvensjoner, skills og arbeidsflyten for pull requests, og følg [retningslinjene](CODE_OF_CONDUCT.md).

## Bidragsytere

**[bejulian1](https://github.com/bejulian1)** eier og vedlikeholder prosjektet: produktvalg, designreferanser, testing og utgivelser. Prosjekteieren krediterer disse modellene for AI-assistanse; [CREDITS.md](CREDITS.md) har detaljene per versjon.

- **Anthropic Claude Opus 5.5** (Claude Code) – den opprinnelige implementeringen frem til v0.11.0; koordinering av 1.0.0, 1.1.0 og flettingen av 1.5.0; PR #4, #7, #8, #9, #14 og #30. I 1.6.0 T3-innboksen, de offisielle merkevare-SVG-ene, 1-til-1 meldingsfeltet med Tillatelser-popoveren, *Åpne en flate*, Mermaid, LaTeX-bryteren og filtype-ikonene. I 1.6.1 en uavhengig gjennomgang av appen i bruk og rettelsene av funnene, rettelsen av katalogmonogrammet, disse README-ene og 2×-skjermbildene.
- **Anthropic Claude Fable 5.2** (Claude Code) – glassbakgrunnen, MCP-servere, hooks, harnessen i v0.26.0, innebygde skills, Chat-personligheter, *Denne datamaskinen*, PR #19 og #33, gjennomgang av PR #22, #25, #26 og #29, oversettelser, og en blind designrevisjon og visuell QA.
- **Anthropic Claude Sonnet 5.5** – PR #6 i 1.2.0: fem temaer, kontrast- og breddeinnstillinger, den første Prosjekter-siden, prosjektikoner, smarte lenke- og filbrikker, innebygd GitHub-visning og Tråddetaljer.
- **OpenAI GPT 6.2 Astra** (Codex) – i 1.6.1 arbeidsflatene `Chat & Kode | Studio` med bryteren som står stille, den felles innboksen, skriftstørrelsene i sidefanen, modellskinnen og monogrammene for egendefinerte leverandører. Codex utviklet også trådoversikten, rutekontrollene og kommandoknappene i meldingsfeltet. Tidligere språkvalg og i18n-grunnlaget, diktering, planlagte oppgaver, grensesnittet for leverandørkatalogen og kommandoer for samtaler og prosjekter.
- **OpenAI GPT 6.2 Sol** (Codex) – i 1.6.0 fjerning av ACP, de to modusene, innstillings-API-et, reservemodeller, leverandørkatalogen med 6 + utvidbar liste og 9 Git-tjenester. Tidligere GitHub CLI-integrasjonen, velkomst og import, terminalfeltet, prosjektskript, Diff med linjekommentarer, PR-overvåking og gjennomgangsguider, drivergrensesnittet og sjekkpunkter, `request_secret` og oversettelser.
- **OpenAI GPT 6.1 Sol** (Codex) – videreutvikling, gjennomgang og feilretting fra v0.11.0 til v0.29.0, blant annet agentkommunikasjon og foreldrekjeder.
- **Google Gemini 4 Neon** – koordinerte 1.2.0–1.3.1 og 1.6.0 i Google Antigravity og orkestrerte 1.6.1 (integrasjon og kontroll før utgivelse); fullførte Kode Studio, bygde innstillingene for differ, nettleser, varsler og sidefane i 1.1.0, det lysere Ocean-temaet og fargede favicons, og harness 17.0 med nettsøk. **Google Gemini** skrev også første versjon av datamappelåsen, gjenkoblingsrettelsen og valget for standardnettleseren.

Claude Fable 5.2 gjennomgikk endringene for nøkkelisolering og gjenoppretting av tråder uavhengig. GPT 6.2 Sol rettet funnene og la til regresjonstester.

Krediteringen beskriver AI-assistanse og innebærer ingen offisiell støtte fra eller tilknytning til Anthropic, OpenAI eller Google. Leverandør- og Git-merkene tilhører sine eiere.

## Lisens

[MIT](LICENSE).
