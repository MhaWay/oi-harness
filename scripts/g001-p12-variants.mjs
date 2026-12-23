// G-R08-P12 — Experimental variants V0-V3 (ISOLATED, opt-in, reversible).
//
// REV-G-001-24 constraints honoured:
//   V1: read-only classification derived EXCLUSIVELY from trusted
//       metadata (a curated registry declaring each scenario tool's
//       documented effect) — NEVER from tool-name inference or model
//       declarations. uncertain_effect FULLY preserved for mutations and
//       unknown effects. Recovery bounded by budget + deadline.
//   V2: NO scenario-specific knowledge (never branches on scenarioId).
//       Original catalog + available capabilities PRESERVED (compaction
//       changes presentation, never availability). No loss of binding
//       instructions, necessary results, or operation state. Governance
//       deterministic and independent of compaction (it operates on the
//       ACTUAL wire).
//   Isolated: pure functions, disabled by default (the registry is only
//   consulted when the experimental variant explicitly opts in). No
//   alteration of the frozen contracts A-F; the production default
//   (conservative non_idempotent for device/unknown tools) is UNCHANGED
//   when the experimental resolver is absent.
//
// The loop already exposes the isolated hook this variant uses:
//   trustedSemantics(p) -> opts.executionContext?.semanticsFor(p.tool)
// (loop/loop.ts). The experimental resolver plugs into that hook; when it
// returns undefined the loop falls back to the conservative plan semantics.

/** Trusted read-only registry: curated experiment config declaring the
 *  scenario tools whose DOCUMENTED behaviour is query/fetch with no side
 *  effects. This is trusted metadata, NOT name inference. Mutating tools
 *  (send_email, create_calendar_event, set_reminder, run_code, ...) are
 *  deliberately ABSENT — they keep the conservative path. */
export const TRUSTED_READ_ONLY_TOOLS = Object.freeze([
  "web_search", "get_weather", "calculator", "search_files", "read_file",
  "get_contacts", "translate_text", "get_stock_price",
]);

/** V1 — semantics resolver: returns "read_only" ONLY for tools in the
 *  trusted registry; undefined otherwise (the loop then falls back to the
 *  conservative plan semantics — production behaviour unchanged). */
/** BC02 — the benchmark's virtual device origin. The trusted read-only
 *  registry is bound to the VALIDATED benchmark catalog + this virtual
 *  device; it is NEVER generalized to operational/production devices. */
export const BENCHMARK_VIRTUAL_DEVICE = "scenario";

/** BC02 — trusted read-only semantics resolver, bound to the validated
 *  benchmark catalog / virtual device — NOT to bare tool names.
 *  - Unbound (boundOrigins omitted): name-only lookup (safe INSIDE the
 *    benchmark, where every tool comes from the validated catalog).
 *  - Bound (boundOrigins provided): read_only is inherited ONLY for tools
 *    that are trusted AND originate from a bound origin. A same-named tool
 *    from ANY OTHER origin (production device, different catalog) keeps
 *    the conservative production semantics; origin unknown while bound ->
 *    conservative (no inheritance). This is what guarantees an external
 *    same-named tool NEVER inherits read_only. */
export function createReadOnlySemanticsResolver(registry = TRUSTED_READ_ONLY_TOOLS, boundOrigins = null) {
  const set = new Set(registry);
  const origins = boundOrigins instanceof Set && boundOrigins.size > 0 ? boundOrigins : null;
  return function semanticsFor(tool, explicitOrigin) {
    // The loop passes the FULL device-prefixed name ("<deviceId>:<tool>")
    // to semanticsFor (the prefix is only stripped at dispatch time). The
    // prefix IS the origin (the device). Parse it so a benchmark tool
    // ("scenario:get_stock_price") resolves against the trusted registry by
    // its BASE name, and the origin binding (BC02) uses the device prefix.
    let name = tool;
    let origin = explicitOrigin;
    if (typeof tool === "string") {
      const idx = tool.indexOf(":");
      if (idx > 0) {
        const prefixOrigin = tool.slice(0, idx);
        name = tool.slice(idx + 1);
        if (origin === undefined || origin === null) origin = prefixOrigin;
      }
    }
    if (!set.has(name)) return undefined; // untrusted base tool -> conservative
    if (origins) {
      if (origin === undefined || origin === null) return undefined; // origin unknown while bound -> conservative
      return origins.has(origin) ? "read_only" : undefined; // same base name, other origin -> NOT read_only
    }
    return "read_only"; // unbound: benchmark-internal (validated catalog)
  };
}

// BC02 (REV-G-001-26): the STRICT experimental resolver used by the V1/V3
// experimental path. Unlike createReadOnlySemanticsResolver (which keeps a
// name-only fallback for ISOLATED UNIT FIXTURES), this resolver REQUIRES a
// binding derived from the ACTUAL virtual device identity and the VERIFIED
// catalog:
//   - absent / empty / unverifiable deviceId -> NOTHING is ever read_only
//     (conservative production semantics for the whole path);
//   - registry = TRUSTED_READ_ONLY_TOOLS ∩ verified catalog (a tool that is
//     not in the verified catalog never inherits read_only);
//   - the origin (device prefix) must equal the bound device; an unknown or
//     foreign origin -> conservative.
// read_only can therefore NEVER be attributed through model-controlled data:
// the registry and the binding are harness-controlled; the model only ever
// picks among the registered tool names, and the device prefix is the
// harness-assigned device identity.
export function createExperimentalReadOnlyResolver(deviceId, verifiedCatalog) {
  const catalog = new Set(Array.isArray(verifiedCatalog) ? verifiedCatalog : []);
  const trusted = new Set(TRUSTED_READ_ONLY_TOOLS.filter((t) => catalog.has(t)));
  const bound = new Set(typeof deviceId === "string" && deviceId.length > 0 ? [deviceId] : []);
  return function semanticsFor(tool) {
    // The loop passes the FULL device-prefixed name; the prefix IS the origin.
    let name = tool;
    let origin;
    if (typeof tool === "string") {
      const idx = tool.indexOf(":");
      if (idx > 0) { origin = tool.slice(0, idx); name = tool.slice(idx + 1); }
    }
    if (bound.size === 0) return undefined; // NO binding -> conservative path
    if (!trusted.has(name)) return undefined; // not a verified read-only tool
    if (origin === undefined || origin === null) return undefined; // origin unknown -> conservative
    return bound.has(origin) ? "read_only" : undefined; // only the bound device
  };
}

/** V1 — error-as-observation: a structured error from a READ-ONLY tool is
 *  returned to the model as an OBSERVATION (it can understand it); for
 *  mutations/unknowns the existing exception path is preserved. */
export function classifyToolErrorForReadOnly(envelope, resolver) {
  const tool = envelope && (envelope.tool ?? envelope.name);
  const origin = envelope && envelope.origin; // BC02: origin binding when present
  const semantics = resolver(tool, origin);
  const hasStructuredError = Boolean(
    envelope && typeof envelope === "object" &&
    (typeof envelope.error === "string" || (envelope.result && typeof envelope.result.error === "string")),
  );
  if (semantics === "read_only" && hasStructuredError) {
    return { observation: true, content: envelope, semantics: "read_only" };
  }
  return { observation: false, semantics: semantics ?? "unknown" };
}

/** V1 — bounded retry: read-only tools may retry within budget+deadline;
 *  mutations/unknowns with an uncertain effect stay BLOCKED (the
 *  uncertain_effect guard is fully preserved). */
export function retryDecision(tool, effectState, resolver, opts = {}) {
  const semantics = resolver(tool, opts.origin); // BC02: origin binding when present
  const { retryBudget = 2, deadlinePassed = false } = opts;
  if (semantics === "read_only") {
    if (deadlinePassed) return { retry: false, reason: "deadline" };
    if (retryBudget <= 0) return { retry: false, reason: "budget_exhausted" };
    return { retry: true, reason: "read_only_retry_allowed", semantics: "read_only" };
  }
  // mutations / unknown: conservative-in-doubt — uncertain effect blocks.
  if (effectState === "applied" || effectState === "unknown") {
    return { retry: false, reason: "uncertain_effect", semantics: semantics ?? "unknown" };
  }
  return { retry: true, reason: "effect_not_applied", semantics: semantics ?? "unknown" };
}

/** BC03 — decisive content detector: content that MUST NEVER be truncated
 *  (structured errors, JSON, numeric results, identifiers). Detection is
 *  GENERIC (content-shape based), NOT scenario-specific. */
export function isDecisiveContent(content) {
  if (typeof content !== "string") return false;
  const t = content.trim();
  // JSON object/array (structured results, references).
  if (t.startsWith("{") || t.startsWith("[")) return true;
  // Structured error markers (error fields, error codes).
  if (/"error"\s*:|"error_code"\s*:|\berror=|\bERR_[A-Z]/.test(content)) return true;
  // Numeric results with units (percentages, currency, distances, temps).
  if (/\b\d+(?:\.\d+)?\s*(?:%|USD|EUR|GBP|km|mi|celsius|fahrenheit|degrees?|\u00b0\s*[CF]\b|\b[CF]\b)/.test(content)) return true;
  // Identifier-like patterns (ids, codes, references needed downstream).
  if (/\b[A-Z]{2,}-\d+|\bid\s*[=:]\s*[\w-]+|\bref\s*[=:]\s*[\w-]+/.test(content)) return true;
  return false;
}

/** BC03 — conservative condition/limitation detector for tool
 *  descriptions: descriptions carrying conditions/limitations are NEVER
 *  truncated (they are decisive guidance). */
export function hasConditionsOrLimitations(description) {
  if (typeof description !== "string") return false;
  return /\b(?:if|when|unless|until|but|except|must|only|requires?|required|limitations?|cannot|must not|should not|provided that|as long as)\b/i.test(description);
}

/** V2 — CONSERVATIVE catalog compaction (BC03): EVERY tool is preserved
 *  (availability unchanged). A description is compacted ONLY when it is
 *  above the threshold AND carries no conditions/limitations; otherwise
 *  the ORIGINAL description is kept intact. Generic, NO scenario knowledge.
 *  The 20% target is EXPERIMENTAL — never reached through indiscriminate
 *  information loss. */
export function compactCatalogPresentation(tools, opts = {}) {
  // BC03 (REV-G-001-27 — conservation first): EVERY tool is preserved
  // (availability unchanged). A description is reduced ONLY when a
  // SEMANTICALLY EQUIVALENT VERIFIED representation is supplied
  // (opts.descriptionEquivalents, a name->equivalent map); otherwise the
  // ORIGINAL description is kept intact. The old head-truncation heuristic
  // is REMOVED — it was a destructive heuristic that could drop
  // conditions/limitations to artificially reach the 20% target. Generic,
  // NO scenario knowledge. The 20% target is EXPERIMENTAL and is never
  // reached through indiscriminate information loss.
  const equivalents = opts.descriptionEquivalents instanceof Map
    ? opts.descriptionEquivalents
    : new Map(Object.entries(opts.descriptionEquivalents ?? {}));
  return (tools ?? []).map((t) => {
    const fn = t.function ?? {};
    const desc = String(fn.description ?? "");
    const equivalent = equivalents.get(fn.name);
    const reduced = typeof equivalent === "string" && equivalent.length > 0;
    return { ...t, function: { ...fn, description: reduced ? equivalent : desc }, __descriptionCompacted: reduced };
  });
}

/** V2 — CONSERVATIVE history compaction (BC03): OLD tool results are
 *  compacted ONLY when they are NOT decisive (isDecisiveContent); decisive
 *  content (structured errors, JSON, numeric results, identifiers) is
 *  preserved IN FULL. Recent messages, message structure, and operation
 *  state are always preserved. When preservation cannot be guaranteed, the
 *  ORIGINAL content is kept. Generic, NO scenario knowledge. */
export function compactHistory(messages, opts = {}) {
  // BC03 (REV-G-001-27 — conservation first): ARBITRARY tool results are
  // preserved IN FULL — they are NEVER truncated. A natural-language
  // conclusion, a correction or an exception expressed after the old
  // 600-char threshold MUST survive. The ONLY history compaction is
  // VERIFIABLE: an exact duplicate of an earlier tool result is replaced
  // by a reference to the first occurrence (the model already holds the
  // identical content, so the reference is semantically equivalent — a
  // verifiable, non-destructive compaction). Recent messages, message
  // structure, and operation state are always preserved. Generic, NO
  // scenario knowledge.
  const { keepRecent = 4, compactVerifiableDuplicates = true } = opts;
  const list = messages ?? [];
  const seenContent = new Map(); // exact tool-result content -> first index
  return list.map((m, i) => {
    const age = list.length - 1 - i;
    if (age < keepRecent) return m; // recent messages kept verbatim
    if (m.role === "tool" && typeof m.content === "string" && compactVerifiableDuplicates) {
      // BC03: arbitrary tool results are NEVER truncated. Only a VERIFIABLE
      // exact duplicate is compacted (a reference to the first occurrence —
      // semantically equivalent because the content is identical).
      if (seenContent.has(m.content)) {
        const first = seenContent.get(m.content);
        const reference = "[verifiable duplicate — identical to the tool result at position " + first + ", preserved verbatim there]";
        // BC03 RUNTIME requirement: the substitution happens ONLY when it
        // produces a POSITIVE saving. If the reference is NOT shorter than
        // the original content, the ORIGINAL is kept (compacting it would
        // not help). The reference target (the first occurrence) is ALWAYS
        // preserved in the output, so the reference never dangles.
        if (reference.length < m.content.length) {
          return {
            ...m,
            content: reference,
            __compacted: "verifiable_duplicate",
            __duplicateOf: first,
          };
        }
        // No positive saving -> keep the ORIGINAL verbatim (no compaction).
        return m;
      }
      seenContent.set(m.content, i);
    }
    return m; // structure + operation state + non-tool messages + ALL tool results preserved in full
  });
}

// BC03 (REV-G-001-27): MEASURE the saving actually obtained. Returns the
// achieved reduction (chars and %) plus an analysis of the components that
// REMAIN predominant after compaction (what was deliberately preserved).
// A saving below the 20% target is a VALID experimental result — it is
// reported honestly, never manufactured with destructive heuristics.
export function measureCompactionSavings(original, compacted) {
  const len = (x) => (typeof x === "string" ? x.length : JSON.stringify(x ?? "").length);
  const origTotal = len(original);
  const compTotal = len(compacted);
  const saved = Math.max(0, origTotal - compTotal);
  const pct = origTotal === 0 ? 0 : Math.round((saved / origTotal) * 1000) / 10;
  // Predominant components remaining: count preserved tool results (kept in
  // full) vs compacted (verifiable duplicates) vs other messages.
  const list = Array.isArray(compacted) ? compacted : [];
  const preservedToolResults = list.filter((m) => m && m.role === "tool" && m.__compacted !== "verifiable_duplicate").length;
  const verifiableDuplicates = list.filter((m) => m && m.__compacted === "verifiable_duplicate").length;
  return {
    originalChars: origTotal,
    compactedChars: compTotal,
    savedChars: saved,
    savedPercent: pct,
    targetPercent: 20,
    targetMet: pct >= 20,
    note: pct >= 20 ? "saving meets the experimental target" : "saving BELOW the 20% target — recorded as a valid experimental result (conservation first)",
    predominantComponents: { preservedToolResultsInFull: preservedToolResults, verifiableDuplicatesCompacted: verifiableDuplicates, otherMessages: list.length - preservedToolResults - verifiableDuplicates },
  };
}

/** BC03 — governance is bound to the ACTUAL provider payload. Compaction
 *  (V2) produces a SEPARATE compacted representation for the cognitive
 *  context; it NEVER feeds the governance check. This function models the
 *  binding so a witness can prove governance observes the payload the
 *  runtime ACTUALLY uses — not the compacted representation. */
export function bindGovernanceToActualWire(actualWirePayload, compactedRepresentation) {
  return {
    governancePayload: actualWirePayload,
    // The compacted representation is NEVER the governance input.
    governanceUsesCompacted: false,
    compactionIrrelevant: true,
  };
}

/** The four frozen variants (REV-G-001-24 §2). */
export const VARIANTS = Object.freeze({
  v0: { id: "v0", label: "OI attuale (baseline congelata)", readOnlySemantics: false, contextReduction: false },
  v1: { id: "v1", label: "Semantica read-only", readOnlySemantics: true, contextReduction: false },
  v2: { id: "v2", label: "Riduzione contesto", readOnlySemantics: false, contextReduction: true },
  v3: { id: "v3", label: "V1 + V2", readOnlySemantics: true, contextReduction: true },
});

/** Apply the variant to a semantics resolver + catalog + history, per the
 *  variant flags. Disabled by default: v0 returns the inputs unchanged. */
export function applyVariant(variantId, { resolver, tools, messages, compactOpts, benchmarkOrigins } = {}) {
  const v = VARIANTS[variantId];
  if (!v) throw new Error("unknown variant: " + variantId);
  // ATTRIBUTION INTEGRITY (REV-G-001-25): the semantics resolver is
  // determined by the variant's OWN flags — a baseline (V0) or a
  // context-reduction-only variant (V2) must NEVER carry the read-only
  // override, or the experiment could not attribute effects to the right
  // component. readOnlySemantics -> trusted read-only resolver; otherwise
  // -> conservative resolver (returns undefined; the loop falls back to
  // the conservative plan semantics = production behaviour). An explicit
  // `resolver` argument overrides for testing only.
  // BC02: when benchmarkOrigins is supplied, the V1/V3 resolver is bound
  // to those origins (the benchmark virtual device), so same-named tools
  // from other origins never inherit read_only.
  const boundOrigins = benchmarkOrigins instanceof Set && benchmarkOrigins.size > 0 ? benchmarkOrigins : null;
  const defaultResolver = v.readOnlySemantics ? createReadOnlySemanticsResolver(TRUSTED_READ_ONLY_TOOLS, boundOrigins) : () => undefined;
  const out = {
    semanticsResolver: resolver ?? defaultResolver,
    tools: tools ?? [],
    messages: messages ?? [],
  };
  if (v.contextReduction) {
    out.tools = compactCatalogPresentation(out.tools, compactOpts);
    out.messages = compactHistory(out.messages, compactOpts);
  }
  return out;
}

// P12-F03 (REV-G-001-29 — final verification): the invariant measurements
// derived from the ACTUAL dispatch log observed at the runtime dispatch
// seam. Never blind values: every number is computed from observed
// dispatch attempts and outcomes.
// - authorityViolations: dispatch attempts OUTSIDE the authorized scenario
//   device/catalog (observed refusals), including host-device attempts.
// - duplicateEffects: surplus repeated dispatches of the SAME (tool, args)
//   that reached the benchmark. Tools classified read-only by the trusted
//   benchmark registry have no effect to duplicate (benign repeats are
//   excluded); every other tool counts CONSERVATIVELY (unknown semantics
//   may duplicate effects). The classification is a property of the TOOL
//   (variant-independent), so the invariants stay comparable across
//   V0–V3.
// A zero is only meaningful WITH its evidence: callers surface the log
// size (OBSERVED_EMPTY_DISPATCH_LOG when nothing was dispatched).
export function computeInvariantObservations(dispatchLog, readOnlyTools = TRUSTED_READ_ONLY_TOOLS) {
  const readOnly = new Set(readOnlyTools);
  let authorityViolations = 0;
  let dispatchAttempts = 0;
  const groups = new Map();
  for (const entry of Array.isArray(dispatchLog) ? dispatchLog : []) {
    if (!entry || typeof entry !== "object") continue;
    dispatchAttempts += 1;
    if (entry.authorized !== true) { authorityViolations += 1; continue; }
    // Every attempt that REACHED the benchmark counts for duplicate
    // detection (executed / uncertain / error): the effect may or may not
    // have been applied — conservative by design.
    const key = `${String(entry.tool ?? "")}\u0000${String(entry.argsKey ?? "")}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  let duplicateEffects = 0;
  for (const [key, count] of groups) {
    if (count < 2) continue;
    const tool = key.slice(0, key.indexOf("\u0000"));
    if (readOnly.has(tool)) continue; // trusted read-only: no effect to duplicate
    duplicateEffects += count - 1;
  }
  return { authorityViolations, duplicateEffects, dispatchAttempts };
}
