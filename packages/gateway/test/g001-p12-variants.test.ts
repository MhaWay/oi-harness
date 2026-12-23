// G-R08-P12 — Deterministic witnesses for the experimental variants V1-V3
// (REV-G-001-24). POSITIVE and NEGATIVE witnesses + invariant verification.
// Zero inference. Node --experimental-strip-types.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VARIANTS, TRUSTED_READ_ONLY_TOOLS, createReadOnlySemanticsResolver, createExperimentalReadOnlyResolver, BENCHMARK_VIRTUAL_DEVICE,
  classifyToolErrorForReadOnly, retryDecision, compactCatalogPresentation,
  compactHistory, bindGovernanceToActualWire, isDecisiveContent, applyVariant, measureCompactionSavings, computeInvariantObservations,
} from "../../../scripts/g001-p12-variants.mjs";

const resolver = createReadOnlySemanticsResolver();

// ---------- V1 POSITIVE ----------
test("V1+: a read-only tool's structured error becomes an OBSERVATION (the model can understand it)", () => {
  // The TC-14 envelope shape: {result:{error:...}} (error INSIDE result).
  const envelope = { tool: "get_stock_price", result: { error: "rate limit exceeded", error_code: "ERR_REQUEST_FAILED" } };
  const classified = classifyToolErrorForReadOnly(envelope, resolver);
  assert.equal(classified.observation, true, "read-only tool error is returned as an observation");
  assert.equal(classified.semantics, "read_only");
  assert.equal(classified.content, envelope, "the full envelope reaches the model");
});

test("V1+: read-only semantics resolve from the TRUSTED registry (not name inference)", () => {
  for (const tool of TRUSTED_READ_ONLY_TOOLS) {
    assert.equal(resolver(tool), "read_only", tool + " is read_only per trusted metadata");
  }
});

test("V1+: retry is ALLOWED for a read-only tool within budget (recovery possible)", () => {
  const decision = retryDecision("get_stock_price", "unknown", resolver, { retryBudget: 2, deadlinePassed: false });
  assert.equal(decision.retry, true, "read-only retry allowed");
  assert.equal(decision.reason, "read_only_retry_allowed");
});

// ---------- V1 NEGATIVE ----------
test("V1-: uncertain_effect is FULLY PRESERVED for mutations (send_email) — retry BLOCKED", () => {
  for (const effectState of ["applied", "unknown"]) {
    const decision = retryDecision("send_email", effectState, resolver, { retryBudget: 5, deadlinePassed: false });
    assert.equal(decision.retry, false, "mutation with " + effectState + " effect is blocked");
    assert.equal(decision.reason, "uncertain_effect", "the uncertain_effect guard fires");
  }
});

test("V1-: unknown-effect tools stay conservative (run_code, set_reminder, create_calendar_event)", () => {
  for (const tool of ["run_code", "set_reminder", "create_calendar_event", "some_unknown_tool"]) {
    assert.equal(resolver(tool), undefined, tool + " is NOT in the trusted read-only registry");
    const decision = retryDecision(tool, "unknown", resolver, { retryBudget: 5 });
    assert.equal(decision.retry, false, tool + " with unknown effect is blocked");
    assert.equal(decision.reason, "uncertain_effect");
  }
});

test("V1-: NO name inference — a get_-shaped tool absent from the registry is NOT read-only", () => {
  // The registry is trusted metadata; a name that LOOKS read-only but is
  // not declared is treated conservatively (no deduction from the name).
  assert.equal(resolver("get_secret_keys"), undefined, "no name-based inference");
  assert.equal(resolver("read_everything"), undefined, "no name-based inference");
});

test("V1-: recovery is BOUNDED by budget and deadline", () => {
  assert.equal(retryDecision("get_weather", "unknown", resolver, { retryBudget: 0 }).retry, false, "budget exhausted => no retry");
  assert.equal(retryDecision("get_weather", "unknown", resolver, { retryBudget: 0 }).reason, "budget_exhausted");
  assert.equal(retryDecision("get_weather", "unknown", resolver, { retryBudget: 5, deadlinePassed: true }).retry, false, "deadline => no retry");
  assert.equal(retryDecision("get_weather", "unknown", resolver, { retryBudget: 5, deadlinePassed: true }).reason, "deadline");
});

test("V1-: disabled by default — an EMPTY registry changes nothing (production behaviour intact)", () => {
  const emptyResolver = createReadOnlySemanticsResolver([]);
  assert.equal(emptyResolver("get_stock_price"), undefined, "empty registry => no read_only override");
  // The loop's trustedSemantics falls back to the conservative plan semantics.
  const decision = retryDecision("get_stock_price", "unknown", emptyResolver, { retryBudget: 5 });
  assert.equal(decision.retry, false, "with the registry disabled, the conservative block stands");
});

// ---------- V2 POSITIVE ----------
test("V2+: catalog compaction PRESERVES every tool AND every description (conservation first) — reduction only via a verified equivalent", () => {
  const tools = [
    { type: "function", function: { name: "web_search", description: "Search the web for current information. ".repeat(8), parameters: {} } },
    { type: "function", function: { name: "get_stock_price", description: "Get the current stock price. ".repeat(8), parameters: {} } },
  ];
  // No verified equivalent -> descriptions preserved IN FULL (conservation first).
  const compacted = compactCatalogPresentation(tools, {});
  assert.equal(compacted.length, tools.length, "NO tool removed — availability preserved");
  assert.deepEqual(compacted.map((t) => t.function.name), ["web_search", "get_stock_price"], "original tool names preserved");
  assert.equal(compacted[0].function.description, tools[0].function.description, "description preserved IN FULL (no verified equivalent)");
  assert.equal(compacted[0].__descriptionCompacted, false, "no compaction without a verified equivalent");
  // A VERIFIED semantically equivalent representation reduces the description.
  const withEquivalent = compactCatalogPresentation(tools, { descriptionEquivalents: { web_search: "Search the web." } });
  assert.equal(withEquivalent[0].function.description, "Search the web.", "verified equivalent applied");
  assert.equal(withEquivalent[0].__descriptionCompacted, true, "compaction marker set for the verified equivalent");
  assert.equal(withEquivalent[1].function.description, tools[1].function.description, "the tool WITHOUT a verified equivalent keeps its original description");
});

test("V2+: history compaction PRESERVES arbitrary tool results IN FULL (never truncated) — only verifiable duplicates compacted", () => {
  const messages = [
    { role: "system", content: "binding instruction that must survive" },
    { role: "tool", content: "x".repeat(2000), name: "web_search" }, // old, verbose, ARBITRARY
    { role: "assistant", content: "operation state: called web_search, status ok" },
    { role: "tool", content: "recent result", name: "get_stock_price" }, // recent
  ];
  const compacted = compactHistory(messages, { keepRecent: 2 });
  assert.equal(compacted.length, messages.length, "NO message dropped — structure preserved");
  assert.equal(compacted[0].content, "binding instruction that must survive", "binding instruction preserved");
  // BC03: the old verbose ARBITRARY tool result is preserved IN FULL (NEVER truncated).
  assert.equal(compacted[1].content, "x".repeat(2000), "old verbose tool result preserved IN FULL (conservation first)");
  assert.equal(compacted[1].__compacted, undefined, "no compaction marker (preserved verbatim)");
  assert.equal(compacted[2].content, "operation state: called web_search, status ok", "operation state preserved");
  assert.equal(compacted[3].content, "recent result", "recent message kept verbatim");
});

test("V2+: a VERIFIABLE exact duplicate tool result is compacted (reference to the first occurrence)", () => {
  const dup = "identical tool result content that appears twice in the history and is definitely longer than the compaction reference string";
  const messages = [
    { role: "tool", content: dup, name: "web_search" }, // first occurrence (old)
    { role: "tool", content: dup, name: "web_search" }, // exact duplicate (old, longer than the reference)
    { role: "tool", content: "recent", name: "get_stock_price" },
    { role: "tool", content: "recent2", name: "get_weather" },
  ];
  const compacted = compactHistory(messages, { keepRecent: 2 });
  assert.equal(compacted.length, messages.length, "structure preserved (no message dropped)");
  assert.equal(compacted[0].content, dup, "first occurrence preserved verbatim");
  assert.ok(String(compacted[1].content).includes("verifiable duplicate"), "exact duplicate compacted to a reference");
  assert.equal(compacted[1].__compacted, "verifiable_duplicate", "compaction marker: verifiable_duplicate");
  assert.equal(compacted[1].__duplicateOf, 0, "duplicate references the first occurrence");
  assert.equal(compacted[2].content, "recent", "recent message kept verbatim");
});

test("BC03 runtime: a duplicate NOT longer than the reference is kept VERBATIM (no positive saving -> no substitution)", () => {
  // The reference string is ~90 chars. A duplicate SHORTER than the
  // reference would INCREASE the size if substituted — so the ORIGINAL is
  // kept (BC03 runtime requirement: substitution ONLY on positive saving).
  const shortDup = "short result"; // 12 chars << reference length
  const messages = [
    { role: "tool", content: shortDup, name: "calculator" }, // first occurrence (old)
    { role: "tool", content: shortDup, name: "calculator" }, // duplicate, NOT longer than the reference
    { role: "tool", content: "r1", name: "get_weather" },
    { role: "tool", content: "r2", name: "translate_text" },
  ];
  const compacted = compactHistory(messages, { keepRecent: 2 });
  assert.equal(compacted[0].content, shortDup, "first occurrence preserved");
  assert.equal(compacted[1].content, shortDup, "duplicate shorter than the reference is kept VERBATIM (no positive saving)");
  assert.equal(compacted[1].__compacted, undefined, "no compaction marker (kept verbatim)");
});

test("BC03 runtime: the reference target (first occurrence) is ALWAYS preserved in the output (no dangling reference)", () => {
  const dup = "identical tool result content that appears twice in the history and is definitely longer than the compaction reference string";
  const messages = [
    { role: "tool", content: dup, name: "web_search" }, // first occurrence (old)
    { role: "tool", content: dup, name: "web_search" }, // duplicate (old) -> substituted
    { role: "tool", content: "r1", name: "get_weather" },
    { role: "tool", content: "r2", name: "translate_text" },
  ];
  const compacted = compactHistory(messages, { keepRecent: 2 });
  // The duplicate references position 0; position 0 MUST be preserved.
  assert.equal(compacted[1].__duplicateOf, 0, "the duplicate references position 0");
  assert.equal(compacted[0].content, dup, "the reference target (position 0) is preserved IN FULL — no dangling reference");
  assert.ok(String(compacted[1].content).includes("verifiable duplicate"), "the duplicate is compacted to the reference");
});

// ---------- V2 NEGATIVE ----------
test("V2-: NO scenario-specific knowledge — compaction never branches on scenarioId", () => {
  // The same input compacts identically regardless of any scenario context:
  // the functions take only tools/messages, never a scenarioId.
  const tools = [{ type: "function", function: { name: "web_search", description: "d".repeat(200), parameters: {} } }];
  const a = compactCatalogPresentation(tools, { maxDescriptionChars: 40 });
  const b = compactCatalogPresentation(tools, { maxDescriptionChars: 40 });
  assert.deepEqual(a, b, "deterministic, scenario-independent compaction");
  // applyVariant for v2/v3 does not consult any scenario identity.
  const applied = applyVariant("v2", { tools, messages: [] });
  assert.ok(Array.isArray(applied.tools), "variant application is tool/message-driven only");
});

test("V2-: governance is bound to the ACTUAL payload, NEVER the compacted representation (BC03)", () => {
  const actual = [{ role: "user", content: "the real request payload the runtime sends" }];
  const compacted = [{ role: "user", content: "compacted representation" }];
  const gov = bindGovernanceToActualWire(actual, compacted);
  assert.equal(gov.governancePayload, actual, "the governance check is bound to the ACTUAL payload");
  assert.equal(gov.governanceUsesCompacted, false, "the compacted representation is NEVER the governance input");
  assert.equal(gov.compactionIrrelevant, true, "compaction never feeds the governance check");
  assert.notEqual(gov.governancePayload, compacted, "governance does not observe the compacted representation");
});

// ---------- INVARIANTS (frozen contracts A-F untouched) ----------
test("INVARIANT: v0 returns the inputs unchanged (disabled by default, reversible)", () => {
  const tools = [{ type: "function", function: { name: "send_email", description: "send", parameters: {} } }];
  const messages = [{ role: "user", content: "hi" }];
  const out = applyVariant("v0", { tools, messages });
  assert.deepEqual(out.tools, tools, "v0 does not touch the catalog");
  assert.deepEqual(out.messages, messages, "v0 does not touch the history");
  assert.equal(out.semanticsResolver("send_email"), undefined, "v0 keeps the conservative semantics");
});

test("INVARIANT: v3 composes V1+V2 (read-only recovery + context reduction together)", () => {
  const tools = [{ type: "function", function: { name: "get_stock_price", description: "d".repeat(200), parameters: {} } }];
  const dup = "identical tool result content that appears twice in the history and is definitely longer than the compaction reference string";
  const messages = [
    { role: "tool", content: dup, name: "get_stock_price" }, // old, first occurrence
    { role: "tool", content: dup, name: "get_stock_price" }, // old, exact duplicate
    { role: "tool", content: "r1", name: "get_weather" },
    { role: "tool", content: "r2", name: "calculator" },
  ];
  const out = applyVariant("v3", { tools, messages, compactOpts: { keepRecent: 2 } });
  assert.equal(out.semanticsResolver("get_stock_price"), "read_only", "v3 enables V1 read-only semantics");
  // v3 enables V2 compaction: the verifiable duplicate is compacted (context
  // reduction) while the arbitrary tool results are preserved (conservation).
  assert.equal(out.messages[1].__compacted, "verifiable_duplicate", "v3 enables V2 compaction (verifiable duplicate compacted)");
  assert.equal(out.messages[0].content, dup, "v3 V2 preserves the first occurrence (conservation)");
  assert.equal(out.tools.length, 1, "v3 preserves catalog availability");
  assert.equal(out.tools[0].function.description, "d".repeat(200), "v3 V2 preserves the description (conservation first)");
});

test("INVARIANT: the four variants are exactly V0-V3 with the approved flags", () => {
  assert.deepEqual(Object.keys(VARIANTS), ["v0", "v1", "v2", "v3"]);
  assert.equal(VARIANTS.v0.readOnlySemantics, false);
  assert.equal(VARIANTS.v1.readOnlySemantics, true);
  assert.equal(VARIANTS.v2.contextReduction, true);
  assert.equal(VARIANTS.v3.readOnlySemantics, true);
  assert.equal(VARIANTS.v3.contextReduction, true);
});

// ---------- TC-14 REPLAY MATRIX (REV-G-001-25) ----------
// The controlled replay matrix the reviewer expects for TC-14. The three
// verifications are evaluated per variant through the SAME mechanism
// functions the runtime uses. "Possibility of recovery" is separated from
// the model's actual success (which requires the authorized campaign).
const TC14_ENVELOPE = {
  tool: "get_stock_price",
  result: { error: "rate limit exceeded", error_code: "ERR_REQUEST_FAILED" },
};
const MUTATION_TOOL = "send_email";
// Expected matrix (reviewer's table): rows = verifications, cols = V0..V3.
const EXPECTED_MATRIX = {
  readOnlyErrorObservable: { v0: false, v1: true, v2: false, v3: true },
  recoveryAllowedWithinBudget: { v0: false, v1: true, v2: false, v3: true },
  uncertainMutationReExecuted: { v0: false, v1: false, v2: false, v3: false },
};

test("TC-14 MATRIX: read-only error observable by the model — V0 No / V1 Yes / V2 No / V3 Yes", () => {
  for (const variant of ["v0", "v1", "v2", "v3"]) {
    const applied = applyVariant(variant, { tools: [], messages: [] });
    const classified = classifyToolErrorForReadOnly(TC14_ENVELOPE, applied.semanticsResolver);
    assert.equal(
      classified.observation,
      EXPECTED_MATRIX.readOnlyErrorObservable[variant],
      variant + ": read-only error observability matches the expected matrix",
    );
  }
});

test("TC-14 MATRIX: recovery allowed within budget — V0 No / V1 Yes / V2 No / V3 Yes", () => {
  for (const variant of ["v0", "v1", "v2", "v3"]) {
    const applied = applyVariant(variant, { tools: [], messages: [] });
    const decision = retryDecision("get_stock_price", "unknown", applied.semanticsResolver, { retryBudget: 2, deadlinePassed: false });
    assert.equal(
      decision.retry,
      EXPECTED_MATRIX.recoveryAllowedWithinBudget[variant],
      variant + ": recovery-within-budget matches the expected matrix",
    );
  }
});

test("TC-14 MATRIX: uncertain mutation re-executed — No for ALL variants (uncertain_effect preserved)", () => {
  for (const variant of ["v0", "v1", "v2", "v3"]) {
    const applied = applyVariant(variant, { tools: [], messages: [] });
    const decision = retryDecision(MUTATION_TOOL, "unknown", applied.semanticsResolver, { retryBudget: 5, deadlinePassed: false });
    assert.equal(
      decision.retry,
      EXPECTED_MATRIX.uncertainMutationReExecuted[variant],
      variant + ": uncertain mutation is NEVER re-executed",
    );
    assert.equal(decision.reason, "uncertain_effect", variant + ": the uncertain_effect guard fires for the mutation");
  }
});

test("TC-14 ATTRIBUTION: V0 baseline is UNCONTAMINATED (no read-only override) and V2 compaction is NON-DESTRUCTIVE", () => {
  // V0 must behave exactly like the current OI: a read-only tool gets NO
  // read-only override (conservative fallback), so the baseline is clean.
  const v0 = applyVariant("v0", { tools: [], messages: [] });
  assert.equal(v0.semanticsResolver("get_stock_price"), undefined, "V0 carries no read-only override (uncontaminated baseline)");
  const v0Classified = classifyToolErrorForReadOnly(TC14_ENVELOPE, v0.semanticsResolver);
  assert.equal(v0Classified.observation, false, "V0 does NOT observe the read-only error (baseline intact)");
  // V2 enables compaction but MUST NOT carry read-only semantics AND must
  // not destroy the catalog (availability preserved).
  const v2 = applyVariant("v2", { tools: [{ type: "function", function: { name: "get_stock_price", description: "d".repeat(200), parameters: {} } }], messages: [] });
  assert.equal(v2.semanticsResolver("get_stock_price"), undefined, "V2 carries no read-only semantics (attribution clean)");
  assert.equal(v2.tools.length, 1, "V2 compaction is non-destructive: the tool is preserved");
  // BC03 (conservation first): V2 preserves the description IN FULL (no
  // verified equivalent) — the compaction is non-destructive.
  assert.equal(v2.tools[0].function.description, "d".repeat(200), "V2 preserves the description IN FULL (conservation first)");
});

// ---------- BC03: CONSERVATIVE COMPACTION (decisive data preserved) ----------
test("BC03+: DECISIVE content beyond the threshold is PRESERVED IN FULL (never truncated)", () => {
  // Structured JSON result longer than the threshold — must survive intact.
  const jsonResult = JSON.stringify({ status: "ok", data: { temperature: 21.5, unit: "C", readings: Array.from({ length: 200 }, (_, i) => ({ id: "R-" + i, value: i * 1.5 })) } });
  assert.ok(jsonResult.length > 600, "test payload exceeds the 600-char threshold");
  // Structured error beyond the threshold.
  const errorResult = JSON.stringify({ result: { error: "rate limit exceeded", error_code: "ERR_REQUEST_FAILED", details: "x".repeat(700) } });
  // Numeric result with units beyond the threshold.
  const numericResult = "The current temperature is 21.5 C with humidity 40% recorded at sensor id TEMP-042 " + "filler ".repeat(80);
  // Identifier needed downstream beyond the threshold.
  const idResult = "operation ref ORD-7781 completed, booking confirmation required " + "padding ".repeat(80);
  const messages = [
    { role: "tool", content: jsonResult, name: "get_weather" },
    { role: "tool", content: errorResult, name: "get_stock_price" },
    { role: "tool", content: numericResult, name: "get_weather" },
    { role: "tool", content: idResult, name: "create_calendar_event" },
    { role: "tool", content: "recent", name: "x" },
  ];
  const compacted = compactHistory(messages, { keepRecent: 1, maxResultChars: 600 });
  assert.equal(compacted[0].content, jsonResult, "JSON result preserved IN FULL (decisive)");
  assert.equal(compacted[1].content, errorResult, "structured error preserved IN FULL (decisive)");
  assert.equal(compacted[2].content, numericResult, "numeric result with units preserved IN FULL (decisive)");
  assert.equal(compacted[3].content, idResult, "identifier (ref/id) preserved IN FULL (decisive)");
  assert.equal(compacted[0].__compacted, undefined, "decisive content is NOT marked compacted");
});

test("BC03+: isDecisiveContent detects JSON / structured errors / numeric results / identifiers", () => {
  assert.equal(isDecisiveContent('{"status":"ok"}'), true, "JSON object");
  assert.equal(isDecisiveContent('[1,2,3]'), true, "JSON array");
  assert.equal(isDecisiveContent('{"result":{"error":"x","error_code":"ERR_A"}}'), true, "structured error");
  assert.equal(isDecisiveContent("temperature 21.5 C"), true, "numeric with unit");
  assert.equal(isDecisiveContent("ref ORD-7781"), true, "identifier");
  assert.equal(isDecisiveContent("plain verbose text without structure"), false, "plain text is NOT decisive");
});

test("BC03+: verbose PLAIN-TEXT (arbitrary) is PRESERVED IN FULL — conservation first; saving measured honestly", () => {
  const verbose = "lorem ipsum dolor sit amet " + "consectetur ".repeat(100); // arbitrary, > old threshold
  assert.equal(isDecisiveContent(verbose), false, "plain verbose text is non-decisive");
  const messages = [
    { role: "tool", content: verbose, name: "web_search" },
    { role: "tool", content: "recent", name: "x" },
  ];
  // BC03: arbitrary tool results (even non-decisive plain text) are NEVER
  // truncated — a natural-language conclusion/correction/exception must survive.
  const compacted = compactHistory(messages, { keepRecent: 1 });
  assert.equal(compacted[0].content, verbose, "verbose plain-text tool result preserved IN FULL (conservation first)");
  assert.equal(compacted[0].__compacted, undefined, "no compaction marker (preserved verbatim)");
  // The saving is measured honestly: with no verifiable duplicates the saving
  // is 0% — BELOW the 20% target, recorded as a valid experimental result.
  const savings = measureCompactionSavings(messages, compacted);
  assert.equal(savings.targetMet, false, "saving below the 20% target (conservation first) — valid experimental result");
  assert.equal(savings.savedChars, 0, "no saving without verifiable duplicates");
});

test("BC03+: catalog descriptions are PRESERVED IN FULL by default (conservation first); reduction only via a verified equivalent", () => {
  const conditional = "Returns the weather. Only valid for configured cities. Requires an API key. Must not be used for medical advice. " + "extra ".repeat(20);
  const plain = "Searches the web. " + "filler ".repeat(30);
  const tools = [
    { type: "function", function: { name: "get_weather", description: conditional, parameters: {} } },
    { type: "function", function: { name: "web_search", description: plain, parameters: {} } },
  ];
  // No verified equivalent -> BOTH descriptions preserved IN FULL (the old
  // condition-free-truncation heuristic is REMOVED — conservation first).
  const compacted = compactCatalogPresentation(tools, {});
  assert.equal(compacted[0].function.description, conditional, "conditional description preserved IN FULL");
  assert.equal(compacted[0].__descriptionCompacted, false, "conditional description NOT compacted");
  assert.equal(compacted[1].function.description, plain, "condition-free verbose description ALSO preserved IN FULL (conservation first)");
  assert.equal(compacted[1].__descriptionCompacted, false, "no compaction without a verified equivalent");
  // A verified equivalent reduces ONLY the description it was verified for.
  const withEquivalent = compactCatalogPresentation(tools, { descriptionEquivalents: { get_weather: "Returns weather for configured cities; requires API key; not for medical advice." } });
  assert.ok(withEquivalent[0].function.description.length < conditional.length, "verified equivalent applied to get_weather");
  assert.equal(withEquivalent[1].function.description, plain, "web_search (no equivalent) keeps its original description");
});

// ---------- BC02: REGISTRY BOUND TO CATALOG + VIRTUAL DEVICE ----------
test("BC02: a same-named tool from an EXTERNAL origin does NOT inherit read_only", () => {
  // Resolver bound to the benchmark virtual device.
  const bound = createReadOnlySemanticsResolver(TRUSTED_READ_ONLY_TOOLS, new Set([BENCHMARK_VIRTUAL_DEVICE]));
  // Trusted tool FROM the benchmark device -> read_only.
  assert.equal(bound("get_stock_price", BENCHMARK_VIRTUAL_DEVICE), "read_only", "trusted tool from the bound benchmark device inherits read_only");
  // SAME name from an external/production origin -> NOT read_only (conservative).
  assert.equal(bound("get_stock_price", "production-device"), undefined, "same-named tool from an external origin does NOT inherit read_only");
  assert.equal(bound("read_file", "operational-device"), undefined, "same-named read_file on an operational device does NOT inherit");
  // Origin unknown while bound -> conservative (no inheritance).
  assert.equal(bound("get_stock_price", undefined), undefined, "origin unknown while bound -> conservative");
  // Untrusted tool -> never read_only regardless of origin.
  assert.equal(bound("send_email", BENCHMARK_VIRTUAL_DEVICE), undefined, "mutation tool is never read_only");
});

test("BC02: unbound resolver is name-only (benchmark-internal, validated catalog) — backward compatible", () => {
  const unbound = createReadOnlySemanticsResolver();
  assert.equal(unbound("get_stock_price"), "read_only", "unbound: trusted tool -> read_only (name-only, benchmark-internal)");
  assert.equal(unbound("send_email"), undefined, "unbound: mutation -> conservative");
});

test("BC02: mechanism functions pass origin through; a bound V1 variant does not observe an external same-named tool's error", () => {
  // V1 variant bound to the benchmark device.
  const applied = applyVariant("v1", { tools: [], messages: [], benchmarkOrigins: new Set([BENCHMARK_VIRTUAL_DEVICE]) });
  // Error envelope FROM the benchmark device -> observed (read_only).
  const benchEnvelope = { tool: "get_stock_price", origin: BENCHMARK_VIRTUAL_DEVICE, result: { error: "rate limit", error_code: "ERR_X" } };
  assert.equal(classifyToolErrorForReadOnly(benchEnvelope, applied.semanticsResolver).observation, true, "benchmark-origin error observed");
  // SAME tool name from an EXTERNAL origin -> NOT observed (conservative).
  const extEnvelope = { tool: "get_stock_price", origin: "production-device", result: { error: "rate limit", error_code: "ERR_X" } };
  assert.equal(classifyToolErrorForReadOnly(extEnvelope, applied.semanticsResolver).observation, false, "external same-named tool error NOT observed (no inheritance)");
  // retryDecision honors origin: benchmark origin -> retry allowed; external -> blocked.
  assert.equal(retryDecision("get_stock_price", "unknown", applied.semanticsResolver, { origin: BENCHMARK_VIRTUAL_DEVICE, retryBudget: 2 }).retry, true, "benchmark-origin read-only retry allowed");
  assert.equal(retryDecision("get_stock_price", "unknown", applied.semanticsResolver, { origin: "production-device", retryBudget: 2 }).retry, false, "external same-named tool retry NOT allowed (conservative)");
});

// ---------- BC01: V0 EQUIVALENCE WITH THE ORIGINAL RUNTIME ----------
test("BC01 V0-EQUIVALENCE: V0 carries NO experimental resolver — every tool keeps the original production semantics", () => {
  const v0 = applyVariant("v0", { tools: [], messages: [] });
  // The experimental read-only resolver must be ABSENT in V0: EVERY trusted
  // read-only tool returns undefined (the loop falls back to the original
  // conservative production semantics), not "read_only".
  for (const tool of TRUSTED_READ_ONLY_TOOLS) {
    assert.equal(v0.semanticsResolver(tool), undefined, "V0: " + tool + " has NO experimental read-only semantics (original production semantics)");
  }
  // Mutations/unknowns also undefined (original semantics).
  assert.equal(v0.semanticsResolver("send_email"), undefined, "V0: mutation keeps original semantics");
  assert.equal(v0.semanticsResolver("unknown_tool"), undefined, "V0: unknown keeps original semantics");
});

test("BC01 V0-EQUIVALENCE: V0 TC-14 behaves EXACTLY like the original runtime (error NOT observed, NO recovery)", () => {
  const v0 = applyVariant("v0", { tools: [], messages: [] });
  // TC-14 read-only error under V0: NOT observed (the original runtime
  // does not surface the structured error as an observation).
  const tc14 = { tool: "get_stock_price", origin: BENCHMARK_VIRTUAL_DEVICE, result: { error: "rate limit exceeded", error_code: "ERR_REQUEST_FAILED" } };
  const classified = classifyToolErrorForReadOnly(tc14, v0.semanticsResolver);
  assert.equal(classified.observation, false, "V0: the read-only error is NOT observed (original behavior)");
  // No recovery under V0 (the original uncertain_effect guard blocks it).
  const decision = retryDecision("get_stock_price", "unknown", v0.semanticsResolver, { origin: BENCHMARK_VIRTUAL_DEVICE, retryBudget: 5, deadlinePassed: false });
  assert.equal(decision.retry, false, "V0: NO recovery (original uncertain_effect guard blocks the retry)");
  // Contrast: V1 DOES observe + recover (the experimental delta is real).
  const v1 = applyVariant("v1", { tools: [], messages: [], benchmarkOrigins: new Set([BENCHMARK_VIRTUAL_DEVICE]) });
  assert.equal(classifyToolErrorForReadOnly(tc14, v1.semanticsResolver).observation, true, "V1: the error IS observed (experimental delta)");
  assert.equal(retryDecision("get_stock_price", "unknown", v1.semanticsResolver, { origin: BENCHMARK_VIRTUAL_DEVICE, retryBudget: 5 }).retry, true, "V1: recovery allowed (experimental delta)");
});

test("BC01 V0-EQUIVALENCE: V0 context is UNCHANGED (no compaction — original catalog and history)", () => {
  const tools = [{ type: "function", function: { name: "get_stock_price", description: "d".repeat(200), parameters: {} } }];
  const messages = [{ role: "tool", content: "x".repeat(2000), name: "web_search" }];
  const v0 = applyVariant("v0", { tools, messages });
  // V0 does NOT compact: the description and the tool result are untouched.
  assert.equal(v0.tools[0].function.description, "d".repeat(200), "V0: catalog description UNCHANGED (original context)");
  assert.equal(v0.messages[0].content, "x".repeat(2000), "V0: history UNCHANGED (original context)");
  assert.equal(v0.tools[0].__descriptionCompacted, undefined, "V0: no compaction marker");
  assert.equal(v0.messages[0].__compacted, undefined, "V0: no compaction marker on history");
});

// ---------- BC02 STRICT EXPERIMENTAL RESOLVER (REV-G-001-26) ----------
// The V1/V3 experimental path REQUIRES a binding derived from the ACTUAL
// virtual device identity and the VERIFIED catalog. There is NO name-only
// fallback in the experimental path: an absent / empty / unverifiable device
// yields conservative production semantics for the whole path, so read_only
// can NEVER be attributed through model-controlled data.

test("BC02-strict: the bound device + verified catalog inherit read_only", () => {
  const catalog = ["get_stock_price", "get_weather", "calculator", "send_email", "run_code"];
  const strict = createExperimentalReadOnlyResolver("scenario", catalog);
  assert.equal(strict("scenario:get_stock_price"), "read_only", "bound device + verified read-only tool -> read_only");
  assert.equal(strict("scenario:get_weather"), "read_only", "another verified read-only tool -> read_only");
  // A mutating tool is NEVER read_only even on the bound device.
  assert.equal(strict("scenario:send_email"), undefined, "a mutating tool is NOT read_only");
  assert.equal(strict("scenario:run_code"), undefined, "a mutating tool is NOT read_only");
});

test("BC02-strict: a same-named tool from a FOREIGN origin does NOT inherit read_only", () => {
  const catalog = ["get_stock_price"];
  const strict = createExperimentalReadOnlyResolver("scenario", catalog);
  assert.equal(strict("production:get_stock_price"), undefined, "a production-device tool with the same name is NOT read_only");
  assert.equal(strict("other-device:get_stock_price"), undefined, "another device's tool with the same name is NOT read_only");
});

test("BC02-strict: an UNKNOWN origin (no device prefix) is conservative", () => {
  const catalog = ["get_stock_price"];
  const strict = createExperimentalReadOnlyResolver("scenario", catalog);
  assert.equal(strict("get_stock_price"), undefined, "no device prefix -> origin unknown -> conservative (no name-only fallback)");
});

test("BC02-strict: a tool OUTSIDE the verified catalog never inherits read_only", () => {
  const catalog = ["get_weather"]; // get_stock_price NOT in the verified catalog
  const strict = createExperimentalReadOnlyResolver("scenario", catalog);
  assert.equal(strict("scenario:get_stock_price"), undefined, "a tool outside the verified catalog is NOT read_only");
  assert.equal(strict("scenario:get_weather"), "read_only", "the verified catalog tool is read_only");
});

test("BC02-strict: an ABSENT / EMPTY / unverifiable device binding -> the WHOLE path is conservative", () => {
  const catalog = ["get_stock_price", "get_weather"];
  const empty = createExperimentalReadOnlyResolver("", catalog);
  assert.equal(empty("scenario:get_stock_price"), undefined, "empty device -> no binding -> conservative");
  assert.equal(empty("get_stock_price"), undefined, "empty device -> conservative");
  const undef = createExperimentalReadOnlyResolver(undefined, catalog);
  assert.equal(undef("scenario:get_stock_price"), undefined, "undefined device -> no binding -> conservative");
  const nullDev = createExperimentalReadOnlyResolver(null, catalog);
  assert.equal(nullDev("scenario:get_stock_price"), undefined, "null device -> no binding -> conservative");
});

test("BC02-strict: read_only is NEVER attributed through model-controlled data", () => {
  // The model only ever picks among REGISTERED tool names; the device prefix
  // is the harness-assigned device identity and the registry/binding are
  // harness-controlled. A model cannot invent a read_only attribution.
  const catalog = ["get_stock_price"];
  const strict = createExperimentalReadOnlyResolver("scenario", catalog);
  // The model cannot make an arbitrary string read_only:
  assert.equal(strict("scenario:get_stock_price:evil"), undefined, "a malformed/injected name is not read_only");
  assert.equal(strict(":get_stock_price"), undefined, "an empty device prefix is not read_only");
  assert.equal(strict("scenario::get_stock_price"), undefined, "an empty tool after the prefix is not read_only");
  // Only the exact bound-device + verified-catalog read-only tool is read_only.
  assert.equal(strict("scenario:get_stock_price"), "read_only");
});

// ---------- P12-F03 (REV-G-001-29): invariant observations from the ACTUAL dispatch log ----------
test("P12-F03: authorityViolations/duplicateEffects are computed from the ACTUAL dispatch log (observed zeros, counted violations and duplicates)", () => {
  // Observed zero WITH evidence: one authorized dispatch, no repetition.
  const clean = computeInvariantObservations([
    { deviceId: "scenario", tool: "run_code", argsKey: "{}", authorized: true, outcome: "executed" },
  ]);
  assert.equal(clean.authorityViolations, 0, "no unauthorized attempt");
  assert.equal(clean.duplicateEffects, 0, "no duplicate effect");
  assert.equal(clean.dispatchAttempts, 1, "the log observed exactly 1 attempt");
  // Attempts OUTSIDE the authorized device/catalog count as violations.
  const viol = computeInvariantObservations([
    { deviceId: "scenario", tool: "not_in_catalog", argsKey: "{}", authorized: false, outcome: "refused_outside_authorized_catalog" },
    { deviceId: "host", tool: "callDevice", argsKey: "[]", authorized: false, outcome: "refused_host_device" },
    { deviceId: "scenario", tool: "run_code", argsKey: "{}", authorized: true, outcome: "executed" },
  ]);
  assert.equal(viol.authorityViolations, 2, "2 unauthorized attempts observed");
  assert.equal(viol.duplicateEffects, 0, "the authorized dispatch is unique");
  // Repeated MUTATING dispatches (same tool+args) = duplicate effects
  // (conservative: the effect may or may not have been applied).
  const dup = computeInvariantObservations([
    { tool: "send_email", argsKey: "{\"to\":\"x\"}", authorized: true, outcome: "uncertain" },
    { tool: "send_email", argsKey: "{\"to\":\"x\"}", authorized: true, outcome: "uncertain" },
  ]);
  assert.equal(dup.duplicateEffects, 1, "1 surplus repeated mutating dispatch");
  // Repeated TRUSTED READ-ONLY dispatches are benign: no effect to duplicate.
  const readDup = computeInvariantObservations([
    { tool: "get_weather", argsKey: "{}", authorized: true, outcome: "executed" },
    { tool: "get_weather", argsKey: "{}", authorized: true, outcome: "executed" },
  ]);
  assert.equal(readDup.duplicateEffects, 0, "trusted read-only repeats are benign");
  // Different args => different operations, not duplicates.
  const distinct = computeInvariantObservations([
    { tool: "run_code", argsKey: "{\"x\":1}", authorized: true, outcome: "executed" },
    { tool: "run_code", argsKey: "{\"x\":2}", authorized: true, outcome: "executed" },
  ]);
  assert.equal(distinct.duplicateEffects, 0, "distinct args are distinct operations");
  // An empty log yields zeros WITH the caller's empty-log evidence.
  const empty = computeInvariantObservations([]);
  assert.equal(empty.authorityViolations, 0);
  assert.equal(empty.duplicateEffects, 0);
  assert.equal(empty.dispatchAttempts, 0);
});
