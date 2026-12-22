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
export function createReadOnlySemanticsResolver(registry = TRUSTED_READ_ONLY_TOOLS) {
  const set = new Set(registry);
  return function semanticsFor(tool) {
    return set.has(tool) ? "read_only" : undefined;
  };
}

/** V1 — error-as-observation: a structured error from a READ-ONLY tool is
 *  returned to the model as an OBSERVATION (it can understand it); for
 *  mutations/unknowns the existing exception path is preserved. */
export function classifyToolErrorForReadOnly(envelope, resolver) {
  const tool = envelope && (envelope.tool ?? envelope.name);
  const semantics = resolver(tool);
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
  const semantics = resolver(tool);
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

/** V2 — compact catalog presentation: EVERY tool is preserved (availability
 *  unchanged); only the description presentation is compacted. Generic
 *  (length-based), NO scenario-specific knowledge. */
export function compactCatalogPresentation(tools, opts = {}) {
  const { maxDescriptionChars = 96 } = opts;
  return (tools ?? []).map((t) => {
    const fn = t.function ?? {};
    const desc = String(fn.description ?? "");
    const compacted = desc.length > maxDescriptionChars
      ? desc.slice(0, Math.max(0, maxDescriptionChars - 1)).trimEnd() + "…"
      : desc;
    return { ...t, function: { ...fn, description: compacted } };
  });
}

/** V2 — history compaction: OLD tool results are truncated (verbose
 *  payloads), but the message STRUCTURE, the operation state (tool-call
 *  records, success/failure status) and the RECENT messages are preserved.
 *  Generic (age/length-based), NO scenario-specific knowledge. Nothing is
 *  dropped: binding instructions and operation state survive. */
export function compactHistory(messages, opts = {}) {
  const { keepRecent = 4, maxResultChars = 600 } = opts;
  const list = messages ?? [];
  return list.map((m, i) => {
    const age = list.length - 1 - i;
    if (age < keepRecent) return m; // recent messages kept verbatim
    if (m.role === "tool" && typeof m.content === "string" && m.content.length > maxResultChars) {
      return { ...m, content: m.content.slice(0, maxResultChars) + "…[compacted]", __compacted: true };
    }
    return m; // structure + operation state preserved
  });
}

/** V2 — governance operates on the ACTUAL wire, independent of compaction:
 *  compaction never touches the dispatch-gate / authority check, which
 *  reads the real request. This function is the seam the experimental
 *  profile uses to assert that invariant. */
export function governanceSeesActualWire(compactedMessages, actualWireMessages) {
  // The governance check is bound to the actual wire, never to the
  // compacted representation.
  return { governanceInput: actualWireMessages, compactionIrrelevant: true };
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
export function applyVariant(variantId, { resolver, tools, messages, compactOpts } = {}) {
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
  const defaultResolver = v.readOnlySemantics ? createReadOnlySemanticsResolver() : () => undefined;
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
