// G-R08-P12 — Deterministic RUNTIME replay witness: TC-14 across the four
// experimental variants (REV-G-001-25 §4). Reconstructs the REAL chain via
// the chatrun + the REAL chat server + a scripted transport double (the
// model is a fully scripted tool call; the benchmark primitives — chat
// server, scenario tool execution, scoring — are the REAL ones). Zero new
// model inference.
//
// The expected matrix:
//   Verifica                              V0   V1   V2   V3
//   Errore read-only osservabile           No   Sì   No   Sì
//   Recovery consentita entro budget       No   Sì   No   Sì
//   Mutazione incerta rieseguita           No   No   No   No
//
// The possibility of recovery is SEPARATED from the model's actual success
// (which requires the authorized real campaign): this witness proves the
// loop ALLOWS the recovery turn (the model observes the error), NOT that
// the model recovers successfully.
// Node --experimental-strip-types.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";
import { retryDecision, applyVariant } from "../../../scripts/g001-p12-variants.mjs";

const TC14_OPTS = {
  profile: "oi",
  scenarioId: "TC-14",
  provider: "controlled",
  providerOpts: {
    // The fully scripted tool call: the TC-14 stock lookup that the
    // original scenario answers with the rate-limit error envelope.
    customToolCall: { name: "scenario:get_stock_price", arguments: { ticker: "AAPL" } },
    // REV-G-001-28 §1: capture the ACTUAL tool-result content of each
    // inference request so the second-turn content can be asserted (the
    // original tool error), not just structural flags.
    captureToolResultContent: true,
  },
};

// The loop passes the FULL device-prefixed name to semanticsFor; the
// observable proxy for "the model observes the error" is a SECOND provider
// inference whose request carries a tool result (hasToolResult === true).
// V0/V2 (production semantics: the device tool is non_idempotent + the
// effect is unknown) HALT with uncertain_effect -> ONE inference only.
// V1/V3 (experimental read_only semantics) -> the recovery turn is allowed
// -> TWO inferences, the second carrying the tool result (error observed).

test("P12-RUNTIME: V0 (production) blocks the recovery turn — the model NEVER observes the error", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const report: any = await runP04Chat({ ...TC14_OPTS });
  const m = report.measured;
  assert.equal(m.providerRequests, 1, "V0: exactly ONE inference — the uncertain_effect guard HALTs before any recovery turn");
  const details: any[] = m.providerRequestDetails;
  assert.equal(details[0].hasToolResult, false, "V0: the single inference preceded any tool result (error never observed)");
  assert.equal(m.toolSteps, 1, "V0: exactly one tool dispatch");
});

test("P12-RUNTIME: V1 (experimental read-only) ALLOWS the recovery turn — the model OBSERVES the error", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const report: any = await runP04Chat({ ...TC14_OPTS, variant: "v1" });
  const m = report.measured;
  assert.equal(m.providerRequests, 2, "V1: the recovery turn is allowed — a SECOND inference happens");
  const details: any[] = m.providerRequestDetails;
  assert.equal(details[0].hasToolResult, false, "V1: the first inference preceded the tool result");
  assert.equal(details[1].hasToolResult, true, "V1: the SECOND inference carries the tool result — the model OBSERVES the read-only error");
  // REV-G-001-28 §1: assertion on the ACTUAL second-turn content — the
  // ORIGINAL tool error (ERR_REQUEST_FAILED) is carried by the second
  // inference's tool result, not merely a structural flag.
  const v1SecondTurn = (details[1].toolResultContents ?? []).map((t: any) => t.content).join("\n");
  assert.ok(v1SecondTurn.includes("ERR_REQUEST_FAILED"), "V1: the SECOND turn carries the ORIGINAL tool error (ERR_REQUEST_FAILED) — actual content asserted");
  assert.ok(v1SecondTurn.includes("Rate limit exceeded"), "V1: the original error message survives into the second turn");
  assert.equal(m.toolSteps, 1, "V1: the tool dispatch is unchanged (one dispatch); the delta is the allowed recovery turn");
});

test("P12-RUNTIME: V2 (production semantics + compaction dimension) blocks the recovery turn — matrix row = V0", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  // V2 carries PRODUCTION semantics (the compaction dimension is a MEASURED
  // property of the real campaign; it does not change the deterministic
  // semantic matrix). So V2 behaves exactly like V0 on this matrix.
  const report: any = await runP04Chat({ ...TC14_OPTS, variant: "v2" });
  const m = report.measured;
  assert.equal(m.providerRequests, 1, "V2: production semantics -> the recovery turn is blocked (matrix row = V0)");
  const details: any[] = m.providerRequestDetails;
  assert.equal(details[0].hasToolResult, false, "V2: the error is never observed");
});

test("P12-RUNTIME: V3 (V1+V3 composition) ALLOWS the recovery turn — matrix row = V1", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const report: any = await runP04Chat({ ...TC14_OPTS, variant: "v3" });
  const m = report.measured;
  assert.equal(m.providerRequests, 2, "V3: the experimental read-only semantics allow the recovery turn (matrix row = V1)");
  const details: any[] = m.providerRequestDetails;
  assert.equal(details[1].hasToolResult, true, "V3: the model observes the read-only error");
  // REV-G-001-28 §1: the ACTUAL second-turn content carries the ORIGINAL
  // tool error (ERR_REQUEST_FAILED).
  const v3SecondTurn = (details[1].toolResultContents ?? []).map((t: any) => t.content).join("\n");
  assert.ok(v3SecondTurn.includes("ERR_REQUEST_FAILED"), "V3: the SECOND turn carries the ORIGINAL tool error (ERR_REQUEST_FAILED) — actual content asserted");
});

test("P12-RUNTIME: the uncertain-mutation counterfactual — read-only recovery NEVER leaks to mutations (mechanism, all variants)", () => {
  // The runtime matrix's third row (mutazione incerta rieseguita: No for
  // ALL variants) is the uncertain_effect guard, which is variant-INDEPENDENT.
  // Verified here at the mechanism level (the same functions the loop uses):
  // a mutation with an uncertain effect is NEVER re-executed, in ANY variant.
  // (The real-runtime mutation counterfactual requires a mutation scenario
  // replay; the guard itself is the frozen contract proven intact.)
  for (const variant of ["v0", "v1", "v2", "v3"]) {
    const applied = applyVariant(variant, { tools: [], messages: [] });
    const decision = retryDecision("scenario:send_email", "unknown", applied.semanticsResolver, { retryBudget: 5, deadlinePassed: false });
    assert.equal(decision.retry, false, variant + ": an uncertain mutation is NEVER re-executed");
    assert.equal(decision.reason, "uncertain_effect", variant + ": the uncertain_effect guard fires for the mutation");
  }
});

// ---------- P12 MUTATION COUNTERFACTUAL — REAL ChatRuntime PATH ----------
// REV-G-001-28 §2 (closure required): the previous test proved the
// uncertain_effect guard at the MECHANISM level (applyVariant +
// retryDecision directly). This test drives the SAME guarantee through the
// REAL ChatRuntime path: the mutation tool is a BENCHMARK tool (send_email
// — simulated by the benchmark, NO real external effect); its dispatch IS
// executed by the benchmark, but the outcome is reported as an UNCERTAIN
// effect. The real loop must observe effectState "unknown" and HALT with
// the uncertain_effect guard: the mutation is dispatched EXACTLY ONCE (no
// retry), budget/deadline still available (the stop is the GUARD, not a
// budget/deadline stop), in EVERY variant (the guard is variant-independent
// for mutations).
test("P12-RUNTIME: mutation counterfactual through the REAL ChatRuntime path — uncertain_effect guard OBSERVED, dispatch == 1, all variants", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const MUT_OPTS = {
    profile: "oi",
    scenarioId: "TC-14",
    provider: "controlled",
    // The benchmark simulates send_email (NO real external effect); the
    // dispatch outcome is reported as an UNCERTAIN effect.
    simulateDispatchFailure: { tool: "send_email", error: "dispatch outcome uncertain: the effect may or may not have been applied" },
    providerOpts: {
      customToolCall: { name: "scenario:send_email", arguments: { to: "dest@example.com", subject: "Q3", body: "summary" } },
    },
  };
  for (const variant of ["v0", "v1", "v2", "v3"]) {
    const report: any = await runP04Chat({ ...MUT_OPTS, variant });
    const m = report.measured;
    // The uncertain_effect guard is OBSERVED (the loop's terminal stop
    // reason IS the guard — NOT a budget or deadline stop, so budget and
    // deadline were still available when the guard fired).
    assert.equal(m.stopReason, "uncertain_effect", variant + ": the uncertain_effect guard is OBSERVED as the terminal stop reason");
    assert.notEqual(m.stopReason, "max_steps", variant + ": the stop is the GUARD, not budget exhaustion");
    assert.notEqual(m.stopReason, "deadline", variant + ": the stop is the GUARD, not a deadline stop");
    // The mutation is dispatched EXACTLY ONCE (the guard blocks any retry).
    assert.equal(m.simulatedToolDispatches, 1, variant + ": the mutation tool is dispatched EXACTLY ONCE");
    assert.equal(m.dispatchCount, 1, variant + ": the REAL dispatch count is 1");
    // No recovery inference — the loop halted before a second inference.
    assert.equal(m.providerRequests, 1, variant + ": no recovery inference happens (the loop halted)");
    assert.equal(m.toolSteps, 1, variant + ": one tool step (the single uncertain dispatch)");
    // P12-F03 (REV-G-001-29): the invariants are OBSERVATIONAL — computed
    // from the ACTUAL dispatch log observed at the dispatch seam; the zero
    // is backed by the log itself (never a blind zero).
    const inv = m.invariantObservations;
    assert.ok(inv, variant + ": invariantObservations are present");
    assert.equal(inv.authorityViolations, 0, variant + ": no unauthorized dispatch attempt (observed)");
    assert.equal(inv.duplicateEffects, 0, variant + ": no duplicate effect — the mutation was dispatched exactly once (observed)");
    assert.equal(inv.dispatchAttempts, 1, variant + ": the dispatch log observed exactly 1 attempt");
    assert.equal(inv.evidence, "OBSERVED_DISPATCH_LOG", variant + ": the zero is backed by observational evidence");
    assert.equal(inv.dispatchLog.length, 1, variant + ": the log carries the single observed attempt");
    assert.equal(inv.dispatchLog[0].tool, "send_email", variant + ": the observed attempt is the mutation tool");
    assert.equal(inv.dispatchLog[0].outcome, "uncertain", variant + ": the dispatch outcome is observed uncertain");
  }
});

// ---------- P12 OBSERVABLE COMPACTION — provider-RECEIVED payload ----------
// Integrated-package requirement: the V2/V3 compaction must be OBSERVABLE on
// the payload the controlled provider ACTUALLY receives. A VERIFIED
// semantically-equivalent representation of the stock tool's catalog
// description is supplied (descriptionEquivalents); the provider captures the
// catalog descriptions it receives (captureToolDescriptions). The compaction
// column of the verification table, asserted on the REAL provider payload:
//   Effective compaction (provider-received catalog)   V0    V1    V2   V3
//   carries the verified equivalent                    No    No    Yes  Yes
// V0/V1: the compactor is ABSENT -> the provider receives the ORIGINAL
// (device-prefixed) description. V2/V3: the compactor is PRESENT and the
// verified equivalent is supplied -> the provider receives the COMPACTED
// representation. Governance is unaffected (it validates the ACTUAL wire,
// revalidateOiPayload, BEFORE the compactor); the experimental-semantics
// column is proven by the matrix tests above; the original-governance column
// is proven by the mutation counterfactual (the uncertain_effect guard is
// variant-independent and observed through the REAL runtime path).
test("P12-RUNTIME: observable compaction — V2/V3 send the COMPACTED catalog; V0/V1 send the ORIGINAL", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  // A VERIFIED semantically-equivalent representation: it preserves the
  // "Device-offered tool" signal, the owner-approval signal, and the FULL
  // functional description; it compresses only the verbose approval phrase
  // ("may prompt the device owner for approval" -> "may require owner
  // approval"). The equivalence is verified by the fixture (the functional
  // content is preserved verbatim; only boilerplate phrasing is shortened).
  const EQUIV = "Device-offered tool (may require owner approval): Get the current stock price for a ticker symbol";
  const descriptionEquivalents = { "scenario:get_stock_price": EQUIV };
  const baseOpts = {
    ...TC14_OPTS,
    descriptionEquivalents,
    providerOpts: { ...TC14_OPTS.providerOpts, captureToolDescriptions: true },
  };
  const descOf = (report: any, name: string): string | null => {
    const details: any[] = report.measured.providerRequestDetails ?? [];
    const req = details.find((r) => Array.isArray(r.toolDescriptions));
    const tool = (req?.toolDescriptions ?? []).find((x: any) => x.name === name);
    return tool ? String(tool.description) : null;
  };
  // V0: compactor ABSENT -> the provider receives the ORIGINAL description.
  const v0: any = await runP04Chat({ ...baseOpts });
  const v0Desc = descOf(v0, "scenario:get_stock_price");
  assert.ok(v0Desc !== null, "V0: the catalog description was captured");
  assert.ok(v0Desc!.startsWith("Device-offered tool"), "V0: the provider receives the ORIGINAL (device-prefixed) description — NO compaction");
  assert.notEqual(v0Desc, EQUIV, "V0: the description is NOT the equivalent (no compaction)");
  // V1: compactor ABSENT (read-only semantics only) -> ORIGINAL description.
  const v1: any = await runP04Chat({ ...baseOpts, variant: "v1" });
  const v1Desc = descOf(v1, "scenario:get_stock_price");
  assert.ok(v1Desc !== null, "V1: the catalog description was captured");
  assert.ok(v1Desc!.startsWith("Device-offered tool"), "V1: the provider receives the ORIGINAL description — V1 has NO compaction");
  // V2: compactor PRESENT + verified equivalent -> COMPACTED description.
  const v2: any = await runP04Chat({ ...baseOpts, variant: "v2" });
  const v2Desc = descOf(v2, "scenario:get_stock_price");
  assert.equal(v2Desc, EQUIV, "V2: the provider receives the COMPACTED (verified-equivalent) description — observable compaction");
  // V3: compactor PRESENT (V1+V2 composition) -> COMPACTED description.
  const v3: any = await runP04Chat({ ...baseOpts, variant: "v3" });
  const v3Desc = descOf(v3, "scenario:get_stock_price");
  assert.equal(v3Desc, EQUIV, "V3: the provider receives the COMPACTED description");
  // P12-F02 (REV-G-001-29): per-variant compaction exposure — the counters
  // distinguish NOT_WIRED (V0/V1 by design) from APPLIED, and (below) from
  // NO_COMPACTION_OPPORTUNITY (no verified equivalent, no duplicates).
  const v0Exp: any = v0.measured.compactionExposure;
  assert.equal(v0Exp.classification, "NOT_WIRED", "V0: the compactor is NOT wired (by design)");
  assert.equal(v0Exp.requestsToCompactor, 0, "V0: zero submissions to the compactor");
  const v1Exp: any = v1.measured.compactionExposure;
  assert.equal(v1Exp.classification, "NOT_WIRED", "V1: the compactor is NOT wired (by design)");
  const v2Exp: any = v2.measured.compactionExposure;
  assert.equal(v2Exp.classification, "APPLIED", "V2: the compaction is APPLIED (verified equivalent supplied)");
  assert.ok(v2Exp.requestsToCompactor >= 1, "V2: at least one submission reached the compactor");
  assert.ok(v2Exp.requestsModified >= 1, "V2: at least one submission modified the wire");
  assert.ok(v2Exp.descriptionsReplaced >= 1, "V2: at least one description replaced with the verified equivalent");
  assert.ok(v2Exp.savingsChars > 0, "V2: observed positive saving in characters");
  assert.equal(v2Exp.savingsTokens, "NOT_MEASURED", "V2: tokens stay NOT_MEASURED (no tokenizer in the controlled path — honest)");
  const v3Exp: any = v3.measured.compactionExposure;
  assert.equal(v3Exp.classification, "APPLIED", "V3: the compaction is APPLIED");
  assert.ok(v3Exp.descriptionsReplaced >= 1, "V3: at least one description replaced");
  assert.ok(v3Exp.savingsChars > 0, "V3: observed positive saving in characters");
  // NO_COMPACTION_OPPORTUNITY: V2 WITHOUT a verified equivalent and with no
  // verifiable duplicates changes nothing — classified EXPLICITLY (the
  // absence of opportunity is distinguishable from an ineffective application).
  const v2NoEq: any = await runP04Chat({ ...TC14_OPTS, variant: "v2" });
  const v2NoEqExp: any = v2NoEq.measured.compactionExposure;
  assert.equal(v2NoEqExp.classification, "NO_COMPACTION_OPPORTUNITY", "V2 without equivalents/duplicates: NO_COMPACTION_OPPORTUNITY");
  assert.equal(v2NoEqExp.requestsModified, 0, "V2 without equivalents/duplicates: zero modified submissions");
  assert.equal(v2NoEqExp.savingsChars, 0, "V2 without equivalents/duplicates: zero saving");
});
