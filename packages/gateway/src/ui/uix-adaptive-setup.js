/* OI-UI-002 — guided initial configuration (REV-CONT-M01-04).

   Conversational guided setup: «Come vuoi chiamarmi?» -> name;
   «Preferisci risposta a voce o testo?» -> channel. Every choice
   corresponds to a REALLY available capacity (the capability registry
   is an input; an unavailable capacity is reported honestly and the
   choice falls back). The expert can SKIP the procedure at any step
   and reach the manual configuration. The applied configuration is
   confirmed at the end.

   The deterministic configuration works WITHOUT a model available:
   this module is a PURE state machine (no I/O, no DOM, no clock, no
   randomness) — the same input always produces the same turns. It is
   the deterministic seam of the existing Wizard work (wizard-chat /
   WizardService): when the backend is reachable the governed wizard
   drives; when it is not, this deterministic flow keeps the setup
   usable. The Wizard work is PRESERVED (no file of it is modified).

   State: { mode: "guided"|"manual"|"done", step, name, channel,
   style, preset, applied, history[] } — every transition returns the
   NEXT turn descriptor; invalid input re-asks with a hint (never
   silently accepts). */

import { normalizePreferences, describePreferences, defaultPreferences } from "./uix-adaptive-prefs.js";

export const SETUP_VERSION = 1;

/* Ordered guided steps (mirrors the wizard spirit, adapted to the
   first-use experience: NO self-classification of skills). */
export const SETUP_STEPS = Object.freeze(["welcome", "name", "channel", "style", "preset", "confirm"]);

/* Honest capability registry (default): text always available; voice
   only when the runtime declares TTS available. The prototype and the
   real integration pass their own registry; an unknown capacity is
   treated as NOT available (fail-closed honesty). */
export const DEFAULT_CAPABILITIES = Object.freeze({
  text: Object.freeze({ label: "Risposta testuale", state: "available" }),
  voice: Object.freeze({ label: "Risposta a voce", state: "configurable" }),
});

const CAPACITY_STATES = Object.freeze(["available", "configurable", "authorization", "unavailable"]);

function capState(registry, id) {
  const c = registry && typeof registry === "object" ? registry[id] : null;
  return c && CAPACITY_STATES.includes(c.state) ? c.state : "unavailable";
}

function turn(step, fields) {
  return Object.freeze({ step, ...fields });
}

/* Create a setup session. `options`: { capabilities, prefs, name? }. */
export function createSetupSession(options = {}) {
  const capabilities = options.capabilities && typeof options.capabilities === "object"
    ? options.capabilities : DEFAULT_CAPABILITIES;
  const prefs = normalizePreferences(options.prefs || defaultPreferences());
  const state = {
    version: SETUP_VERSION,
    mode: "guided",
    step: "welcome",
    name: "",
    channel: "text",
    style: "sintetico",
    preset: prefs.preset,
    applied: null,
    history: [],
  };
  return state;
}

/* The turn descriptor for the current state (pure: same state -> same
   descriptor, byte-identical). */
export function currentTurn(state, options = {}) {
  const capabilities = options.capabilities && typeof options.capabilities === "object"
    ? options.capabilities : DEFAULT_CAPABILITIES;
  const idx = SETUP_STEPS.indexOf(state.step);
  const progress = "Passo " + (idx + 1) + " di " + SETUP_STEPS.length;
  switch (state.step) {
    case "welcome":
      return turn("welcome", {
        progress,
        question: "Ciao, sono OI. Possiamo iniziare insieme con due domande rapide, oppure saltare e configurare tutto dopo.",
        note: "Nessuna domanda sulle tue competenze: scelgo io il livello di partenza e lo cambi quando vuoi.",
        choices: [
          { id: "guided", label: "Iniziamo insieme" },
          { id: "skip", label: "Salta — configurazione manuale" },
        ],
        freeText: false,
        skippable: true,
      });
    case "name":
      return turn("name", {
        progress,
        question: "Come vuoi chiamarmi? Cioè: come vuoi che ti chiami.",
        note: "Puoi cambiarlo in ogni momento dalle impostazioni.",
        choices: [],
        freeText: true,
        skippable: true,
      });
    case "channel": {
      const voiceState = capState(capabilities, "voice");
      const choices = [{ id: "text", label: "Testo", capability: "text" }];
      if (voiceState === "available") choices.push({ id: "voice", label: "Voce", capability: "voice" });
      return turn("channel", {
        progress,
        question: "Preferisci risposta a voce o testo?",
        note: voiceState === "available"
          ? "Entrambe le capacità sono disponibili ora."
          : "La voce è da configurare (Text-to-Speech non ancora attivo): ora rispondo per testo e ti avviso quando sarà disponibile.",
        choices,
        freeText: false,
        skippable: true,
      });
    }
    case "style":
      return turn("style", {
        progress,
        question: "Che stile preferisci per le risposte?",
        note: "Non e un test: non valuto le tue competenze. E solo il punto di partenza.",
        choices: [
          { id: "sintetico", label: "Sintetico — dritto al risultato" },
          { id: "dettagliato", label: "Dettagliato — con fonti e passaggi" },
        ],
        freeText: false,
        skippable: true,
      });
    case "preset":
      return turn("preset", {
        progress,
        question: "Con che profondità di default?",
        note: "Ogni funzionalita autorizzata resta raggiungibile a ogni livello: il livello non e un'autorizzazione.",
        choices: [
          { id: "essenziale", label: "Essenziale — risultato e azioni principali" },
          { id: "avanzato", label: "Avanzato — anche fonti e operazioni" },
          { id: "sviluppatore", label: "Sviluppatore — dettagli e diagnostica autorizzata" },
        ],
        freeText: false,
        skippable: true,
      });
    case "confirm": {
      const lines = describePreferences(normalizePreferences({ preset: state.preset }));
      return turn("confirm", {
        progress,
        question: "Ecco cosa ho applicato:",
        note: null,
        applied: Object.freeze({
          name: state.name,
          channel: state.channel,
          style: state.style,
          preset: state.preset,
          configuration: Object.freeze(lines),
        }),
        choices: [
          { id: "confirm", label: "Conferma" },
          { id: "modify", label: "Modifica" },
        ],
        freeText: false,
        skippable: false,
      });
    }
    default:
      return turn(state.step, { progress, question: "", choices: [], freeText: false, skippable: false });
  }
}

/* Apply an answer. `answer`: { choice?: id, text?: string }.
   Returns the NEW state (immutable: the input state is not mutated).
   Invalid input re-asks the same step with a hint (deterministic). */
export function answer(state, answer, options = {}) {
  const capabilities = options.capabilities && typeof options.capabilities === "object"
    ? options.capabilities : DEFAULT_CAPABILITIES;
  if (!state || state.mode !== "guided") return state;
  const next = { ...state, history: [...state.history, state.step] };
  const choice = answer && typeof answer.choice === "string" ? answer.choice : null;
  const text = answer && typeof answer.text === "string" ? answer.text.trim() : "";
  switch (state.step) {
    case "welcome":
      if (choice === "skip") return skipToManual(state);
      if (choice === "guided") { next.step = "name"; return next; }
      return withHint(state, "Scegli «Iniziamo insieme» oppure «Salta».");
    case "name":
      if (!text) return withHint(state, "Scrivi il nome come vuoi essere chiamato (massimo 40 caratteri).");
      if (text.length > 40) return withHint(state, "Il nome è troppo lungo: massimo 40 caratteri.");
      next.name = text;
      next.step = "channel";
      return next;
    case "channel": {
      if (choice === "text") { next.channel = "text"; next.step = "style"; return next; }
      if (choice === "voice") {
        /* the choice must correspond to a REALLY available capacity */
        if (capState(capabilities, "voice") === "available") { next.channel = "voice"; next.step = "style"; return next; }
        /* honest fallback: voice not available now -> text, announced */
        next.channel = "text";
        next.voiceFallback = true;
        next.step = "style";
        return next;
      }
      return withHint(state, "Scegli «Testo» oppure «Voce».");
    }
    case "style":
      if (choice === "sintetico" || choice === "dettagliato") { next.style = choice; next.step = "preset"; return next; }
      return withHint(state, "Scegli «Sintetico» oppure «Dettagliato».");
    case "preset":
      if (choice === "essenziale" || choice === "avanzato" || choice === "sviluppatore") {
        next.preset = choice;
        next.step = "confirm";
        return next;
      }
      return withHint(state, "Scegli uno dei tre livelli di presentazione.");
    case "confirm":
      if (choice === "confirm") { next.mode = "done"; next.applied = currentTurn(state, { capabilities }).applied; return next; }
      if (choice === "modify") { next.step = "name"; return next; }
      return withHint(state, "Conferma la configurazione oppure scegli «Modifica».");
    default:
      return state;
  }
}

function withHint(state, hint) {
  return { ...state, hint };
}

/* Expert skip: straight to the manual configuration (UX15). The
   configuration is NOT applied: the manual path owns it. */
export function skipToManual(state) {
  return { ...state, mode: "manual", step: "manual", hint: null };
}

/* The manual configuration path descriptor (deterministic). */
export function manualConfiguration() {
  return Object.freeze({
    mode: "manual",
    title: "Configurazione manuale",
    note: "Ogni voce corrisponde a una capacita realmente disponibile; le non disponibili sono segnalate onestamente.",
    sections: Object.freeze([
      Object.freeze({ id: "identity", title: "Nome e saluto", fields: Object.freeze(["name"]) }),
      Object.freeze({ id: "channel", title: "Canale di risposta", fields: Object.freeze(["text", "voice"]) }),
      Object.freeze({ id: "presentation", title: "Livello di presentazione e override granulari", fields: Object.freeze(["preset", "operations", "sources", "code", "collaborators", "diagnostics", "performance"]) }),
    ]),
  });
}
