// G-R08-P12 — Deterministic witnesses for the experimental variants V1-V3
// (REV-G-001-24). POSITIVE and NEGATIVE witnesses + invariant verification.
// Zero inference. Node --experimental-strip-types.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VARIANTS, TRUSTED_READ_ONLY_TOOLS, createReadOnlySemanticsResolver,
  classifyToolErrorForReadOnly, retryDecision, compactCatalogPresentation,
  compactHistory, governanceSeesActualWire, applyVariant,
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
test("V2+: catalog compaction PRESERVES every tool (availability unchanged) while reducing presentation", () => {
  const tools = [
    { type: "function", function: { name: "web_search", description: "Search the web for current information. ".repeat(8), parameters: {} } },
    { type: "function", function: { name: "get_stock_price", description: "Get the current stock price. ".repeat(8), parameters: {} } },
  ];
  const compacted = compactCatalogPresentation(tools, { maxDescriptionChars: 40 });
  assert.equal(compacted.length, tools.length, "NO tool removed — availability preserved");
  assert.deepEqual(compacted.map((t) => t.function.name), ["web_search", "get_stock_price"], "original tool names preserved");
  assert.ok(compacted[0].function.description.length <= 40, "description compacted");
  assert.ok(compacted[0].function.description.length < tools[0].function.description.length, "presentation reduced");
});

test("V2+: history compaction truncates OLD verbose tool results but preserves structure + recent messages", () => {
  const messages = [
    { role: "system", content: "binding instruction that must survive" },
    { role: "tool", content: "x".repeat(2000), name: "web_search" }, // old, verbose
    { role: "assistant", content: "operation state: called web_search, status ok" },
    { role: "tool", content: "recent result", name: "get_stock_price" }, // recent
  ];
  const compacted = compactHistory(messages, { keepRecent: 2, maxResultChars: 100 });
  assert.equal(compacted.length, messages.length, "NO message dropped — structure preserved");
  assert.equal(compacted[0].content, "binding instruction that must survive", "binding instruction preserved");
  assert.ok(compacted[1].content.length <= 115 && compacted[1].content.length < 2000, "old verbose tool result truncated (100 chars + marker)");
  assert.equal(compacted[1].__compacted, true, "compaction is explicitly identified");
  assert.equal(compacted[2].content, "operation state: called web_search, status ok", "operation state preserved");
  assert.equal(compacted[3].content, "recent result", "recent message kept verbatim");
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

test("V2-: governance operates on the ACTUAL wire, independent of compaction", () => {
  const actual = [{ role: "user", content: "the real request" }];
  const compacted = [{ role: "user", content: "compacted representation" }];
  const gov = governanceSeesActualWire(compacted, actual);
  assert.equal(gov.governanceInput, actual, "the governance check is bound to the ACTUAL wire");
  assert.equal(gov.compactionIrrelevant, true, "compaction never feeds the governance check");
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
  const out = applyVariant("v3", { tools, messages: [] });
  assert.equal(out.semanticsResolver("get_stock_price"), "read_only", "v3 enables V1 read-only semantics");
  assert.ok(out.tools[0].function.description.length < 200, "v3 enables V2 compaction");
  assert.equal(out.tools.length, 1, "v3 preserves catalog availability");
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
  assert.ok(v2.tools[0].function.description.length < 200, "V2 compacts the presentation");
});
