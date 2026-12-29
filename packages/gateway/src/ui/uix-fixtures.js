/* OI-UI-001-B2 — DETERMINISTIC FIXTURES for the reference screens ONLY.
 *
 * DECLARATION (spec UI-23 / UI-R11): the conversational content of the
 * reference screens is a deterministic fixture. It exists to show component
 * states that the governed runtime produces only under specific conditions
 * (authorization requests, refusals, uncertain effects) which CANNOT be
 * forced externally without violating the governance discipline. This
 * fixture is NOT product data: it lives exclusively in this reference
 * implementation file, is labeled as such in the UI (discreet demo-data
 * indicator, spec UI-R11), and is never used by the live surfaces.
 *
 * UI-R04: NO technical identifiers (write_file/share_file/memory_search/
 * memory_add/obsidian_read/web_fetch) appear on the ordinary initial
 * screen. Suggestions are compact interactive surfaces with a capability
 * state (UI-R12: Disponibile / Configurabile / Richiede autorizzazione /
 * Temporaneamente indisponibile).
 */

/* Capability coherence states (spec UI-R12). Presence in the catalog is
   NOT sufficient to claim a capability is operational: the state below
   declares, per suggestion, what the runtime can honestly promise. */
export const CAPABILITY_STATES = {
  available:     { label: "Disponibile", cls: "uix-cap--available" },
  configurable:  { label: "Configurabile", cls: "uix-cap--configurable" },
  authorization: { label: "Richiede autorizzazione", cls: "uix-cap--authorization" },
  unavailable:   { label: "Temporaneamente indisponibile", cls: "uix-cap--unavailable" },
};

export const FIXTURES = {
  declaration: "Anteprima di riferimento — dati demo deterministici (spec UI-23). I componenti sono implementazioni reali; le conversazioni mostrate sono fixture dichiarate.",

  /* First-reply fixture (spec UI-R04): at the first message the composer
     takes the lower conversation position; this declared reply demonstrates
     the transition. */
  firstReply: "Ottimo, ci sono. Dimmi tutto quello che ti serve — la parte pesante la preparo io. Quando vuoi, cominciamo.",

  /* Recent conversations for the sidebar (spec UI-R03). */
  recentConversations: [
    "Preventivo Gelateria",
    "Organizzazione settimana",
    "Analisi progetto OI",
    "Lista delle cose da fare",
  ],

  /* Screen 1 (V01/M01) — compact suggestions, single line + short
     description + honest capability state. No technical identifiers. */
  suggestions: [
    {
      title: "Prepara un documento",
      icon: "doc",
      desc: "Creo o aggiorno un file e te lo preparo.",
      state: "available",
      prompt: "Prepara un documento con…",
    },
    {
      title: "Organizza la giornata",
      icon: "check",
      desc: "Agenda e promemoria, con calma.",
      state: "available",
      prompt: "Aiutami a organizzare la giornata…",
    },
    {
      title: "Cerca nelle mie note",
      icon: "search",
      desc: "Da configurare: serve Obsidian collegato.",
      state: "configurable",
      prompt: "Nelle mie note parla di…",
    },
    {
      title: "Riprendiamo un progetto",
      icon: "folder",
      desc: "Riprendo da dove ci eravamo lasciati.",
      state: "authorization",
      prompt: "Riprendiamo il progetto…",
    },
  ],

  /* Voice (spec UI-R03/R12): reachable from the composer; the fixture
     declares the honest demo state. */
  voice: { state: "unavailable", note: "Il modo vocale non è disponibile in questa anteprima." },

  /* Screen 2 (V02/M02) — text, Markdown and code.
     UI-R07: the elevator analogy and the Italian text are natural. */
  screen2: {
    user: "Mi spieghi come funziona un debounce? Mi serve un esempio in TypeScript da usare nel progetto.",
    oi: {
      reasoning: {
        duration: "8,4 s",
        goal: "Spiegare il debounce con un esempio TypeScript riutilizzabile.",
        plan: [
          "Definire il concetto con un esempio quotidiano.",
          "Fornire un'implementazione TypeScript commentata.",
          "Indicare quando usarlo e gli errori comuni.",
        ],
        limits: "Nessun accesso a file richiesto: risposta autocontenuta.",
      },
      text: [
        "Il **debounce** rimanda l'esecuzione di una funzione: a ogni nuova chiamata rimette il timer a zero, e la funzione parte solo quando c'è una pausa. È la risposta naturale a chi digita o scorre senza sosta: si lavora una volta sola, sull'ultima chiamata.",
        "",
        "> L'idea è quella dell'ascensore: se premi il pulsante più volte, lui conta l'ultima pressione — e parte quando sei fermo.",
        "",
        "### Quando usarlo",
        "",
        "- Nella ricerca mentre digiti: una richiesta sola, dopo l'ultima lettera.",
        "- Nel salvataggio delle bozze: solo a composizione finita.",
        "- Non usarlo per azioni che devono partire subito.",
        "",
        "### Esempio in TypeScript",
        "",
        "```ts",
        "function debounce(fn, waitMs = 300) {",
        "  let timer;",
        "  return (...args) => {",
        "    clearTimeout(timer);",
        "    timer = setTimeout(() => fn(...args), waitMs);",
        "  };",
        "}",
        "```",
        "",
        "### Checklist rapida",
        "",
        "- [x] Il timer si azzera a ogni nuova chiamata",
        "- [x] I parametri dell'ultima chiamata prevalgono",
        "- [ ] Decide se serve anche la variante *throttle*",
      ].join("\n"),
    },
    /* second code block, LONG (> 30 lines) — spec UI-R07 checkpoint */
    longCode: {
      lang: "ts",
      filename: "debounce-avanzato.ts",
      code: [
        "export interface DebounceOptions {",
        "  waitMs?: number;",
        "  leading?: boolean;",
        "  maxWaitMs?: number;",
        "}",
        "",
        "export function debounce<A extends unknown[]>(",
        "  fn: (...args: A) => void,",
        "  options: DebounceOptions = {},",
        ") {",
        "  const { waitMs = 300, leading = false, maxWaitMs } = options;",
        "  let timer: ReturnType<typeof setTimeout> | undefined;",
        "  let lastArgs: A | undefined;",
        "  let lastCall = 0;",
        "",
        "  function invoke() {",
        "    if (!lastArgs) return;",
        "    lastCall = Date.now();",
        "    fn(...lastArgs);",
        "  }",
        "",
        "  return (...args: A) => {",
        "    lastArgs = args;",
        "    const now = Date.now();",
        "    if (timer) clearTimeout(timer);",
        "    const overdue = maxWaitMs && now - lastCall >= maxWaitMs;",
        "    if (leading && !timer && !overdue) {",
        "      invoke();",
        "      return;",
        "    }",
        "    timer = setTimeout(() => {",
        "      timer = undefined;",
        "      invoke();",
        "    }, waitMs);",
        "  };",
        "}",
      ].join("\n"),
    },
  },

  /* Screen 3 (V03/M03) — multiple operations and an artifact.
     UI-R08: activity row «✓ 4 operazioni completate ⌄»; artifact card
     with prioritary Apri, iconic download, separate verified state. */
  screen3: {
    user: "Prepara la lista delle cose da fare di domani, così la complete insieme a me.",
    oi: {
      steps: [
        { tool: "memory_search", label: "Consulto i ricordi autorizzati", state: "executed", sub: "Contesto trovato per «giornata di domani»", details: { l2: { "Operazione": "Consulto i ricordi autorizzati", "Durata": "0,4 s", "Risultato": "3 ricordi pertinenti" }, l3: "correlationId: fx-s3-01 · effectState: read_only" } },
        { tool: "read_file", label: "Leggo il documento", state: "executed", sub: "agenda-domani.md (cartella autorizzata)", details: { l2: { "Operazione": "Leggo il documento", "Destinazione": "agenda-domani.md", "Durata": "0,2 s" }, l3: "correlationId: fx-s3-02 · effectState: read_only" } },
        { tool: "write_file", label: "Creo o aggiorno il documento", state: "verified", sub: "activity-domani.md · 5 attività modificabili", details: { l2: { "Operazione": "Creo o aggiorno il documento", "Destinazione": "activity-domani.md", "Durata": "0,6 s", "Risultato": "file scritto e riletto per verifica" }, l3: "correlationId: fx-s3-03 · effectState: applied · verification: read-back OK" } },
        { tool: "share_file", label: "Preparo il file per te", state: "executed", sub: "Disponibile nel pannello", details: { l2: { "Operazione": "Preparo il file per te", "Durata": "0,1 s" }, l3: "correlationId: fx-s3-04" } },
      ],
      text: "Ho preparato la lista delle cose da fare domani. Ho lasciato cinque attività modificabili, così possiamo completarla insieme.",
      artifact: {
        name: "Lista delle cose da fare domani",
        kind: "markdown",
        type: "Documento Markdown",
        size: "132 B",
        verified: "Verificato · riletto dopo la scrittura",
      },
      artifactDoc: [
        "# Lista delle cose da fare domani",
        "",
        "- [ ] Rispondere al preventivo del cliente",
        "- [ ] Confermare l'appuntamento delle 15:00",
        "- [ ] Rivedere le note del progetto",
        "- [ ] Programmare il promemoria della settimana",
        "- [ ] Archiviare i documenti chiusi",
      ].join("\n"),
    },
  },

  /* Screen 4 (V04/M04) — authorization (spec UI-R09 exact composition).
     The scope-options documentation sentence LEFT the ordinary card. */
  screen4: {
    user: "Aggiorna il preventivo del cliente Gelateria con le quantità definitive.",
    permission: {
      title: "OI vuole aggiornare un documento",
      facts: {
        "Documento": "Preventivo cliente.md",
        "Progetto": "Progetto Gelateria",
      },
      proposalTitle: "Modifica proposta",
      proposal: "Aggiornamento delle quantità e ricalcolo del totale.",
    },
  },

  /* Screen 5 — denied operation (SEPARATE event, spec UI-R09). */
  screenDenied: {
    user: "Eseguimi questo comando: pulisci i file temporanei di sistema.",
    steps: [
      { tool: "exec", label: "Eseguo un comando", state: "denied", sub: "Fuori dal perimetro autorizzato per questa sessione", details: { l2: { "Operazione": "Eseguo un comando", "Motivazione": "il comando richiede un accesso non incluso nell'ambito autorizzato", "Effetto": "nessun effetto — not_applied" }, l3: "correlationId: fx-s5-01 · effectState: not_applied · refusal: pre-execution, authoritative" } },
    ],
    text: "Non posso eseguire quel comando in questa sessione: è fuori dal perimetro che hai autorizzato. Non è stato eseguito nulla. Se vuoi, possiamo aggiornare le autorizzazioni dalle Impostazioni.",
  },

  /* Screen 6 — uncertain effect (DEDICATED capture, spec UI-R09). */
  screenUncertain: {
    user: "Aggiorna il preventivo del cliente con le quantità definitive.",
    steps: [
      { tool: "write_file", label: "Aggiorno il documento", state: "uncertain", sub: "Aggiornamento avviato; conferma del risultato non ricevuta", details: { l2: { "Operazione": "Aggiorno il documento", "Destinazione": "Preventivo cliente.md", "Durata": "—", "Risultato": "conferma non ricevuta" }, l3: "correlationId: fx-s6-01 · effectState: indeterminate · automaticRetry: false" } },
    ],
    text: "Ho avviato l'aggiornamento del preventivo, ma non ho ricevuto la conferma del risultato.",
    uncertainText: "L'operazione potrebbe essere già stata eseguita. Per evitare duplicati non la ripeto da solo: quando vuoi, posso verificare lo stato del documento.",
  },

  /* Error / recovery fixture (kept from Fase B). */
  error: {
    title: "Il modello non è disponibile",
    body: "Non riesco a ottenere una risposta dal modello. La conversazione è stata conservata.",
  },

  /* Screen 7 (B2-05) — thinking + expanded timeline.
     Processing states follow actual events (spec UI-R06). */
  screenThinking: {
    user: "Prepara un documento con il preventivo della Gelateria e cercami le note sul progetto.",
    processing: [
      "Sto valutando la richiesta…",
      "Sto consultando le note…",
      "Sto preparando il documento…",
    ],
    elaboration: {
      duration: "8,4 s",
      goal: "Preparare il documento e recuperare il contesto dalle note.",
      plan: [
        "Consultare le note sul progetto Gelateria.",
        "Preparare il documento con quantità e totale.",
        "Verificare il file dopo la scrittura.",
      ],
      limits: "Le note sono state consultate in sola lettura; il documento è nella cartella autorizzata.",
      steps: [
        { tool: "obsidian_search", label: "Consulto le note sul progetto", state: "executed", sub: "2 note pertinenti · sola lettura", details: { l2: { "Operazione": "Consulto le note sul progetto", "Risultato": "2 note pertinenti" }, l3: "correlationId: fx-s7-01 · effectState: read_only" } },
        { tool: "write_file", label: "Preparo il documento", state: "verified", sub: "preventivo-gelateria.md · cartella autorizzata", details: { l2: { "Operazione": "Preparo il documento", "Destinazione": "preventivo-gelateria.md" }, l3: "correlationId: fx-s7-02 · effectState: applied · verification: read-back OK" } },
        { tool: "read_file", label: "Verifico il file", state: "executed", sub: "riletto per conferma", details: { l2: { "Operazione": "Verifico il file", "Risultato": "lettura di controllo OK" }, l3: "correlationId: fx-s7-03 · effectState: read_only" } },
      ],
    },
  },

  /* Screen 8 (B2-15) — code diff with additions and removals. */
  screenDiff: {
    user: "Mostrami cosa cambia nel preventivo se togliiamo la decorazione della vetrina e aggiungiamo la versione_lite.",
    diff: {
      filename: "Preventivo cliente.md",
      lang: "markdown",
      lines: [
        { t: "ctx", n: 12, text: "## Preventivo — Allestimento evento Gelateria" },
        { t: "del", n: 13, text: "- Vetrina classica con decorazione a mano" },
        { t: "add", n: 13, text: "- Vetrina classica (versione_lite)" },
        { t: "ctx", n: 14, text: "- Bancone in marmo 320 cm" },
        { t: "del", n: 15, text: "- Insegna luminosa retroilluminata" },
        { t: "add", n: 15, text: "- Insegna luminosa a LED (consumo ridotto)" },
        { t: "ctx", n: 16, text: "" },
        { t: "ctx", n: 17, text: "## Totali" },
        { t: "del", n: 18, text: "- Totale materiali: EUR 4.850,00" },
        { t: "add", n: 18, text: "- Totale materiali: EUR 4.390,00" },
        { t: "add", n: 19, text: "- Sconto fedelta: - EUR 120,00" },
        { t: "ctx", n: 20, text: "- Installazione: EUR 600,00" },
        { t: "del", n: 21, text: "- Totale generale: EUR 5.450,00" },
        { t: "add", n: 21, text: "- Totale generale: EUR 4.870,00" },
        { t: "ctx", n: 22, text: "" },
      ],
    },
    note: "Modifiche a «Preventivo cliente.md» — 4 righe rimosse, 5 righe aggiunte.",
  },

  /* Long conversation fixture (B2-03): Markdown with titles, lists,
     citations, code, task list — natural Italian. */
  screenLong: {
    user: "Organizziamo la settimana: ho il colloquio di lunedì, la scadenza del preventivo per giovedì e la presentazione da preparare entro venerdì.",
    oi: {
      text: [
        "Certamente. Dividiamo la settimana in tre blocchi: **preparazione**, **incontro** e **chiusura**.",
        "",
        "## Lunedì — colloquio",
        "",
        "- Preparazione la sera prima: ripasso del CV e delle domande più frequenti.",
        "- Colloquio al mattino; dopo, mezz'ora di registro per annotare le impressioni.",
        "",
        "## Giovedì — scadenza preventivo",
        "",
        "> Il preventivo della Gelateria è l'unico documento con una scadenza reale: lo tratto come l'ancora della giornata.",
        "",
        "1. Rivedere quantità e totali la mattina.",
        "2. Farlo rileggere a Meucci entro le 11:00.",
        "3. Invio entro le 15:00.",
        "",
        "## Venerdì — presentazione",
        "",
        "- Preparazione del materiale il giovedì pomeriggio.",
        "- Consegna venerdì mattina.",
        "",
        "### Promemoria proposti",
        "",
        "- [x] Bloccare la mattina di lunedì per il colloquio",
        "- [ ] Promemoria per il preventivo: giovedì 08:00",
        "- [ ] Promemoria per la presentazione: venerdì 08:00",
        "",
        "Se vuoi, posso preparare il documento con la scaletta già scritta.",
      ].join("\n"),
    },
  },
};
