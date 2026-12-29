/* OI-UI-001-B3 — DETERMINISTIC FIXTURES for the 15 B3 reference screens.
 *
 * DECLARATION (spec REV-UI-001-06 §12): the conversational content of the
 * B3 reference screens is a deterministic fixture, authorized ONLY in the
 * reference environment. It is labeled as such in the UI (discreet
 * «Dati demo» chip, presentation mode). It is never used by the live
 * surfaces and makes NO capacity claim: each represented capacity is
 * reported honestly (IMPLEMENTED / PARTIAL / PLANNED / UNSUPPORTED).
 *
 * The fixtures reuse the B2 design system (FROZEN) components; the B3
 * content (unified timeline, provenance, delegations, «Oggi», RAG
 * sources) lives here and in uix-b3.js.
 */

export const B3_DECLARATION = "Anteprima di riferimento B3 — dati demo deterministici. Le componenti sono implementazioni reali; i contenuti mostrati sono fixture dichiarati (REV-UI-001-06 §12).";

/* ---------------- B3-01 — first use ---------------- */
export const FIRST_USE = {
  greeting: "Sono OI, il tuo assistente personale.",
  sub: "Lavoro con te, al tuo posto e per conto tuo: sulle conversazioni, sui documenti e sulle attività di ogni giorno. Quando vuoi, cominciamo.",
  suggestions: [
    { title: "Chiedimi qualcosa", icon: "sparkle", desc: "Rispondo alle tue domande con il contesto che ho.", state: "available", prompt: "Ciao OI, aiutami con…" },
    { title: "Affidami un'attività", icon: "users", desc: "La porto avanti e ti riporto il risultato.", state: "available", prompt: "Affidami questa attività: " },
    { title: "Collega un dispositivo", icon: "phone", desc: "Da configurare: il gateway resta locale.", state: "configurable", prompt: "Collego un dispositivo…" },
    { title: "Collega WhatsApp", icon: "plug", desc: "Da configurare: Whitelist e identità verificate.", state: "authorization", prompt: "Collega WhatsApp…" },
  ],
  capabilityNote: "Le capacità si aggiungono man mano: ogni voce mostra onestamente ciò che può fare oggi. Tu non devi amministrare il mio contesto: lo costruisco io, e lo puoi verificare.",
};

/* ---------------- B3-02 — morning after weeks of use ---------------- */
export const MORNING = {
  greeting: "Buongiorno, Manu.",
  lead: "Oggi hai tre impegni. Ho terminato l'analisi del progetto Gelateria mentre dormivo.",
  commitments: [
    { time: "10:30", title: "Colloquio per la posizione di sviluppatore", meta: "Via Padova 64 — porta il CV stampato" },
    { time: "15:00", title: "Scadenza preventivo Gelateria", meta: "Versione con insegna a LED, totale EUR 4.870,00" },
    { time: "18:00", title: "Chiamata con lo studio Meucci", meta: "Aggiornamento pratica" },
  ],
  doneByMe: [
    { title: "Analisi delle dipendenze del progetto OI", meta: "Completata · 06:41 · 0 anomalie critiche" },
    { title: "Preventivo Gelateria aggiornato", meta: "Verificato · riletto dopo la scrittura" },
  ],
  reminders: [
    { title: "Promemoria: risponde alla mail del cliente entro le 12:00", meta: "Oggi" },
  ],
  awaiting: [
    { title: "Aggiornamento documento: serve la tua autorizzazione", meta: "In attesa da 2 ore" },
  ],
};

/* ---------------- B3-03 — unified multi-day timeline ---------------- */
export const TIMELINE_DAYS = {
  loadEarlier: "Carica i messaggi precedenti",
  days: [
    {
      sep: "14 dicembre 2026",
      items: [
        { kind: "user", text: "Riprendiamo il progetto Gelateria: il preventivo va aggiornato con le quantità definitive." },
        { kind: "oi", text: "Progetto Gelateria ripreso. Ho recuperato il contesto dalle conversazioni precedenti: quantità provvisionali, vetrina classica, insegna luminosa. Procedo con l'aggiornamento." },
        { kind: "event", icon: "doc", text: "Documento aggiornato: «Preventivo cliente.md»", time: "17:02", state: "verified" },
      ],
    },
    {
      sep: "Lunedì 28 dicembre",
      items: [
        { kind: "user", text: "Stamattina ho il colloquio: ricordamelo e preparami il promemoria." },
        { kind: "event", icon: "bell", text: "Promemoria creato: lunedì 10:15", time: "09:12", state: "executed" },
      ],
    },
    {
      sep: "Ieri",
      items: [
        { kind: "user", text: "Com'è proceduta l'analisi delle dipendenze?" },
        { kind: "oi", text: "L'analisi è completata: 0 anomalie critiche, 2 avvisi minori sulla libreria dei PDF. Il report completo è nel documento che ti ho preparato." },
        { kind: "event", icon: "doc", text: "Report analisi dipendenze disponibile", time: "21:47", state: "verified" },
      ],
    },
    {
      sep: "Oggi",
      items: [
        { kind: "event", icon: "sparkle", text: "Analisi delle dipendenze completata durante la notte", time: "06:41", state: "verified" },
        { kind: "user", text: "Perfetto. Allora prepariamo la giornata." },
      ],
    },
  ],
};

/* ---------------- B3-04 — Computer -> WhatsApp -> Computer ---------------- */
export const MULTICHANNEL = {
  items: [
    { kind: "user", text: "Ho finito la revisione del codice: puoi verificare le dipendenze?", provenance: "computer", time: "09:14" },
    { kind: "oi", text: "Ricevuto. Avvio la verifica delle dipendenze e ti aggiorno quando ho il risultato.", provenance: "computer", time: "09:14" },
    { kind: "user", text: "Sono in strada: mandami il risultato quando sei pronto, così lo leggo dal telefono.", provenance: "whatsapp", time: "13:02" },
    { kind: "event", icon: "checkdouble", text: "Verifica dipendenze completata: 0 anomalie critiche", time: "13:20", state: "verified" },
    { kind: "oi", text: "Verifica completata: 0 anomalie critiche. Te lo riepilogo qui nella conversazione principale e, come mi hai chiesto, il riepilogo è raggiungibile anche dal telefono. Nessuna ripetizione automatica su altri canali.", provenance: "whatsapp", time: "13:21" },
    { kind: "user", text: "Ora sono al computer: perfetto, vedo tutto qui.", provenance: "computer", time: "18:45" },
  ],
  note: "La provenienza è determinata dal runtime e l'identità del mittente è verificata: nessun inoltro automatico indiscriminato tra canali. L'integrazione WhatsApp resta in PR draft (#5) e qui è rappresentata come capacità pianificata.",
};

/* ---------------- B3-05 — voice message with transcription ---------------- */
export const VOICE = {
  user: {
    duration: "0:12",
    transcription: "«Richiamami domani alle nove per il preventivo della Gelateria: ho scelto la versione con l'insegna a LED e il bancone in marmo.»",
    transcribedAt: "Trascrizione generata con il servizio ASR configurato (asr_transcribe).",
  },
  oi: "Perfetto: domani alle 09:00 ti richiamo per il preventivo della Gelateria — versione con insegna a LED e bancone in marmo. Ho aggiornato la scelta nel progetto: la preferenza è salvata.",
  oiNote: "La trascrizione è verificabile: se un testo trascritto è sbagliato puoi correggerlo e la correzione diventa memoria.",
};

/* ---------------- B3-06 / B3-07 — two collaborators working ---------------- */
export const COLLABORATORS = {
  ordinary: {
    text: "Sto analizzando il progetto. Ho affidato la revisione del codice e la verifica delle dipendenze a due collaboratori.",
    rows: [
      { title: "Revisione codice", state: "running" },
      { title: "Dipendenze", state: "done" },
    ],
    count: "2 collaboratori al lavoro",
    more: "Mostra attività",
  },
  expanded: [
    {
      name: "Revisione codice",
      role: "Collaboratore · revisione del codice",
      objective: "Rivedere il codice del progetto OI: correttezza, leggibilità, rischio regressione.",
      state: "running",
      started: "06:12",
      duration: "in esecuzione da 43 minuti",
      operations: [
        { label: "Lettura moduli sorgente", state: "executed" },
        { label: "Analisi diff delle ultime modifiche", state: "running" },
      ],
      results: [],
      verifications: [],
      impediments: [],
    },
    {
      name: "Dipendenze",
      role: "Collaboratore · verifica dipendenze",
      objective: "Verificare le dipendenze del progetto: vulnerabilità note, licenze, obsolescenza.",
      state: "done",
      started: "06:12",
      duration: "completato in 18 minuti",
      operations: [
        { label: "Analisi albero dipendenze", state: "executed" },
        { label: "Confronto con advisory note", state: "executed" },
        { label: "Verifica licenze", state: "executed" },
      ],
      results: ["Report dipendenze: 0 anomalie critiche, 2 avvisi minori"],
      verifications: ["Report riletto dopo la scrittura: OK"],
      impediments: [],
    },
  ],
  panelTitle: "Collaboratore · Revisione codice",
  panel: {
    objective: "Rivedere il codice del progetto OI: correttezza, leggibilità, rischio regressione.",
    state: "In esecuzione",
    started: "Oggi · 06:12",
    duration: "43 minuti",
    operations: [
      { label: "Lettura moduli sorgente", state: "executed", sub: "14 file letti" },
      { label: "Analisi diff delle ultime modifiche", state: "running", sub: "3 modifiche in analisi" },
    ],
    results: [],
    verifications: [],
    impediments: [],
    sessionNote: "Sessione operativa isolata: il collaboratore lavora nel proprio contesto; il risultato torna nella conversazione principale con provenienza e stato di verifica.",
  },
};

/* ---------------- B3-08 — autonomous activity during absence ---------------- */
export const WHILE_AWAY = {
  title: "Mentre eri via",
  range: "sabato 14:20 → oggi 08:05",
  items: [
    { icon: "checkdouble", text: "Analisi delle dipendenze completata — 0 anomalie critiche", time: "06:41", state: "verified", link: "Apri il report" },
    { icon: "doc", text: "Preventivo Gelateria aggiornato con la versione insegna a LED", time: "05:58", state: "verified", link: "Apri il documento" },
    { icon: "key", text: "Aggiornamento documento: in attesa della tua autorizzazione", time: "06:00", state: "authorization", link: "Vedi la richiesta" },
    { icon: "bell", text: "Promemoria creato per la chiamata di lunedì", time: "07:30", state: "executed", link: "Vedi il promemoria" },
  ],
  footer: "Puoi comprimere questo riepilogo: ogni elemento resta raggiungibile dalla conversazione principale.",
};

/* ---------------- B3-09 — RAG contextual reconstruction ---------------- */
export const RAG = {
  user: "Riprendiamo il preventivo della Gelateria: a che punto eravamo?",
  oi: "Ho recuperato il contesto del progetto Gelateria.",
  sourcesTitle: "Fonti consultate (4)",
  sources: [
    { icon: "history", title: "Conversazione del 12 dicembre", meta: "Discussa quantità e totale provvisorio" },
    { icon: "doc", title: "Preventivo aggiornato il 18 dicembre", meta: "Versione con insegna a LED · EUR 4.870,00" },
    { icon: "brain", title: "Preferenza di fatturazione salvata", meta: "Fatturazione a milestone, 30% all'accettazione" },
    { icon: "folder", title: "Nota del progetto Gelateria", meta: "Scadenza: giovedì · cliente: Gelateria S.r.l." },
  ],
  actions: {
    memoriesUsed: "Memorie usate",
    correct: "Correggi una memoria",
    remove: "Richiedi rimozione",
    exclude: "Escludi una fonte",
    excludeNote: "Richiede il supporto del runtime: non disponibile in questa anteprima.",
  },
  summary: "A che punto eravamo: quantità definitive confermate, manca solo il ricalcolo del totale con la versione insegna a LED. Il documento è aggiornato e verificato.",
};

/* ---------------- B3-10 — Oggi page ---------------- */
export const TODAY = {
  sections: [
    {
      id: "impegni", title: "Impegni in arrivo", items: [
        { time: "10:30", title: "Colloquio — Via Padova 64" },
        { time: "15:00", title: "Scadenza preventivo Gelateria" },
        { time: "18:00", title: "Chiamata studio Meucci" },
      ],
    },
    {
      id: "da-completare", title: "Attività da completare", items: [
        { title: "Rispondere alla mail del cliente", meta: "Entro le 12:00" },
        { title: "Preparare la scaletta del colloquio", meta: "Mezz'ora la sera prima" },
      ],
    },
    {
      id: "gestite", title: "Attività gestite da OI", items: [
        { title: "Analisi delle dipendenze", meta: "Completata · 06:41", state: "verified" },
        { title: "Preventivo Gelateria aggiornato", meta: "Verificato · 05:58", state: "verified" },
      ],
    },
    {
      id: "risultati", title: "Risultati disponibili", items: [
        { title: "Report analisi dipendenze", meta: "0 anomalie critiche · 2 avvisi minori", link: "Apri" },
        { title: "Preventivo cliente.md", meta: "Totale EUR 4.870,00", link: "Apri" },
      ],
    },
    {
      id: "autorizzazioni", title: "Richiedono la tua autorizzazione", items: [
        { title: "Aggiornamento documento «Preventivo cliente.md»", meta: "In attesa da 2 ore", state: "authorization" },
      ],
    },
    {
      id: "promemoria", title: "Promemoria", items: [
        { title: "Risposta al cliente entro le 12:00", meta: "Oggi" },
        { title: "Chiamata studio Meucci", meta: "Lunedì · 09:00" },
      ],
    },
    {
      id: "proposte", title: "Proposte", items: [
        { title: "Vuoi che prepari la scaletta del colloquio stasera?", meta: "Posso prepararla dal tuo CV e dalle note del progetto" },
      ],
    },
  ],
  quietNote: "Se non c'è nulla di nuovo, questa pagina resta semplice: nessuna statistica decorativa, nessun indicatore di produttività inventato.",
};

/* ---------------- B3-11 — delegated result + subsequent impediment ---------------- */
export const DELEGATION_IMPEDIMENT = {
  user: "Affida la revisione del codice a un collaboratore e fammi sapere quando è pronta.",
  delegation: {
    text: "Ho affidato la revisione del codice a un collaboratore. Ti aggiorno quando ha finito.",
    started: "06:12",
  },
  result: {
    icon: "checkdouble", text: "Revisione codice completata — nessun problema critico trovato", time: "07:03", state: "verified",
    detail: "7 file rivisti · 2 suggerimenti minori · nessuna regressione",
    artifact: { name: "Report revisione codice", kind: "markdown", type: "Documento Markdown", size: "2,1 kB", verified: "Verificato · riletto dopo la scrittura" },
  },
  impediment: {
    icon: "question", text: "Impedimento successivo: il ricalcolo del totale nel preventivo è andato in stato incerto", time: "07:40", state: "uncertain",
    detail: "L'operazione potrebbe essere già stata eseguita: non la ripeto da solo.",
  },
  oi: "Il risultato della revisione resta valido e verificato: è qui sotto con la sua provenienza. L'impedimento riguarda solo il passo successivo (ricalcolo del totale) e non invalida quanto già ottenuto. Quando vuoi, verifico lo stato del documento.",
};

/* ---------------- B3-12 — topics + resuming a previous topic ---------------- */
export const TOPICS = {
  groupToggle: "Raggruppa per argomento",
  chronologyLink: "Vedi la cronologia originale",
  topics: [
    {
      id: "gelateria", title: "Progetto Gelateria", resumed: true,
      items: [
        { sep: "14 dicembre 2026", items: [
          { kind: "user", text: "Riprendiamo il preventivo: quantità definitive." },
          { kind: "event", icon: "doc", text: "Preventivo aggiornato e verificato", time: "17:02", state: "verified" },
        ] },
        { sep: "Oggi", items: [
          { kind: "oi", text: "Torniamo al progetto Gelateria: il preventivo è pronto con la versione insegna a LED, totale EUR 4.870,00. Manca solo il tuo ok per l'invio." },
        ] },
      ],
    },
    {
      id: "settimana", title: "Organizzazione settimana", resumed: false,
      items: [
        { sep: "Lunedì 28 dicembre", items: [
          { kind: "user", text: "Organizziamo la settimana: colloquio lunedì, scadenza giovedì." },
          { kind: "oi", text: "Settimana divisa in tre blocchi: preparazione, incontro, chiusura. Promemoria creati per gli appuntamenti principali." },
        ] },
      ],
    },
  ],
  note: "Il raggruppamento per argomento è un'opzione: la cronologia originale resta sempre accessibile. Nessuna classificazione automatica può spostare o nascondere irreversibilmente i messaggi.",
};

/* ---------------- B3-13/14/15 — mobile ---------------- */
export const MOBILE_NAV = {
  groups: [
    { label: "OI", items: [
      { id: "oi", label: "OI", icon: "sparkle" },
      { id: "oggi", label: "Oggi", icon: "calendar" },
      { id: "attivita", label: "Attività", icon: "list" },
      { id: "progetti", label: "Progetti", icon: "folder" },
    ] },
    { label: "Spazio personale", items: [
      { id: "memoria", label: "Memoria", icon: "brain" },
      { id: "documenti", label: "Documenti", icon: "doc" },
      { id: "collaboratori", label: "Collaboratori", icon: "users" },
    ] },
    { label: "In corso", dynamic: true, items: [
      { id: "corso-1", label: "Analisi progetto Gelateria", meta: "In corso da 43 minuti", icon: "spin" },
      { id: "corso-2", label: "Aggiornamento preventivo", meta: "In attesa di autorizzazione", icon: "key" },
    ] },
  ],
  bottom: [
    { id: "connessioni", label: "Connessioni", icon: "plug" },
    { id: "dispositivi", label: "Dispositivi", icon: "phone" },
    { id: "impostazioni", label: "Impostazioni", icon: "settings" },
  ],
  emptyNote: "La sezione «In corso» scompare quando non ci sono attività reali in esecuzione.",
};

export const MOBILE_ACTIVITIES = {
  activities: [
    { title: "Analisi delle dipendenze", meta: "Completata · 06:41 · 0 anomalie critiche", state: "verified" },
    { title: "Preventivo Gelateria", meta: "Aggiornato · verificato · 05:58", state: "verified" },
    { title: "Analisi progetto Gelateria", meta: "In corso da 43 minuti · 2 collaboratori", state: "running" },
    { title: "Aggiornamento documento", meta: "In attesa della tua autorizzazione", state: "authorization" },
  ],
  collaborators: [
    { name: "Revisione codice", role: "Collaboratore", state: "running", meta: "In esecuzione da 43 minuti" },
    { name: "Dipendenze", role: "Collaboratore", state: "done", meta: "Completato in 18 minuti" },
  ],
};
