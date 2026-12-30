# OI-UI-002 — Adaptive Experience: design & prototype (REV-CONT-M01-04)

Tranche: OI-UI-002 — Adaptive Experience (DESIGN & PROTOTYPE AUTHORIZED,
REV-CONT-M01-04). Branch `feat/oi-ui-002-adaptive-experience`, base
`feat/oi-ui-001-fase-c-integration` (c903d1b). Data: 2026-12-30.
Identità commit: MhaWay <Manu573@live.it>.

Il design system B2 è FROZEN e viene RIUSATO (uix-primitives.js,
uix-chat.js, uix-tokens.css, uix-base.css); B3 è il modello concettuale
(uix-b3.js, uix-b3-fixtures.js). La Fase C (uix-shell.js) NON è
sostituita: questo prototipo è una superficie di riferimento separata
(`uix-adaptive.html`), le superfici di produzione restano invariate.

---

## 1. Principio di design FROZEN (decisione accetta)

Singola interfaccia progressiva con TRE PRESET di presentazione
(profondità di default), NON muri:

- **Essenziale**: risultato, messaggio naturale, azioni principali.
  Default al primo avvio SENZA chiedere all'utente di classificare le
  proprie competenze.
- **Avanzato**: risultato, fonti, operazioni, stati rilevanti.
- **Sviluppatore**: dettagli operativi e diagnostica autorizzata.

Ogni funzionalità autorizzata rimane raggiungibile indipendentemente dal
preset. **Il livello NON è un'autorizzazione.**

Requisito aggiuntivo: personalizzazione granulare — modello composto da
preset + override per componente (operations / sources / code /
collaborators / diagnostics / performance).

Espansione contestuale intelligente (indipendente dal preset):

| Evento | Evidenza richiesta |
|---|---|
| Operazione ordinaria riuscita | compatta |
| Elaborazione lunga | avanzamento percepibile |
| Richiesta di autorizzazione | sempre esplicita |
| Effetto incerto | sempre evidente |
| Risultato parziale | riuscito e mancante distinti |
| Errore recuperato | riepilogo discreto |
| Errore bloccante | spiegazione e azioni disponibili |

Le preferenze estetiche NON possono sopprimere informazioni necessarie
per una decisione consapevole: per le classi critiche il FLOOR prevale
su ogni preset/override (le preferenze possono solo aggiungere dettaglio).

---

## 2. Le due alternative compositive

Libertà progettuale autorizzata: esplorazione di soluzioni visivamente
differenti da B3, preservando componenti validi e contratti funzionali.
Sono state prodotte DUE alternative compositive, entrambe implementate
nel prototipo (switch `?alt=a|b` e nella palette dei comandi).

### Alternativa A — «Spazio di relazione» (default, `?alt=a`)

- **Navigazione meno dominante**: rail di icone larga 64px (desktop) /
  bottom bar (telefono). Niente sidebar gerarchica dominante: le
  destinazioni reali sono cinque (Conversazione, Oggi, Attività,
  Configurazione guidata, Impostazioni) e tutto il resto è a un tap o
  a una palette di distanza.
- **Maggiore spazio per la relazione con OI**: il contenuto occupa
  l'intera larghezza; la presenza di OI è un marker ambient (logo +
  anello di stato) in alto a sinistra, discreto ma riconoscibile.
- **Home adattiva al momento della giornata**: UX05 ordina le sezioni
  di «Oggi» e sceglie il saluto in base all'ora reale (mattina /
  pomeriggio / sera) e alle attività reali (fixture dichiarate).
- **Accesso rapido alle funzioni avanzate**: palette dei comandi
  (Ctrl/Cmd+K) + ricerca: tutte le schermate, i tre livelli e le due
  composizioni sono raggiungibili scrivendo.
- Mobile: composer monoposto, invio 44px, opzioni secondarie nel menu
  (componente B2 già conforme), bottom nav con target ≥ 44px.

### Alternativa B — «Banco di lavoro» (`?alt=b`)

- **Sidebar slim** (240px) con gruppi (OI / Configurazione), lineage
  diretto della shell B2/Fase C: per chi vive già l'interfaccia a
  colonne e vuole le sezioni visibili in modo permanente.
- Stessi componenti e stesse schermate: cambia solo la cornice.
- Utile come opzione «familiare»: nessuna funzionalità nuova, stessa
  profondità di presentazione.

### Motivazione della scelta (A default)

L'uso è quasi interamente dalla conversazione: la rail A riduce la
navigazione a un'ombra e lascia alla conversazione 
che B3 identify come elemento centrale. B resta disponibile per l'utente esperto
che preferisce la postura a colonne. Nessuna funzionalità è persa: la
palette e la ricerca rendono A e B equivalenti in raggiungibilità.

---

## 3. Modello ExperiencePreferences (uix-adaptive-prefs.js)

- `PRESET_IDS = [essenziale, avanzato, sviluppatore]`; default al primo
  avvio: **essenziale**, senza chiedere di classificare le competenze.
- `COMPONENT_IDS = [operations, sources, code, collaborators,
  diagnostics, performance]`; `LEVELS = [compact, standard, expanded]`.
  «compact» comprime in una riga espandibile con un'azione esplicita:
  nessun livello REMOVE l'accesso (il livello non è un'autorizzazione).
- Override granulari per componente; `setPreset` conserva gli override
  (deviazioni deliberate); `clearOverride` torna al default del preset.
- Normalizzazione leniente e **fail-closed sull'autorizzazione**: ogni
  chiave fuori dal modello viene SCARTATA; il modulo non contiene
  nessun campo di capacità/permesso (testato).
- Persistenza locale (localStorage) con serialize/parse validati; il
  parse fallito ritorna al default essenziale.
- Descrizione umana deterministica (`describePreferences`) usata dalla
  conferma della configurazione assistita e da UX15.

## 4. Espansione contestuale (uix-adaptive-events.js)

Sette classi di evento con FLOOR dichiarato e strategia di rendering
(`EVENT_STRATEGY`): one-line-row, progress-bar-plus-elapsed,
explicit-card-with-definitive-actions, evident-card-no-auto-repeat,
two-distinct-sections-succeeded-and-missing, discreet-recap-line,
explanation-plus-available-actions. `decideEventVisibility(cls, prefs)`
applica il floor: per le cinque classi critiche
(authorization-request, uncertain-effect, partial-result,
recovered-error, blocking-error) `prefsSuppress` è sempre false e il
livello effettivo è il floor; per ordinary-success e long-processing il
livello estetico può solo AUMENTARE il dettaglio. Modulo puro, testato
in modo esaustivo (tutti i preset × tutti i livelli).

## 5. Configurazione assistita (uix-adaptive-setup.js)

- Conversazione guidata: «Come vuoi chiamarmi?» → nome; «Preferisci
  risposta a voce o testo?» → canale; stile; livello; conferma.
- Ogni scelta corrisponde a una capacità REALMENTE disponibile: il
  registro capacità è un input; una capacità non disponibile viene
  segnalata onestamente e la scelta ricade su testo (mai simulata).
- L'utente esperto SALTA in qualsiasi punto (`skipToManual`) e arriva
  alla configurazione manuale completa (UX15 / `manualConfiguration`).
- Conferma finale: «Ecco cosa ho applicato» con l'elenco delle
  configurazioni applicate (nome, canale, stile, livello) e «Modifica».
- **Deterministica e funzionante SENZA modello**: macchina a stati pura
  (niente I/O, DOM, clock, random). È la seam deterministica del lavoro
  Wizard già svolto (wizard-chat.js / WizardService): quando il backend
  è raggiungibile il wizard governato guida; quando non lo è, questo
  flow mantiene la configurazione usabile. Il lavoro Wizard è PRESERVA-
  TO: nessun file del wizard è stato modificato.

## 6. Le 15 schermate (UX01..UX15)

| ID | Schermata | Come bilancia novizio / esperto |
|---|---|---|
| UX01 | Primo utilizzo Essenziale | saluto + tre suggerimenti + «Configuriamo insieme»; nessuna domanda sulle competenze; default Essenziale dichiarato |
| UX02 | Conversazione quotidiana Essenziale | risultato + messaggio naturale; operazioni in una riga; fonti con un tap |
| UX03 | Documento prodotto da OI | card artefatto + anteprima; fonti verificabili con un tap |
| UX04 | Autorizzazione comprensibile | fatti in linguaggio semplice (Cosa/Perché/Ambito/Durata); sempre esplicita (floor) |
| UX05 | Riepilogo della giornata | home adattiva per momento della giornata; nessuna statistica decorativa |
| UX06 | Attività autonome in background | «Mentre eri via» comprimibile; deleghe espandibili |
| UX07 | Esperienza Avanzata | stessa conversazione con fonti, operazioni ed elaborazione nel flusso |
| UX08 | Esperienza Sviluppatore | diagnostica autorizzata: esecuzione, effectState, latenza; codice con highlighting |
| UX09 | Stessa operazione nei tre livelli | tre pannelli con esito IDENTICO + matrice delle sette classi con floor non sopprimibili |
| UX10 | Collegamento account personale | stati onesti (Disponibile/Da configurare/Richiede autorizzazione); binding host-derived |
| UX11 | Personalizzazione nome/voce/comportamento | stesse scelte della guidata, modificabili; capacità non disponibile segnalata |
| UX12 | Configurazione assistita | state machine deterministica; skip manuale; conferma applicata |
| UX13 | Essenziale mobile | composizione telefono: composer monoposto, bottom nav, 44px |
| UX14 | Avanzata mobile | stessa composizione con fonti/operazioni nel flusso + drawer |
| UX15 | Impostazioni e cambio livello | preset card + override granulari + descrizione + «Torna al default» |

## 7. Scelte progettuali motivate

1. **Rail invece di sidebar (A)**: l'uso è conversazionale; la
   navigazione gerarchica B2 è stata misurata come dominante in Fase
   A/B. La rail la riduce a un'ombra senza perdere reachability (palette).
2. **Phone frame solo su desktop**: su viewport reali (≤720px) la
   composizione telefonica È lo schermo (niente frame né doppia nav);
   su desktop il frame 390×844 dimostra la composizione.
3. **Floor come contratto, non come stile**: le classi critiche vivono
   in un modulo puro testato esaustivamente, così una futura integrazione
   non può «dimenticare» il floor per via estetica.
4. **Nessuna emoji come icona**: icone SVG inline B2 (FROZEN).
5. **Dati demo dichiarati**: chip «Dati demo» discreto e dichiarazione
   di fixture (REV-CONT-M01-04); nessuna claim di capacità simulata.
6. **Wizard preservato**: la configurazione assistita deterministica è
   una seam parallela, non una sostituzione del WizardService.

## 8. Vincoli rispettati

- vLLM non toccato; nessun commit su main; nessun push.
- Componenti B2/B3 riusati (import diretti); Fase C invariata.
- Fixture deterministiche dichiarate con chip «Dati demo».
- Ogni *.test.ts classificato in scripts/g001-test-manifest.json.
- LF purity (0 CR) su tutti i file nuovi.
- Verifica headless chromium a 1440×900 e 390×844 con zero
  console/page/request errors (27 passaggi + interazioni palette,
  cambio livello, configurazione assistita completa).

---

## 9. Primo confronto (REV-CONT-M01-06 §3, PRIORITÀ 2)

Direttiva: NON implementare 15 schermate per alternativa prima della
scelta; servono SOLO 4 schermate per ciascuna delle due alternative,
stesso scenario, stessi dati dimostrativi, condizioni equivalenti.
Identità personalizzata dell'assistente: **Veronica** (nome di OI in
quest'ambiente di riferimento, modificabile nelle impostazioni).
Entrambe le alternative rispettano l'interfaccia unica e i preset di
presentazione concordati (Essenziale/Avanzato/Sviluppatore come
preferenze di presentazione, NON muri; nessuna modifica delle
autorizzazioni attraverso il preset).

### Alternativa A — «Relazione personale»
- Esperienza centrata sulla PRESENZA dell'assistente: header di presenza
  (logo + nome Veronica + stato «Presente · al lavoro su 2 attività»).
- Navigazione minimale: rail/palette di reserve; la conversazione è
  dominante (colonna larga 780px centrata).
- Informazioni contestuali discrete: chip piccoli (colloquio,
  autorizzazione in attesa, analisi completata).
- Attività e risultati integrati naturalmente nel dialogo: eventi e
  documento vivono nella timeline conversazionale, non in pannelli.
- Interazione vocale immediatamente raggiungibile: pulsante microfono
  primario 52px + seam `onMic` del composer B2 + riga «oppure dillo».
- Schermate: A01 apertura quotidiana desktop; A02 conversazione con
  attività e documento; A03 collaboratori e operazioni espandibili;
  A04 esperienza quotidiana mobile.

### Alternativa B — «Spazio personale intelligente»
- Esperienza che integra conversazione e organizzazione quotidiana:
  griglia conversazione (sinistra) + area dinamica (destra).
- Assistente sempre raggiungibile: composer e microfono sempre visibili
  nella colonna conversazione.
- Area dinamica per attività e risultati: «Oggi · martedì 30 dicembre»
  con stati (In esecuzione / Completata / In attesa) e badge onesti.
- Pannelli contestuali: selezionando un'attività il pannello a destra
  ne mostra i dettagli (il preventivo apre anche il markdown).
- Accesso rapido a progetti, documenti e collaboratori: chip rapidi.
- Maggiore profondità operativa per chi la desidera: operazioni del
  turno espandibili e dettagli delega nell'area dinamica; su mobile
  l'area dinamica diventa bottom sheet con un tap.
- Schermate: B01 apertura quotidiana desktop; B02 conversazione con
  attività e documento; B03 collaboratori e operazioni espandibili;
  B04 esperienza quotidiana mobile.

### Motivazione del confronto
Stesso scenario (mattina di martedì 30 dicembre: analisi completata
di notte, revisione in esecuzione, preventivo in attesa di
autorizzazione, colloquio alle 10:30) e STESSO dataset deterministico
(`UI002_CMP`) per entrambe: il confronto misura solo la composizione,
non i contenuti. A testa l'ipotesi «la relazione viene prima
dell'organizzazione»; B testa «l'organizzazione serve la relazione».

### Terza soluzione originale proposta — «C — Presenza adattiva»
Fusione delle due: Veronica è ambient (anello di presenza che respira
con lo stato operativo); l'area dinamica B NON è permanente ma
**eviene solo quando un evento la richiede** (autorizzazione, effetto
incerto, risultato parziale, errore bloccante) e si dissolve nel
dialogo quando l'attività torna ordinaria; il preset controlla la
densità del marker ambient, mai i pannelli. Motivazione: elimina la
dicotomia presenza/spazio mantenendo i floor dell'espansione
contestuale (§4); rischio: discoverability della profondità — mitigata
dalla palette comandi e dal fatto che i floor sono comunque evidenti.
Da valutare con Manu dopo il primo confronto.

### Bilanciamento semplicità novizio / profondità esperto
- Novizio (Essenziale): A mostra solo dialogo + chip discreti; B mostra
  conversazione + area dinamica con tre righe e badge. Nessuna
  informazione tecnica; ogni dettaglio è un tap/expansion away.
- Esperto (Avanzato/Sviluppatore): le stesse schermate aprono
  operazioni, dettagli delega e (UX08) diagnostica autorizzata; i
  preset restano preferenze di presentazione e mai autorizzazioni.

---

## 10. Direzione approvata (REV-UI-001-12): B come base, 3 refinement

Il revisore ha APPROVATO l'Alternativa B «Spazio personale intelligente»
come BASE delle 15 schermate definitive. La terza soluzione C NON è
approvata come base; il concetto «l'area dinamica appare solo quando un
evento la richiede» è incorporato come COMPORTAMENTO DI ESPANSIONE
dentro B (il companion si espande su richiesta di un evento:
`demand: "authorization-request"` in UX04).

### R1 — la conversazione resta l'elemento centrale
Colonna conversazione con maggiore peso (griglia `minmax(0,1fr) 336px`);
l'area dinamica è un pannello compatto companion (sticky, 336px) che
non compete con il dialogo: di default mostra solo la testa «Oggi»
con le tre attività e il riepilogo collaboratori. Espandibile solo
quando necessario: il toggle «Mostra attività» e — su evento — il
blocco `demand` (autorizzazione) che apre il companion. Su mobile il
companion collassa in colonna singola (bottom sheet dove già previsto).

### R2 — Veronica visibilmente presente durante la conversazione
Indicatore di presenza piccolo e persistente (`presenceStrip`: avatar
18px + nome + punto verde + stato) posto SUBITO SOPRA il composer in
ogni schermata conversazionale (UX02, UX07, UX13, UX14 e le schermate
di confronto A/B). Più prominente nell'area «Oggi»: la testa del
companion porta logo 24px + nome Veronica + stato operativo.

### R3 — collaboratori e operazioni senza conoscenze tecniche
Riepilogo in linguaggio naturale «2 collaboratori · 1 in esecuzione»
nel companion; i dettagli (righe per collaboratore con stato) si
appono solo con «Mostra attività». Le operazioni restano una riga
compatta espandibile (componente B2 `activityRow`). Gli identificatori
tecnici (executionId, effectState) compaiono SOLO nella diagnostica
sviluppatore (UX08, sezione autorizzata).

### Le 15 schermate definitive (base B)
UX01..UX15 invariate nei contenuti e nei contratti funzionali; la
composizione passa dalla rail/sidebar alla base B: colonne
conversazione+companion dove il dialogo è protagonista (UX02/03/04/05/06/07),
colonna singola con presence strip per le superfici form/diagnostica
(UX01/08/09/10/11/12/15), composizione telefonica con presence strip
vicino al composer per UX13/UX14. Fase C resta il riferimento funzionale
e di sicurezza (nessuna sostituzione).

---

## 11. Checkpoint C e D (REV-UI-002-01/02): «Presenza adattiva» corretta e «Nastro continuo»

### C — correzioni applicate
1. **Area contestuale anche per approfondire**: la tabella `CONTEXT_BEHAVIOR`
   (8 scenari) guida quando il pannello compare: conversazione ordinaria →
   dialogo dominante; apertura quotidiana → riepilogo personale e prossimi
   impegni; consultazione documento → pannello contestuale; collaboratori
   attivi → indicatore compatto espandibile; autorizzazione → evidenza
   contestuale immediata; effetto incerto → stato persistente con azioni;
   lavoro complesso → pannello operativo mantenibile aperto; attività
   conclusa → risultato persistente e pannello richiudibile.
2. **Controllo dello spazio di lavoro**: il pannello ha `Fixa` (pin,
   persistito in localStorage), grip di ridimensionamento (280–560 px) e
   `Chiudi` con riapertura esplicita («Riapri il pannello contestuale»).
   Nessuna scomparsa automatica durante la consultazione; il preset
   influenza la profondità iniziale; nessuna ricomposizione improvvisa
   del contenuto.
3. **Identità visiva UI002-R01**: anello di presenza (`presenceRing`) con
   animazioni discrete associate a stati reali (breathe idle, ritmo
   accelerato in lavoro, pulse in autorizzazione, trattino rotante per
   effetto incerto), disattivate da `prefers-reduced-motion`.
4. **Gerarchia UI002-R02**: intestazione singola (nessuna doppia header,
   un solo controllo di livello), microfono unico nel composer,
   navigazione etichettata su mobile, testi secondari di dimensione e
   contrasto corretti, controlli operazioni coerenti col tema scuro
   (`accent-color`), composer proporzionato (max 120 px); eliminate le
   spiegazioni proprie del prototipo dalle schermate di presentazione.
5. **Naturalezza UI002-R03**: Veronica non si presenta ogni mattina; il
   saluto nominato («Buongiorno, Manu. Il colloquio è alle 10:30. …») è
   seguito da azioni contestuali immediate; nessuna riga del dialogo
   descrive l'interfaccia.

### D — proposta originale «Nastro continuo»
Composizione: **un solo nastro cronologico continuo** (la continuità
tra dispositivi è il nastro stesso, non una vista separata per
dispositivo), **presenza come bordo ambiente** (striscia luminosa a
sinistra che respira con lo stato reale), **contesto come foglio
sovrapposto** che eviene su richiesta o su evento e condivide pin/resize/
close con C. Motivazione: le colonne permanenti (A e B) competono con il
dialogo o sprecano spazio; C con le correzioni risolve gran parte del
problema ma resta a colonne; D elimina la competizione strutturale: il
dialogo è sempre a piena larghezza e la profondità arriva solo in
sovrapposizione. Critica alle proposte indicate: A è troppo esile per la
profondità expert (la diagnostica finirebbe sepolta); B mantiene un
colonna permanente che su mobile diventa un secondo schermo; C è la
scelta più solida ma il pannello sticky continua a rubare largeur alla
conversazione su viewport stretti. D paga questo prezzo con un foglio
che si apre sopra il nastro e si chiude quando non serve.

### Scenario del mattino e giornata tranquilla
Lo scenario del mattino (il più importante) è C01/D01: saluto naturale +
impegni + attività notturna + documento da approvare, con azioni
contestuali immediate. La **giornata tranquilla** (`?quiet=1`) mostra lo
stesso ambiente senza nulla da segnalare: presenza naturale, nessun
riempimento artificiale (nessun chip, nessun pannello, solo il saluto e
il composer).

## 12. Personal/Shared (REV-OI-ID-001-02)

Lo stesso motore governato comunica due esperienze senza moltiplicare le
applicazioni: chip discreto «Personale»/«Famiglia» nel chrome; quando lo
spazio condiviso è attivo compare una striscia compatta (partecipanti,
documento condiviso, delega conclusa e verificata) e lo scenario di
lavoro complesso mostra la sezione «Spazio condiviso». Nell'esperienza
personale ordinaria resta tutto discreto: parlare, vedere documenti e
attività, dare o negare autorizzazioni, recuperare la conversazione,
continuare da un altro dispositivo.

## 13. Ordis / Veronica (REV-OI-ID-001-03)

Ordis è l'identificatore TECNICO dell'orchestratore governato
(orchestrazione, esecuzione, effetti, autorizzazioni, auditing, recupero,
isolation, lifecycle, provider); Veronica è l'identità PERSONALE
presentata all'utente (nome, personalità, tono, voce, memoria personale,
preferenze, rapporto continuativo). La relazione primaria è
Principal–Veronica: cambiare nome, voce o modello — o spostare Veronica
su un'altra istanza — non crea un nuovo assistente; Ordis può essere
sostituito o aggiornato senza interrompere la relazione.
Nell'interfaccia: Veronica appare ovunque l'utente vive la relazione
(chrome, anello di presenza, composer, pannello); Ordis appare solo
nelle superfici tecniche, di autorizzazione o diagnostiche appropriate
(titolo della richiesta di autorizzazione, fatto «Chi» della card,
sezione «Orchestratore» della diagnostica sviluppatore). Nessun secondo
sistema di autorizzazione: Ordis mantiene identità tecnica, permessi ed
effetti; Veronica mantiene identità personale e relazione.
