// WC02 — DETERMINISTIC BOOTSTRAP ENGINE (ALPHA-WC02, REV-G-001-81).
//
// Mode A of the Wizard Chat: a deterministic, conversation-shaped setup engine
// that works WITHOUT any LLM. It drives the first-run / settings re-configuration
// flow with predefined Italian messages, quick replies, contextual selectors and
// REAL environment checks, so a user can complete a meaningful configuration even
// when no model is available yet. When a model is later connected and verified
// (WC03/WC04), the SAME screen transitions to Mode B (agentic configuration); if
// the model fails, Mode A resumes. There is NEVER a mandatory model.
//
// FROZEN PRINCIPLES (REV-G-001-81 §2 ALPHA-WC02):
//   * NO SECOND IMPLEMENTATION. This module is the deterministic core the
//     dedicated session (WC03) and the full-screen UI (WC08) reuse. It does NOT
//     fork the cognitive runtime, the message broker or the IAM.
//   * PURE + DETERMINISTIC, no I/O inside the step machine. Environment facts
//     (working dir, detected model endpoint, configured-model presence) are
//     INJECTED via BootstrapEnvironment so the engine stays testable and the
//     host keeps sole authority over real checks.
//   * CONFIGURATION AUTHORITY CEILING. The engine only PROPOSES configuration;
//     it NEVER applies privileged changes, NEVER elevates authority, NEVER
//     disables audit, NEVER installs software or pairs a device by itself.
//     Applying is a separate, consent-gated, governed step (WC05/WC06).
//   * RESUMABLE. State serializes/deserializes so an interrupted setup resumes
//     exactly where it left off (fail-closed on corrupt/unknown state).
//   * GOVERNED-BY-DEFAULT. Nothing here weakens a gate; absent engine => the
//     production baseline is byte-identical (seam pattern; wiring is WC03/WC08).
//   * SECRET-FREE. No credentials, tokens, pairing keys or personal data leaves
//     the state; the environment carries only capability facts.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO constructor
// parameter properties. Pure ESM TypeScript. Adds NO new authority surface.

// ============================================================================
// TYPES
// ============================================================================

/** Schema version for resumable state. Bump on any incompatible shape change;
 *  restore() is fail-closed on an unknown version. */
export const WIZARD_BOOTSTRAP_VERSION = 1;

/** Ordered setup steps. WC02 implements welcome..recommended-setup; the last
 *  two are reserved seams that later tranches complete (WC06 permissions,
 *  WC07 restart). The engine NEVER advances past a step it cannot fully
 *  govern — it stops and reports, it does not fake progress. */
export type WizardStep =
  | "welcome"
  | "goals"
  | "profile"
  | "model-connect"
  | "recommended-setup"
  | "permissions-preview"
  | "completion";

/** Mode A = deterministic bootstrap (no LLM). Mode B = agentic configuration
 *  (model connected + verified). The transition is model-driven, never forced. */
export type WizardMode = "A" | "B";

/** How the user is expected to answer the current step. */
export type InputExpectation = "free-text" | "quick-reply" | "chip-select" | "none";

/** One user answer fed back into the engine. */
export interface WizardInput {
  /** Which channel the answer came from (free text, a quick reply, or chips). */
  kind: "free-text" | "quick-reply" | "chip-select";
  /** Raw text for free-text answers. */
  text?: string;
  /** Single label for quick-reply answers. */
  label?: string;
  /** Ordered labels for chip-select answers. */
  labels?: string[];
}

/** A quick reply / contextual selector option shown to the user. */
export interface QuickReply {
  label: string;
  /** Mark the recommended path (visual emphasis only; never auto-selected). */
  primary?: boolean;
}

/** A capability suggestion derived deterministically from the user's goals.
 *  This is a PROPOSAL: it is never applied without explicit consent (WC06). */
export interface FeatureSuggestion {
  id: string;
  title: string;
  description: string;
}

/** The resumable setup state. Serializable to JSON; restored fail-closed. */
export interface WizardSetupState {
  version: number;
  step: WizardStep;
  mode: WizardMode;
  /** First name only (never a full name / never stored beyond the session). */
  name: string;
  /** Selected goals (chip-select) and/or free-text goals. */
  goals: string[];
  /** Chosen profile label (changes guidance depth, NEVER privileges). */
  profile: string;
  /** What the user said about model availability. */
  modelChoice: string;
  /** Endpoint the user provided or the host detected (never a secret). */
  modelEndpoint: string;
  /** Model identifier selected/verified (set only after a real check). */
  model: string;
  /** True ONLY after a real connection check succeeded (WC04). Never assumed. */
  modelVerified: boolean;
  /** UI-BC06: authoritative-record re-entry flags (see BootstrapEnvironment). */
  reopening?: { model: boolean; folder: boolean };
  /** The user's decision on the proposed configuration (never auto-applied). */
  configDecision: "" | "apply" | "modify" | "later";
  /** Free-text change requests collected by the "modify" loop. Recorded
   *  deterministically; the feature-level editor is a WC05 tool concern. */
  modificationNotes: string[];
  /** Steps completed so far (for resumption + progress indicator). */
  completedSteps: WizardStep[];
  /** True once the deterministic bootstrap has a verified end state. */
  complete: boolean;
  /** Wall-clock stamps (ms epoch) for observability; injected, not read here. */
  startedAt: number;
  updatedAt: number;
}

/** Environment facts INJECTED by the host. The engine never performs I/O;
 *  the host owns real checks and passes results in. Fail-closed: an absent
 *  field means "unknown", which the engine treats as "not available". */
export interface BootstrapEnvironment {
  /** The working directory the user may later authorize (host-derived). */
  workingDir: string;
  /** Whether the working directory is reachable/writable (host-checked). */
  workingDirWritable: boolean;
  /** A model endpoint already configured in persistent settings (host-derived). */
  modelAlreadyConfigured: boolean;
  /** A loopback model endpoint the host detected (e.g. Ollama) — optional. */
  detectedEndpoint?: string;
  /** Whether a governed restart is currently possible (host-checked, WC07). */
  restartPossible: boolean;
  /** Current wall-clock (ms epoch), injected for determinism in tests. */
  now: number;
  /** UI-BC06 (REV-G-001-94 §7): authoritative-record re-entry flags. When a
   *  session starts over an installation that ALREADY carries governed state
   *  (model configured / folder authorized), the welcome step presents a
   *  contextual "Bentornato!" resume instead of re-asking the name. Clauses
   *  come ONLY from the real record (host-derived + applied ops). */
  reopening?: { model: boolean; folder: boolean };
}

/** One engine turn: the messages to render + the input it expects next. */
export interface WizardTurn {
  step: WizardStep;
  mode: WizardMode;
  /** Italian messages to display, in order. */
  messages: string[];
  /** Quick replies / selectors to show (empty when free text is expected). */
  quickReplies: QuickReply[];
  /** Chip options for multi-select goals (empty when not chip-select). */
  chipOptions: string[];
  /** Deterministic feature suggestions (recommended-setup step only; derived
   *  from goals + modification notes, never stored in state). */
  suggestions: FeatureSuggestion[];
  /** What the engine expects as the next user input. */
  expect: InputExpectation;
  /** Progress label for the indicator (e.g. "Passo 2 di 5"). */
  progress: string;
  /** True when the deterministic flow has reached a governed end state. */
  done: boolean;
  /** UI-BC01 (REV-G-001-94): the conversational intent the engine classified
   *  for this free-text turn (additive, render-only). */
  intent?: string;
  /** UI-BC01/BC06 (REV-G-001-97 §5): the name NORMALIZED AND ACCEPTED by the
   *  backend on a name-setup turn. The frontend records ONLY this value —
   *  never an independent second interpretation of the raw text. */
  name?: string;
  /** UI-BC01: true when an informational/clarification turn left the
   *  onboarding state UNCHANGED (the text was NOT consumed as an answer). */
  stateUnchanged?: boolean;
  /** Reason the engine stopped before a reserved step (never faked progress). */
  stopReason?: string;
  /** WC-BC09: in Mode B the model's conversational reply that DRIVES the
   *  conversation (rendered to the user). ABSENT in Mode A (the deterministic
   *  voice speaks) and when no model reply was produced. UNTRUSTED content:
   *  rendered as text only, never applied. */
  modelReply?: string;
  /** UI-W08 (REV-G-001-91): TRUE when this turn is a contextual RE-OPENING
   *  (a configuration already exists and the wizard presents "what do you want
   *  to change?" instead of the first-run welcome). The frontend MUST NOT re-run
   *  the completion sequence for a reopening turn (ABSENT/false otherwise —
   *  additive: existing consumers see the turn unchanged). */
  reopening?: boolean;
  /** UI-W06 (REV-G-001-91): the working directory the host proposes for this
   *  installation (the REAL injected environment fact — the frontend shows it
   *  as the folder the wizard can authorize; never a fabricated path). Set by
   *  the session on render; ABSENT for raw engine turns. Additive optional. */
  workingDir?: string;
  /** UI-W03 (REV-G-001-91): TRUE ONLY when the scoped verification record
   *  says a REAL inference round-trip succeeded for the CURRENTLY resolved
   *  provider + endpoint + model (set by the RPC layer from the gateway's
   *  verification record; ABSENT when unverified/never attempted/unscoped —
   *  the frontend omits the claim otherwise). Additive optional field. */
  modelInferenceVerified?: boolean;
  /** UI-W04/W08: the AUTHORITATIVE applied configuration (same shape as
   *  get_setup_status appliedConfiguration: { version, ops }), folded from the
   *  governed record. ABSENT/null when nothing is applied yet or the record is
   *  unreadable (fail-closed: never fabricated). Additive optional field. */
  appliedConfiguration?: { version: number; ops: Array<{ kind: string; target: string }> } | null;
}

// ============================================================================
// DETERMINISTIC CONTENT (Italian, predefined — the Mode A voice)
// ============================================================================

/** Goal suggestions (chip-select, multi). "Voglio prima esplorare" is the
 *  explicit escape hatch: it yields the reduced setup, never a dead end. */
export const GOAL_OPTIONS: readonly string[] = [
  "Organizzare il mio lavoro",
  "Aiutarmi a programmare",
  "Gestire documenti e informazioni",
  "Ricordarmi attività e scadenze",
  "Assistermi nella vita quotidiana",
  "Collaborare con altre persone",
  "Essere disponibile sui miei dispositivi",
  "Voglio prima esplorare",
];

/** Profile choices. A profile changes the DEPTH and EXAMPLES of guidance,
 *  NEVER privileges, identities or data isolation (REV-G-001-81 §3). */
export const PROFILE_OPTIONS: readonly string[] = [
  "Personale",
  "Famiglia e collaboratori",
  "Professionale e aziendale",
  "Non sono sicuro",
];

/** Model-availability answers. The last two keep the flow alive without a
 *  model: help and defer are first-class, not failures.
 *  UI-W03 (REV-G-001-91): natural, non-technical labels. The backend cannot
 *  know WHICH paths are really available before the user answers, so all five
 *  are always offered; the cloud option stays neutral (no availability claim).
 *  The reply labels ARE the dispatch ids: renaming here renames the ids, so
 *  the MODEL_*_CHOICE constants below stay in lockstep. */
export const MODEL_CONNECT_OPTIONS: readonly QuickReply[] = [
  { label: "Usa un modello su questo computer" },
  { label: "Collegati a un server della mia rete" },
  { label: "Collegati a un servizio cloud" },
  { label: "Aiutami a scegliere" },
  { label: "Continua senza modello", primary: true },
];

/** Sub-choices when the user asks for help with the model. The two path
 *  options MUST keep the exact MODEL_SERVER_CHOICE / MODEL_CLOUD_CHOICE
 *  labels (the advance machine dispatches on them). */
export const MODEL_HELP_OPTIONS: readonly QuickReply[] = [
  { label: "Guidami tu: installa un modello consigliato", primary: true },
  { label: "Collegati a un servizio cloud" },
  { label: "Collegati a un server della mia rete" },
];

/** Decision on the proposed configuration. "later" keeps it a proposal; the
 *  engine NEVER applies without an explicit "apply" (and apply itself is a
 *  governed, consent-gated step wired in WC06 — WC02 only records intent). */
export const CONFIG_DECISION_OPTIONS: readonly QuickReply[] = [
  { label: "Applica questa configurazione", primary: true },
  { label: "Voglio modificarla" },
  { label: "Deciderò più tardi" },
];

/** Endpoint examples shown as placeholders (never auto-sent). */
export const ENDPOINT_EXAMPLES: readonly string[] = [
  "http://127.0.0.1:11434",
  "http://192.168.1.50:8080",
];

// ============================================================================
// DETERMINISTIC GOAL -> FEATURE MAPPING (the Mode A recommendation core)
// ============================================================================

/** Canonical suggestion ids (stable; no double counting). */
const SUGGESTION_DEFS: Readonly<Record<string, { title: string; description: string }>> = {
  "projects-tasks": { title: "Progetti e attività", description: "Organizza compiti e scadenze in liste semplici." },
  "memory": { title: "Memoria", description: "Ricorda le tue preferenze e il contesto delle conversazioni." },
  "coding": { title: "Supporto alla programmazione", description: "Spiegazioni, esempi e revisione del codice." },
  "devices": { title: "Dispositivi", description: "Sincronizza OI su computer, telefono e tablet." },
  "sharing": { title: "Condivisione", description: "Condividi liste e promemoria con altre persone." },
  "notes": { title: "Note e appunti", description: "Scrivi, organizza e recupera le tue idee." },
};

/** Deterministic, pure mapping from goals to at most 4 feature suggestions.
 *  Mirrors the prototype's goalFeatures() but as a host-authoritative, tested
 *  function (the model NEVER invents availability — REV-G-001-81 §4). An empty
 *  or unmatched goal set yields the safe baseline (note + memory), never none. */
export function recommendedFeaturesFor(goals: readonly string[]): FeatureSuggestion[] {
  const joined = goals.join(" ").toLowerCase();
  const ids: string[] = [];
  const push = (id: string): void => { if (!ids.includes(id)) ids.push(id); };
  if (/lavoro|documenti|attività|scadenze|quotidiana/.test(joined)) { push("projects-tasks"); push("memory"); }
  if (/programmare|codice/.test(joined)) push("coding");
  if (/dispositivi/.test(joined)) push("devices");
  if (/collaborare/.test(joined)) push("sharing");
  if (/note|appunti|idee/.test(joined)) push("notes");
  if (ids.length === 0) { push("notes"); push("memory"); }
  return ids.slice(0, 4).map((id) => ({ id, title: SUGGESTION_DEFS[id].title, description: SUGGESTION_DEFS[id].description }));
}

// ============================================================================
// SESSION LIFECYCLE
// ============================================================================

/** Create a fresh deterministic bootstrap session (Mode A). Pure: the only
 *  external fact is the injected clock. Never reads the host or the network. */
export function createWizardSession(env: BootstrapEnvironment): WizardSetupState {
  return {
    version: WIZARD_BOOTSTRAP_VERSION,
    step: "welcome",
    // Additive only when present: a fresh installation's state shape stays
    // byte-identical to the pre-UI-BC06 contract (deep-equal witnesses).
    ...(env.reopening ? { reopening: env.reopening } : {}),
    mode: "A",
    name: "",
    goals: [],
    profile: "",
    modelChoice: "",
    modelEndpoint: "",
    model: "",
    modelVerified: false,
    configDecision: "",
    modificationNotes: [],
    completedSteps: [],
    complete: false,
    startedAt: env.now,
    updatedAt: env.now,
  };
}

// ============================================================================
// STEP RENDERING (what the current step shows)
// ============================================================================

const STEP_ORDER: readonly WizardStep[] = [
  "welcome", "model-connect", "goals", "profile", "recommended-setup",
];

function progressLabel(step: WizardStep): string {
  const i = STEP_ORDER.indexOf(step);
  return i < 0 ? "Configurazione" : `Passo ${i + 1} di ${STEP_ORDER.length}`;
}

function turnFor(step: WizardStep, state: WizardSetupState, env: BootstrapEnvironment, done: boolean, stopReason?: string): WizardTurn {
  return {
    step,
    mode: state.mode,
    messages: [],
    quickReplies: [],
    chipOptions: [],
    suggestions: [],
    expect: "none",
    progress: progressLabel(step),
    done,
    stopReason,
  };
}

/** Render the turn for the CURRENT step (used when no input is pending or to
 *  re-present a step). Pure: derived only from state + injected environment. */
export function renderStep(state: WizardSetupState, env: BootstrapEnvironment): WizardTurn {
  const t = turnFor(state.step, state, env, state.complete);
  switch (state.step) {
    case "welcome": {
      // UI-W01 (REV-G-001-91): on a FIRST run the frontend shows a personal
      // hero block (logo + intro + permission promise) above this question, so
      // the backend sends the question itself without duplicating the intro.
      // UI-BC06 (REV-G-001-94 §7): over an installation that ALREADY carries
      // governed state, the re-entry presents a contextual resume WITHOUT
      // re-asking the name (the name is deliberately session-scoped). The
      // clauses come ONLY from the real record: model configured (host-
      // derived persistent settings) and/or folder authorized (applied
      // governed ops). A fresh installation keeps the original question.
      const re = state.reopening;
      if (re && (re.model || re.folder)) {
        const clauses: string[] = [];
        if (re.model) clauses.push("il tuo modello è configurato");
        if (re.folder) clauses.push("hai già autorizzato una cartella di lavoro");
        // UI-BC07 (REV-G-001-97 §5): over a COMPLETE governed record the
        // re-entry is CONCLUSIVE — it answers the setup question instead of
        // re-opening it, reconciled with the real applied state. A partially
        // configured installation keeps the open question.
        if (re.model && re.folder) {
          t.messages = ["Bentornato!", "La configurazione è completata: " + clauses.join(" e ") + ". Cosa vuoi modificare?"];
        } else {
          t.messages = ["Bentornato!", clauses.join(" e ") + ". Cosa vuoi modificare?"];
        }
        t.expect = "free-text";
        return t;
      }
      t.messages = env.modelAlreadyConfigured
        ? ["Vedo che hai già un modello configurato. Possiamo riprendere da dove avevamo lasciato, oppure ricominciare con calma.", "Come posso chiamarti?"]
        : ["Come posso chiamarti?"];
      t.expect = "free-text";
      return t;
    }
    case "goals": {
      t.messages = ["Cosa vorresti che OI facesse per te?", "Puoi scegliere più opzioni, oppure scriverlo con parole tue."];
      t.chipOptions = [...GOAL_OPTIONS];
      t.expect = "chip-select";
      return t;
    }
    case "profile": {
      t.messages = ["Perfetto. Un'ultima domanda per capire come userai OI: quale profilo ti rappresenta di più?"];
      t.quickReplies = PROFILE_OPTIONS.map((label) => ({ label }));
      t.expect = "quick-reply";
      return t;
    }
    case "model-connect": {
      if (state.modelChoice === MODEL_HELP_CHOICE && state.modelEndpoint === "") {
        t.messages = ["Ti guido io. Hai tre strade:"];
        t.quickReplies = MODEL_HELP_OPTIONS.map((o) => ({ ...o }));
        t.expect = "quick-reply";
        return t;
      }
      if (isModelPathChoice(state.modelChoice) && state.modelEndpoint === "") {
        t.messages = [
          "Dimmi dove si trova: puoi incollare l'indirizzo del server (per esempio http://127.0.0.1:11434), oppure usare quello suggerito.",
          "Nessun indirizzo viene inviato da nessuna parte in questa fase: la verifica vera arriva dopo.",
        ];
        t.expect = "free-text";
        return t;
      }
      t.messages = [
        "Ora parliamo del «cervello» di OI: il modello di intelligenza artificiale.",
        env.modelAlreadyConfigured
          ? "Hai già un modello configurato. Vuoi continuarne le impostazioni o cambiarne?"
          : "Hai già un modello di intelligenza artificiale disponibile?",
      ];
      t.quickReplies = MODEL_CONNECT_OPTIONS.map((o) => ({ ...o }));
      t.expect = "quick-reply";
      return t;
    }
    case "recommended-setup": {
      if (state.complete) {
        // UI-W07 (REV-G-001-91): natural completion-surface copy, no internal
        // jargon ("governata", "persistenza", "revoca", "modulo"). The actual
        // apply/verification is performed by the governed flow (WC06) that the
        // frontend drives through propose -> preview -> apply.
        t.messages = state.configDecision === "apply"
          ? ["Perfetto. Ho registrato la tua scelta: adesso ti mostro in dettaglio cosa cambierà e, dopo la tua conferma, applico le impostazioni."]
          : ["Va bene: la tua configurazione resta salvata come proposta. Quando vorrai, potrai attivarla con calma."];
        t.expect = "none";
        t.done = true;
        return t;
      }
      if (state.configDecision === "modify") {
        t.messages = ["Certo! Dimmi cosa vuoi cambiare: aggiungi, rimuovi o descrivi a parole tue. Aggiornerò la proposta e te la mostrerò di nuovo per la conferma."];
        t.expect = "free-text";
        return t;
      }
      const minimal = state.configDecision === "" && state.goals.includes("Voglio prima esplorare");
      t.messages = minimal
        ? ["Configurazione guidata (senza modello): ti mostro cosa posso fare subito.", "Anche senza modello puoi usare le funzioni guidate: note, attività e promemoria. Quando vorrai, potremo aggiungere il modello."]
        : [`In base a ciò che mi hai raccontato${state.name ? ", " + state.name : ""}, ecco cosa ti consiglio di attivare. Puoi modificarla in ogni momento: nulla viene applicato senza tua conferma.`];
      t.quickReplies = CONFIG_DECISION_OPTIONS.map((o) => ({ ...o }));
      t.suggestions = recommendedFeaturesFor([...state.goals, ...state.modificationNotes]);
      t.expect = "quick-reply";
      return t;
    }
    case "permissions-preview": {
      // Reserved seam (WC06). The engine NEVER fakes a permission grant.
      // UI-W07: natural copy; the reserved seam below still never fakes a grant.
      t.messages = ["La configurazione di base è pronta. Il passo successivo — la conferma di cosa viene attivato e applicato — è guidato dal sistema."];
      t.expect = "none";
      t.done = true;
      t.stopReason = "permissions-preview è una seam WC06: il motore WC02 si ferma qui invece di fingere un consenso.";
      return t;
    }
    case "completion": {
      // Reserved seam (WC07). A governed restart requires a real restart check.
      t.messages = ["La configurazione è terminata."];
      t.expect = "none";
      t.done = true;
      t.stopReason = env.restartPossible
        ? "completion è una seam WC07: il riavvio governato richiede una verifica reale di riavvio (WC07)."
        : "completion è una seam WC07: il riavvio non è possibile ora (verifica WC07).";
      return t;
    }
  }
}

// ============================================================================
// MODEL-CHOICE CONSTANTS (canonical; must match MODEL_CONNECT_OPTIONS labels)
// ============================================================================

export const MODEL_LOCAL_CHOICE = "Usa un modello su questo computer";
export const MODEL_SERVER_CHOICE = "Collegati a un server della mia rete";
export const MODEL_CLOUD_CHOICE = "Collegati a un servizio cloud";
export const MODEL_HELP_CHOICE = "Aiutami a scegliere";
export const MODEL_DEFER_CHOICE = "Continua senza modello";
export const MODEL_GUIDED_LOCAL_CHOICE = "Locale (guidata)";

/** True for the three concrete "I have a model somewhere" answers. */
export function isModelPathChoice(choice: string): boolean {
  return choice === MODEL_LOCAL_CHOICE || choice === MODEL_SERVER_CHOICE || choice === MODEL_CLOUD_CHOICE;
}

/** Minimal endpoint shape check (http/https URL). Pure + deterministic. The
 *  engine NEVER fetches here; it only records what the user typed. */
export function isValidEndpoint(value: string): boolean {
  const v = value.trim();
  if (v === "") return false;
  return /^https?:\/\/[^\s]+$/i.test(v);
}

// ============================================================================
// STATE ADVANCEMENT (the deterministic state machine)
// ============================================================================

/** Result of feeding one user input to the engine. `rejected:true` means the
 *  input did not match the current step: the state is UNCHANGED (fail-closed)
 *  and `turn` re-presents the step with a clarifying notice. */
export interface AdvanceResult {
  state: WizardSetupState;
  turn: WizardTurn;
  rejected: boolean;
}

function patchState(state: WizardSetupState, changes: Partial<WizardSetupState>, env: BootstrapEnvironment): WizardSetupState {
  return { ...state, ...changes, updatedAt: env.now };
}

/** Fail-closed re-presentation: re-show the current step with `notice`
 *  prepended. The state is NOT mutated by a rejection. */
function reject(state: WizardSetupState, env: BootstrapEnvironment, notice: string): WizardTurn {
  const t = renderStep(state, env);
  t.messages = [notice, ...t.messages];
  return t;
}

function advance(state: WizardSetupState, next: WizardSetupState, env: BootstrapEnvironment): AdvanceResult {
  return { state: next, turn: renderStep(next, env), rejected: false };
}

function refuse(state: WizardSetupState, env: BootstrapEnvironment, notice: string): AdvanceResult {
  return { state, turn: reject(state, env, notice), rejected: true };
}

/** Feed one user input to the deterministic bootstrap.
 *  - input === null => (re)present the current step (state untouched).
 *  - input present  => validate against the step; on success advance the
 *    machine, on mismatch refuse (fail-closed, state untouched, notice shown).
 *  The engine NEVER applies configuration, NEVER elevates authority and NEVER
 *  fakes progress past a reserved seam (permissions-preview / completion). */
/** UI-BC01 (REV-G-001-94): conversational-intent classification. GENERAL
 *  morphology only (interrogative forms, naming forms, change-of-choice
 *  forms) — NO regexes dedicated to particular witness sentences. An
 *  informational or clarification turn must leave the onboarding state
 *  UNCHANGED: free text never mutates state by itself; the model may
 *  propose a structured transition, the backend validates it. */
export type ConversationalIntent =
  | "informational"
  | "clarification"
  | "name-setup"
  | "config-request"
  | "answer";

export function classifyIntent(text: string): ConversationalIntent {
  const t = text.trim().toLowerCase();
  if (t === "") return "answer";
  if (/(mi chiamo|chiamami|il mio nome (è|e) |preferisco che tu mi chiam|chiamati come)/.test(t)) return "name-setup";
  if (/(vorrei|voglio|potresti|puoi).{0,40}(cambiare|cambia|scegliere|scegli).{0,40}(modello|endpoint|provider|server)/.test(t)) return "config-request";
  if (/(cosa intendi|spiega meglio|non ho capito|puoi ripetere|dimeglio|ripeti per favore)/.test(t)) return "clarification";
  if (t.endsWith("?") || /(^|\s)(perché|perco|come funziona|come ti chiami|qual è|quali|cosa|chi|dove|quando|come|che differenza|spiega|dimmi|racconta|mi spieghi|puoi darmi|esisti)/.test(t)) return "informational";
  return "answer";
}

/** Extract the first name from a general naming form (UI-BC01). */
export function extractName(text: string): string {
  const m = /(mi chiamo|chiamami|il mio nome (?:è|e)|preferisco che tu mi chiami)\s+(.+?)[.!?]?\s*$/i.exec(text.trim());
  if (!m) return "";
  const raw = m[2].trim();
  if (raw === "") return "";
  return raw.split(/\s+/)[0];
}

/** UI-BC02 (REV-G-001-94): the completion card derives from the CAPABILITY
 *  REGISTRY and the CONSUMED runtime state — never from the restart request
 *  acceptance alone. Each row states what is ACTUALLY true. */
export interface CompletionRow {
  key: string;
  userText: string;
  satisfied: boolean;
}
export interface CompletionInput {
  modelSelected: boolean;
  serverReachable: boolean | null;
  inferenceVerified: boolean | null;
  capabilities: Array<{ id: string; suggested: boolean; verified: boolean }>;
  workingDirAuthorized: boolean;
}
export function completionProjection(input: CompletionInput): CompletionRow[] {
  const rows: CompletionRow[] = [
    { key: "model", userText: "Modello configurato", satisfied: input.modelSelected },
    { key: "server", userText: "Server raggiungibile", satisfied: input.serverReachable === true },
    { key: "inference", userText: "Modello operativo", satisfied: input.inferenceVerified === true },
  ];
  for (const c of input.capabilities) {
    rows.push({
      key: "cap:" + c.id,
      userText: c.verified ? "Disponibile" : "Consigliata, da configurare",
      satisfied: c.verified === true,
    });
  }
  rows.push({ key: "workdir", userText: "Cartella autorizzata", satisfied: input.workingDirAuthorized === true });
  return rows;
}

/** The completion headline: "Tutto pronto!" ONLY when every required row is
 *  satisfied by REAL state; otherwise an explicit limitations line (never a
 *  fabricated completion, never based on restart acceptance alone). */
export function completionSummary(rows: CompletionRow[]): { ready: boolean; headline: string; limitations: string[] } {
  const required = rows.filter((r) => ["model", "server", "inference", "workdir"].includes(r.key));
  const missing = required.filter((r) => !r.satisfied);
  const optionalMissing = rows.filter((r) => !["model", "server", "inference", "workdir"].includes(r.key) && !r.satisfied);
  if (missing.length === 0 && optionalMissing.length === 0) {
    return { ready: true, headline: "Tutto pronto!", limitations: [] };
  }
  if (missing.length === 0) {
    return { ready: true, headline: "Tutto pronto!", limitations: optionalMissing.map((r) => r.userText + ": consigliata, da configurare") };
  }
  return { ready: false, headline: "Configurazione quasi completa", limitations: missing.map((r) => r.userText) };
}

export function advanceWizard(
  state: WizardSetupState,
  input: WizardInput | null,
  env: BootstrapEnvironment,
): AdvanceResult {
  if (input === null) {
    return { state, turn: renderStep(state, env), rejected: false };
  }

  // UI-BC01 (REV-G-001-94): conversational intents that must NOT mutate the
  // onboarding state by consuming free text. An informational or
  // clarification turn leaves state UNCHANGED (the model answers in Mode B);
  // a change-of-choice request opens the relevant configuration contextually;
  // a naming form sets the name explicitly. Everything else keeps the
  // field-answer consumption below.
  if (input.kind === "free-text") {
    const intent = classifyIntent(input.text ?? "");
    if (intent === "informational" || intent === "clarification") {
      const turn = renderStep(state, env);
      return { state, turn: { ...turn, intent, stateUnchanged: true }, rejected: false };
    }
    if (intent === "config-request" && state.step !== "model-connect") {
      const next = patchState(state, { step: "model-connect" }, env);
      return { state: next, turn: { ...renderStep(next, env), intent }, rejected: false };
    }
    if (intent === "name-setup" && state.step === "welcome") {
      const name = extractName(input.text ?? "");
      if (name !== "") {
        const r = advance(state, patchState(state, {
          name,
          completedSteps: [...state.completedSteps, "welcome"],
          step: "model-connect",
        }, env), env);
        return { ...r, turn: { ...r.turn, intent, name } };
      }
    }
  }

  switch (state.step) {
    case "welcome": {
      if (input.kind !== "free-text") return refuse(state, env, "Per iniziare dimmi come ti chiami.");
      const name = (input.text ?? "").trim().split(/\s+/)[0] ?? "";
      if (name === "") return refuse(state, env, "Non ho capito il nome. Puoi scriverlo?");
      const r = advance(state, patchState(state, {
        name,
        completedSteps: [...state.completedSteps, "welcome"],
        step: "model-connect",
      }, env), env);
      return { ...r, turn: { ...r.turn, name } };
    }
    case "goals": {
      let goals: string[] = [];
      if (input.kind === "chip-select") {
        goals = (input.labels ?? []).map((g) => g.trim()).filter((g) => g !== "");
      } else if (input.kind === "free-text") {
        const t = (input.text ?? "").trim();
        goals = t === "" ? [] : [t];
      } else {
        return refuse(state, env, "Scegli uno o più obiettivi, oppure scrivili con le tue parole.");
      }
      goals = [...new Set(goals)];
      if (goals.length === 0) return refuse(state, env, "Non ho capito gli obiettivi. Puoi sceglierli o scriverli?");
      return advance(state, patchState(state, {
        goals,
        completedSteps: [...state.completedSteps, "goals"],
        step: "profile",
      }, env), env);
    }
    case "profile": {
      if (input.kind !== "quick-reply") return refuse(state, env, "Scegli un profilo tra le opzioni.");
      const label = (input.label ?? "").trim();
      if (!PROFILE_OPTIONS.includes(label)) return refuse(state, env, "Profilo non riconosciuto. Scegli tra le opzioni.");
      return advance(state, patchState(state, {
        profile: label,
        completedSteps: [...state.completedSteps, "profile"],
        step: "recommended-setup",
      }, env), env);
    }
    case "model-connect": {
      // Sub-step: guided help selection.
      if (state.modelChoice === MODEL_HELP_CHOICE && state.modelEndpoint === "") {
        if (input.kind !== "quick-reply") return refuse(state, env, "Scegli un'opzione.");
        const label = (input.label ?? "").trim();
        if (label === "Guidami tu: installa un modello consigliato") {
          // Guided local install is a PROPOSAL; the real install/verify is WC04.
          return advance(state, patchState(state, {
            modelChoice: MODEL_GUIDED_LOCAL_CHOICE,
            model: "modello-consigliato",
            completedSteps: [...state.completedSteps, "model-connect"],
            step: "recommended-setup",
          }, env), env);
        }
        if (label === MODEL_CLOUD_CHOICE || label === MODEL_SERVER_CHOICE) {
          return advance(state, patchState(state, { modelChoice: label }, env), env); // -> endpoint sub-step
        }
        return refuse(state, env, "Scegli un'opzione.");
      }
      // Sub-step: endpoint entry (a concrete path was chosen, no endpoint yet).
      if (isModelPathChoice(state.modelChoice) && state.modelEndpoint === "") {
        if (input.kind !== "free-text") return refuse(state, env, "Incolla l'indirizzo del modello.");
        const ep = (input.text ?? "").trim();
        if (!isValidEndpoint(ep)) return refuse(state, env, "Indirizzo non valido. Esempio: http://127.0.0.1:11434");
        // The engine RECORDS the endpoint only; real detection/verification is
        // WC04. The model stays UNVERIFIED, so the session remains Mode A.
        return advance(state, patchState(state, {
          modelEndpoint: ep,
          completedSteps: [...state.completedSteps, "model-connect"],
          step: "recommended-setup",
        }, env), env);
      }
      // Main question.
      if (input.kind !== "quick-reply") return refuse(state, env, "Scegli un'opzione.");
      const label = (input.label ?? "").trim();
      if (label === MODEL_DEFER_CHOICE) {
        // The model was deferred; continue the conversation flow (goals, then
        // profile) instead of jumping to the configuration summary.
        return advance(state, patchState(state, {
          modelChoice: MODEL_DEFER_CHOICE,
          completedSteps: [...state.completedSteps, "model-connect"],
          step: "goals",
        }, env), env);
      }
      if (isModelPathChoice(label)) {
        return advance(state, patchState(state, { modelChoice: label }, env), env); // -> endpoint sub-step
      }
      if (label === MODEL_HELP_CHOICE) {
        return advance(state, patchState(state, { modelChoice: MODEL_HELP_CHOICE }, env), env); // -> guided sub-step
      }
      return refuse(state, env, "Opzione non riconosciuta. Scegli tra le opzioni.");
    }
    case "recommended-setup": {
      // Modify loop: collect a free-text change request, then re-propose.
      if (state.configDecision === "modify") {
        if (input.kind !== "free-text") return refuse(state, env, "Descrivi con parole tue cosa vuoi cambiare.");
        const note = (input.text ?? "").trim();
        if (note === "") return refuse(state, env, "Non ho capito la modifica. Puoi descriverla?");
        return advance(state, patchState(state, {
          modificationNotes: [...state.modificationNotes, note],
          configDecision: "",
        }, env), env);
      }
      if (input.kind !== "quick-reply") return refuse(state, env, "Scegli un'opzione.");
      const label = (input.label ?? "").trim();
      if (label === "Applica questa configurazione") {
        // WC02 RECORDS the intent only. The governed apply (consent +
        // persistence + revocation) is WC06; this module NEVER applies.
        return advance(state, patchState(state, {
          configDecision: "apply",
          completedSteps: [...state.completedSteps, "recommended-setup"],
          complete: true,
        }, env), env);
      }
      if (label === "Deciderò più tardi") {
        return advance(state, patchState(state, {
          configDecision: "later",
          completedSteps: [...state.completedSteps, "recommended-setup"],
          complete: true,
        }, env), env);
      }
      if (label === "Voglio modificarla") {
        return advance(state, patchState(state, { configDecision: "modify" }, env), env);
      }
      return refuse(state, env, "Scegli un'opzione.");
    }
    case "permissions-preview":
    case "completion":
      // Reserved seams (WC06/WC07). The engine never advances past them on its
      // own; renderStep reports the stop reason. No state change here.
      return { state, turn: renderStep(state, env), rejected: false };
  }
}

// ============================================================================
// RESUMABILITY (fail-closed serialize / restore)
// ============================================================================

/** The full set of valid steps (including the reserved seams). */
const VALID_STEPS: readonly WizardStep[] = [
  "welcome", "goals", "profile", "model-connect", "recommended-setup",
  "permissions-preview", "completion",
];

const VALID_CONFIG_DECISIONS: readonly string[] = ["", "apply", "modify", "later"];

function isStringArray(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** Runtime shape validation for a restored state. Fail-closed: ANY anomaly
 *  (wrong version, malformed field, unknown step/decision) rejects the whole
 *  state — the engine never resumes from a corrupt or foreign payload. */
function isValidState(x: unknown): x is WizardSetupState {
  if (typeof x !== "object" || x === null) return false;
  const s = x as Record<string, unknown>;
  if (s.version !== WIZARD_BOOTSTRAP_VERSION) return false;
  if (typeof s.step !== "string" || !VALID_STEPS.includes(s.step as WizardStep)) return false;
  if (s.mode !== "A" && s.mode !== "B") return false;
  if (typeof s.name !== "string") return false;
  if (!isStringArray(s.goals)) return false;
  if (typeof s.profile !== "string") return false;
  if (typeof s.modelChoice !== "string") return false;
  if (typeof s.modelEndpoint !== "string") return false;
  if (typeof s.model !== "string") return false;
  if (typeof s.modelVerified !== "boolean") return false;
  if (typeof s.configDecision !== "string" || !VALID_CONFIG_DECISIONS.includes(s.configDecision)) return false;
  if (!isStringArray(s.modificationNotes)) return false;
  if (!Array.isArray(s.completedSteps) || !s.completedSteps.every((st) => typeof st === "string" && VALID_STEPS.includes(st as WizardStep))) return false;
  if (typeof s.complete !== "boolean") return false;
  if (typeof s.startedAt !== "number" || !Number.isFinite(s.startedAt)) return false;
  if (typeof s.updatedAt !== "number" || !Number.isFinite(s.updatedAt)) return false;
  return true;
}

/** Serialize a state to a JSON string for resumption. Pure. */
export function serializeWizard(state: WizardSetupState): string {
  return JSON.stringify(state);
}

/** Restore a previously serialized state. FAIL-CLOSED: returns null on any
 *  corruption, unknown schema version or shape anomaly. The caller (WC03
 *  session) decides what to do with a null (typically: start a fresh session);
 *  the engine NEVER silently resumes from a bad payload. */
export function restoreWizard(serialized: string): WizardSetupState | null {
  if (typeof serialized !== "string" || serialized === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (!isValidState(parsed)) return null;
  return parsed;
}
