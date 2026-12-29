/* OI-UI-001 — DETERMINISTIC FIXTURES for the reference screens ONLY.
 *
 * DECLARATION (spec UI-23): the conversational content of the 4 reference
 * screens is a deterministic fixture. It exists to show component states that
 * the governed runtime produces only under specific conditions (authorization
 * requests, refusals, uncertain effects) which CANNOT be forced externally
 * without violating the governance discipline. This fixture is NOT product
 * data: it lives exclusively in this reference-implementation file, is labeled
 * as such in the UI banner, and is never used by the live surfaces.
 *
 * The contextual suggestions of screen 1 are derived from the REAL capability
 * registry (LOCAL_TOOLS in packages/gateway/src/chat.ts) — no invented
 * activities. Durations shown ("8,4 s") are deterministic demonstration
 * values of the component, declared as such.
 */

export const FIXTURES = {
  declaration: "Anteprima di riferimento — contenuto deterministico (spec UI-23). I componenti sono implementazioni reali; le conversazioni mostrate sono fixture dichiarate.",

  /* Screen 1 — suggestions derived from the REAL LOCAL_TOOLS registry:
     write_file/share_file, memory_search/memory_add, obsidian_read/obsidian_search,
     web_fetch. Each suggestion maps to at least one real capability. */
  suggestions: [
    {
      title: "Prepara un documento",
      desc: "Posso creare o aggiornare un documento e condividerlo con te quando è pronto.",
      capabilities: ["write_file", "share_file"],
      prompt: "Prepara un documento con…",
    },
    {
      title: "Recupera dai miei ricordi",
      desc: "Consulto i ricordi che hai autorizzato e li uso come contesto.",
      capabilities: ["memory_search", "memory_add"],
      prompt: "Cosa ricordi su…",
    },
    {
      title: "Cerca nelle tue note",
      desc: "Posso consultare e cercare nelle note dei tuoi progetti.",
      capabilities: ["obsidian_read", "obsidian_search", "obsidian_list"],
      prompt: "Nelle mie note parla di…",
    },
    {
      title: "Cerca sul web",
      desc: "Posso consultare una pagina web e riporti le fonti.",
      capabilities: ["web_fetch"],
      prompt: "Consulto per me…",
    },
  ],

  /* Screen 2 — text, Markdown and code */
  screen2: {
    user: "Mi spieghi come funziona un debounce? Mi serve un esempio in TypeScript da usare nel progetto.",
    oi: {
      reasoning: {
        duration: "8,4 s",
        goal: "Spiegare il debounce e fornire un esempio TypeScript riutilizzabile.",
        plan: [
          "Definire il concetto con un esempio quotidiano.",
          "Fornire un'implementazione TypeScript commentata.",
          "Indicare quando usarlo e gli errori comuni.",
        ],
        limits: "Nessun accesso a file richiesto: risposta autocontenuta.",
      },
      text: [
        "Il **debounce** ritarda l'esecuzione di una funzione finché non sono passate un certo quantità di tempo dall'ultima chiamata: è l'antidoto a digitamenti e scroll continui.",
        "",
        "> Pensa all'ascensore: non parte appena sali, ma aspetta che smetta di salire.",
        "",
        "### Quando usarlo",
        "",
        "- Ricerca mentre l'utente digita (eviti una richiesta per ogni tasto).",
        "- Salva una bozza solo a composition completata.",
        "- Non usarlo per actions che devono partire subito.",
        "",
        "### Esempio in TypeScript",
        "",
        "```ts",
        "function debounce<A extends unknown[]>(fn: (...args: A) => void, waitMs = 300) {",
        "  let timer: ReturnType<typeof setTimeout> | undefined;",
        "  return (...args: A) => {",
        "    if (timer) clearTimeout(timer);",
        "    timer = setTimeout(() => fn(...args), waitMs);",
        "  };",
        "}",
        "",
        "//Usage:",
        "const cerca = debounce((q: string) => {",
        "  fetchRisultati(q);",
        "}, 350);",
        "",
        "input.addEventListener(\"input\", (e) => cerca(e.target.value));",
        "```",
        "",
        "### Checklist rapida",
        "",
        "- [x] Il timer si azzera a ogni nuova chiamata",
        "- [x] I parametri dell'ultima chiamata prevalgono",
        "- [ ] Decide se serve anche la variante *throttle*",
      ].join("\n"),
    },
    /* second code block, LONG (> 24 lines) to exercise the compact preview */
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

  /* Screen 3 — multiple operations and an artifact */
  screen3: {
    user: "Prepara la lista delle cose da fare di domani, così la complete insieme a me.",
    oi: {
      steps: [
        { tool: "memory_search", label: "Consulto i ricordi autorizzati", state: "executed", sub: "Contesto trovato per «giornata di domani»", details: { l2: { "Operazione": "memory_search", "Durata": "0,4 s", "Risultato": "3 ricordi pertinenti" }, l3: "correlationId: fx-s3-01 · effectState: read_only" } },
        { tool: "read_file", label: "Leggo il documento", state: "executed", sub: "agenda-domani.md (cartella autorizzata)", details: { l2: { "Operazione": "read_file", "Destinazione": "agenda-domani.md", "Durata": "0,2 s" }, l3: "correlationId: fx-s3-02 · effectState: read_only" } },
        { tool: "write_file", label: "Creo o aggiorno il documento", state: "verified", sub: "activity-domani.md · 5 attività modificabili", details: { l2: { "Operazione": "write_file", "Destinazione": "activity-domani.md", "Durata": "0,6 s", "Risultato": "file scritto e riletto per verifica" }, l3: "correlationId: fx-s3-03 · effectState: applied · verification: read-back OK" } },
        { tool: "share_file", label: "Preparo il file per te", state: "executed", sub: "Disponibile nel pannello", details: { l2: { "Operazione": "share_file", "Durata": "0,1 s" }, l3: "correlationId: fx-s3-04" } },
      ],
      text: "Ho preparato la lista delle cose da fare domani. Ho lasciato cinque attività modificabili, così possiamo completarla insieme.",
      artifact: {
        name: "Lista delle cose da fare domani",
        kind: "markdown",
        type: "Documento Markdown",
        size: "132 B",
        note: "Documento creato nella cartella autorizzata",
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

  /* Screen 4 — authorization, refusal and uncertain effect */
  screen4: {
    user: "Aggiorna il preventivo del cliente Gelateria con le quantità definitive.",
    permission: {
      title: "OI vuole modificare un documento",
      facts: {
        "Documento": "Preventivo cliente.md",
        "Posizione": "Progetto Gelateria",
      },
      proposal: "Aggiornamento delle quantità e del totale.",
      scopeNote: "Le opzioni di portata (una volta / attività / sessione) sono mostrate solo quando il runtime può applicarle realmente.",
    },
    denied: {
      steps: [
        { tool: "exec", label: "Eseguo un comando", state: "denied", sub: "Fuori dal perimetro autorizzato per questa sessione", details: { l2: { "Operazione": "exec", "Motivazione": "il comando richiede un accesso non incluso nell'ambito autorizzato", "Effetto": "nessun effetto — not_applied" }, l3: "correlationId: fx-s4-02 · effectState: not_applied · refusal: pre-execution, authoritative" } },
      ],
      text: "Non posso eseguire quel comando in questa sessione: è fuori dal perimetro che hai autorizzato. Non è stato eseguito nulla. Se vuoi, possiamo aggiornare le autorizzazioni dalla sezione Permessi.",
    },
    uncertain: {
      text: "Ho avviato l'aggiornamento del documento, ma non ho ricevuto la conferma del risultato.",
    },
    error: {
      title: "Il modello non è disponibile",
      body: "Non riesco a ottenere una risposta dal modello. La conversazione è stata conservata.",
    },
  },
};
