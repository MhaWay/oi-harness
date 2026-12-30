/* OI-UI-002 — ExperiencePreferences: the ADAPTIVE EXPERIENCE preference
   model (REV-CONT-M01-04, design principle FROZEN).

   ONE progressive interface with THREE presentation presets (default
   depth), NOT walls:
   - essenziale:  result, natural message, main actions. Default at first
     use WITHOUT asking the user to classify their own skills.
   - avanzato:    result, sources, operations, relevant states.
   - sviluppatore: operational details and authorized diagnostics.

   Composed model: preset + per-component overrides (operations /
   sources / code / collaborators / diagnostics / performance).

   HARD SEPARATION (tested): the level is NOT an authorization. This
   module contains ZERO capability/permission fields; normalize()
   DROPS every unknown key, so preferences can never carry or imply
   access rights. Any authorized functionality stays reachable at every
   preset (compact levels are one explicit action away, never absent).

   PURE + DETERMINISTIC: no DOM, no I/O, no clock — importable in node
   tests and in the browser from the same file. */

export const PREFS_VERSION = 1;

/* The three presentation presets (frozen design principle). */
export const PRESET_IDS = Object.freeze(["essenziale", "avanzato", "sviluppatore"]);

/* The six overridable presentation components. */
export const COMPONENT_IDS = Object.freeze([
  "operations", "sources", "code", "collaborators", "diagnostics", "performance",
]);

/* Presentation levels. NO level removes access: «compact» collapses to
   one line expandable with an explicit action; only the DETAIL depth
   changes, never the reachability. */
export const LEVELS = Object.freeze(["compact", "standard", "expanded"]);

/* Preset defaults (default depth per component). Essenziale is the
   default preset at first use. */
const PRESET_DEFAULTS = Object.freeze({
  essenziale: Object.freeze({
    operations: "compact", sources: "compact", code: "standard",
    collaborators: "compact", diagnostics: "compact", performance: "compact",
  }),
  avanzato: Object.freeze({
    operations: "standard", sources: "standard", code: "standard",
    collaborators: "standard", diagnostics: "compact", performance: "compact",
  }),
  sviluppatore: Object.freeze({
    operations: "expanded", sources: "expanded", code: "expanded",
    collaborators: "expanded", diagnostics: "standard", performance: "expanded",
  }),
});

/* Plain-language descriptions (used by the guided setup and UX15). */
export const PRESET_DESCRIPTIONS = Object.freeze({
  essenziale: "Risultato, messaggio naturale e azioni principali. I dettagli si aprono con un tap, senza sparire.",
  avanzato: "Risultato, fonti, operazioni e stati rilevanti visibili nel flusso.",
  sviluppatore: "Dettagli operativi e diagnostica autorizzata. La diagnostica resta subordinata alle autorizzazioni del runtime.",
});

/* Human labels for the components (UX15 granular panel). */
export const COMPONENT_LABELS = Object.freeze({
  operations: "Operazioni",
  sources: "Fonti",
  code: "Codice",
  collaborators: "Collaboratori",
  diagnostics: "Diagnostica",
  performance: "Prestazioni",
});

export const LEVEL_LABELS = Object.freeze({
  compact: "Compatta",
  standard: "Normale",
  expanded: "Espansa",
});

function isPreset(v) { return typeof v === "string" && PRESET_IDS.includes(v); }
function isComponent(v) { return typeof v === "string" && COMPONENT_IDS.includes(v); }
function isLevel(v) { return typeof v === "string" && LEVELS.includes(v); }

/* Lenient normalization: unknown presets fall back to «essenziale»
   (the first-use default — the user is NEVER asked to classify their
   own skills); unknown components and invalid override values are
   DROPPED; every key outside the model is DROPPED (the level never
   carries authorization). */
export function normalizePreferences(input) {
  const src = input && typeof input === "object" ? input : {};
  const preset = isPreset(src.preset) ? src.preset : "essenziale";
  const overrides = {};
  const raw = src.overrides && typeof src.overrides === "object" ? src.overrides : {};
  for (const [k, v] of Object.entries(raw)) {
    if (isComponent(k) && isLevel(v)) overrides[k] = v;
  }
  return Object.freeze({ version: PREFS_VERSION, preset, overrides: Object.freeze(overrides) });
}

/* The default preferences (first use, no question asked). */
export function defaultPreferences() {
  return normalizePreferences({ preset: "essenziale", overrides: {} });
}

/* Effective level for a component: the override when valid, otherwise
   the preset default. */
export function resolveLevel(prefs, component) {
  const p = normalizePreferences(prefs);
  if (!isComponent(component)) return null;
  const ov = p.overrides[component];
  return isLevel(ov) ? ov : PRESET_DEFAULTS[p.preset][component];
}

/* All effective levels of a preference object (UX15 and tests). */
export function resolveAll(prefs) {
  const p = normalizePreferences(prefs);
  const out = {};
  for (const c of COMPONENT_IDS) out[c] = resolveLevel(p, c);
  return out;
}

/* Immutably apply one granular override. */
export function setOverride(prefs, component, level) {
  if (!isComponent(component) || !isLevel(level)) return normalizePreferences(prefs);
  const p = normalizePreferences(prefs);
  const overrides = { ...p.overrides, [component]: level };
  return normalizePreferences({ preset: p.preset, overrides });
}

/* Remove one override (back to the preset default for that component). */
export function clearOverride(prefs, component) {
  if (!isComponent(component)) return normalizePreferences(prefs);
  const p = normalizePreferences(prefs);
  const overrides = { ...p.overrides };
  delete overrides[component];
  return normalizePreferences({ preset: p.preset, overrides });
}

/* Change the preset, KEEPING granular overrides (they stay visible as
   deliberate deviations). */
export function setPreset(prefs, preset) {
  if (!isPreset(preset)) return normalizePreferences(prefs);
  const p = normalizePreferences(prefs);
  return normalizePreferences({ preset, overrides: p.overrides });
}

/* True when nothing deviates from the first-use default. */
export function isDefault(prefs) {
  const p = normalizePreferences(prefs);
  return p.preset === "essenziale" && Object.keys(p.overrides).length === 0;
}

/* Serialize for persistence (validated on the way in and out). */
export function serializePreferences(prefs) {
  return JSON.stringify(normalizePreferences(prefs));
}

export function parsePreferences(text) {
  try {
    return normalizePreferences(JSON.parse(String(text)));
  } catch {
    return defaultPreferences();
  }
}

/* Deterministic human description of the effective configuration
   (guided-setup confirmation and UX15). */
export function describePreferences(prefs) {
  const p = normalizePreferences(prefs);
  const deviations = COMPONENT_IDS
    .filter((c) => isLevel(p.overrides[c]) && p.overrides[c] !== PRESET_DEFAULTS[p.preset][c])
    .map((c) => COMPONENT_LABELS[c] + ": " + LEVEL_LABELS[resolveLevel(p, c)].toLowerCase());
  const lines = ["Livello di presentazione: " + p.preset + "."];
  if (deviations.length) lines.push("Override granulari: " + deviations.join(", ") + ".");
  lines.push("Ogni funzionalità autorizzata resta raggiungibile a ogni livello: i livelli cambiano la profondità dei dettagli, mai le autorizzazioni.");
  return lines;
}
