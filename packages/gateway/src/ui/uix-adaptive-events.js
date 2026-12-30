/* OI-UI-002 — intelligent contextual expansion (REV-CONT-M01-04).

   INDEPENDENTLY of the preset, some events require more evidence:
   - ordinary successful operation   -> compact
   - long processing                 -> perceptible progress
   - authorization request           -> ALWAYS explicit
   - uncertain effect               -> ALWAYS evident
   - partial result                 -> succeeded and missing kept distinct
   - recovered error                 -> discreet recap
   - blocking error                  -> explanation and available actions

   AESTHETIC PREFERENCES CAN NEVER SUPPRESS the information needed for
   an informed decision: for the decision-critical classes the FLOOR
   wins over any preset/override; preferences can only ADD detail.

   PURE + DETERMINISTIC: no DOM, no I/O, no clock. */

/* The seven event classes of the specification. */
export const EVENT_CLASSES = Object.freeze([
  "ordinary-success",
  "long-processing",
  "authorization-request",
  "uncertain-effect",
  "partial-result",
  "recovered-error",
  "blocking-error",
]);

/* Floor semantics per class. `floor` is the minimum presentation the
   class demands; `suppressible` marks whether aesthetic preferences
   may lower it (only ordinary-success and long-processing DETAIL may,
   never the decision-critical floors). */
export const EVENT_FLOORS = Object.freeze({
  "ordinary-success": Object.freeze({
    floor: "compact",
    suppressible: true,
    requiredFields: Object.freeze([]),
    rationale: "Operazione ordinaria riuscita: compatta, una riga espandibile con un'azione esplicita.",
  }),
  "long-processing": Object.freeze({
    floor: "perceptible-progress",
    suppressible: true,
    requiredFields: Object.freeze(["progress", "elapsed"]),
    rationale: "Elaborazione lunga: avanzamento percepibile sempre; il livello di dettaglio dipende dalle preferenze.",
  }),
  "authorization-request": Object.freeze({
    floor: "explicit-always",
    suppressible: false,
    requiredFields: Object.freeze(["what", "why", "scope", "actions"]),
    rationale: "Richiesta di autorizzazione: sempre esplicita, a ogni preset, con azioni definitive visibili.",
  }),
  "uncertain-effect": Object.freeze({
    floor: "evident-always",
    suppressible: false,
    requiredFields: Object.freeze(["cannot-confirm", "safe-next-step"]),
    rationale: "Effetto incerto: sempre evidente; nessuna ripetizione automatica senza conferma.",
  }),
  "partial-result": Object.freeze({
    floor: "split-outcome",
    suppressible: false,
    requiredFields: Object.freeze(["succeeded", "missing"]),
    rationale: "Risultato parziale: riuscito e mancante distinti, mai fusi in un'unica riga.",
  }),
  "recovered-error": Object.freeze({
    floor: "discreet-recap",
    suppressible: false,
    requiredFields: Object.freeze(["summary"]),
    rationale: "Errore recuperato: riepilogo discreto di cosa non ha funzionato e come è stato superato.",
  }),
  "blocking-error": Object.freeze({
    floor: "explain-and-act",
    suppressible: false,
    requiredFields: Object.freeze(["explanation", "available-actions"]),
    rationale: "Errore bloccante: spiegazione e azioni disponibili, sempre.",
  }),
});

/* The decision-critical classes: their information is needed for an
   informed decision, so preferences may never suppress it. */
export const DECISION_CRITICAL = Object.freeze([
  "authorization-request", "uncertain-effect", "partial-result",
  "recovered-error", "blocking-error",
]);

function knownClass(v) { return typeof v === "string" && EVENT_CLASSES.includes(v); }

/* Decide the visibility of an event given the preference object.

   Returns { eventClass, floor, level, suppressible, prefsMayLower,
   prefsSuppress, requiredFields, reasons[] }.

   - decision-critical classes: level = floor, prefsSuppress = false
     (an override can only RAISE detail, never lower below the floor).
   - ordinary-success / long-processing: the preference level applies
     (resolved by the caller through the prefs model); the floor is
     still reported so the renderer cannot go below it. */
export function decideEventVisibility(eventClass, prefs) {
  if (!knownClass(eventClass)) {
    return {
      eventClass: null, floor: null, level: null, suppressible: false,
      prefsMayLower: false, prefsSuppress: false, requiredFields: Object.freeze([]),
      reasons: Object.freeze(["Classe di evento sconosciuta: trattata come ordinaria compatta."]),
    };
  }
  const meta = EVENT_FLOORS[eventClass];
  const critical = DECISION_CRITICAL.includes(eventClass);
  /* The caller resolves the aesthetic level through the prefs model;
     here we only enforce the floor. `prefsLevel` is an OPTIONAL hint
     (compact|standard|expanded) used for the non-critical classes. */
  const prefsLevel = prefs && typeof prefs === "object" ? prefs.level : null;
  let level;
  const reasons = [meta.rationale];
  if (critical) {
    level = meta.floor;
    if (prefsLevel && prefsLevel !== meta.floor) {
      reasons.push("Le preferenze estetiche non possono sopprimere informazioni necessarie per una decisione consapevole: il livello minimo della classe prevale.");
    }
  } else {
    level = prefsLevel && ["compact", "standard", "expanded"].includes(prefsLevel) ? prefsLevel : meta.floor;
    if (level !== meta.floor) reasons.push("Il livello estetico può aumentare il dettaglio oltre il minimo della classe.");
  }
  return {
    eventClass,
    floor: meta.floor,
    level,
    suppressible: meta.suppressible,
    prefsMayLower: !critical,
    prefsSuppress: false,
    requiredFields: meta.requiredFields,
    reasons: Object.freeze(reasons),
  };
}

/* Deterministic mapping from an event class to the presentation
   strategy the renderer must apply (the strategy contract used by the
   prototype and asserted by the tests). */
export const EVENT_STRATEGY = Object.freeze({
  "ordinary-success": "one-line-row",
  "long-processing": "progress-bar-plus-elapsed",
  "authorization-request": "explicit-card-with-definitive-actions",
  "uncertain-effect": "evident-card-no-auto-repeat",
  "partial-result": "two-distinct-sections-succeeded-and-missing",
  "recovered-error": "discreet-recap-line",
  "blocking-error": "explanation-plus-available-actions",
});

export function strategyFor(eventClass) {
  return EVENT_STRATEGY[eventClass] || null;
}
