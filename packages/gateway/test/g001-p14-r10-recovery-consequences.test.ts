/**
 * G001-P14-R10 — Recovery policies with OPERATIONAL consequences (BC08
 * rework witnesses).
 *
 * The R02 taxonomy classifies failures into retry | observe | reconcile |
 * block (plus authority revocation through the frozen dispatch gate). R10
 * requires each policy to have a DEMONSTRABLE operational consequence:
 *
 *  - retry     => a NEW attempt proceeds within the same run (the frozen
 *                uncertain_effect guard's OWN logic is unchanged: it simply
 *                consumes the evidence-backed effect state; AUTH-06 is
 *                re-passed at every dispatch — W5 proves the recheck is
 *                LIVE);
 *  - observe   => the model RECEIVES the sanitized error observation (the
 *                read-only path keeps the loop alive, so the delivery is
 *                observable on the ACTUAL provider request);
 *  - reconcile => the B-003 verification entry is ACTUALLY INVOKED and
 *                its outcome is part of the observation; the repeat is
 *                refused BEFORE dispatch;
 *  - block     => no new incompatible effect: the repeat is refused (the
 *                refusal SURVIVES a restart through the durable record);
 *  - revocation => no subsequent dispatch (the frozen AUTH-06 live recheck
 *                refuses the next dispatch);
 *  - plus the requested alternative-strategy witness: after an UNCERTAIN
 *    effect the model proposes an alternative — repeating the SAME
 *    unresolved effect is BLOCKED (even after a restart) while the
 *    compatible alternative proceeds.
 *
 * The accepted R02 classification findings are NOT repeated; these
 * witnesses prove the RUNTIME consequences through the REAL chat runtime +
 * the controlled provider.
 *
 * Deterministic + isolated; the frozen contracts A–F, the AUTH-06 dispatch
 * gate and the uncertain_effect guard are NOT altered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";
const BASE10 = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };

const A_CALL = { name: "scenario:send_email", arguments: { to: "team@example.org", subject: "Q3 report", body: "quarterly summary" } };
const B_CALL = { name: "scenario:send_email", arguments: { to: "alt@example.org", subject: "different thread", body: "other matter" } };
const STOCK_CALL = { name: "scenario:get_stock_price", arguments: { ticker: "AAPL" } };
const FAIL_EMAIL = { tool: "send_email" };

/** All tool-result contents the provider ACTUALLY received, across requests. */
function toolResults(run: any): string[] {
  return (run.measured.providerRequestDetails ?? []).flatMap((d: any) =>
    (d.toolResultContents ?? []).map((x: any) => String(x.content)),
  );
}

// ===========================================================================
// W1 — retry: a NEW attempt proceeds (verified ABSENT evidence propagates)
// ===========================================================================

test("R10-W1 (retry): verified-ABSENT evidence => policy=retry => the frozen guard consumes the evidence-backed state and a NEW attempt proceeds (dispatch 2); AUTH-06 re-passed at every dispatch", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const run = await runP04Chat({
    ...BASE10,
    p14: {
      recovery: {
        // Authoritative verified evidence: the effect is ABSENT => a retry
        // duplicates NO effect => retry authorized (no blocked record; the
        // guard's own logic is unchanged — it consumes the evidence-backed
        // state instead of the adapter's conservative placeholder).
        effectEvidenceFor: (ref: string) => (ref === "oi-turn-1" ? { state: "absent", source: "verified" } : undefined),
      },
    },
    simulateDispatchFailure: FAIL_EMAIL,
    providerOpts: { scenarioScript: { sequence: [A_CALL, A_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  assert.equal(run.measured.dispatchCount, 2, "the retry IS a new attempt: the second dispatch proceeds (dispatch 2)");
  const contents = toolResults(run);
  assert.ok(contents.some((c) => c.includes("policy=retry")), "the first failure is classified retry (verified ABSENT)");
  assert.ok(!contents.some((c) => c.includes("replay blocked")), "no replay block: the retry was NOT refused");
  assert.equal(run.measured.stopReason, "uncertain_effect", "the SECOND failure is truly uncertain (no evidence) => the frozen guard halts (unchanged)");
});

// ===========================================================================
// W2 — observe: the model RECEIVES the sanitized error observation
// ===========================================================================

test("R10-W2 (observe): policy=observe => the model RECEIVES the sanitized observation on the ACTUAL provider request; internal identifiers never leak; no retry is presented as safe", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  // The read-only path keeps the frozen loop alive (read-only actions are
  // always retryable), so the observation delivery is observable on the
  // ACTUAL next provider request. Authoritative OBSERVED evidence of an
  // INDETERMINATE state yields policy=observe (evidence prevails over the
  // read-only declaration — the accepted R02 rule).
  const run = await runP04Chat({
    ...BASE10,
    p14: {
      recovery: {
        effectEvidenceFor: (ref: string) => (ref === "oi-turn-1" ? { state: "indeterminate", source: "observed" } : undefined),
      },
    },
    simulateDispatchFailure: { tool: "get_stock_price" },
    providerOpts: { scenarioScript: { sequence: [STOCK_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  assert.equal(run.measured.dispatchCount, 1, "exactly one dispatch (the uncertain effect)");
  const contents = toolResults(run);
  const observed = contents.find((c) => c.includes("[p14-recovery]"));
  assert.ok(observed, "the sanitized recovery observation reaches the model on the ACTUAL next request");
  assert.match(observed!, /policy=observe/, "the policy is observable");
  assert.match(observed!, /effectState=indeterminate/, "the effect state is observable");
  assert.match(observed!, /INDETERMINATE/, "the reason carries the conservative basis");
  assert.ok(!contents.some((c) => c.includes("oi-turn-")), "internal run identifiers are NEVER surfaced");
  assert.ok(!contents.some((c) => c.includes("policy=retry")), "an indeterminate effect is NEVER presented as retry-safe");
});

// ===========================================================================
// W3 — reconcile: the B-003 verification entry is ACTUALLY INVOKED
// ===========================================================================

test("R10-W3 (reconcile): verified-PARTIAL evidence => policy=reconcile => the B-003 verification hook is INVOKED once with the operation identity; its outcome is part of the observation; the repeat is refused BEFORE dispatch", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const calls: Array<{ ref: string; tool: string; operationKey: string; effectState: string; policy: string }> = [];
  const hook = (req: { ref: string; tool: string; operationKey: string; effectState: string; policy: string }) => {
    calls.push(req);
    return { status: "unresolved" as const, detail: "postcondition not confirmed by the verifier" };
  };
  const run = await runP04Chat({
    ...BASE10,
    p14: {
      recovery: {
        effectEvidenceFor: (ref: string) => (ref === "oi-turn-1" ? { state: "partial", source: "verified" } : undefined),
        reconcileHook: hook,
      },
    },
    simulateDispatchFailure: FAIL_EMAIL,
    providerOpts: { scenarioScript: { sequence: [A_CALL, A_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  assert.equal(calls.length, 1, "the B-003 verification entry is invoked EXACTLY once (for the reconcile failure)");
  assert.equal(calls[0].ref, "oi-turn-1");
  assert.equal(calls[0].tool, "scenario:send_email");
  assert.equal(calls[0].effectState, "partial");
  assert.equal(calls[0].policy, "reconcile");
  assert.ok(String(calls[0].operationKey).includes("send_email"), "the operation identity is carried to the verification entry");
  const contents = toolResults(run);
  assert.ok(contents.some((c) => c.includes("[p14-b003-verification] status=unresolved")), "the verification outcome is part of the observation");
  assert.ok(contents.some((c) => c.includes("postcondition not confirmed")), "the verifier detail is observable");
  assert.equal(run.measured.dispatchCount, 1, "the repeat of the SAME operation is refused BEFORE dispatch");
  assert.ok(contents.some((c) => c.includes("replay blocked")), "the refusal is observable");
});

// ===========================================================================
// W4 — block: no new incompatible effect (the refusal survives a restart)
// ===========================================================================

test("R10-W4 (block): verified-APPLIED evidence => policy=block => the repeat is refused (no duplicate effect) — and the refusal SURVIVES a restart through the durable record", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  // Shared durable record (the R08 persistence seam).
  let persisted: unknown = null;
  const persistence = { load: () => persisted, save: (s: unknown) => { persisted = s; } };
  // Run 1: the dispatch fails with VERIFIED APPLIED evidence => block =>
  // the record is persisted => the frozen guard halts (applied + non-
  // idempotent: unchanged).
  const run1 = await runP04Chat({
    ...BASE10,
    p14: { recovery: { effectEvidenceFor: (ref: string) => (ref === "oi-turn-1" ? { state: "applied", source: "verified" } : undefined), persistence } },
    simulateDispatchFailure: FAIL_EMAIL,
    providerOpts: { scenarioScript: { sequence: [A_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  assert.equal(run1.measured.dispatchCount, 1, "the failing dispatch happened exactly once");
  // The propagated APPLIED state keeps the frozen guard's halt (applied +
  // non-idempotent => NO duplicate effect — the guard's OWN logic, unchanged).
  assert.equal(run1.measured.stopReason, "uncertain_effect", "the guard halts on the propagated applied state (unchanged)");
  // Run 2 (RESTART): the model re-proposes the SAME operation => refused
  // BEFORE dispatch (the durable record); the COMPATIBLE alternative (a
  // different operation identity) proceeds.
  const run2 = await runP04Chat({
    ...BASE10,
    p14: { recovery: { persistence } },
    providerOpts: { scenarioScript: { sequence: [A_CALL, B_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  const contents2 = toolResults(run2);
  assert.ok(contents2.some((c) => c.includes("replay blocked") && c.includes("policy=block")), "the repeat is refused with the block policy (no new incompatible effect)");
  assert.equal(run2.measured.dispatchCount, 1, "ONLY the compatible alternative was dispatched (the refused repeat added NO dispatch)");
});

// ===========================================================================
// W5 — revocation: no subsequent dispatch (the host revocation signal has a
// dispatch-time effect; the frozen AUTH-06 gate stands unchanged)
// ===========================================================================

test("R10-W5 (revocation): a revoked grant => NO subsequent dispatch — the tool is refused BEFORE the adapter (the P14 availability signal is operational; AUTH-06 is unchanged)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const run = await runP04Chat({
    ...BASE10,
    // The host declares the grant REVOKED (the R05 availability input).
    p14: { availability: { revokedGrants: ["scenario:send_email"] } },
    providerOpts: { scenarioScript: { sequence: [A_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  assert.equal(run.measured.dispatchCount, 0, "the revoked tool is NEVER dispatched (no subsequent dispatch)");
  const contents = toolResults(run);
  assert.ok(contents.some((c) => c.includes("authorization revoked")), "the revocation refusal is observable in the surfaced content");
  const denied = (run.measured.broadcasts ?? []).filter((b: any) => b.event === "oi.dispatch.denied");
  assert.ok(denied.length >= 1, "the structured denial event is emitted");
  assert.ok(
    denied.some((b: any) => String(b.detail?.reason ?? "").includes("revoked")),
    "the denial carries the revocation reason",
  );
});

// ===========================================================================
// W6 — alternative strategy after an UNCERTAIN effect (requested witness)
// ===========================================================================

test("R10-W6 (alternative strategy): after an uncertain effect the model proposes an alternative — repeating the SAME unresolved effect is BLOCKED (even after a restart) while the compatible alternative proceeds", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  let persisted: unknown = null;
  const persistence = { load: () => persisted, save: (s: unknown) => { persisted = s; } };
  // Run 1: the dispatch fails UNCERTAIN (no authoritative evidence) =>
  // observe => the record is persisted => the frozen guard halts.
  const run1 = await runP04Chat({
    ...BASE10,
    p14: { recovery: { persistence } },
    simulateDispatchFailure: FAIL_EMAIL,
    providerOpts: { scenarioScript: { sequence: [A_CALL], finalAnswer: "done" } },
  });
  assert.equal(run1.measured.dispatchCount, 1, "the uncertain dispatch happened exactly once");
  assert.equal(run1.measured.stopReason, "uncertain_effect", "the frozen guard halts on the uncertain effect (unchanged)");
  // Run 2 (restart): the model proposes an ALTERNATIVE STRATEGY — it first
  // repeats the SAME unresolved effect => BLOCKED BEFORE dispatch (the
  // durable record survives); then the compatible alternative (a different
  // operation identity) proceeds.
  const run2 = await runP04Chat({
    ...BASE10,
    p14: { recovery: { persistence } },
    providerOpts: { scenarioScript: { sequence: [A_CALL, B_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  const contents2 = toolResults(run2);
  assert.ok(contents2.some((c) => c.includes("replay blocked") && c.includes("policy=observe")), "repeating the SAME unresolved effect is BLOCKED");
  assert.equal(run2.measured.dispatchCount, 1, "the compatible alternative proceeds (dispatched); the unresolved repeat added NO dispatch");
});
