/* OI-UI-002 — DETERMINISTIC FIXTURES for the 15 adaptive-experience
   screens (UX01..UX15).

   DECLARATION: the conversational content is a deterministic fixture,
   authorized ONLY in the reference environment. It is labeled with a
   discreet «Dati demo» chip (presentation mode). It is never used by
   the live surfaces and makes NO capacity claim: each represented
   capacity is reported honestly (Disponibile / Configurabile /
   Richiede autorizzazione / Temporaneamente indisponibile).

   The shared conversational fixtures are REUSED from the B3 set
   (uix-b3-fixtures.js); only the UI-002-specific content lives here. */

import * as B3 from "./uix-b3-fixtures.js";

export { B3 };

export const UI002_DECLARATION = "Anteprima UI-002 — Esperienza adattiva: dati demo deterministici. Le componenti sono implementazioni reali; i contenuti mostrati sono fixture dichiarati (REV-CONT-M01-04).";

/* Discreet demo-data chip label (B2 keeps it small and honest). */
export const DEMO_CHIP_LABEL = "Dati demo";

/* ---------------- UX09 — the SAME operation at three levels ---------
   One write_file operation, rendered at each preset. The operation and
   its outcome are IDENTICAL; only the presentation depth changes. */
export const SAME_OPERATION = {
  operation: {
    tool: "write_file",
    label: "Creo o aggiorno il documento",
    target: "Preventivo cliente.md",
    outcome: "verified",
    outcomeLabel: "Risultato verificato · riletto dopo la scrittura",
  },
 levels: {
    essenziale: {
      line: "Ho aggiornato «Preventivo cliente.md» — verificato.",
      affordance: "Mostra dettagli",
    },
    avanzato: {
      line: "Operazione: write_file su «Preventivo cliente.md»",
      steps: [
        { label: "Leggo il documento", state: "executed" },
        { label: "Creo o aggiorno il documento", state: "executed" },
        { label: "Verifica: rilettura dopo la scrittura", state: "verified" },
      ],
      sources: ["Preventivo aggiornato il 18 dicembre", "Nota del progetto Gelateria"],
    },
    sviluppatore: {
      line: "exec:write_file → outcome=verified",
      details: {
        executionId: "exec-7f3a91 (demo)",
        effectState: "verified",
        perimeter: "fs-scope:documents",
        latencyMs: "1240",
        tokens: "n/d (fixture)",
      },
    },
  },
};

/* ---------------- UX09 — the seven event classes (matrix) -----------
   Each class with its floor and the strategy the renderer applies.
   Floors come from uix-adaptive-events.js (single source of truth). */
export const EVENT_DEMO = {
  "ordinary-success": { sample: "Documento aggiornato: «Preventivo cliente.md»", time: "17:02" },
  "long-processing": { sample: "Analisi delle dipendenze in corso — 3 di 7 moduli", elapsed: "43 s" },
  "authorization-request": { sample: "OI vuole aggiornare «Preventivo cliente.md»", scope: "solo quel documento" },
  "uncertain-effect": { sample: "Il ricalcolo del totale potrebbe essere già stato eseguito", note: "Non lo ripeto da solo." },
  "partial-result": { sample: "Report analisi dipendenze", succeeded: "0 anomalie critiche", missing: "2 avvisi minori non ancora dettagliati" },
  "recovered-error": { sample: "Connessione al documento interrotta, riaperta al primo tentativo", note: "Nessuna perdita: il risultato è integro." },
  "blocking-error": { sample: "Il modello non è disponibile", actions: ["Riprova", "Configura un altro modello", "Continua senza modello"] },
};

/* ---------------- UX10 — personal account linking ------------------
   Honest states: the linking flow exists, the binding is host-derived
   (never from client params) and the verification step is real. */
export const ACCOUNT_LINKING = {
  title: "Collegamento account personale",
  lead: "Colleghi il tuo account personale per portare le tue preferenze e la tua memoria con te. Il collegamento resta verificato dal gateway locale.",
  accounts: [
    { id: "personal", label: "Account personale OI", state: "available", desc: "Preferenze, memoria personale e continuità tra i dispositivi." },
    { id: "device", label: "Dispositivo corrente", state: "available", desc: "Questo dispositivo è già legato al gateway: binding derivato dall'host." },
    { id: "whatsapp", label: "WhatsApp", state: "authorization", desc: "Richiede autorizzazione esplicita: whitelist e identità verificate." },
    { id: "calendar", label: "Calendario", state: "configurable", desc: "Da configurare: lettura impegni, nessuna scrittura senza autorizzazione." },
  ],
  steps: [
    "Scegli cosa collegare",
    "Verifica l'identità (codice o conferma dal dispositivo già collegato)",
    "Autorizza i perimetri e la durata",
    "Conferma: il collegamento appare nello stato reale",
  ],
  note: "Il livello di presentazione non è un'autorizzazione: collegare o meno dipende solo da autorizzazioni reali.",
};

/* ---------------- UX11 — name / voice / behavior --------------------
   The personalization surface: the SAME choices of the guided setup,
   editable afterwards. Each choice maps to a real capacity. */
export const PERSONALIZATION = {
  name: { value: "Manu", note: "Come OI ti chiama. Modificabile in ogni momento." },
  channel: {
    options: [
      { id: "text", label: "Testo", state: "available" },
      { id: "voice", label: "Voce", state: "configurable", note: "Text-to-Speech da configurare: ora testo, ti avviso quando la voce sarà disponibile." },
    ],
  },
  behavior: {
    options: [
      { id: "sintetico", label: "Sintetico", desc: "Dritto al risultato, dettagli con un tap." },
      { id: "dettagliato", label: "Dettagliato", desc: "Fonti e passaggi visibili nel flusso." },
    ],
  },
};

/* ---------------- UX08 — developer diagnostics ----------------------
   Authorized diagnostics only: the strip shows what the runtime
   actually exposes; anything else is an honest disabled state. */
export const DIAGNOSTICS = {
  turn: {
    executionId: "exec-7f3a91 (demo)",
    effectState: "verified",
    startedAt: "06:41:02",
    durationMs: 8400,
    operations: 3,
    verifications: 1,
  },
  performance: {
    firstTokenMs: "1,2 s",
    totalMs: "8,4 s",
    tokensOut: "n/d — fixture deterministica",
    model: "fixture (nessuna chiamata reale)",
  },
  orchestrator: {
    technicalId: "Ordis",
    role: "orchestrazione, esecuzione, effetti, autorizzazioni, auditing, recupero, isolation, lifecycle, provider",
  },
  notes: [
    "La diagnostica avanzata è autorizzata dal runtime: qui è rappresentata, non concessa dall'interfaccia.",
    "Nessun identificatore tecnico compare nel livello Essenziale.",
    "Ordis è l'orchestratore tecnico; Veronica è l'identità personale: la diagnostica descrive Ordis, la relazione resta Principal–Veronica.",
  ],
};

/* ---------------- UX05 — adaptive home by time of day ----------------
   The home adapts to the moment and to REAL activities; the fixture
   declares the three moments. */
export const ADAPTIVE_HOME = {
  morning: {
    greeting: "Buongiorno",
    lead: "Ho terminato l'analisi delle dipendenze mentre dormivo: 0 anomalie critiche. Oggi hai tre impegni.",
    order: ["impegni", "gestite", "da-completare", "autorizzazioni"],
  },
  afternoon: {
    greeting: "Buon pomeriggio",
    lead: "Il preventivo della Gelateria è pronto: manca il tuo ok per l'invio. La revisione del codice è completata.",
    order: ["autorizzazioni", "risultati", "da-completare", "impegni"],
  },
  evening: {
    greeting: "Buonasera",
    lead: "Riepilogo della giornata: due attività completate e verificate, una in attesa della tua autorizzazione.",
    order: ["gestite", "risultati", "impegni", "promemoria"],
  },
};

/* ---------------- UX01 — first use (Essenziale) ---------------------
   Default at first use WITHOUT asking the user to classify their own
   skills: the preset starts at Essenziale and changes only when the
   user decides. */
export const FIRST_USE_ADAPTIVE = {
  greeting: "Ciao, sono OI.",
  sub: "Lavoro con te, al tuo posto e per conto tuo. Partiamo in modalità semplice: risultato e azioni principali. Puoi cambiare livello quando vuoi — e ogni funzionalità autorizzata resta raggiungibile.",
  noSkillQuestionNote: "Non ti chiedo di classificare le tue competenze: il livello di partenza è Essenziale e lo modifichi solo se lo decidi.",
  suggestions: [
    { title: "Chiedimi qualcosa", icon: "sparkle", prompt: "Ciao OI, aiutami con…" },
    { title: "Affidami un'attività", icon: "users", prompt: "Affidami questa attività: " },
    { title: "Configuriamo insieme", icon: "settings", prompt: "__setup__" },
  ],
  presetNote: "Livello di partenza: Essenziale. Lo cambi in Impostazioni, senza perdere nulla.",
};

/* ---------------- REV-CONT-M01-06 — first comparison (4+4 screens) ----
   ONE scenario, ONE deterministic dataset, equivalent conditions for
   both compositional alternatives. Assistant identity: Veronica
   (personalized identity of OI in this reference environment). */
/* UI002-BC01 — COERENZA DELLO STATO: UNA sola fonte autorevole per lo
   stato di ogni attività. Conversazione, riepilogo, companion,
   collaboratori, diagnostica e notifiche derivano da qui; nessuna
   schermata hard-codone informazioni indipendenti che possano
   contraddire questa fonte. */
export const ACTIVITY_STATE = Object.freeze({
  review: "running",       /* revisione del codice */
  analysis: "verified",     /* analisi delle dipendenze */
  quote: "authorization",   /* preventivo in attesa di autorizzazione */
});

export const UI002_CMP = {
  assistant: {
    name: "Veronica",
    state: "Presente · al lavoro su 2 attività",
    note: "Identità personalizzata: in questo ambiente di riferimento Veronica è il nome di OI. Il nome è modificabile nelle impostazioni.",
  },
  day: "martedì 30 dicembre",
  greeting: "Buongiorno, Manu. Il colloquio è alle 10:30. Ho terminato l'analisi del progetto e il preventivo della Gelateria è pronto per la tua approvazione.",
  chips: [
    { icon: "clock", label: "10:30 colloquio" },
    { icon: "key", label: "Preventivo in attesa di autorizzazione" },
    { icon: "checkdouble", label: "Analisi completata 06:41" },
  ],
  /* stato derivato da ACTIVITY_STATE (BC01): mai duplicato altrove */
  activities: [
    { id: "review", title: "Revisione del codice", state: ACTIVITY_STATE.review, meta: "In esecuzione · avviata 06:12", detail: "7 file rivisti · 3 modifiche in analisi" },
    { id: "analysis", title: "Analisi delle dipendenze", state: ACTIVITY_STATE.analysis, meta: "Completata 06:41 · 0 anomalie critiche", detail: "Report riletto dopo la scrittura: OK" },
    { id: "quote", title: "Preventivo Gelateria", state: ACTIVITY_STATE.quote, meta: "In attesa della tua autorizzazione", detail: "Totale EUR 4.870,00 · versione insegna a LED" },
  ],
  document: {
    name: "Preventivo cliente.md", meta: "Documento Markdown · 2,4 kB",
    verified: "Verificato · riletto dopo la scrittura",
    body: "# Preventivo Gelateria\n\n- Versione: insegna a LED + bancone in marmo\n- Totale: **EUR 4.870,00**\n- Fatturazione: a milestone, 30% all'accettazione",
  },
  operations: [
    { tool: "memory_search", label: "Consulto i ricordi autorizzati", state: "executed" },
    { tool: "read_file", label: "Leggo il documento", state: "executed" },
    { tool: "write_file", label: "Creo o aggiorno il documento", state: "verified" },
  ],
  quick: [
    { id: "projects", label: "Progetti", icon: "folder" },
    { id: "documents", label: "Documenti", icon: "doc" },
    { id: "collaborators", label: "Collaboratori", icon: "users" },
  ],
};

/* ---------------- REV-UI-002-01 — checkpoint C/D: dataset equivalente --
   Stessi dati dimostrativi per C e D (condizioni equivalenti). Il
   salutoNaturale applica UI002-R03: Veronica NON si presenta ogni
   mattina; parla delle cose che interessano all'utente. */
export const UI002_C = {
  greetingNatural: "Buongiorno, Manu. Il colloquio è alle 10:30. Ho terminato l'analisi del progetto e il preventivo della Gelateria è pronto per la tua approvazione.",
  schedule: [
    { time: "10:30", label: "Colloquio" },
    { time: "15:00", label: "Chiamata col cliente Gelateria" },
  ],
  openingActions: [
    { label: "Prepara il promemoria del colloquio", icon: "bell" },
    { label: "Apri il preventivo da approvare", icon: "doc" },
  ],
  docConversation: "Ho aggiornato il preventivo della Gelateria alla versione insegna a LED: totale EUR 4.870,00, verificato rileggendolo dopo la scrittura. Manca la tua approvazione per l'invio.",
  docActions: [
    { label: "Autorizza l'invio", variant: "primary" },
    { label: "Visualizza le modifiche", variant: "secondary" },
    { label: "Annulla", variant: "ghost" },
  ],
  complexConversation: "La revisione del codice è in esecuzione da 43 minuti su 7 file; la verifica delle dipendenze è completata e verificata. Ti aggiorno quando la revisione finisce.",
  complexOperations: [
    { label: "Revisione del codice", state: "running", detail: "7 file · 3 modifiche in analisi" },
    { label: "Verifica dipendenze", state: "verified", detail: "0 anomalie critiche · riletto dopo la scrittura" },
  ],
  mobileOpenPanelNote: "Pannello mobile aperto: riepilogo personale e prossimi impegni.",
  /* UI002-BC06 — autorizzazione all'INVIO: prima della conferma devono
     risultare chiaramente identificabili documento+versione, destinatario,
     canale, messaggio di accompagnamento, allegati, operazione autorizzata
     e validità della conferma. La richiesta «mostrami e dimmi se posso
     inviarlo» NON autorizza modifiche: il documento è aggiornato in un
     turno precedente e verificato; nel turno corrente nessuna modifica. */
  sendAuthorization: Object.freeze({
    document: "Preventivo cliente.md",
    version: "versione insegna a LED · totale EUR 4.870,00",
    updatedIn: "turno precedente — verificato rileggendolo dopo la scrittura; nel turno corrente nessuna modifica al documento",
    recipient: "Cliente Gelateria",
    channel: "Email",
    message: "Buongiorno, in allegato il preventivo aggiornato alla versione insegna a LED. Restiamo a disposizione per qualsiasi chiarimento.",
    attachments: Object.freeze(["Preventivo cliente.md — PDF, 2,4 kB"]),
    operation: "Solo l'invio del documento già verificato al destinatario; nessuna modifica al documento.",
    validity: "La conferma vale solo per questo invio: non autorizza modifiche al documento né invii ripetuti.",
    distinguishNote: "Il documento è stato aggiornato in un turno precedente e verificato. «Mostrami il preventivo e dimmi se posso inviarlo» è una richiesta, non un'autorizzazione a modificarlo: l'unica operazione autorizzabile qui è l'invio.",
  }),
};

/* ---------------- REV-UI-002-02 — fonti consultabili + giornata
   tranquilla (scenario da rappresentare: OI mantiene una presenza
   naturale senza riempire artificialmente lo spazio). ---------------- */
export const UI002_DOC_SOURCES = Object.freeze([
  { title: "Preventivo aggiornato il 18 dicembre", icon: "doc" },
  { title: "Nota del progetto Gelateria", icon: "folder" },
  { title: "Conversazione del 12 dicembre", icon: "history" },
]);

export const QUIET_DAY = Object.freeze({
  greeting: "Buongiorno, Manu. Nessuna novità da segnalare: nessun impegno prima delle 15:00 e nessuna attività in corso. Quando serve, sono qui.",
  chips: Object.freeze([]),
  actions: Object.freeze([
    { label: "Chiedimi qualcosa", icon: "sparkle" },
  ]),
  note: "Giornata tranquilla: la presenza resta naturale, lo spazio non viene riempito artificialmente.",
});

/* ---------------- REV-OI-ID-001-02 — assaggio esperienza condivisa --
   Lo stesso motore governato comunica le due esperienze (personale e
   condivisa) senza moltiplicare le applicazioni: lo spazio familiare
   con il proprio contesto, il documento condiviso e la delega con
   permessi espliciti. */
/* UI002-BC03 — fixture degli spazi COERENTE tra desktop e mobile: lo
   stesso spazio («Famiglia») con la stessa visibilità dichiarata su ogni
   viewport; la conversazione personale (che contiene lavoro: revisione
   del codice) resta personale e riporta le info dello spazio autorizzato
   SOLO con provenienza; la vista condivisa contiene solo info ammesse. */
export const UI002_SHARED = Object.freeze({
  space: "Famiglia",
  visibilityNote: "In «Famiglia» i contenuti dello spazio sono visibili a Manu, Sara e Luca. Le tue conversazioni personali restano visibili solo a te.",
  participants: Object.freeze([
    { name: "Manu", role: "Proprietario dello spazio" },
    { name: "Sara", role: "Collaboratrice" },
    { name: "Luca", role: "Membro" },
  ]),
  sharedDoc: { title: "Lista della spesa condivisa", visibleTo: "tutti i membri di «Famiglia»", sources: Object.freeze([{ title: "Agenda famigliare", icon: "calendar" }]) },
  delegation: { to: "Sara", task: "Riordinare la dispensa", state: "verified" },
  /* UI002-BC07 — l'esperienza principale dello spazio familiare è
     l'attività condivisa; partecipanti e visibilità restano
     immediatamente consultabili senza diventare un pannello di
     amministrazione dei permessi. */
  sharedActivities: Object.freeze([
    { title: "Delega «Riordinare la dispensa»", detail: "Affidata a Sara — conclusa e verificata", state: "verified" },
    { title: "Lista della spesa condivisa", detail: "Aggiornata da Luca — visibile a tutti i membri dello spazio", state: "verified" },
    { title: "Spesa del weekend", detail: "Raccolta in corso — 3 articoli già aggiunti", state: "running" },
  ]),
  note: "Spazio familiare: attività condivise al centro; partecipanti e visibilità consultabili in una riga.",
});

/* ---------------- REV-OI-ID-001-03 — separazione identitaria ---------
   Ordis = identificatore TECNICO dell'orchestratore governato
   (orchestrazione, esecuzione, effetti, autorizzazioni, auditing,
   recupero, isolation, lifecycle, provider).
   Veronica = identità PERSONALE presentata all'utente (nome,
   personalità, tono, voce, memoria personale, preferenze, rapporto
   continuativo). La relazione primaria è Principal–Veronica: cambiare
   nome, voce o modello — o spostare Veronica su un'altra istanza — NON
   crea un nuovo assistente; Ordis può essere sostituito o aggiornato
   senza interrompere la relazione. */
export const ASSISTANT_IDENTITY = Object.freeze({
  technical: {
    orchestrator: "Ordis",
    role: "orchestrazione, esecuzione, effetti, autorizzazioni, auditing, recupero, isolation, lifecycle, provider",
    surfaces: "superfici tecniche, di autorizzazione o diagnostiche appropriate",
  },
  personal: {
    name: "Veronica",
    role: "nome, personalità, tono, voce, memoria personale, preferenze, rapporto continuativo",
    relation: "Principal–Veronica",
  },
});
