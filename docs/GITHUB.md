# GitHub i Agentic Desktop

Åpne **Innstillinger → GitHub** og velg **Bruk GitHub CLI**. Appen bruker den aktive kontoen i GitHub CLI for `github.com`. Hvis du ikke er logget inn, kjør `gh auth login` i en terminal og velg **Sjekk igjen** i innstillingene. Ved frakobling beholder GitHub CLI innloggingen sin.

Du kan også koble til med et personlig tilgangstoken. Gi tokenet lesetilgang til Contents, Issues og Pull requests i repoene du vil åpne. For å se sjekker kan tokenet også trenge lesetilgang til Checks og Commit statuses. For private repoer må kontoen og tokenet ha tilgang. Appen lagrer valget av tilkobling i innstillingene. Et personlig tilgangstoken lagres i appens nøkkelring. GitHub CLI henter sin egen innlogging, og appens server bruker tokenet i minnet når den leser fra GitHub.

## Finn pull requests og issues

Knappene **Pull requests** og **Issues** ligger ved innstillingshjulet i sidefanen. De samme handlingene finnes i den sammenfoldede sidefanen og i kommandopaletten.

Listen viser prosjekter som har en remote på `github.com`. Velg **Alle prosjekter** eller ett prosjekt. Søk etter ord i tittel og beskrivelse, eller skriv et nummer som `#42` for å slå opp det nummeret. Bruk **Sorter** og **Filtre** for å snevre inn listen. Under **Visninger** kan du bytte til en innebygd visning eller lagre søket, filtrene og prosjektvalget med eget navn.

Åpne en rad for å lese beskrivelsen og kommentarene. For pull requests kan du også se grener, gjennomgangsstatus, sjekker og diff for endrede filer. **Start en Kode-tråd** oppretter en tråd i et lokalt prosjekt som peker til repoet og fyller ut meldingsfeltet med tittelen, nummeret og lenken. Du velger selv om og når meldingen sendes. **Åpne på GitHub** åpner saken i nettleseren, der du kan kommentere eller gjøre endringer.

GitHub-lenker til pull requests og issues i Chat og Kode åpnes i appen som standard. Du kan slå av dette under **Innstillinger → GitHub**. GitHub-fanen i panelet til høyre viser fortsatt åpne pull requests og issues for prosjektet du jobber i.

## Overvåk en pull request

Velg **Overvåk** i PR-detaljene eller i **Tilknyttede pull requests**. Med **Varsle** sjekker appserveren PR-en og viser endringer i tråden, også når nettleservinduet er lukket. **Auto-vekk** kan i tillegg starte en kjøring i en ledig tråd ved CI-feil, nye tilbakemeldinger eller flettekonflikt. Er tråden opptatt eller venter på deg, vekkes den når den er ledig igjen, og kommentarer tråden selv legger inn med GitHub-verktøyet, regnes ikke som tilbakemeldinger. **Av** fjerner overvåkingen. Appserveren avslutter overvåkingen når PR-en er flettet eller lukket. Innboksinnstillingen **Ferdigstill når PR-en lukkes** kan da også arkivere den tilknyttede tråden.

I en åpen tråd kan du bruke `/babysit pr #42` i et GitHub-prosjekt eller oppgi hele PR-lenken. Legg til `--auto-wake` for Auto-vekk. `/babysit status` viser overvåkingene for tråden, og `/babysit stop` fjerner en overvåking. Oppgi PR-nummer eller lenke ved stopp når tråden har flere overvåkinger.

## Lag en gjennomgangsguide

Åpne **Gjennomgangsguide** i PR-detaljene eller i **Tilknyttede pull requests**. **Lag gjennomgangsguide** sender PR-beskrivelsen og et avgrenset utdrag av endringene til standardmodellen i innstillingene. Guiden viser et sammendrag, risikonivå, grupperte filer med linjer å se på og en sjekkliste. Appen lagrer guiden per commit, og **Lag på nytt** erstatter den lagrede guiden for samme commit.
