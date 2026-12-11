// INT-30 — B-003 Effect Verification & Operational Resume — acceptance series
// (SPEC-B003 rev.03 §9.2 + §9.3, REV-B-003-03). ONE new series; no existing
// INT series modified; the frozen B-002 suite stays untouched and green.
//
// Subagent D (INDEPENDENT VALIDATION) — owner of this SINGLE new test file.
// Discipline (spec §9): REAL code paths, no mocks of the unit under test;
// only device/verifier TRANSPORTS are faked (programmable fake read-back /
// ledger content at the verifier boundary — never verifiers that bypass the
// kernel/journal validation logic). NEGATIVE paths are mandatory.
//
// Fault-injection techniques (declared per test, per the task brief):
//  - F-1 / F-2: child-process SIGKILL, the SAME pattern as the B-002 suites
//    (durable-kernel-rework INT-07R / durable-kernel-wiring): the child
//    performs clean durable acts, then SIGKILLs itself; recovery assertions
//    run in the parent process (stale-lock recovery included).
//  - F-3: direct journal-file manipulation (torn tail) — the B-001 technique.
//  - F-4: a DELAYED fake verifier transport + a real state change inside
//    the async verification window; the commit-time revalidation must
//    refuse and apply NO evidence.
//
// INTEGRATION STATUS (authoring time): the FROZEN contracts
// (packages/core/src/b003-contracts.ts, commit 6c9244f) plus Subagent A's
// journal/fold/lifecycle extensions, Subagent B's verifier adapters
// (b003-verification.ts) and Subagent C's kernel authority/resume paths are
// ALL LANDED (working tree). Tests exercising the frozen PURE functions and
// the landed APIs RUN. W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly — a
// missing mandatory surface is asserted explicitly (the test FAILS), never a
// silent skip. A signature
// mismatch against the landed code surfaces as a loud failure, never as a
// silent skip.
//
// REV-B-003-04 TARGETED REWORK (PART 6, appended below): W01..W09 acceptance
// witnesses per GPT directive REV-B-003-04 §5 — ownership-bypass
// counterexamples (W02) first, post-crash resume (W01), grants revocation
// (W06), remaining-work binding (W05), cancellation (W07), snapshot
// revalidation (W08), fold parity (W04). Counterexamples that depend on
// Subagent C's (or A's) not-yet-landed rework FAIL LOUDLY as acceptance
// witnesses (W09.8: never a silent pass/skip); the W09 integrity fixes were
// applied to the tests above (CE-1 rename + real exercise, N-10/N-11 strict
// refusal, R-8 no silent early return, F-4 real exercise + strict
// revalidation assertion).
//
// APIs REQUIRED from the implementing agents (see final report):
//  A (journal/fold/lifecycle):
//   - MissionJournal.openMission input gains `durabilityPolicy?: "b003-v1"`.
//   - MissionJournal.dispatchIntent input gains `verifyRef?: VerificationRef`.
//   - MissionJournal.reconcileAttest(input: { missionId: string;
//       payload: ReconciledPayload }): void  — writer gates: group-mandatory
//       evidence, temporal bounds, dispatch existence/ownership, duplicate
//       attestation forbidden, release_quarantine only on QUARANTINED + all
//       resolved + no duplicate release.
//   - Fold applies kind "reconciled" (both variants) WITH the same gates
//       (writer == fold): attest_effect marks the dispatch conclusively
//       resolved (unified predicate §3.2-B) and recomputes UNRESOLVED ->
//       RUNNING when ALL dispatches are resolved; release_quarantine
//       transitions QUARANTINED -> OPEN.
//   - DispatchState rebuilt with verifyRef + conclusive-attestation state;
//     MissionState keeps durabilityPolicy for the WHOLE mission life;
//     B-003 close rule (§3.4.6): closeMission refused while any non-idempotent
//     dispatch is effect-unsettled (stricter than W05).
//  B (verifiers):
//   - EffectVerifier: { verifierId, capability, deviceId?, verify(input):
//       Promise<VerificationEvidence | null> }, verify receives the full
//       dispatch context { dispatchKey, missionId, toolName, argsHash,
//       effectClass, intentTs, verifyRef } and returns the FULL evidence
//       group (§2.2) or null. Capability adapters for fs.write (read-back +
//       operation correlation) and exec (ledger attestation / watermark).
//  C (kernel authority + resume):
//   - DurableKernelOptions gains: durabilityPolicy?: "b003-v1",
//     operatorAuthority?: OperatorAuthority, verifiers?: EffectVerifier[],
//     grantsView?, b003?: { enabled: boolean }.
//   - DurableKernel.reconcileMission(missionId, { operatorId, authContext }):
//       Promise<ReconcileReport>  (per-dispatch applied/not_applied/
//       unknown_retained enumeration; NEVER fabricates receipts).
//   - DurableKernel.resumeMission(missionId, { operatorId, authContext }):
//       Promise<ResumeReport>  (wraps the frozen journal resume + ownership
//       + continuation gate; epoch CAS with pre-acquired expected value).
//   - ExecutionOwnershipRegistry implementation of the FROZEN interface,
//       shared by ALL entry points (factory e.g. createExecutionOwnershipRegistry()).
//   - Continuation gate (§6.3) wired into the resume/continuation path.

import { test } from "node:test";
import assert from "node:assert/strict";
// W01 real-runtime rig (same components as the B-002 acceptance suites):
import { ChatRuntime } from "../src/chat.ts";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { createServer } from "node:http";
import { appendFileSync, existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import {
  MissionJournal,
  LockHeldError,
  IllegalTransitionError,
  AuthorityDeniedError,
  stableHash,
  validateEvidence,
  validateReconciledPayload,
  defaultContinuationGateCheck,
  isDispatchResolvedB003,
  verifyRefDigest,
  canonicalize,
  // REV-B-003-04 FROZEN rework contracts (b003-contracts.ts @ a413b5a):
  foldResumedEpochOk,
  defaultRemainingWorkBindingCheck,
  snapshotRevalidationOk,
  validateVerifyRefRequest,
  SessionsStore,
  MemoryStore,
  GrantsStore,
  type VerificationEvidence,
  type VerificationRef,
  type ReconciledPayload,
} from "@o-harness/core";
import { DurableKernel, ModuleExecutionOwnershipRegistry, defaultOwnershipRegistry } from "../src/core/durable-kernel.ts";
import {
  FsWriteVerifier,
  ExecVerifier,
  DeviceMutationVerifier,
  buildVerifierRegistry,
  resolveVerifier,
  digestReadbackBytes,
  matchesCapabilityPattern,
  FS_WRITE_SEMANTIC_LEVEL,
  EXEC_EXECUTED_LEVEL,
  EXEC_TERMINAL_NON_EXECUTION_LEVEL,
  DEVICE_ACK_LEVEL,
  type VerifyInput,
} from "../src/core/b003-verification.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const JOURNAL_SRC = join(__dirname, "..", "..", "core", "src", "mission-journal.ts");
const CONTRACTS_SRC = join(__dirname, "..", "..", "core", "src", "b003-contracts.ts");

// ============================================================================
// Helpers
// ============================================================================

function tmp(): string { return mkdtempSync(join(tmpdir(), "oi-b003-int30-")); }

function zeroBudgets() { return { stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function baseKernelOpts(stateDir: string, missionId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stateDir,
    missionId,
    sessionId: "s-" + missionId,
    principalId: "p-" + missionId,
    runId: "run-" + missionId,
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-" + missionId,
    budgets: zeroBudgets,
    developmentOnly: true,
    ...over,
  };
}

function journalLines(stateDir: string): any[] {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as any);
}

function journalPath(stateDir: string): string { return join(stateDir, "missions", "journal.jsonl"); }

/** Full evidence group (frozen §2.2 contract) with test defaults. */
function mkEvidence(over: Partial<VerificationEvidence> = {}): VerificationEvidence {
  return {
    missionId: "m",
    dispatchKey: "dk",
    capability: "fs.write",
    deviceId: "dev-1",
    verifyRefDigest: "digest-x",
    state: "applied",
    semanticLevel: "postcondition+correlation",
    evidenceSource: "fs.readback+device-ledger",
    observedAt: Date.now(),
    verifierId: "v-test",
    provenanceFingerprint: "fp-test",
    ...over,
  };
}

// ---- B-003 API availability detection (gating; never masks real failures) --

function journalB003Blocked(): string | null {
  if (typeof (MissionJournal.prototype as any).reconcileAttest !== "function") {
    return "MissionJournal.reconcileAttest (Subagent A: journal/fold/lifecycle)";
  }
  return null;
}

function kernelB003Blocked(): string | null {
  for (const m of ["reconcileMission", "resumeMission"]) {
    if (typeof (DurableKernel.prototype as any)[m] !== "function") {
      return "DurableKernel." + m + " (Subagent C: kernel authority/resume)";
    }
  }
  return null;
}

/** Look for the ExecutionOwnershipRegistry factory among the candidate
 *  modules (frozen interface; the implementation factory is Subagent C's). */
async function findOwnershipFactory(): Promise<((...args: any[]) => any) | null> {
  const names = ["createExecutionOwnershipRegistry", "ModuleExecutionOwnershipRegistry", "InMemoryExecutionOwnershipRegistry", "MemoryExecutionOwnershipRegistry"];
  const modules: any[] = [];
  for (const spec of ["@o-harness/core", "@o-harness/gateway", "../src/core/execution-ownership.ts", "../src/core/durable-kernel.ts"]) {
    try { modules.push(await import(spec)); } catch { /* module not landed */ }
  }
  for (const mod of modules) {
    for (const name of names) {
      if (typeof mod?.[name] === "function") return mod[name];
    }
  }
  return null;
}

// ============================================================================
// PART 1 — FROZEN PURE CONTRACTS (runnable now; must pass)
// ============================================================================

test("INT-30-C1 (N-8): evidence temporal bounds — observedAt < intentTs refused, > commitTime refused, boundaries allowed", () => {
  const intentTs = 1_000;
  const commitTs = 5_000;
  // Below the lower bound: refused, named.
  assert.equal(validateEvidence(mkEvidence({ observedAt: intentTs - 1 }), intentTs, commitTs), "evidence.observedAt < intentTs");
  assert.equal(validateEvidence(mkEvidence({ observedAt: 0 }), intentTs, commitTs), "evidence.observedAt < intentTs");
  // Above the upper bound: refused, named (future timestamp => refusal).
  assert.equal(validateEvidence(mkEvidence({ observedAt: commitTs + 1 }), intentTs, commitTs), "evidence.observedAt > commitTime");
  // Boundaries ARE allowed (>= intentTs, <= commitTime).
  assert.equal(validateEvidence(mkEvidence({ observedAt: intentTs }), intentTs, commitTs), null);
  assert.equal(validateEvidence(mkEvidence({ observedAt: commitTs }), intentTs, commitTs), null);
  assert.equal(validateEvidence(mkEvidence({ observedAt: (intentTs + commitTs) / 2 }), intentTs, commitTs), null);
  // A degenerate window [intentTs, intentTs] pins exactly.
  assert.equal(validateEvidence(mkEvidence({ observedAt: intentTs }), intentTs, intentTs), null);
  assert.notEqual(validateEvidence(mkEvidence({ observedAt: intentTs + 1 }), intentTs, intentTs), null);
  // Non-finite timestamps refused.
  assert.equal(validateEvidence(mkEvidence({ observedAt: Number.NaN }), intentTs, commitTs), "evidence.observedAt");
});

test("INT-30-C2 (N-9): group-mandatory evidence — every missing/empty field refused (writer + fold share this validator)", () => {
  const fields: Array<[string, keyof VerificationEvidence]> = [
    ["missionId", "missionId"],
    ["dispatchKey", "dispatchKey"],
    ["capability", "capability"],
    ["deviceId", "deviceId"],
    ["verifyRefDigest", "verifyRefDigest"],
    ["semanticLevel", "semanticLevel"],
    ["evidenceSource", "evidenceSource"],
    ["verifierId", "verifierId"],
    ["provenanceFingerprint", "provenanceFingerprint"],
  ];
  for (const [expectErr, key] of fields) {
    // MISSING field => refusal naming the field.
    const missing = mkEvidence() as any;
    delete missing[key];
    const errMissing = validateEvidence(missing, 0, Date.now() + 60_000);
    assert.ok(errMissing !== null && errMissing.includes(expectErr), "missing " + expectErr + " must be refused, got: " + String(errMissing));
    // EMPTY field => refusal too (nonEmpty check).
    const empty = mkEvidence({ [key]: "" } as any);
    const errEmpty = validateEvidence(empty, 0, Date.now() + 60_000);
    assert.ok(errEmpty !== null && errEmpty.includes(expectErr), "empty " + expectErr + " must be refused, got: " + String(errEmpty));
  }
  // Invalid state value refused.
  assert.equal(validateEvidence(mkEvidence({ state: "maybe" as any }), 0, Date.now() + 60_000), "evidence.state");
  assert.equal(validateEvidence(mkEvidence({ state: "unknown" as any }), 0, Date.now() + 60_000), "evidence.state");
  // detailHash is OPTIONAL but validated when present.
  assert.equal(validateEvidence(mkEvidence({ detailHash: undefined }), 0, Date.now() + 60_000), null);
  assert.equal(validateEvidence(mkEvidence({ detailHash: "" }), 0, Date.now() + 60_000), "evidence.detailHash");
  // A totally absent evidence object must NOT throw (fail closed with a name).
  assert.equal(typeof validateEvidence(undefined as any, 0, Date.now() + 60_000), "string");
});

test("INT-30-C3: two-variant reconciled payload validation (attest_effect / release_quarantine / unknown action)", () => {
  const intentTs = 0;
  const commitTs = Date.now() + 60_000;
  // Variant 1: attest_effect with a valid full evidence group.
  const ok: ReconciledPayload = {
    action: "attest_effect",
    dispatchKey: "dk",
    outcome: "applied",
    operatorId: "op-1",
    evidence: mkEvidence({ observedAt: Date.now() }),
  };
  assert.equal(validateReconciledPayload(ok, intentTs, commitTs), null);
  const okNa: ReconciledPayload = { ...ok, outcome: "not_applied" };
  assert.equal(validateReconciledPayload(okNa, intentTs, commitTs), null);
  // outcome NEVER fabricated: anything else refused.
  assert.equal(validateReconciledPayload({ ...ok, outcome: "unknown" as any }, intentTs, commitTs), "reconciled.outcome");
  assert.equal(validateReconciledPayload({ ...ok, outcome: undefined as any }, intentTs, commitTs), "reconciled.outcome");
  // dispatchKey / operatorId mandatory.
  assert.equal(validateReconciledPayload({ ...ok, dispatchKey: "" }, intentTs, commitTs), "reconciled.dispatchKey");
  assert.equal(validateReconciledPayload({ ...ok, operatorId: "" }, intentTs, commitTs), "reconciled.operatorId");
  // The evidence group is delegated: a partial evidence group is refused
  // THROUGH the payload validator too (group-mandatory at both layers).
  const partial = mkEvidence() as any;
  delete partial.deviceId;
  assert.match(String(validateReconciledPayload({ ...ok, evidence: partial }, intentTs, commitTs)), /deviceId/);
  // Temporal bounds enforced through the payload validator.
  assert.match(String(validateReconciledPayload({ ...ok, evidence: mkEvidence({ observedAt: -5 }) }, intentTs, commitTs)), /intentTs/);
  // Variant 2: release_quarantine (operator provenance mandatory).
  assert.equal(validateReconciledPayload({ action: "release_quarantine", operatorId: "op-1" }, intentTs, commitTs), null);
  assert.equal(validateReconciledPayload({ action: "release_quarantine", operatorId: "" }, intentTs, commitTs), "reconciled.operatorId");
  // Unknown action refused (no third variant exists).
  assert.equal(validateReconciledPayload({ action: "reopen" } as any, intentTs, commitTs), "reconciled.action");
  assert.equal(validateReconciledPayload(undefined as any, intentTs, commitTs), "reconciled.action");
});

test("INT-30-C4 (N-14): unified resolution predicate truth table (writer == fold, §3.2-B)", () => {
  // resolved(d) = effectSettled || conclusiveAttestation — the ONE rule.
  assert.equal(isDispatchResolvedB003({ effectSettled: true, conclusiveAttestation: false }), true);
  assert.equal(isDispatchResolvedB003({ effectSettled: false, conclusiveAttestation: true }), true);
  assert.equal(isDispatchResolvedB003({ effectSettled: true, conclusiveAttestation: true }), true);
  // The critical B-003 cell: NEITHER settled NOR conclusively attested
  // => NOT resolved (transport-acknowledged-but-unverified keeps blocking;
  // the B-002 W05 predicate is NOT reused for resolution).
  assert.equal(isDispatchResolvedB003({ effectSettled: false, conclusiveAttestation: false }), false);
});

test("INT-30-C5 (N-17): continuation gate conservative table (frozen defaultContinuationGateCheck)", () => {
  const base = {
    missionId: "m",
    toolName: "fs.write",
    argsHash: "hash-1",
    effectClass: "non_idempotent" as const,
    priorEffects: [] as Array<{ dispatchKey: string; toolName: string; argsHash: string; resolved: boolean }>,
  };
  // Idempotent-class dispatches never harmfully duplicate: allow (frozen
  // B-002 path semantics preserved).
  assert.deepEqual(defaultContinuationGateCheck({ ...base, effectClass: "idempotent", priorEffects: [{ dispatchKey: "k", toolName: "fs.write", argsHash: "hash-1", resolved: true }] }), { decision: "allow" });
  // EQUALITY with a prior RESOLVED effect => refusal (ambiguous mutation)
  // unless the operator explicitly authorized the NEW operation.
  const repeat = [{ dispatchKey: "k1", toolName: "fs.write", argsHash: "hash-1", resolved: true }];
  const refused = defaultContinuationGateCheck({ ...base, priorEffects: repeat });
  assert.equal(refused.decision, "refuse");
  assert.match(String((refused as any).reason), /ambiguous_mutation|repeats/i);
  assert.deepEqual(defaultContinuationGateCheck({ ...base, priorEffects: repeat, authorizedNewOperation: true }), { decision: "allow" });
  // Difference is NOT proof of novelty: WITHOUT reliable remaining-work
  // references, ambiguous mutative operations are BLOCKED (halt => explicit
  // recovery decision, never silent re-execution).
  const halted = defaultContinuationGateCheck({ ...base });
  assert.equal(halted.decision, "halt");
  // WITH reliable remaining-work references => allow.
  assert.deepEqual(defaultContinuationGateCheck({ ...base, remainingWorkRefs: { goalRevision: "g1", pendingIntents: ["i1"], checkpointVersion: 1 } }), { decision: "allow" });
  // A repeat of an UNRESOLVED prior effect is still ambiguous: without
  // remaining-work refs it HALTS (not allow — unresolved != novel).
  const unresolvedRepeat = [{ dispatchKey: "k2", toolName: "fs.write", argsHash: "hash-1", resolved: false }];
  assert.equal(defaultContinuationGateCheck({ ...base, priorEffects: unresolvedRepeat }).decision, "halt");
  assert.equal(defaultContinuationGateCheck({ ...base, priorEffects: unresolvedRepeat, remainingWorkRefs: { pendingIntents: [] } }).decision, "allow");
  // authorizedNewOperation does NOT bypass the no-remaining-work block for
  // a NON-repeat (the block is about missing lineage, not about the repeat).
  assert.equal(defaultContinuationGateCheck({ ...base, authorizedNewOperation: true }).decision, "halt");
  // unknown effect class is treated conservatively (not idempotent).
  assert.equal(defaultContinuationGateCheck({ ...base, effectClass: "unknown", priorEffects: repeat }).decision, "refuse");
});

test("INT-30-C6: verifyRefDigest canonicalization — order-independent, undefined-skipping, value-sensitive", () => {
  const refA: VerificationRef = { capability: "fs.write", target: "/data/out.txt", device: "dev-1", expectedDigest: "d-exp", operationRef: "op-1" };
  const refSameOrderSwapped: VerificationRef = { operationRef: "op-1", expectedDigest: "d-exp", device: "dev-1", target: "/data/out.txt", capability: "fs.write" };
  assert.equal(verifyRefDigest(refA), verifyRefDigest(refSameOrderSwapped), "digest is key-order independent");
  // undefined fields are skipped by canonicalization: an explicitly
  // undefined field cannot change the digest of the effective ref.
  const refWithUndefined = { ...refA, deviceId: undefined } as VerificationRef;
  assert.equal(verifyRefDigest(refA), verifyRefDigest(refWithUndefined));
  // Value sensitivity: any change changes the digest.
  assert.notEqual(verifyRefDigest(refA), verifyRefDigest({ ...refA, expectedDigest: "d-other" }));
  assert.notEqual(verifyRefDigest(refA), verifyRefDigest({ ...refA, capability: "exec" }));
  // canonicalize basics (sorted keys, arrays, primitives).
  assert.equal(canonicalize({ b: 1, a: 2 }), canonicalize({ a: 2, b: 1 }));
  assert.equal(canonicalize([2, 1]), "[2,1]");
  assert.notEqual(canonicalize([1, 2]), canonicalize([2, 1]), "array order is SIGNIFICANT");
  // The digest is stable across calls (no randomness).
  assert.equal(verifyRefDigest(refA), verifyRefDigest(refA));
});

// ============================================================================
// PART 2 — B-002 FROZEN ANCHORS (runnable now; B-003 must NEVER weaken these)
// ============================================================================

test("INT-30R-3 anchor + Compatibility: idempotent-read path UNCHANGED; without B-003 the intent/opened payloads stay byte-identical to B-002", () => {
  const dir = tmp();
  try {
    const kernel = new DurableKernel(baseKernelOpts(dir, "b003-compat") as any);
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.read", args: { path: "/tmp/a" }, effectClass: "idempotent" });
    assert.ok(c.ok, "idempotent dispatch commits");
    kernel.settleTransport({ dispatchKey: c.dispatchKey, outcome: "ok" });
    const lines = journalLines(dir);
    // The opened record carries NO durabilityPolicy (absent => historical
    // B-002 behaviour, spec §3.2-A).
    const opened = lines.find((l) => l.kind === "opened")!;
    assert.ok(!("durabilityPolicy" in opened.payload), "opened payload must NOT carry durabilityPolicy without opt-in");
    assert.deepEqual(Object.keys(opened.payload).sort(), ["contextHash", "deadlineAt", "principalId", "runId", "sessionId"].sort());
    // The intent carries NO verifyRef and EXACTLY the frozen B-002 fields
    // (verifyRef absent => intent payload byte-identical to B-002, §5.6).
    const intent = lines.find((l) => l.kind === "dispatch_intent")!;
    assert.ok(!("verifyRef" in intent.payload), "no verifyRef without host-supplied data");
    // B-002's dispatch_intent payload ALWAYS carried missionId (the writer
    // spreads the input); the byte-identity invariant is that NO B-003 key
    // (verifyRef/verifyRefDigest) appears without opt-in.
    assert.deepEqual(Object.keys(intent.payload).sort(), ["argsHash", "dispatchKey", "effectClass", "missionId", "toolName", "turn", "verificationLevel"].sort());
    // The frozen idempotent settlement: transport ack IS the evidence for
    // idempotent reads ONLY — gateway-transport-ack-idempotent, unchanged.
    const settled = lines.find((l) => l.kind === "effect_settled")!;
    assert.equal(settled.payload.verifiedBy, "gateway-transport-ack-idempotent");
    assert.equal(settled.payload.effectState, "applied");
    // No B-003 line kind ever appears on a B-002 mission.
    assert.ok(!lines.some((l) => l.kind === "reconciled"), "no reconciled lines on a non-opt-in mission");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-3 anchor: re-dispatch of an already-registered key refused (B-002 guard preserved under B-003)", () => {
  const dir = tmp();
  try {
    const kernel = new DurableKernel(baseKernelOpts(dir, "b003-n3") as any);
    kernel.openMission();
    const c1 = kernel.commitElementary({ step: 2, elemIndex: 1, toolName: "exec", args: { command: "once" }, effectClass: "non_idempotent" });
    assert.ok(c1.ok);
    const c2 = kernel.commitElementary({ step: 2, elemIndex: 1, toolName: "exec", args: { command: "once" }, effectClass: "non_idempotent" });
    assert.equal(c2.ok, false, "the SAME key can never re-dispatch");
    assert.match(String((c2 as any).reason), /already_registered/);
    // Even with DIFFERENT args, the same (step, elemIndex) key is refused —
    // the guard is key-based, never content-based.
    const c3 = kernel.commitElementary({ step: 2, elemIndex: 1, toolName: "exec", args: { command: "different" }, effectClass: "non_idempotent" });
    assert.equal(c3.ok, false);
    assert.match(String((c3 as any).reason), /already_registered/);
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30 anchors N-2/N-7/N-13/N-14: frozen B-002 invariants unchanged (RC-2 resume refusal, deadline_elapsed close, W05 close distinction, no implicit authority)", () => {
  // (a) RC-2: an intent without effect settlement makes resume IMPOSSIBLE.
  {
    const dir = tmp();
    try {
      const kernel = new DurableKernel(baseKernelOpts(dir, "b003-rc2") as any);
      kernel.openMission();
      kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "x" }, effectClass: "non_idempotent" });
      kernel.close();
      const j = new MissionJournal(dir, { authorityFor: () => true });
      j.open();
      assert.equal(j.state("b003-rc2")!.status, "UNRESOLVED");
      assert.throws(() => j.resume({ missionId: "b003-rc2", operatorId: "op" }), IllegalTransitionError);
      assert.throws(() => j.resume({ missionId: "b003-rc2", operatorId: "op" }), /unresolved|RC-2/i);
      j.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (b) N-7/N-14 anchor: an ELAPSED deadline closes deadline_elapsed on
  // resume and the persisted deadline is NEVER extended.
  {
    const dir = tmp();
    try {
      const past = Date.now() - 1_000;
      const kernel = new DurableKernel(baseKernelOpts(dir, "b003-deadline", { deadlineAt: past }) as any);
      kernel.openMission();
      const boundDeadline = kernel.identity.deadlineAt;
      kernel.close();
      const j = new MissionJournal(dir, { authorityFor: () => true });
      j.open();
      assert.throws(() => j.resume({ missionId: "b003-deadline", operatorId: "op" }), /deadline/i);
      const closed = journalLines(dir).find((l) => l.kind === "closed")!;
      assert.equal(closed.payload.terminalReason, "deadline_elapsed");
      // The persisted deadline was NOT extended by the resume attempt.
      const opened = journalLines(dir).find((l) => l.kind === "opened")!;
      assert.equal(opened.payload.deadlineAt, past);
      assert.ok(boundDeadline <= past + 1);
      j.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (c) W05 distinction anchor (B-002 close rule, byte-identical without
  // B-003): a transport-ACKNOWLEDGED but effect-unsettled dispatch MAY
  // close (acknowledged-but-unverified is DISTINGUISHED); a genuinely
  // unsettled intent (no transport settlement) may NOT.
  {
    const dir = tmp();
    try {
      const kernel = new DurableKernel(baseKernelOpts(dir, "b003-w05") as any);
      kernel.openMission();
      const cW = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "x" }, effectClass: "non_idempotent" });
      assert.ok(cW.ok);
      kernel.settleTransport({ dispatchKey: cW.dispatchKey, outcome: "ok" });
      // ack-but-unverified: B-002 close is ALLOWED (W05 distinction).
      kernel.journal.closeMission({ missionId: "b003-w05", terminalReason: "operator-done" });
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const dir2 = tmp();
    try {
      const kernel2 = new DurableKernel(baseKernelOpts(dir2, "b003-w05b") as any);
      kernel2.openMission();
      kernel2.commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "x" }, effectClass: "non_idempotent" });
      // NO transport settlement: genuinely uncertain => close REFUSED.
      assert.throws(() => kernel2.journal.closeMission({ missionId: "b003-w05b", terminalReason: "operator-done" }), IllegalTransitionError);
      kernel2.close();
    } finally { rmSync(dir2, { recursive: true, force: true }); }
  }
  // (d) No implicit authority: resume WITHOUT an authority provider is
  // denied (B-N06) — the foundation every B-003 authenticated act builds on.
  {
    const dir = tmp();
    try {
      const kernel = new DurableKernel(baseKernelOpts(dir, "b003-auth") as any);
      kernel.openMission();
      kernel.close();
      const j = new MissionJournal(dir); // NO authorityFor
      j.open();
      assert.throws(() => j.resume({ missionId: "b003-auth", operatorId: "op" }), AuthorityDeniedError);
      j.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ============================================================================
// PART 3 — B-003 JOURNAL / FOLD / LIFECYCLE (Subagent A; gated)
// ============================================================================

/** Open a journal + b003-v1 mission and register one non-idempotent intent
 *  with a host-sourced verifyRef. Returns the dispatch key. */
function b003Dispatch(j: MissionJournal, missionId: string, dispatchKey: string, ref: VerificationRef, toolName = "fs.write"): string {
  j.dispatchIntent({
    missionId,
    dispatchKey,
    turn: 1,
    toolName,
    argsHash: stableHash({ dispatchKey, toolName }),
    effectClass: "non_idempotent",
    verificationLevel: "gateway-v1",
    verifyRef: ref,
  });
  return dispatchKey;
}

function mkFsRef(operationRef = "op-1"): VerificationRef {
  return { capability: "fs.write", target: "/data/out.txt", device: "dev-1", expectedDigest: "d-exp", operationRef };
}

function attest(j: MissionJournal, missionId: string, dispatchKey: string, ref: VerificationRef, outcome: "applied" | "not_applied", over: Partial<VerificationEvidence> = {}): void {
  // Subagent A's landed signature: FLAT input (no nested payload).
  j.reconcileAttest({
    missionId,
    action: "attest_effect",
    dispatchKey,
    outcome,
    operatorId: "op-1",
    evidence: mkEvidence({
      missionId,
      dispatchKey,
      capability: ref.capability,
      deviceId: ref.device ?? "dev-1",
      verifyRefDigest: verifyRefDigest(ref),
      state: outcome,
      observedAt: Date.now(),
      ...over,
    }),
  });
}

test("INT-30R-1: fs.write reconciled via read-back + operation correlation => applied attestation => fold resolved => clean close (incl. verifyRef recovery from a REOPENED journal)", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "r1", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const ref = mkFsRef();
    const dk = b003Dispatch(j, "r1", "r1:s1:o0", ref);
    // The writer view classifies an unsettled intent as RUNNING (UNRESOLVED
    // is the RECOVERY view); the enforcement that matters: resume refused.
    assert.throws(() => j.resume({ missionId: "r1", operatorId: "op-1" }), /unresolved|RC-2|resolved/i);
    attest(j, "r1", dk, ref, "applied");
    j.close();

    // Recovery: the reopened journal folds the attestation — the mission is
    // no longer UNRESOLVED (derived reconciled condition, §3.2).
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
    const st = j2.state("r1")!;
    assert.equal(st.status, "RUNNING", "all dispatches resolved => RC-2 no longer fires");
    const d = st.dispatches.get(dk)!;
    // Capability verification area (§9.1): verifyRef RECOVERED from the
    // reopened journal (fold rebuilds it, §1.1).
    assert.deepEqual((d as any).verifyRef, ref, "verifyRef is rebuilt into DispatchState by the fold");
    // The durable attestation carries the operator provenance (§2.2).
    const rec = journalLines(dir).find((l) => l.kind === "reconciled")!;
    assert.ok(rec, "a reconciled line exists");
    assert.equal(rec.payload.action, "attest_effect");
    assert.equal(rec.payload.outcome, "applied");
    assert.equal(rec.payload.operatorId, "op-1", "WHO reconciled is durable");
    assert.equal(rec.payload.evidence.verifyRefDigest, verifyRefDigest(ref));
    // Clean close: every dispatch resolved => closeMission permitted.
    j2.closeMission({ missionId: "r1", terminalReason: "reconciled-and-done" });
    assert.equal(j2.state("r1")!.status, "CLOSED");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30R-2: exec reconciled via ledger attestation => applied at the declared 'executed' level", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "r2", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const ref: VerificationRef = { capability: "exec", device: "dev-1", executionId: "exec-77", ledgerRef: "ledger-1" };
    const dk = b003Dispatch(j, "r2", "r2:s1:o0", ref, "exec");
    attest(j, "r2", dk, ref, "applied", {
      capability: "exec",
      semanticLevel: "executed",
      evidenceSource: "device-execution-ledger",
      deviceId: "dev-1",
    });
    j.close();
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
    const st = j2.state("r2")!;
    assert.equal(st.status, "RUNNING");
    const rec = journalLines(dir).find((l) => l.kind === "reconciled")!;
    // The contract declares the level EXPLICITLY: "executed" — goal
    // attainment is out of scope unless the host contract says otherwise.
    assert.equal(rec.payload.evidence.semanticLevel, "executed");
    assert.equal(rec.payload.evidence.state, "applied");
    j2.closeMission({ missionId: "r2", terminalReason: "done" });
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30R-5 + R-7: QUARANTINED exit ONLY via authorized release_quarantine; release BEFORE resolution refused; NO second attestation on the same dispatch", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "r5", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const ref = mkFsRef();
    const dk = b003Dispatch(j, "r5", "r5:s1:o0", ref);
    j.quarantine({ missionId: "r5", reason: "effect_unknown", dispatchKey: dk });
    assert.equal(j.state("r5")!.status, "QUARANTINED");

    // R-7 NEGATIVE: release_quarantine BEFORE all effects resolved => refusal.
    assert.throws(
      () => j.reconcileAttest({ missionId: "r5", action: "release_quarantine", operatorId: "op-1" }),
      /resolved|unresolved|refus|quarantine/i,
      "release before resolution must be refused",
    );
    // Ordinary resume of a quarantined mission stays refused (frozen B-002).
    assert.throws(() => j.resume({ missionId: "r5", operatorId: "op-1" }), /quarantine|reconciliation/i);

    // Resolve the effect, THEN release.
    attest(j, "r5", dk, ref, "not_applied", { state: "not_applied" });
    j.reconcileAttest({ missionId: "r5", action: "release_quarantine", operatorId: "op-1" });
    assert.equal(j.state("r5")!.status, "OPEN", "QUARANTINED -> OPEN exclusively via the authorized transition");
    // A SECOND release is refused (duplication forbidden).
    assert.throws(
      () => j.reconcileAttest({ missionId: "r5", action: "release_quarantine", operatorId: "op-1" }),
      /quarantine|release|refus|duplicate/i,
    );
    // A SECOND attestation on the SAME dispatch is refused (duplication
    // forbidden — the two-variant design exists precisely for this, §3.2-C).
    assert.throws(
      () => attest(j, "r5", dk, ref, "applied"),
      /duplicate|already|refus/i,
      "no second attestation on the same dispatchKey",
    );
    // Frozen resume path applies after OPEN.
    const epoch = j.resume({ missionId: "r5", operatorId: "op-1" });
    assert.equal(epoch, 1);
    // The release carries the operator provenance durably.
    const release = journalLines(dir).filter((l) => l.kind === "reconciled").find((l) => l.payload.action === "release_quarantine")!;
    assert.equal(release.payload.operatorId, "op-1");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30R-6: durabilityPolicy PERSISTS across a restart with B-003 DISABLED (persistent per-mission policy, not kernel-current-config)", async (t) => {
  const blockedKernel = kernelB003Blocked();
  const blockedJournal = journalB003Blocked();
  assert.equal(blockedKernel, null, "MANDATORY kernel B-003 surface missing — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  assert.equal(blockedJournal, null, "MANDATORY journal B-003 surface missing — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    // Phase 1: a B-003 opt-in mission with an unsettled non-idempotent effect.
    const k1 = new DurableKernel({ ...baseKernelOpts(dir, "r6"), b003: { enabled: true } } as any);
    k1.openMission();
    const c6 = k1.commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "x" }, effectClass: "non_idempotent" });
    assert.ok(c6.ok);
    k1.settleTransport({ dispatchKey: c6.dispatchKey, outcome: "ok" }); // ack-but-UNVERIFIED
    const boundD = k1.identity.deadlineAt;
    k1.close();

    // Phase 2: restart with B-003 DISABLED (no policy, no opt-in flag).
    const k2 = new DurableKernel({ ...baseKernelOpts(dir, "r6"), deadlineAt: boundD } as any);
    k2.openMission(); // re-attach must succeed and keep the persisted identity
    // §3.4.6: the B-003 opt-in close rule PERSISTS — the server restarting
    // with B-003 disabled must NOT fall back to B-002 close semantics for
    // an already-open b003-v1 mission (policy_downgrade: FORBIDDEN).
    assert.throws(
      () => k2.journal.closeMission({ missionId: "r6", terminalReason: "done" }),
      /b003|unsettled|close|verif/i,
      "close refused while a non-idempotent dispatch is effect-unsettled, even with B-003 disabled",
    );
    // The opened record still carries the policy for the whole mission life.
    const opened = journalLines(dir).find((l) => l.kind === "opened")!;
    assert.equal(opened.payload.durabilityPolicy, "b003-v1");
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-13 (journal side): B-003 close rule enforced; B-002 CLOSED mission never retroactively reopened; B-002 close rule byte-identical without opt-in", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // (a) B-003 opt-in mission: close REFUSED while a non-idempotent dispatch
  // is effect-unsettled — STRICTER than B-002's W05 distinction (§3.4.6).
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "n13", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const ref = mkFsRef();
    b003Dispatch(j, "n13", "n13:s1:o0", ref);
    j.dispatchSettled({ missionId: "n13", dispatchKey: "n13:s1:o0", transportOutcome: "ok", verificationLevel: "gateway-v1" });
    // Transport-acknowledged but effect-UNVERIFIED: B-002 would allow close
    // (W05); the B-003 opt-in rule REFUSES (verification must be attempted
    // via reconciliation first, or the quarantine route).
    assert.throws(
      () => j.closeMission({ missionId: "n13", terminalReason: "done" }),
      /b003|unsettled|close|verif/i,
    );
    // After conclusive reconciliation, close becomes reachable.
    attest(j, "n13", "n13:s1:o0", ref, "applied");
    j.closeMission({ missionId: "n13", terminalReason: "done" });
    assert.equal(j.state("n13")!.status, "CLOSED");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // (b) B-002 mission (no policy) with the SAME state: close ALLOWED
  // (byte-identical B-002 behaviour — the Part-2 anchor proves it too).
  {
    const dir2 = tmp();
    try {
      const j2 = new MissionJournal(dir2, { authorityFor: () => true });
      j2.open();
      j2.openMission({ missionId: "n13-b002", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c" });
      j2.dispatchIntent({ missionId: "n13-b002", dispatchKey: "n13-b002:s1:o0", turn: 1, toolName: "exec", argsHash: stableHash({ x: 1 }), effectClass: "non_idempotent", verificationLevel: "gateway-v1" });
      j2.dispatchSettled({ missionId: "n13-b002", dispatchKey: "n13-b002:s1:o0", transportOutcome: "ok", verificationLevel: "gateway-v1" });
      j2.closeMission({ missionId: "n13-b002", terminalReason: "done" });
      assert.equal(j2.state("n13-b002")!.status, "CLOSED");
      j2.close();
    } finally { rmSync(dir2, { recursive: true, force: true }); }
  }
  // (c) A B-002 CLOSED mission is NEVER retroactively reopened (§3.4.6):
  // re-attach to a terminal mission is refused (frozen INT-13 behaviour).
  {
    const dir3 = tmp();
    try {
      const k1 = new DurableKernel(baseKernelOpts(dir3, "n13-closed") as any);
      k1.openMission();
      k1.closeMission("done");
      const boundD3 = k1.identity.deadlineAt;
      k1.close();
      // Re-attach with the SAME bound identity => the TERMINAL refusal
      // (not the identity-mismatch check) is what must fire.
      const k2 = new DurableKernel({ ...baseKernelOpts(dir3, "n13-closed"), deadlineAt: boundD3 } as any);
      assert.throws(() => k2.openMission(), /terminal mission is never re-used/);
      try { k2.close(); } catch { /* may be unopened */ }
    } finally { rmSync(dir3, { recursive: true, force: true }); }
  }
});

test("INT-30N-14 (journal side): transport-acknowledged but UNVERIFIED dispatch keeps blocking resume (unified predicate; W05 NOT reused); conclusive attestation resolves WITHOUT effect_settled", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "n14", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const ref = mkFsRef();
    b003Dispatch(j, "n14", "n14:s1:o0", ref);
    j.dispatchSettled({ missionId: "n14", dispatchKey: "n14:s1:o0", transportOutcome: "ok", verificationLevel: "gateway-v1" });
    // Transport ack does NOT resolve a B-003 dispatch: resume REFUSED.
    assert.throws(() => j.resume({ missionId: "n14", operatorId: "op-1" }), /unresolved|resolved|refus|RC-2/i);
    // A conclusive attestation (outcome applied) resolves the dispatch via
    // the unified predicate — WITHOUT any effect_settled record (the
    // historical B-002 settlement path is untouched, §4.2/§5.3).
    attest(j, "n14", "n14:s1:o0", ref, "applied");
    const lines = journalLines(dir);
    assert.ok(!lines.some((l) => l.kind === "effect_settled"), "reconciliation NEVER fabricates an effect_settled receipt");
    const epoch = j.resume({ missionId: "n14", operatorId: "op-1" });
    assert.equal(epoch, 1, "resume permitted once ALL dispatches are resolved");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-15 (journal side): smuggled/partial B-003 evidence in the journal poisons the fold (writer == fold; fail closed)", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // (a) The WRITER refuses a partial evidence group (group-mandatory).
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "n15", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const ref = mkFsRef();
    const dk = b003Dispatch(j, "n15", "n15:s1:o0", ref);
    const partial = mkEvidence({ missionId: "n15", dispatchKey: dk, verifyRefDigest: verifyRefDigest(ref) }) as any;
    delete partial.provenanceFingerprint;
    const before = journalLines(dir).length;
    assert.throws(
      () => j.reconcileAttest({ missionId: "n15", action: "attest_effect", dispatchKey: dk, outcome: "applied", operatorId: "op-1", evidence: partial }),
      /provenance|evidence|group/i,
    );
    assert.equal(journalLines(dir).length, before, "ZERO journal writes on refusal");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // (b) A SMUGGLED reconciled line with a partial evidence group is refused
  // by the FOLD too (the same validator gates recovery — fail closed).
  {
    const dir2 = tmp();
    try {
      const now = Date.now();
      const rows = [
        { v: 1, seq: 0, ts: now, missionId: "n15-smuggle", kind: "opened", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: now + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" } },
        { v: 1, seq: 1, ts: now, missionId: "n15-smuggle", kind: "dispatch_intent", payload: { dispatchKey: "n15-smuggle:s1:o0", turn: 1, toolName: "fs.write", argsHash: stableHash({ a: 1 }), effectClass: "non_idempotent", verificationLevel: "gateway-v1", verifyRef: mkFsRef() } },
        { v: 1, seq: 2, ts: now + 1, missionId: "n15-smuggle", kind: "reconciled", payload: { action: "attest_effect", dispatchKey: "n15-smuggle:s1:o0", outcome: "applied", operatorId: "op-1", evidence: { missionId: "n15-smuggle", dispatchKey: "n15-smuggle:s1:o0", capability: "fs.write", deviceId: "dev-1", state: "applied", semanticLevel: "postcondition+correlation", evidenceSource: "fs.readback+device-ledger", observedAt: now + 1, verifierId: "v", provenanceFingerprint: "fp" } } },
        // NOTE: the smuggled evidence above is MISSING verifyRefDigest
        // (group-mandatory) AND its digest would not match the intent ref.
      ];
      mkdirSync(join(dir2, "missions"), { recursive: true });
      writeFileSync(join(dir2, "missions", "journal.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
      const j2 = new MissionJournal(dir2, { authorityFor: () => true });
      let poisoned = false;
      try {
        j2.open();
        poisoned = j2.state("n15-smuggle")?.status === "JOURNAL_INCONSISTENT";
      } catch { poisoned = true; }
      j2.close();
      assert.ok(poisoned, "the fold refuses a partial/misbound evidence group (fail closed)");
    } finally { rmSync(dir2, { recursive: true, force: true }); }
  }
});

test("INT-30F-1: SIGKILL mid-reconciliation (3 of 4 attestations persisted) => first 3 valid/recoverable; the next attempt operates ONLY on the unresolved dispatch", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // TECHNIQUE DECLARED: child-process SIGKILL (same pattern as B-002
  // durable-kernel-rework INT-07R): the child performs three clean durable
  // attestation appends, then SIGKILLs itself BEFORE the fourth; the parent
  // recovers the stale lock and asserts per-settlement atomicity (§7.5).
  const dir = tmp();
  try {
    const script = join(dir, "f1-child.ts");
    writeFileSync(script, [
      `import { MissionJournal, stableHash } from ${JSON.stringify(pathToFileURL(JOURNAL_SRC).href)};`,
      `import { verifyRefDigest } from ${JSON.stringify(pathToFileURL(CONTRACTS_SRC).href)};`,
      `const dir = ${JSON.stringify(dir)};`,
      `const j = new MissionJournal(dir, { authorityFor: () => true });`,
      `j.open();`,
      `j.openMission({ missionId: "f1", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3600000, contextHash: "c", durabilityPolicy: "b003-v1" });`,
      `const refs = [0, 1, 2, 3].map((i) => ({ capability: "fs.write", target: "/data/out" + i, device: "dev-1", expectedDigest: "d-exp-" + i, operationRef: "op-" + i }));`,
      `for (let i = 0; i < 4; i++) {`,
      `  j.dispatchIntent({ missionId: "f1", dispatchKey: "f1:s1:o" + i, turn: 1, toolName: "fs.write", argsHash: stableHash({ i }), effectClass: "non_idempotent", verificationLevel: "gateway-v1", verifyRef: refs[i] });`,
      `}`,
      `const ev = (dk: string, digest: string) => ({ missionId: "f1", dispatchKey: dk, capability: "fs.write", deviceId: "dev-1", verifyRefDigest: digest, state: "applied", semanticLevel: "postcondition+correlation", evidenceSource: "fs.readback+device-ledger", observedAt: Date.now(), verifierId: "v-f1", provenanceFingerprint: "fp-f1" });`,
      `// Attest dispatches 0..2 cleanly, one settlement act at a time:`,
      `for (let i = 0; i < 3; i++) {`,
      `  const dk = "f1:s1:o" + i;`,
      `  j.reconcileAttest({ missionId: "f1", action: "attest_effect", dispatchKey: dk, outcome: "applied", operatorId: "op-1", evidence: ev(dk, verifyRefDigest(refs[i])) });`,
      `}`,
      `// Hard kill BEFORE the 4th attestation:`,
      `process.kill(process.pid, "SIGKILL");`,
    ].join("\n"));
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { timeout: 30_000 });
    assert.notEqual(child.status, 0, "child must be SIGKILLed");
    assert.equal(child.stderr?.toString(), "", "child performed the first 3 attestations cleanly before the kill");

    // Recovery: stale lock fails closed, then explicit recovery (B-001).
    const holder = new MissionJournal(dir);
    assert.throws(() => holder.open(), LockHeldError);
    holder.recoverStaleLock();

    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    const st = j.state("f1")!;
    // The first 3 attestations are VALID and RECOVERABLE (fold applies them).
    assert.equal(st.status, "UNRESOLVED", "dispatch 3 is still unresolved => mission stays UNRESOLVED");
    for (let i = 0; i < 3; i++) {
      const d = st.dispatches.get("f1:s1:o" + i)!;
      assert.ok(d, "dispatch " + i + " recovered");
      // NO receipt fabricated for the attested dispatches (§3.4.2): the
      // attestations resolve them via the unified predicate, never via a
      // fake effect_settled / transport record.
      assert.equal(d.effectSettled, false, "reconciliation never fabricates an effect settlement");
      assert.equal(d.transportSettled, false, "reconciliation never fabricates a transport receipt");
    }
    const resolvedKeys = journalLines(dir).filter((l) => l.kind === "reconciled").map((l) => l.payload.dispatchKey);
    assert.equal(resolvedKeys.length, 3, "exactly 3 attestations persisted before the crash");
    // The in-flight 4th verifier result was NEVER persisted (§7.5).
    assert.ok(!resolvedKeys.includes("f1:s1:o3"));

    // The NEXT attempt operates EXCLUSIVELY on the still-unresolved
    // dispatch (§4.5): attesting 0..2 again is REFUSED (already-resolved
    // guard), attesting 3 succeeds and completes the mission.
    const ref3: VerificationRef = { capability: "fs.write", target: "/data/out3", device: "dev-1", expectedDigest: "d-exp-3", operationRef: "op-3" };
    assert.throws(
      () => attest(j, "f1", "f1:s1:o0", { capability: "fs.write", target: "/data/out0", device: "dev-1", expectedDigest: "d-exp-0", operationRef: "op-0" }, "applied"),
      /duplicate|already|resolved|refus/i,
      "the already-resolved guard skips persisted attestations",
    );
    attest(j, "f1", "f1:s1:o3", ref3, "applied");
    assert.equal(j.state("f1")!.status, "RUNNING", "with all 4 resolved the mission recomputes to RUNNING");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30F-3: torn tail during an attestation append => B-001 truncation; fold coherent; the truncated attestation NEVER applies", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // TECHNIQUE DECLARED: direct journal-file manipulation (torn tail) — the
  // B-001 torn-tail technique: a valid prefix + a PARTIAL attestation line
  // (truncated mid-JSON, as a SIGKILL during append would leave).
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "f3", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const ref = mkFsRef();
    const dk = b003Dispatch(j, "f3", "f3:s1:o0", ref);
    j.close();

    // Torn tail: append a truncated reconciled line (no newline).
    const torn = JSON.stringify({ v: 1, seq: 99, ts: Date.now(), missionId: "f3", kind: "reconciled", payload: { action: "attest_effect", dispatchKey: dk, outcome: "applied", operatorId: "op-1", evidence: mkEvidence({ missionId: "f3", dispatchKey: dk, verifyRefDigest: verifyRefDigest(ref), observedAt: Date.now() }) } });
    appendFileSync(journalPath(dir), torn.slice(0, Math.floor(torn.length / 2))); // torn mid-JSON, NO trailing newline

    // B-001: the torn tail is TRUNCATED on open; the fold stays coherent.
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open(); // must NOT throw: torn-tail truncation is the B-001 rule
    const st = j2.state("f3")!;
    assert.notEqual(st.status, "JOURNAL_INCONSISTENT", "a torn tail never poisons the fold");
    assert.equal(st.status, "UNRESOLVED", "the truncated attestation NEVER applies: the dispatch stays unresolved");
    const lines2 = journalLines(dir);
    assert.ok(lines2.every((l) => l.kind !== "reconciled"), "the torn reconciled line was truncated away");
    // Reconciliation then succeeds on the still-unresolved dispatch.
    attest(j2, "f3", dk, ref, "applied");
    assert.equal(j2.state("f3")!.status, "RUNNING");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// PART 4 — B-003 KERNEL: AUTHORITY, VERIFIER TRANSPORTS, RESUME (Subagents
// B + C; gated). The fakes here are TRANSPORTS ONLY: programmable read-back
// content / device-ledger content / latency at the verifier boundary. The
// kernel's validation, revalidation and commit logic is REAL. Where Subagent
// B's capability adapters land, the SAME injection point (kernel option
// `verifiers`) accepts them; these tests do not bypass any validation logic.
// ============================================================================

interface VerifierVerifyInput {
  dispatchKey: string;
  missionId: string;
  toolName: string;
  argsHash: string;
  effectClass: string;
  intentTs: number;
  verifyRef?: VerificationRef;
}

interface FakeTransportSpec {
  /** fs.write read-back content (null/undefined => read failure). */
  readback?: string | null;
  /** device ledger entries (correlation records). */
  ledger?: Array<Record<string, string>>;
  /** ledger completeness watermark WITHOUT a terminal non-execution
   *  guarantee (late application still possible) => verifier MUST return
   *  null (§1.2: not_applied requires terminal non-execution evidence). */
  watermarkOnly?: boolean;
  /** device transport times out => uncertainty preserved (null). */
  timeout?: boolean;
  /** evidence TAMPERED to refer to a WRONG dispatchKey (N-11). */
  wrongDispatchKey?: boolean;
  /** evidence TAMPERED to claim the WRONG capability (N-11). */
  wrongCapability?: boolean;
  /** evidence TAMPERED to carry a verifierId that is NOT the registered
   *  one (N-10: writer gate must refuse — evidence.verifierId must be
   *  registered AND bound to the dispatch). */
  forgedVerifierId?: string;
}

function mkFakeVerifier(spec: FakeTransportSpec = {}, over: { verifierId?: string; capability?: string } = {}): any {
  const verifierId = over.verifierId ?? "v-fake";
  const capability = over.capability ?? "fs.write";
  return {
    verifierId,
    capability,
    deviceId: "dev-1",
    provenanceFingerprint: "fp-" + verifierId,
    semanticLevel: capability === "exec" ? "executed" : "postcondition+correlation",
    guarantees: "TEST verifier: read-back + operation correlation (fs.write) / ledger attestation (exec); transport-faked only",
    async verify(input: VerifierVerifyInput): Promise<VerificationEvidence | null> {
      if (spec.timeout) return null; // transport timeout => NO settlement (fail closed)
      const ref = input.verifyRef;
      if (!ref) return null; // no host-supplied verifyRef => unverifiable
      const evidenceBase = {
        missionId: input.missionId,
        dispatchKey: spec.wrongDispatchKey ? "wrong-dk" : input.dispatchKey,
        deviceId: "dev-1",
        verifyRefDigest: verifyRefDigest(ref),
        state: "applied" as const,
        observedAt: Date.now(),
        verifierId: spec.forgedVerifierId ?? verifierId,
        provenanceFingerprint: "fp-" + verifierId,
      };
      if (ref.capability === "exec" || capability === "exec") {
        // exec: the ledger attests OPERATION EXECUTED (not the goal).
        if (spec.watermarkOnly) return null; // watermark alone is NOT terminal non-execution
        const hit = (spec.ledger ?? []).some((e) => e.executionId === ref.executionId);
        if (!hit) return null; // absence NEVER proves non-execution (N-6)
        return { ...evidenceBase, capability: spec.wrongCapability ? "fs.write" : "exec", semanticLevel: "executed", evidenceSource: "device-execution-ledger" };
      }
      // fs.write: read-back + operation correlation (§1.2).
      if (spec.readback === undefined || spec.readback === null) return null; // read failure
      if (spec.readback !== ref.expectedDigest) return null; // mismatch: indicative, NEVER settles
      const correlated = (spec.ledger ?? []).some((e) => e.operationRef === ref.operationRef);
      if (!correlated) return null; // no correlation => uncertainty PRESERVED (N-5)
      return { ...evidenceBase, capability: spec.wrongCapability ? "exec" : "fs.write", semanticLevel: "postcondition+correlation", evidenceSource: "fs.readback+device-ledger" };
    },
  };
}

function mkAuthority(allowed: boolean, seen?: string[]): any {
  return {
    authorize(input: any): any {
      seen?.push(String(input?.action) + ":" + String(input?.operatorId));
      return allowed ? { allowed: true } : { allowed: false, reason: "denied-by-test" };
    },
  };
}

function mkB003Kernel(dir: string, missionId: string, over: Record<string, unknown> = {}): DurableKernel {
  // Subagent C's landed shape: the B-003 surfaces live UNDER b003
  // (enabled/operatorAuthority/verifiers/verifyRefProvider/ownershipRegistry);
  // the journal's authorityFor (frozen resume writer) is a kernel option.
  return new DurableKernel({
    ...baseKernelOpts(dir, missionId),
    authorityFor: () => true,
    b003: { enabled: true, grantsView: mkDefaultGrantsView(missionId), ...(over as any) },
  } as any);
}

/** W06-R (REV-B-003-05): DEFAULT AUTHORIZED grants view — a b003-v1 resume
 *  now REQUIRES the mission's CURRENT grants surface (fail-closed:
 *  missing_grants_surface when absent/unusable). Fixtures wire a default view
 *  bound to the mission's ORIGINAL principal ("p-"+missionId) that AUTHORIZES
 *  every consultation; individual tests override it (revoked / foreign-
 *  principal views) to exercise the refusal paths. Frozen MissionGrantsView
 *  shape: { principalId, check({deviceId, capability, operation}) }. */
function mkDefaultGrantsView(missionId: string): { principalId: string; check: (q: { deviceId: string; capability: string; operation: string }) => { authorized: boolean; reason?: string } } {
  return {
    principalId: "p-" + missionId,
    check: () => ({ authorized: true }),
  };
}

const FS_REF_ARGS = { path: "/data/out.txt" };

test("INT-30N-4 anchor: a transport timeout NEVER settles not_applied (frozen B-002 rule, preserved)", () => {
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "n4-anchor", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c" });
    j.dispatchIntent({ missionId: "n4-anchor", dispatchKey: "n4-anchor:s1:o0", turn: 1, toolName: "exec", argsHash: stableHash({ a: 1 }), effectClass: "non_idempotent", verificationLevel: "gateway-v1" });
    j.dispatchSettled({ missionId: "n4-anchor", dispatchKey: "n4-anchor:s1:o0", transportOutcome: "timeout", verificationLevel: "gateway-v1", cause: "injected-timeout" });
    assert.ok(!journalLines(dir).some((l) => l.kind === "effect_settled"), "a timeout yields NO effect settlement");
    const st = j.state("n4-anchor")!;
    assert.equal(st.dispatches.get("n4-anchor:s1:o0")!.effectSettled, false);
    assert.equal(st.dispatches.get("n4-anchor:s1:o0")!.effectState, undefined, "timeout NEVER settles not_applied");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-1: reconcile/resume WITHOUT OperatorAuthority (absent / denied) => structured refusal, ZERO journal writes", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // (a) ABSENT surface: fail closed, zero writes, no inference.
  {
    const dir = tmp();
    try {
      const kernel = mkB003Kernel(dir, "n1-absent");
      kernel.openMission();
      kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", verifyRef: mkFsRef() });
      const before = journalLines(dir).length;
      const rep: any = await (kernel as any).reconcileMission("n1-absent", { operatorId: "op-1", authContext: {} });
      assert.match(JSON.stringify(rep), /authority/, "absent OperatorAuthority => structured refusal naming the authority problem");
      const repR: any = (kernel as any).resumeMission("n1-absent", { operatorId: "op-1", authContext: {} });
      assert.equal(repR.ok, false);
      assert.match(String(repR.code), /authority/);
      assert.equal(journalLines(dir).length, before, "ZERO journal writes on refusal (fail closed)");
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (b) DENIED decision: the host surface denies => same structured refusal.
  {
    const dir = tmp();
    try {
      const seen: string[] = [];
      const kernel = mkB003Kernel(dir, "n1-denied", { operatorAuthority: mkAuthority(false, seen) });
      kernel.openMission();
      kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", verifyRef: mkFsRef() });
      const before = journalLines(dir).length;
      const rep: any = await (kernel as any).reconcileMission("n1-denied", { operatorId: "op-1", authContext: {} });
      assert.match(JSON.stringify(rep), /authority/, "denied decision => structured refusal");
      assert.ok(seen.includes("reconcile:op-1"), "the host surface WAS consulted for the reconcile act: " + JSON.stringify(seen));
      assert.equal(journalLines(dir).length, before, "ZERO journal writes on denial");
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (c) FORGED authentication: a plain {operatorId} parameter is NOT proof
  // — the kernel consumes the host surface, never the plain parameters.
  {
    const dir = tmp();
    try {
      const kernel = mkB003Kernel(dir, "n1-forged", { operatorAuthority: mkAuthority(false) });
      kernel.openMission();
      const before = journalLines(dir).length;
      const rep: any = await (kernel as any).reconcileMission("n1-forged", { operatorId: "admin", authContext: { forged: true } });
      assert.match(JSON.stringify(rep), /authority/, "a forged authContext does NOT bypass the host surface");
      assert.equal(journalLines(dir).length, before, "ZERO journal writes for the forged attempt");
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("INT-30N-4: timeout-only verification => refusal, uncertainty preserved (no settlement record)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    // The device transport TIMES OUT: the verifier returns null (frozen
    // rule: verify null/unknown => NO settlement record, fail closed).
    const kernel = mkB003Kernel(dir, "n4-verify", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkFakeVerifier({ timeout: true })],
      verifyRefProvider: () => mkFsRef(),
    });
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", verifyRef: mkFsRef() });
    assert.ok(c.ok);
    const before = journalLines(dir).length;
    const rep: any = await (kernel as any).reconcileMission("n4-verify", { operatorId: "op-1", authContext: {} });
    // Structured, observable report: unknown_retained — NEVER silence,
    // NEVER a fabricated receipt (§4.2/§4.6).
    assert.match(JSON.stringify(rep), /unknown_retained|unknown/, "the report enumerates the retained uncertainty");
    assert.equal(journalLines(dir).length, before, "NO record appended for an inconclusive verification");
    assert.ok(!journalLines(dir).some((l) => l.kind === "reconciled"), "no attestation line exists");
    // The dispatch stays UNRESOLVED and resume stays refused (RC-2 shared
    // rule — the uncertainty is PRESERVED).
    assert.throws(() => kernel.journal.resume({ missionId: "n4-verify", operatorId: "op-1" }), /unresolved|resolved|refus/i);
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-5: read-back match on PRE-EXISTING content WITHOUT operation correlation => NO applied (indicative only)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    // TRANSPORT FAKE: the file ALREADY contained the content (read-back
    // matches expectedDigest) but the device ledger does NOT attest the
    // operationRef => the effect is INDICATIVE ONLY: no applied (a file
    // that already contained the content yields an identical read-back
    // without execution, §1.2).
    const kernel = mkB003Kernel(dir, "n5", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [] })],
      verifyRefProvider: () => mkFsRef(),
    });
    kernel.openMission();
    kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", verifyRef: mkFsRef() });
    const before = journalLines(dir).length;
    const rep: any = await (kernel as any).reconcileMission("n5", { operatorId: "op-1", authContext: {} });
    assert.match(JSON.stringify(rep), /unknown_retained|unknown/);
    assert.equal(journalLines(dir).length, before, "NO attestation without operation correlation");
    assert.ok(!journalLines(dir).some((l) => l.kind === "reconciled"));
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-6 + N-16: ledger absence / incomplete ledger / watermark-only => NO not_applied (late application possible)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // (a) Operation ABSENT from the ledger: the ledger may be incomplete OR
  // the operation still in progress => NEVER not_applied by absence alone.
  {
    const dir = tmp();
    try {
      const execRef: VerificationRef = { capability: "exec", device: "dev-1", executionId: "exec-9", ledgerRef: "ledger-1" };
      const kernel = mkB003Kernel(dir, "n6-absent", {
        operatorAuthority: mkAuthority(true),
        verifiers: [mkFakeVerifier({ ledger: [] })],
        verifyRefProvider: () => execRef,
      });
      kernel.openMission();
      kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "x" }, effectClass: "non_idempotent" });
      const before = journalLines(dir).length;
      const rep: any = await (kernel as any).reconcileMission("n6-absent", { operatorId: "op-1", authContext: {} });
      assert.match(JSON.stringify(rep), /unknown_retained|unknown/);
      assert.equal(journalLines(dir).length, before, "absence NEVER settles not_applied");
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (b) Watermark ONLY (REV-B-003-02 S02/S04-R): a temporal watermark
  // covering the dispatch window is NOT sufficient while the operation can
  // STILL be executed (late application) => the verifier returns null and
  // not_applied is NEVER settled.
  {
    const dir = tmp();
    try {
      const execRef: VerificationRef = { capability: "exec", device: "dev-1", executionId: "exec-9", ledgerRef: "ledger-1" };
      const kernel = mkB003Kernel(dir, "n16-watermark", {
        operatorAuthority: mkAuthority(true),
        verifiers: [mkFakeVerifier({ watermarkOnly: true, ledger: [] })],
        verifyRefProvider: () => execRef,
      });
      kernel.openMission();
      const c16 = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "x" }, effectClass: "non_idempotent" });
      assert.ok(c16.ok);
      const before = journalLines(dir).length;
      const rep: any = await (kernel as any).reconcileMission("n16-watermark", { operatorId: "op-1", authContext: {} });
      assert.match(JSON.stringify(rep), /unknown_retained|unknown/);
      assert.equal(journalLines(dir).length, before, "watermark alone NEVER settles not_applied");
      const st = kernel.journal.state("n16-watermark")!;
      const d = st.dispatches.get(c16.dispatchKey)!;
      assert.equal(d.effectState, undefined, "no not_applied effect state exists");
      assert.equal(d.effectSettled, false);
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("INT-30N-10 + N-11: unregistered/misbound verifier and wrong-dispatch/wrong-capability evidence => refusal at the writer gate, ZERO writes", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const cases: Array<{ name: string; dirMission: string; spec: FakeTransportSpec }> = [
    // (a) evidence referring to the WRONG dispatchKey.
    { name: "n11-dk", dirMission: "n11-dk", spec: { readback: "d-exp", ledger: [{ operationRef: "op-1" }], wrongDispatchKey: true } },
    // (b) evidence claiming the WRONG capability.
    { name: "n11-cap", dirMission: "n11-cap", spec: { readback: "d-exp", ledger: [{ operationRef: "op-1" }], wrongCapability: true } },
  ];
  for (const cs of cases) {
    const dir = tmp();
    try {
      // The verifier UNDER TEST is the tampered one: whatever evidence it
      // produces at the transport boundary must still pass the kernel's
      // writer gates (registration + binding + provenance) or be refused.
      const kernel = mkB003Kernel(dir, cs.dirMission, {
        operatorAuthority: mkAuthority(true),
        verifiers: [mkFakeVerifier(cs.spec, {})],
        verifyRefProvider: () => mkFsRef(),
      });
      kernel.openMission();
      const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
      assert.ok(c.ok);
      // W09.8 (test integrity): a PERSISTED tampered record is itself the
      // invariant VIOLATION — the test must FAIL, never re-interpret a
      // wrong-dispatch/wrong-capability record as "refused" (the old
      // branch did exactly that: a silent pass on a bypass). The ONLY
      // acceptable outcome is a structured refusal with ZERO records.
      const rep: any = await (kernel as any).reconcileMission(cs.dirMission, { operatorId: "op-1", authContext: {} });
      assert.equal(rep.reconciled.length, 0, cs.name + ": misbound evidence must be refused at the writer gate: " + JSON.stringify(rep));
      assert.equal(journalLines(dir).find((l) => l.kind === "reconciled"), undefined, cs.name + ": ZERO reconciled records on refusal — a persisted tampered record is a FAILURE, not a pass");
      assert.ok((rep.errors ?? []).length >= 1, cs.name + ": the refusal is enumerated structurally in the report: " + JSON.stringify(rep));
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("INT-30N-10 CE-1 regression witness: evidence carrying a FORGED verifierId is REFUSED at the kernel writer gate (forged provenance NEVER durable — the registered identity is the only accepted one)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // W09.9: RENAMED — the CE-1 fix IS in place (commit bdd3d6b): this test is
  // the REGRESSION WITNESS that forged verifier evidence is rejected.
  // W09.8: the dispatch now carries the host verifyRef so the verifier
  // ACTUALLY produces the forged evidence and the writer gate is genuinely
  // exercised (the previous version let verify() return null — the forged
  // path was never reached and the test passed vacuously).
  const dir = tmp();
  try {
    const kernel = mkB003Kernel(dir, "n10-ce1", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }], forgedVerifierId: "v-forged" }, { verifierId: "v-registered" })],
      verifyRefProvider: () => mkFsRef(),
    });
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
    assert.ok(c.ok);
    const rep: any = await (kernel as any).reconcileMission("n10-ce1", { operatorId: "op-1", authContext: {} });
    // The forged identity must be REFUSED: ZERO records carrying it.
    const rec = journalLines(dir).find((l) => l.kind === "reconciled");
    assert.equal(rec, undefined, "forged-verifierId evidence must NEVER become a durable record (spec §2.2/§2.3: verifierId REGISTERED AND bound; persistent provenance)");
    assert.equal(rep.reconciled.length, 0, "the dispatch is NOT reconciled: " + JSON.stringify(rep));
    assert.match(JSON.stringify(rep.errors), /verifier|misbound|authority|refus/i, "the refusal is structured/observable: " + JSON.stringify(rep));
    // The dispatch stays UNRESOLVED (uncertainty preserved — fail closed).
    const st = kernel.journal.state("n10-ce1")!;
    const d = st.dispatches.get(c.dispatchKey)!;
    assert.equal(d.conclusiveAttestation, false);
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-12: verifier REMOVED from the registry AFTER a valid settlement => the old journal folds VALID (persistent provenance); a NEW settlement by it => refusal", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    // Phase 1: settle with the verifier REGISTERED.
    const k1 = mkB003Kernel(dir, "n12", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] }, { verifierId: "v-doomed" })],
      verifyRefProvider: () => mkFsRef(),
    });
    k1.openMission();
    const c12 = k1.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
    assert.ok(c12.ok);
    const rep12: any = await (k1 as any).reconcileMission("n12", { operatorId: "op-1", authContext: {} });
    assert.equal(rep12.reconciled.length, 1, "the settlement went through while the verifier was registered: " + JSON.stringify(rep12));
    // A durable checkpoint (the resume lineage for phase 2's re-attach) +
    // the committed-budget snapshot (B-N05: a restart never replenishes).
    k1.checkpointCognitive({ turnCount: 1, turnsCompleted: 1, remainingWork: { pendingIntents: [], openDirectives: 0 } });
    const st1 = k1.journal.state("n12")!;
    const boundDeadline = k1.identity.deadlineAt;
    k1.close();
    // The durable record carries the verifier's PERSISTENT provenance.
    const rec = journalLines(dir).find((l) => l.kind === "reconciled");
    assert.ok(rec, "the settlement is durable");
    assert.equal(rec.payload.evidence.verifierId, "v-doomed");
    assert.equal(typeof rec.payload.evidence.provenanceFingerprint, "string");
    assert.ok((rec.payload.evidence.provenanceFingerprint as string).length > 0);

    // Phase 2: the verifier is REMOVED (the registry no longer has it) and
    // the journal is REOPENED. Absence from the CURRENT registry must NEVER
    // transform a historically valid journal into a corrupt one (§2.3).
    const k2 = reattachB003(dir, "n12", st1.deadlineAt!, st1.committedBudgets, {});
    k2.openMission(); // re-attach (READ_ONLY); NO verifiers registered
    const st = k2.journal.state("n12")!;
    assert.notEqual(st.status, "JOURNAL_INCONSISTENT", "the historical journal folds VALID after verifier removal");
    assert.equal(st.status, "RUNNING", "the attestation still resolves the dispatch");
    // W02-R: a re-attach is READ_ONLY — an authenticated resume is required
    // before any dispatch (ownership is the execution precondition).
    const repK2: any = (k2 as any).resumeMission("n12", { operatorId: "op-2", authContext: {} });
    assert.equal(repK2.ok, true, "k2 authenticated resume: " + JSON.stringify(repK2));
    // A NEW settlement attempt in the absence of the removed verifier =>
    // unknown_retained, NO new record (the write-time registry gate). The
    // post-resume MUTATIVE HALT (W05-R) is a separate guard; an IDEMPOTENT
    // continuation dispatch is admitted and stays UNVERIFIABLE without the
    // removed verifier => unknown_retained (no new reconciled record).
    const c12b = k2.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.read", args: { path: "/data/other.txt" }, effectClass: "idempotent" });
    assert.ok(c12b.ok);
    const before = journalLines(dir).filter((l) => l.kind === "reconciled").length;
    const rep: any = await (k2 as any).reconcileMission("n12", { operatorId: "op-1", authContext: {} });
    assert.ok(rep.unknownRetained.includes(c12b.dispatchKey), "the unresolved dispatch is retained as unknown (no verifier): " + JSON.stringify(rep));
    assert.equal(journalLines(dir).filter((l) => l.kind === "reconciled").length, before, "no NEW record by the removed verifier");
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30F-2: SIGKILL after resumed but before continuation => epoch consumed, effects settled, NO automatic restart; a NEW explicit operator decision is required", async (t) => {
  const blocked = journalB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // TECHNIQUE DECLARED: child-process SIGKILL (B-002 pattern): the child
  // settles + attests + resumes cleanly (epoch consumed), then SIGKILLs
  // itself BEFORE any continuation.
  const dir = tmp();
  try {
    const script = join(dir, "f2-child.ts");
    writeFileSync(script, [
      `import { MissionJournal, stableHash } from ${JSON.stringify(pathToFileURL(JOURNAL_SRC).href)};`,
      `import { verifyRefDigest } from ${JSON.stringify(pathToFileURL(CONTRACTS_SRC).href)};`,
      `const dir = ${JSON.stringify(dir)};`,
      `const j = new MissionJournal(dir, { authorityFor: () => true });`,
      `j.open();`,
      `j.openMission({ missionId: "f2", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3600000, contextHash: "c", durabilityPolicy: "b003-v1" });`,
      `const ref = { capability: "fs.write", target: "/data/out.txt", device: "dev-1", expectedDigest: "d-exp", operationRef: "op-1" };`,
      `j.dispatchIntent({ missionId: "f2", dispatchKey: "f2:s1:o0", turn: 1, toolName: "fs.write", argsHash: stableHash({ a: 1 }), effectClass: "non_idempotent", verificationLevel: "gateway-v1", verifyRef: ref });`,
      `const evidence = { missionId: "f2", dispatchKey: "f2:s1:o0", capability: "fs.write", deviceId: "dev-1", verifyRefDigest: verifyRefDigest(ref), state: "applied", semanticLevel: "postcondition+correlation", evidenceSource: "fs.readback+device-ledger", observedAt: Date.now(), verifierId: "v-f2", provenanceFingerprint: "fp-f2" };`,
      `j.reconcileAttest({ missionId: "f2", action: "attest_effect", dispatchKey: "f2:s1:o0", outcome: "applied", operatorId: "op-1", evidence });`,
      `const epoch = j.resume({ missionId: "f2", operatorId: "op-1" });`,
      `if (epoch !== 1) { console.error("unexpected-epoch:" + epoch); process.exit(2); }`,
      `// Hard kill AFTER the resumed record, BEFORE any continuation:`,
      `process.kill(process.pid, "SIGKILL");`,
    ].join("\n"));
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { timeout: 30_000 });
    assert.notEqual(child.status, 0, "child must be SIGKILLed");
    assert.equal(child.stderr?.toString(), "", "child resumed cleanly before the kill");

    // Recovery: stale lock fails closed; then explicit recovery.
    const holder = new MissionJournal(dir);
    assert.throws(() => holder.open(), LockHeldError);
    holder.recoverStaleLock();

    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    const st = j.state("f2")!;
    // Epoch CONSUMED (durable evidence a resume happened); effects stay
    // settled/attested — NEVER unsettled by B-003 (§7.5).
    assert.equal(st.resumeEpoch, 1, "the epoch is consumed durably");
    const rec = journalLines(dir).find((l) => l.kind === "reconciled")!;
    assert.equal(rec.payload.outcome, "applied");
    // NO automatic restart: the runtime/boot NEVER resumes implicitly.
    // (B-N06: resume without an explicit authority provider is denied.)
    j.close();
    const jNoAuth = new MissionJournal(dir); // NO authorityFor
    jNoAuth.open();
    assert.throws(() => jNoAuth.resume({ missionId: "f2" }), AuthorityDeniedError, "NO automatic restart after the crash");
    jNoAuth.close();
    // A NEW explicit operator decision IS possible (fresh authorized act,
    // monotonic epoch) — never an automatic retry (§7.7).
    // NOTE: the frozen journal resume() CLOSES the mission on an
    // authority_lost denial (B-002 frozen semantics), so the new-operator
    // act is exercised on a journal whose authority grants ONLY op-2.
    const j2 = new MissionJournal(dir, { authorityFor: (missionId: string, operatorId?: string) => operatorId === "op-2" });
    j2.open();
    const epoch2 = j2.resume({ missionId: "f2", operatorId: "op-2" });
    assert.equal(epoch2, 2, "a NEW explicit act consumes a NEW epoch (monotonic)");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30F-4: verifier completing AFTER a state change => revalidation refuses; evidence NOT applied (NO record)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // TECHNIQUE DECLARED: delayed fake verifier transport + a REAL state
  // change (quarantine) inside the async verification window (§7.2 commit
  // sequence: revalidation at commit).
  const dir = tmp();
  try {
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });
    const fast = mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] }, { verifierId: "v-slow" });
    const inner = fast.verify.bind(fast);
    const slowVerifier = { ...fast, verify: async (input: VerifierVerifyInput) => { await gate; return inner(input); } };
    // W09.8 fix: the dispatch carries the host verifyRef (provider) so the
    // verifier ACTUALLY produces conclusive evidence inside the async
    // window — the commit-time revalidation is genuinely exercised (the
    // previous version let verify() return null and the test passed on the
    // literal "unknownRetained" KEY NAME without exercising the guard).
    const kernel = mkB003Kernel(dir, "f4", { operatorAuthority: mkAuthority(true), verifiers: [slowVerifier], verifyRefProvider: () => mkFsRef() });
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
    assert.ok(c.ok);
    // W09.8 fix: reconcileMission is started SYNCHRONOUSLY — its
    // AuthoritativeSnapshot (status RUNNING) is captured BEFORE the first
    // await, i.e. BEFORE the state change below. The old microtask
    // scheduling (Promise.resolve().then) let the quarantine land BEFORE
    // the snapshot, so the revalidation compared QUARANTINED->QUARANTINED
    // (no divergence) and the stale verifier result was COMMITTED — a
    // SILENT violation of the revalidation invariant.
    const p = (kernel as any).reconcileMission("f4", { operatorId: "op-1", authContext: {} });
    // STATE CHANGE inside the async window: the mission is quarantined
    // while the verifier is running (the snapshot above says RUNNING).
    kernel.journal.quarantine({ missionId: "f4", reason: "effect_unknown", dispatchKey: c.dispatchKey });
    releaseGate();
    // Revalidation at commit must REFUSE the stale verifier result.
    // W09.8: STRICT — the verifier DID produce conclusive evidence inside
    // the window; the state change (quarantine) means the commit-time
    // revalidation must REFUSE: ZERO records AND a structured refusal
    // naming the state change. The literal key "unknownRetained" must
    // NEVER count as a pass (the old regex matched it — silent pass).
    let rep: any;
    try { rep = await p; } catch (err) { rep = { errors: [String(err)] }; }
    assert.equal(rep.reconciled?.length ?? 0, 0, "the stale verifier result is refused at revalidation (nothing reconciled): " + JSON.stringify(rep));
    assert.ok(!journalLines(dir).some((l) => l.kind === "reconciled"), "the evidence was NOT applied: ZERO records");
    assert.match(JSON.stringify(rep.errors ?? []), /quarantin|status|revalidat|refus|stale|snapshot/i, "the refusal is structured and names the state change: " + JSON.stringify(rep));
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30R-4: authenticated resume of a reconciled mission => resumed epoch 1 (operator provenance) => re-attach + NEW dispatch under the bound identity; continuation gate guards semantic replay", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const seen: string[] = [];
    const k1 = mkB003Kernel(dir, "r4", {
      operatorAuthority: mkAuthority(true, seen),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] })],
      verifyRefProvider: () => mkFsRef(),
    });
    k1.openMission();
    const c = k1.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
    assert.ok(c.ok);
    // Reconcile (applied) => the mission is reconcilable.
    const repR: any = await (k1 as any).reconcileMission("r4", { operatorId: "op-1", authContext: {} });
    assert.equal(repR.reconciled.length, 1, "the dispatch was reconciled: " + JSON.stringify(repR));
    assert.equal(repR.reconciled[0].outcome, "applied");
    // Durable checkpoint (reconstruction lineage for the resume).
    const st1 = k1.journal.state("r4")!;
    k1.journal.checkpoint({
      missionId: "r4",
      version: 1,
      goalRef: { sessionId: "s-r4", turnCount: 1 },
      progress: { turnsCompleted: 1, lastObservedAt: Date.now() },
      budgets: st1.committedBudgets,
      remainingWork: { pendingIntents: ["next-step"] },
      deadlineAt: st1.deadlineAt!,
    });
    // Authenticated resume => epoch 1, operator provenance durable.
    const rep: any = (k1 as any).resumeMission("r4", { operatorId: "op-1", authContext: {} });
    assert.equal(rep.ok, true, "the authenticated resume committed: " + JSON.stringify(rep));
    assert.equal(rep.epoch, 1);
    assert.ok(seen.includes("resume:op-1"), "the resume act was AUTHORIZED through the host surface: " + JSON.stringify(seen));
    const resumed = journalLines(dir).find((l) => l.kind === "resumed");
    assert.ok(resumed, "a durable resumed record exists");
    assert.equal(resumed.payload.resumeEpoch, 1);
    assert.equal(resumed.payload.byOperator, true);
    assert.equal(resumed.payload.operatorId, "op-1", "WHO resumed is durable");
    const boundDeadline = k1.identity.deadlineAt;
    k1.close();

    // Re-attach (restart) under the SAME bound identity; the persisted
    // deadline is NEVER extended (§6.2).
    const k2 = new DurableKernel({ ...baseKernelOpts(dir, "r4"), deadlineAt: boundDeadline, authorityFor: () => true, budgets: () => ({ ...st1.committedBudgets }), b003: { enabled: true, operatorAuthority: mkAuthority(true), grantsView: mkDefaultGrantsView("r4"), ownershipRegistry: new ModuleExecutionOwnershipRegistry() } } as any);
    k2.openMission();
    assert.equal(k2.identity.deadlineAt, boundDeadline);
    // W02-R (REV-B-003-05): a re-attach is READ_ONLY (it NEVER acquires
    // ownership) — the continuation requires an AUTHENTICATED resume act
    // before any dispatch (ownership is the execution precondition).
    const repK2: any = (k2 as any).resumeMission("r4", { operatorId: "op-2", authContext: {} });
    assert.equal(repK2.ok, true, "k2 authenticated resume before the continuation: " + JSON.stringify(repK2));
    // CONTINUATION: a NEW dispatch (new step => new key) under the bound
    // principal is permitted through the full B-002 boundary.
    const c2 = k2.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.read", args: { path: "/data/check" }, effectClass: "idempotent" });
    assert.ok(c2.ok, "continuation dispatch permitted under the bound identity: " + JSON.stringify(c2));
    const intents = journalLines(dir).filter((l) => l.kind === "dispatch_intent");
    assert.ok(intents.length >= 2);
    // N-17 (kernel side): a post-resume MUTATING dispatch repeating the
    // already-reconciled logical operation under a DIFFERENT key => the
    // continuation gate refuses/halts (semantic replay prevention, §6.3).
    const c3 = k2.commitElementary({ step: 3, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent" });
    assert.equal(c3.ok, false, "a repeating mutative operation under a new key is refused (different keys do NOT launder a replay)");
    assert.match(String((c3 as any).reason), /ambiguous|replay|repeat|resolved|continuation/i);
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30R-8: execution-lifetime ownership — second resume during an ACTIVE execution refused; after a crash with a consumed epoch a NEW explicit decision is required (no automatic restart)", async (t) => {
  const factory = await findOwnershipFactory();
  assert.ok(factory, "MANDATORY ExecutionOwnershipRegistry factory missing — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // Registry semantics (frozen interface, spec §7.6): acquire/release/active.
  // The landed implementation may be a class (needs `new`) or a factory.
  let reg: any;
  try { reg = (factory as any)(); } catch { reg = new (factory as any)(); }
  const a1 = reg.acquire({ missionId: "r8", expectedEpoch: 0, holderId: "h1" });
  assert.ok(a1.ok, "the first execution acquires exclusive ownership");
  assert.equal(reg.active("r8").holderId, "h1");
  assert.equal(reg.active("r8").missionId, "r8");
  // A SECOND execution during the active interval => refusal (visible to
  // every runtime entry point; non-blocking for the rest of the system).
  const a2 = reg.acquire({ missionId: "r8", expectedEpoch: 1, holderId: "h2" });
  assert.equal(a2.ok, false, "a second concurrent execution is refused");
  assert.ok(typeof a2.reason === "string" && a2.reason.length > 0, "the refusal is structured/observable");
  assert.equal(reg.active("r8").holderId, "h1", "the original ownership is UNAFFECTED");
  // Release semantics: wrong holder cannot release; the right holder can.
  assert.equal(reg.release({ missionId: "r8", holderId: "h-wrong" }), false);
  assert.ok(reg.release({ missionId: "r8", holderId: "h1" }));
  assert.equal(reg.active("r8"), undefined, "ownership released after termination");
  // Independent missions never block each other.
  assert.ok(reg.acquire({ missionId: "r8-other", expectedEpoch: 0, holderId: "h3" }).ok);
  assert.equal(reg.active("r8-other").holderId, "h3");
  reg.release({ missionId: "r8-other", holderId: "h3" });

  // Post-crash consumed epoch (§7.7): a consumed epoch does NOT
  // automatically authorize a new start — the KERNEL-level half (a fresh
  // authorized resume act with revalidated preconditions + fresh ownership)
  // is asserted here when Subagent C's resume path is landed.
  // W09.8: NO silent early termination — the kernel act-level assertions
  // below are MANDATORY; a regression of the kernel API must FAIL loudly.
  const blockedKernel = kernelB003Blocked();
  if (blockedKernel) {
    assert.fail("regression: kernel B-003 API missing — " + blockedKernel);
  }
  const dir = tmp();
  try {
    const seen1: string[] = [];
    const k1 = mkB003Kernel(dir, "r8-kernel", {
      operatorAuthority: mkAuthority(true, seen1),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] })],
      verifyRefProvider: () => mkFsRef(),
    });
    k1.openMission();
    const c1 = k1.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
    assert.ok(c1.ok);
    await (k1 as any).reconcileMission("r8-kernel", { operatorId: "op-1", authContext: {} });
    const st1 = k1.journal.state("r8-kernel")!;
    k1.journal.checkpoint({
      missionId: "r8-kernel",
      version: 1,
      goalRef: { sessionId: "s-r8-kernel", turnCount: 1 },
      progress: { turnsCompleted: 1, lastObservedAt: Date.now() },
      budgets: st1.committedBudgets,
      remainingWork: { pendingIntents: ["next-step"] },
      deadlineAt: st1.deadlineAt!,
    });
    const rep1: any = (k1 as any).resumeMission("r8-kernel", { operatorId: "op-1", authContext: {} });
    assert.equal(rep1.ok, true, "the first authenticated resume committed: " + JSON.stringify(rep1));
    assert.equal(rep1.epoch, 1);
    // A SECOND resume during the SAME active execution => refusal
    // (execution-lifetime ownership, spec §7.6).
    const repDup: any = (k1 as any).resumeMission("r8-kernel", { operatorId: "op-1", authContext: {} });
    assert.equal(repDup.ok, false);
    assert.equal(repDup.code, "ownership_held", "the second resume during an active execution is refused: " + JSON.stringify(repDup));
    const boundDeadline = k1.identity.deadlineAt;
    k1.close();
    // "Crash" (process gone): a NEW process has a CLEAN in-memory registry;
    // the consumed epoch is durable evidence — a NEW explicit operator
    // decision with revalidated preconditions is required (§7.7).
    // B-N05: the host MUST floor its budget snapshot at the durable
    // committed budget at restart (a restart can never replenish); the
    // kernel's floor check refuses a snapshot BELOW the committed budget.
    const cb = st1.committedBudgets;
    const seen2: string[] = [];
    const k2 = new DurableKernel({
      ...baseKernelOpts(dir, "r8-kernel"),
      deadlineAt: boundDeadline,
      budgets: () => ({ stepsConsumed: cb.stepsConsumed, toolCallsConsumed: cb.toolCallsConsumed, elapsedBudgetMs: cb.elapsedBudgetMs, stagnationEpisodes: cb.stagnationEpisodes }),
      authorityFor: () => true,
      b003: { enabled: true, operatorAuthority: mkAuthority(true, seen2), grantsView: mkDefaultGrantsView("r8-kernel"), ownershipRegistry: new ModuleExecutionOwnershipRegistry() },
    } as any);
    k2.openMission();
    const rep2: any = (k2 as any).resumeMission("r8-kernel", { operatorId: "op-2", authContext: {} });
    assert.equal(rep2.ok, true, "a NEW explicit authorized act resumes after the crash: " + JSON.stringify(rep2));
    assert.ok(seen2.includes("resume:op-2"), "a NEW explicit authorized act is required after the crash: " + JSON.stringify(seen2));
    const resumed = journalLines(dir).filter((l) => l.kind === "resumed");
    assert.equal(resumed.length, 2, "exactly TWO resumed records (the crash one + the new explicit act)");
    assert.equal(resumed[1].payload.resumeEpoch, 2, "the epoch is monotonic");
    assert.equal(resumed[1].payload.operatorId, "op-2");
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// PART 5b — CAPABILITY VERIFIERS (Subagent B; LANDED — runnable now). The
// unit under test is B's REAL adapter logic; ONLY the device/verifier
// TRANSPORTS are faked (read-back bytes, ledger attestation, ledger status,
// watermark), per the spec §9 discipline. These tests validate the
// evidence semantics of §1.2 INDEPENDENTLY of Subagent C's kernel path.
// ============================================================================

function mkVerifyInput(over: Partial<VerifyInput> = {}): VerifyInput {
  return {
    dispatchKey: "dk-1",
    missionId: "m-1",
    toolName: "fs.write",
    argsHash: "h-1",
    effectClass: "non_idempotent",
    intentTs: Date.now() - 5_000,
    ...over,
  };
}

test("INT-30R-1 adapter (B): fs.write read-back + ledger attestation => applied at 'postcondition+correlation' (full binding group; evidence passes the frozen validators)", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const digest = digestReadbackBytes(bytes);
  let reads = 0;
  let attestations: string[] = [];
  const v = new FsWriteVerifier({
    verifierId: "v-fs",
    deviceId: "dev-1",
    provenanceFingerprint: "fp-fs",
    read: async () => { reads++; return bytes; },
    attestOperation: async (opRef: string) => { attestations.push(opRef); return true; },
  });
  const ref: VerificationRef = { capability: "fs.write", target: "/data/out.txt", device: "dev-1", expectedDigest: digest, operationRef: "op-1" };
  const ev = await v.verify(mkVerifyInput({ verifyRef: ref }));
  assert.ok(ev, "conclusive evidence when postcondition AND correlation hold");
  // The FULL binding group (§2.2) — every field present and bound.
  assert.equal(ev.missionId, "m-1");
  assert.equal(ev.dispatchKey, "dk-1");
  assert.equal(ev.capability, "fs.write");
  assert.equal(ev.deviceId, "dev-1");
  assert.equal(ev.verifyRefDigest, verifyRefDigest(ref));
  assert.equal(ev.state, "applied");
  assert.equal(ev.semanticLevel, FS_WRITE_SEMANTIC_LEVEL);
  assert.ok(ev.evidenceSource.length > 0);
  assert.ok(Number.isFinite(ev.observedAt));
  assert.equal(ev.verifierId, "v-fs");
  assert.equal(ev.provenanceFingerprint, "fp-fs");
  // Evidence is DATA: the read-back content is represented by its HASH
  // only (detailHash), never interpreted/logged raw.
  assert.ok(typeof ev.detailHash === "string" && ev.detailHash.length > 0);
  assert.ok(!JSON.stringify(ev).includes(Buffer.from(bytes).toString("hex")));
  // The evidence passes the FROZEN validators (temporal bounds + group).
  assert.equal(validateEvidence(ev, Date.now() - 5_000, Date.now() + 60_000), null);
  assert.equal(reads, 1);
  assert.deepEqual(attestations, ["op-1"], "the ledger is asked about THIS dispatch's operationRef");
});

test("INT-30N-5 adapter (B): read-back match WITHOUT operation correlation => null (pre-existing content is indicative only); mismatch / missing / timeout also null — NEVER not_applied", async () => {
  const bytes = new Uint8Array([7, 7, 7]);
  const digest = digestReadbackBytes(bytes);
  const ref: VerificationRef = { capability: "fs.write", target: "/data/out.txt", device: "dev-1", expectedDigest: digest, operationRef: "op-1" };
  const input = mkVerifyInput({ verifyRef: ref });
  // (a) Read-back MATCHES but the ledger does NOT attest (false => content
  // pre-existed this operation): INDICATIVE ONLY => null, never applied.
  const noCorr = new FsWriteVerifier({ verifierId: "v1", deviceId: "dev-1", provenanceFingerprint: "fp", read: async () => bytes, attestOperation: async () => false });
  assert.equal(await noCorr.verify(input), null);
  // (b) Ledger incomplete/unknown (null) => null.
  const incomplete = new FsWriteVerifier({ verifierId: "v2", deviceId: "dev-1", provenanceFingerprint: "fp", read: async () => bytes, attestOperation: async () => null });
  assert.equal(await incomplete.verify(input), null);
  // (c) Read-back MISMATCH (concurrent modification) => null — NEVER
  // not_applied by itself.
  const mismatch = new FsWriteVerifier({ verifierId: "v3", deviceId: "dev-1", provenanceFingerprint: "fp", read: async () => new Uint8Array([9, 9, 9]), attestOperation: async () => true });
  assert.equal(await mismatch.verify(input), null);
  // (d) Read failure (target unreadable) => null.
  const unreadable = new FsWriteVerifier({ verifierId: "v4", deviceId: "dev-1", provenanceFingerprint: "fp", read: async () => null, attestOperation: async () => true });
  assert.equal(await unreadable.verify(input), null);
  // (e) Transport timeout => null (uncertainty preserved).
  const slow = new FsWriteVerifier({ verifierId: "v5", deviceId: "dev-1", provenanceFingerprint: "fp", timeoutMs: 50, read: () => new Promise<Uint8Array | null>(() => {}), attestOperation: async () => true });
  assert.equal(await slow.verify(input), null);
  // (f) Unverifiable dispatch (missing expectedDigest / operationRef /
  // target; wrong capability; device misbinding) => null, NO inference.
  const baseOpts = { verifierId: "v6", deviceId: "dev-1", provenanceFingerprint: "fp", read: async () => bytes, attestOperation: async () => true };
  assert.equal(await new FsWriteVerifier(baseOpts).verify(mkVerifyInput({ verifyRef: { ...ref, expectedDigest: undefined } })), null);
  assert.equal(await new FsWriteVerifier(baseOpts).verify(mkVerifyInput({ verifyRef: { ...ref, operationRef: undefined } })), null);
  assert.equal(await new FsWriteVerifier(baseOpts).verify(mkVerifyInput({ verifyRef: undefined })), null);
  assert.equal(await new FsWriteVerifier(baseOpts).verify(mkVerifyInput({ verifyRef: { ...ref, capability: "exec" } })), null);
  assert.equal(await new FsWriteVerifier(baseOpts).verify(mkVerifyInput({ verifyRef: { ...ref, device: "dev-OTHER" } })), null, "device misbinding fails closed");
});

test("INT-30R-2 adapter (B): exec ledger 'executed' => applied at the declared 'executed' level (goal attainment NOT claimed)", async () => {
  const v = new ExecVerifier({
    verifierId: "v-exec",
    deviceId: "dev-1",
    provenanceFingerprint: "fp-exec",
    ledgerStatus: async (executionId: string) => (executionId === "exec-77" ? "executed" : "incomplete"),
  });
  const ref: VerificationRef = { capability: "exec", device: "dev-1", executionId: "exec-77", ledgerRef: "ledger-1" };
  const ev = await v.verify(mkVerifyInput({ toolName: "exec", verifyRef: ref }));
  assert.ok(ev);
  assert.equal(ev.state, "applied");
  // The contract declares the level EXPLICITLY: "executed" proves OPERATION
  // EXECUTION ONLY — not the goal, not all side effects (§1.2).
  assert.equal(ev.semanticLevel, EXEC_EXECUTED_LEVEL);
  assert.equal(ev.capability, "exec");
  assert.equal(ev.verifyRefDigest, verifyRefDigest(ref));
  assert.equal(validateEvidence(ev, Date.now() - 5_000, Date.now() + 60_000), null);
});

test("INT-30N-6 + N-16 adapter (B): ledger absence / incomplete / watermark-ONLY => null, NEVER not_applied; terminal non-execution attestation (+ watermark) => not_applied at 'terminal_non_execution'", async () => {
  const ref: VerificationRef = { capability: "exec", device: "dev-1", executionId: "exec-9", ledgerRef: "ledger-1" };
  const input = mkVerifyInput({ toolName: "exec", verifyRef: ref });
  const opts = { verifierId: "v-exec2", deviceId: "dev-1", provenanceFingerprint: "fp" };
  // (a) Operation ABSENT from the ledger => null (absence NEVER proves
  // non-execution: the ledger may be incomplete OR the operation still in
  // progress — late application possible).
  const absent = new ExecVerifier({ ...opts, ledgerStatus: async () => null });
  assert.equal(await absent.verify(input), null);
  // (b) Ledger explicitly INCOMPLETE => null.
  const incomplete = new ExecVerifier({ ...opts, ledgerStatus: async () => "incomplete" });
  assert.equal(await incomplete.verify(input), null);
  // (c) N-16 THE COUNTEREXAMPLE: a temporal WATERMARK alone — the device
  // cannot attest a terminal non-execution state. Even a watermark that
  // COVERS the dispatch window must NOT settle not_applied (late
  // application still possible) => null.
  const watermarkOnly = new ExecVerifier({
    ...opts,
    ledgerStatus: async () => "incomplete", // no terminal attestation offered
    watermarkCoversDispatchWindow: async () => true, // watermark DOES cover
  });
  assert.equal(await watermarkOnly.verify(input), null, "watermark alone NEVER settles not_applied");
  // (d) Timeout => null (uncertainty preserved).
  const slow = new ExecVerifier({ ...opts, timeoutMs: 50, ledgerStatus: () => new Promise(() => {}) });
  assert.equal(await slow.verify(input), null);
  // (e) POSITIVE control — device-attested TERMINAL non-execution with the
  // watermark confirmed => not_applied at "terminal_non_execution" (the
  // ONLY path to a not_applied settlement).
  const terminal = new ExecVerifier({
    ...opts,
    ledgerStatus: async () => "terminal_not_executed",
    watermarkCoversDispatchWindow: async () => true,
  });
  const evNa = await terminal.verify(input);
  assert.ok(evNa, "terminal non-execution attestation settles not_applied");
  assert.equal(evNa.state, "not_applied");
  assert.equal(evNa.semanticLevel, EXEC_TERMINAL_NON_EXECUTION_LEVEL);
  // (f) Terminal attestation but the watermark query REFUSES => null.
  const terminalNoCover = new ExecVerifier({
    ...opts,
    ledgerStatus: async () => "terminal_not_executed",
    watermarkCoversDispatchWindow: async () => false,
  });
  assert.equal(await terminalNoCover.verify(input), null);
});

test("INT-30 device-mutation verifier (B): device attestation => applied at 'device_ack'; misbinding (capability/device) => null", async () => {
  const v = new DeviceMutationVerifier({
    verifierId: "v-dev",
    deviceId: "dev-1",
    provenanceFingerprint: "fp-dev",
    attestation: async (deviceId: string, operationId: string) => (deviceId === "dev-1" && operationId === "op-9" ? "attested" : null),
  });
  const ref: VerificationRef = { capability: "device:dev-1:toggle", deviceId: "dev-1", operationId: "op-9" };
  const ev = await v.verify(mkVerifyInput({ toolName: "device:dev-1:toggle", verifyRef: ref }));
  assert.ok(ev);
  assert.equal(ev.state, "applied");
  assert.equal(ev.semanticLevel, DEVICE_ACK_LEVEL);
  assert.equal(ev.capability, "device:dev-1:toggle", "the evidence binds the ACTUAL capability verified");
  // Missing attestation => null (uncertainty preserved; never not_applied).
  const missingOp = await v.verify(mkVerifyInput({ verifyRef: { ...ref, operationId: "op-OTHER" } }));
  assert.equal(missingOp, null);
  // Device misbinding => null (fail closed).
  assert.equal(await v.verify(mkVerifyInput({ verifyRef: { ...ref, deviceId: "dev-OTHER" } })), null);
  // Capability pattern misbinding => null.
  const v2 = new DeviceMutationVerifier({ verifierId: "v-dev2", deviceId: "dev-1", provenanceFingerprint: "fp", capabilityPattern: "device:x:*", attestation: async () => "attested" });
  assert.equal(await v2.verify(mkVerifyInput({ verifyRef: ref })), null);
  // matchesCapabilityPattern basics.
  assert.ok(matchesCapabilityPattern("device:*", "device:dev1:toggle"));
  assert.ok(matchesCapabilityPattern("fs.write", "fs.write"));
  assert.ok(!matchesCapabilityPattern("fs.write", "fs.write.extra"));
  assert.ok(!matchesCapabilityPattern("", "fs.write"));
});

test("INT-30N-10 adapter (B): verifier registry — duplicate capability+device binding refused at construction; incomplete binding refused; resolution exact-then-pattern-then-undefined", () => {
  const mkV = (capability: string, verifierId: string): any => ({
    verifierId, capability, deviceId: "dev-1", provenanceFingerprint: "fp",
    semanticLevel: "x", guarantees: "x", verify: async () => null,
  });
  // Duplicate binding => refusal AT CONSTRUCTION (last-wins forbidden).
  assert.throws(() => buildVerifierRegistry([mkV("fs.write", "v-a"), mkV("fs.write", "v-b")]), /duplicate/i);
  // Incomplete binding (missing provenanceFingerprint) => refusal.
  assert.throws(() => buildVerifierRegistry([{ ...mkV("exec", "v-c"), provenanceFingerprint: "" }]), /missing|provenance/i);
  // Resolution: exact key first, then the longest "*" pattern, else none.
  const devVerifier = { ...mkV("device:*", "v-dev"), verify: async () => null };
  const reg = buildVerifierRegistry([mkV("fs.write", "v-fs"), devVerifier]);
  assert.equal(resolveVerifier(reg, "fs.write")?.verifierId, "v-fs");
  assert.equal(resolveVerifier(reg, "device:dev1:toggle")?.verifierId, "v-dev");
  assert.equal(resolveVerifier(reg, "unknown.cap"), undefined, "no match => unverifiable (conservative)");
  assert.equal(resolveVerifier(reg, ""), undefined);
});

test("INT-30R-1 end-to-end (A+B): verifier evidence (B) => journal reconcileAttest (A) => fold resolved => clean close — WITHOUT the kernel path", async () => {
  // This bridges the TWO landed pieces (journal/fold A + verifiers B)
  // through the REAL writer/fold code; the only fakes are the verifier
  // TRANSPORTS (read-back bytes + ledger attestation).
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    j.openMission({ missionId: "e2e-ab", sessionId: "s", principalId: "p", runId: "r", deadlineAt: Date.now() + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" });
    const bytes = new Uint8Array([9, 8, 7]);
    const ref: VerificationRef = { capability: "fs.write", target: "/data/out.txt", device: "dev-1", expectedDigest: digestReadbackBytes(bytes), operationRef: "op-e2e" };
    b003Dispatch(j, "e2e-ab", "e2e-ab:s1:o0", ref);
    const verifier = new FsWriteVerifier({
      verifierId: "v-e2e",
      deviceId: "dev-1",
      provenanceFingerprint: "fp-e2e",
      read: async () => bytes,
      attestOperation: async () => true,
    });
    const ev = await verifier.verify({
      dispatchKey: "e2e-ab:s1:o0", missionId: "e2e-ab", toolName: "fs.write", argsHash: stableHash({ e2e: true }),
      effectClass: "non_idempotent", intentTs: Date.now() - 1_000, verifyRef: ref,
    });
    assert.ok(ev, "the verifier produces conclusive evidence");
    // The REAL journal writer accepts the evidence and persists it.
    j.reconcileAttest({ missionId: "e2e-ab", action: "attest_effect", dispatchKey: "e2e-ab:s1:o0", outcome: "applied", operatorId: "op-1", evidence: ev });
    j.close();
    // Recovery: the reopened journal folds the attestation — resolved,
    // verifyRef RECOVERED (§9.1 capability verification area), close clean.
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
    const st = j2.state("e2e-ab")!;
    assert.equal(st.status, "RUNNING", "all dispatches resolved => no longer UNRESOLVED");
    const d = st.dispatches.get("e2e-ab:s1:o0")!;
    assert.deepEqual(d.verifyRef, ref, "verifyRef rebuilt by the fold");
    assert.equal(d.conclusiveAttestation, true);
    assert.equal(d.effectSettled, false, "NO fabricated effect settlement");
    assert.equal(isDispatchResolvedB003({ effectSettled: d.effectSettled, conclusiveAttestation: d.conclusiveAttestation }), true, "the unified predicate resolves it");
    j2.closeMission({ missionId: "e2e-ab", terminalReason: "reconciled" });
    assert.equal(j2.state("e2e-ab")!.status, "CLOSED");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});// ============================================================================
// PART 6 — REV-B-003-04 TARGETED REWORK (GPT verdict REV-B-003-04:
// TARGETED_REWORK_REQUIRED). W01..W09 acceptance witnesses, in the directive
// order: ownership-bypass counterexamples (W02) FIRST, post-crash resume
// (W01), grants revocation (W06), remaining-work binding (W05),
// cancellation (W07), snapshot revalidation (W08), fold parity (W04), and
// the W09 suite-integrity fixes (applied to the tests ABOVE: CE-1 rename +
// real exercise, N-10/N-11 strict refusal, R-8 no silent early return,
// F-4 real exercise + strict revalidation assertion).
//
// WITNESS SEMANTICS (W09.8): every counterexample ASSERTS the frozen-contract
// outcome. Where Subagent C's (or A's) rework is NOT landed, the test FAILS
// LOUDLY as an acceptance witness against the current bypass — it is never
// silently skipped. W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly — a missing
// mandatory surface is asserted explicitly (the test FAILS), never skipped.
// ============================================================================

// ---------------------------------------------------------------------------
// PART 6 helpers
// ---------------------------------------------------------------------------

/** A b003-v1 mission with ONE conclusively reconciled dispatch and a durable
 *  checkpoint — the precondition state for the §6 authenticated resume. */
async function preparedB003(dir: string, missionId: string, over: Record<string, unknown> = {}): Promise<DurableKernel> {
  const kernel = mkB003Kernel(dir, missionId, {
    operatorAuthority: mkAuthority(true),
    verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] })],
    verifyRefProvider: () => mkFsRef(),
    ...over,
  });
  kernel.openMission();
  const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
  assert.ok(c.ok, "setup: dispatch committed: " + JSON.stringify(c));
  kernel.settleTransport({ dispatchKey: c.dispatchKey, outcome: "ok" });
  const rep: any = await (kernel as any).reconcileMission(missionId, { operatorId: "op-1", authContext: {} });
  assert.equal(rep.reconciled.length, 1, "setup: the dispatch was reconciled: " + JSON.stringify(rep));
  kernel.checkpointCognitive({ turnCount: 1, turnsCompleted: 1, remainingWork: { pendingIntents: [missionId + "-next"], openDirectives: 0 } });
  return kernel;
}

/** Re-attach to a persisted mission in a NEW process: CLEAN in-memory
 *  ownership registry (nothing was durable about it), DURABLE budget
 *  snapshot (B-N05: a restart never replenishes consumed budget). */
function reattachB003(dir: string, missionId: string, deadlineAt: number, durableBudgets: any, over: Record<string, unknown> = {}, base: Record<string, unknown> = {}): DurableKernel {
  return new DurableKernel({
    stateDir: dir,
    missionId,
    sessionId: "s-" + missionId,
    principalId: "p-" + missionId,
    runId: "run-" + missionId,
    deadlineAt,
    contextHash: "ctx-" + missionId,
    budgets: () => ({ ...durableBudgets }),
    developmentOnly: true,
    authorityFor: () => true,
    b003: {
      enabled: true,
      operatorAuthority: mkAuthority(true),
      grantsView: mkDefaultGrantsView(missionId),
      ownershipRegistry: new ModuleExecutionOwnershipRegistry(),
      ...over,
    },
    ...base,
  } as any);
}

/** Compact controlled streaming provider (same shape as the B-002 acceptance
 *  rig): ONLY the provider transport is faked — the runtime, loop, adapter,
 *  kernel and journal are the REAL ones. */
function fakeProvider(): Promise<{ url: string; close: () => void; setResponses: (r: Array<{ content: string; tool_calls?: any[] }>) => void; requests: string[] }> {
  const responses: Array<{ content: string; tool_calls?: any[] }> = [];
  const requests: string[] = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: any) => { body += chunk; });
      req.on("end", () => {
        requests.push(body);
        const resp = responses.length > 0 ? responses.shift()! : { content: "Hello from fake provider" };
        try {
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          if (resp.tool_calls) {
            send(JSON.stringify({
              choices: [{
                delta: {
                  tool_calls: resp.tool_calls.map((tc, i) => ({
                    index: i,
                    id: tc.id ?? "call_" + i,
                    type: "function",
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                  })),
                },
              }],
            }));
          } else {
            send(JSON.stringify({ choices: [{ delta: { content: resp.content } }] }));
          }
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone — never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as any).port + "/v1";
      resolve({ url, close: () => srv.close(), setResponses: (r) => { responses.length = 0; responses.push(...r); }, requests });
    });
  });
}

// ---------------------------------------------------------------------------
// W03 — extended dispatch binding (frozen validateVerifyRefRequest)
// ---------------------------------------------------------------------------

test("INT-30-W03-C: validateVerifyRefRequest — the extended dispatch context is MANDATORY-CONSISTENT (W03)", () => {
  const okReq = {
    deviceId: "dev-1",
    capability: "fs.write",
    target: "/data/out.txt",
    expectedDigest: "d-exp",
    operationId: "op-1",
    normalizedParamsHash: stableHash({ p: 1 }),
    dispatchKey: "dk-1",
    missionId: "m-1",
    toolName: "fs.write",
    argsHash: stableHash({ a: 1 }),
  };
  assert.equal(validateVerifyRefRequest(okReq as any), null, "the complete request validates: " + String(validateVerifyRefRequest(okReq as any)));
  for (const missing of ["toolName", "argsHash", "deviceId", "capability"]) {
    const partial: any = { ...okReq };
    delete partial[missing];
    assert.notEqual(validateVerifyRefRequest(partial), null, "missing " + missing + " is refused");
    assert.match(String(validateVerifyRefRequest(partial)), new RegExp(missing, "i"), "the refusal names the missing field");
  }
});

// ---------------------------------------------------------------------------
// W04 — fold parity: pure table (frozen foldResumedEpochOk) + smuggled fold
// ---------------------------------------------------------------------------

test("INT-30-W04-C: foldResumedEpochOk — epoch+1 AND all-effects-resolved, fail-closed (W04)", () => {
  // FROZEN positional signature: foldResumedEpochOk(previousEpoch, newEpoch, allEffectsResolved).
  assert.equal(foldResumedEpochOk(0, 1, true), true, "0 -> 1 with resolved effects");
  assert.equal(foldResumedEpochOk(1, 2, true), true, "1 -> 2 with resolved effects");
  assert.equal(foldResumedEpochOk(0, 2, true), false, "an epoch JUMP is refused");
  assert.equal(foldResumedEpochOk(1, 1, true), false, "a replayed (non-advancing) epoch is refused");
  assert.equal(foldResumedEpochOk(0, 1, false), false, "resumed over UNRESOLVED effects is refused");
  assert.equal(foldResumedEpochOk(2, 0, true), false, "a decreasing epoch is refused");
});

test("INT-30-W04-F: fold parity — a journal with `resumed` over unresolved effects or an epoch jump is REFUSED by the fold (writer == fold, W04)", () => {
  // TECHNIQUE: smuggled journal lines (same as INT-30N-15) — the WRITER
  // refuses these transitions (RC-2 + epoch CAS), so only a hand-crafted
  // journal can present them; the FOLD must refuse them identically.
  const now = Date.now();
  const ref = mkFsRef();
  const opened = (missionId: string) => ({ v: 1, seq: 0, ts: now - 1000, missionId, kind: "opened", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: now + 3_600_000, contextHash: "c", durabilityPolicy: "b003-v1" } });
  const intent = (missionId: string, dk: string) => ({ v: 1, seq: 1, ts: now, missionId, kind: "dispatch_intent", payload: { dispatchKey: dk, turn: 1, toolName: "fs.write", argsHash: stableHash({ [dk]: 1 }), effectClass: "non_idempotent", verificationLevel: "gateway-v1", verifyRef: ref, verifyRefDigest: verifyRefDigest(ref) } });
  const attest = (missionId: string, dk: string) => ({ v: 1, seq: 2, ts: now + 1000, missionId, kind: "reconciled", payload: { action: "attest_effect", dispatchKey: dk, outcome: "applied", operatorId: "op-1", evidence: mkEvidence({ missionId, dispatchKey: dk, verifyRefDigest: verifyRefDigest(ref), observedAt: now + 500 }) } });
  const resumed = (missionId: string, epoch: number, seq: number) => ({ v: 1, seq, ts: now + 2000, missionId, kind: "resumed", payload: { resumeEpoch: epoch, byOperator: true, operatorId: "op-1" } });
  const foldStatus = (dir: string, missionId: string): string => {
    const j = new MissionJournal(dir, { authorityFor: () => true });
    let status = "OPEN-THREW";
    try { j.open(); status = j.state(missionId)?.status ?? "no-state"; } catch { status = "OPEN-THREW"; }
    try { j.close(); } catch { /* best effort */ }
    return status;
  };
  // (a) `resumed` over an UNRESOLVED effect => the fold REFUSES.
  {
    const dir = tmp();
    try {
      mkdirSync(join(dir, "missions"), { recursive: true });
      writeFileSync(join(dir, "missions", "journal.jsonl"), [opened("w04a"), intent("w04a", "w04a:s1:o0"), resumed("w04a", 1, 2)].map((r) => JSON.stringify(r)).join("\n") + "\n");
      const st = foldStatus(dir, "w04a");
      assert.equal(st, "JOURNAL_INCONSISTENT", "W04 COUNTEREXAMPLE: the fold ACCEPTED `resumed` over an UNRESOLVED effect (foldResumedEpochOk requires allEffectsResolved): " + st);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (b) an EPOCH JUMP 0 -> 5 => the fold REFUSES (newEpoch MUST be prev+1).
  {
    const dir = tmp();
    try {
      mkdirSync(join(dir, "missions"), { recursive: true });
      writeFileSync(join(dir, "missions", "journal.jsonl"), [opened("w04b"), intent("w04b", "w04b:s1:o0"), attest("w04b", "w04b:s1:o0"), resumed("w04b", 5, 3)].map((r) => JSON.stringify(r)).join("\n") + "\n");
      const st = foldStatus(dir, "w04b");
      assert.equal(st, "JOURNAL_INCONSISTENT", "W04 COUNTEREXAMPLE: the fold ACCEPTED an epoch JUMP 0 -> 5 (the writer's CAS requires exactly prev+1): " + st);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (c) CONTROL: the legitimate sequence (resolved effects + epoch 1) folds
  //     coherently — the fold must NOT over-refuse.
  {
    const dir = tmp();
    try {
      mkdirSync(join(dir, "missions"), { recursive: true });
      writeFileSync(join(dir, "missions", "journal.jsonl"), [opened("w04c"), intent("w04c", "w04c:s1:o0"), attest("w04c", "w04c:s1:o0"), resumed("w04c", 1, 3)].map((r) => JSON.stringify(r)).join("\n") + "\n");
      const j = new MissionJournal(dir, { authorityFor: () => true });
      j.open();
      const st = j.state("w04c")!;
      assert.equal(st.status, "RUNNING", "the legitimate resumed sequence folds coherently");
      assert.equal(st.resumeEpoch, 1);
      assert.equal(st.durabilityPolicy, "b003-v1");
      j.closeMission({ missionId: "w04c", terminalReason: "reconciled" });
      j.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ---------------------------------------------------------------------------
// W05 — remaining-work binding (frozen defaultRemainingWorkBindingCheck)
// ---------------------------------------------------------------------------

test("INT-30-W05-C: defaultRemainingWorkBindingCheck — a post-resume mutation needs a demonstrable WorkUnitRef binding (W05)", () => {
  // FROZEN shapes: RemainingWorkBindingInput { missionId, toolName, argsHash,
  // effectClass, claimedWorkUnitId?, remainingWorkUnits: WorkUnitRef[],
  // priorEffects: [{dispatchKey, toolName, argsHash, resolved}] } =>
  // ContinuationDecision { decision: "allow"|"refuse"|"halt", reason? }.
  // The escape hatch (authorizedNewOperation) is NOT a field of the frozen
  // input at all — it is structurally unimplemented and FAILS CLOSED.
  // Idempotent-class operations cannot duplicate harmfully => always allowed.
  assert.equal(defaultRemainingWorkBindingCheck({
    missionId: "m", toolName: "fs.read", argsHash: "h0", effectClass: "idempotent", priorEffects: [], remainingWorkUnits: [],
  }).decision, "allow", "idempotent allowed");
  // A repeat of an ALREADY-RESOLVED prior => refused, fail-closed: even a
  // BOUND work-unit claim does NOT bypass the equality criterion.
  const repeat = defaultRemainingWorkBindingCheck({
    missionId: "m", toolName: "fs.write", argsHash: "h1", effectClass: "non_idempotent",
    priorEffects: [{ dispatchKey: "dk-1", toolName: "fs.write", argsHash: "h1", resolved: true }],
    claimedWorkUnitId: "wu-1", remainingWorkUnits: [{ workUnitId: "wu-1" }],
  });
  assert.equal(repeat.decision, "refuse", "a repeat of a resolved prior is refused (no silent re-execution)");
  assert.match(String(repeat.reason ?? ""), /ambiguous_mutation|fail closed/i, "the refusal names the fail-closed criterion: " + JSON.stringify(repeat));
  // A DIFFERENT-KEY mutation with NO claimed work unit => HALT.
  const noClaim = defaultRemainingWorkBindingCheck({
    missionId: "m", toolName: "fs.write", argsHash: "h2", effectClass: "non_idempotent", priorEffects: [], remainingWorkUnits: [],
  });
  assert.equal(noClaim.decision, "halt", "no claimed WorkUnitRef => halt (fail closed)");
  assert.match(String(noClaim.reason ?? ""), /work unit|binding/i, "the refusal names the binding precondition: " + JSON.stringify(noClaim));
  // A claimed work unit ABSENT from the durable remaining-work lineage => HALT.
  const unbound = defaultRemainingWorkBindingCheck({
    missionId: "m", toolName: "fs.write", argsHash: "h3", effectClass: "non_idempotent", priorEffects: [],
    claimedWorkUnitId: "wu-x", remainingWorkUnits: [],
  });
  assert.equal(unbound.decision, "halt", "claimed but unbound => halt");
  assert.match(String(unbound.reason ?? ""), /not a durable remaining-work unit/i, "the refusal names the unbound claim: " + JSON.stringify(unbound));
  // WITH a bound WorkUnitRef => allowed.
  const bound = defaultRemainingWorkBindingCheck({
    missionId: "m", toolName: "fs.write", argsHash: "h4", effectClass: "non_idempotent", priorEffects: [],
    claimedWorkUnitId: "wu-2", remainingWorkUnits: [{ workUnitId: "wu-2", goalRevision: "g1" }],
  });
  assert.equal(bound.decision, "allow", "bound work unit => allowed");
});

test("INT-30-W05-K: kernel — a post-resume MUTATIVE dispatch WITHOUT a demonstrable work-unit binding HALTs (never silent re-execution) (W05)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const k = await preparedB003(dir, "w05k");
    const rep: any = (k as any).resumeMission("w05k", { operatorId: "op-1", authContext: {} });
    assert.equal(rep.ok, true, "setup: resumed " + JSON.stringify(rep));
    // The checkpoint lineage carries pendingIntents BUT NO WorkUnitRef
    // binding: a DIFFERENT-KEY mutative operation after the resume has no
    // demonstrable remaining-work binding => HALT/refuse. W05: a generic
    // pendingIntents presence does NOT prove the binding (that was the
    // B-002 defaultContinuationGateCheck weakness).
    const c = (k as any).commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/other.txt" }, effectClass: "non_idempotent" });
    assert.equal(c.ok, false, "W05 COUNTEREXAMPLE: a post-resume mutation without a demonstrable WorkUnitRef binding was ADMITTED (silent re-execution risk) — expected halt/refuse: " + JSON.stringify(c));
    assert.match(String(c.reason ?? ""), /work_unit|binding|remaining|halt|recovery|continuation/i, "the refusal names the binding precondition");
    // CONTROL: an idempotent-class dispatch cannot duplicate harmfully =>
    // allowed (frozen B-002 semantics preserved under the rework).
    const cIdem = (k as any).commitElementary({ step: 3, elemIndex: 0, toolName: "fs.read", args: { path: "/data/check" }, effectClass: "idempotent" });
    assert.ok(cIdem.ok, "idempotent continuation dispatch permitted: " + JSON.stringify(cIdem));
    k.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// W06 — grants revocation during the interruption
// ---------------------------------------------------------------------------

test("INT-30-W06: grants REVOKED during the interruption => the continuation attempt is refused/structured — the ORIGINAL PRINCIPAL's current grants are re-checked, not just the operator's resume authorization (W06)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // MissionGrantsView (frozen): { principalId, check({deviceId, capability,
  // operation}) => {authorized, reason?} }. THREE SEPARATE checks:
  // (1) resume authorization => OPERATOR; (2) mission current grants =>
  // ORIGINAL PRINCIPAL (the view's principalId binds to the mission's
  // persisted principal); (3) actual dispatch authority => PRINCIPAL +
  // DEVICE + CAPABILITY + OPERATION, consulted LIVE at the dispatch
  // boundary. A generic authorityFor / OperatorAuthority does NOT prove
  // (2) or (3).
  const mkView = (authorized: boolean, principalId: string) => {
    let checks = 0;
    return {
      principalId,
      get checks() { return checks; },
      check(_input: any) {
        checks++;
        return authorized
          ? { authorized: true }
          : { authorized: false, reason: "grant_revoked_during_interruption" };
      },
    };
  };
  // CONTROL: the principal's grants CURRENT => the new explicit resume act
  // succeeds AND the live dispatch-boundary re-check ADMITS the dispatch.
  {
    const dir = tmp();
    try {
      const k1 = await preparedB003(dir, "w06-ok", { grantsView: mkView(true, "p-w06-ok") });
      const st1 = k1.journal.state("w06-ok")!;
      const rep1: any = (k1 as any).resumeMission("w06-ok", { operatorId: "op-1", authContext: {} });
      assert.equal(rep1.ok, true, "CONTROL setup: pre-interruption resume: " + JSON.stringify(rep1));
      k1.close(); // interruption (process gone)
      const view = mkView(true, "p-w06-ok");
      const k2 = reattachB003(dir, "w06-ok", st1.deadlineAt!, st1.committedBudgets, { grantsView: view });
      k2.openMission();
      const rep2: any = (k2 as any).resumeMission("w06-ok", { operatorId: "op-2", authContext: {} });
      assert.equal(rep2.ok, true, "CONTROL: resume with CURRENT principal grants: " + JSON.stringify(rep2));
      assert.equal(rep2.epoch, 2);
      // The LIVE dispatch-boundary re-check (W06 check 3) consumes the view.
      const c = (k2 as any).commitElementary({ step: 2, elemIndex: 0, toolName: "fs.read", args: { path: "/data/check" }, effectClass: "idempotent" });
      assert.ok(c.ok, "CONTROL: the continuation dispatch is admitted with CURRENT grants: " + JSON.stringify(c));
      assert.ok(view.checks >= 1, "the grants view was CONSULTED LIVE at the dispatch boundary (check 3): " + view.checks);
      k2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // WITNESS: grants REVOKED during the interruption => the continuation
  // DISPATCH is REFUSED with ZERO writes — even though the OPERATOR's
  // resume authorization is valid (the operator gate is NOT the principal's
  // grant re-check).
  {
    const dir = tmp();
    try {
      // k1 is prepared with the principal's grants CURRENT (the setup
      // dispatch crosses the live check-3 boundary and must be ADMITTED);
      // the revocation happens DURING the interruption (the NEW process
      // wires the REVOKED view).
      const k1 = await preparedB003(dir, "w06-revoked");
      const st1 = k1.journal.state("w06-revoked")!;
      k1.close(); // the interruption; DURING it the grants are revoked
      const view = mkView(false, "p-w06-revoked");
      const k2 = reattachB003(dir, "w06-revoked", st1.deadlineAt!, st1.committedBudgets, { grantsView: view });
      k2.openMission();
      // W06-R (REV-B-003-05): the resume itself is REFUSED when the
      // ORIGINAL PRINCIPAL's CURRENT grants are revoked — the LIVE
      // consultation of the grants surface happens AT the resume act
      // (STRONGER than the old dispatch-boundary refusal: the continuation
      // NEVER starts; zero dispatch writes).
      const intentsBefore = journalLines(dir).filter((l) => l.kind === "dispatch_intent").length;
      const rep: any = (k2 as any).resumeMission("w06-revoked", { operatorId: "op-2", authContext: {} });
      assert.equal(rep.ok, false, "W06-R COUNTEREXAMPLE: resume was ADMITTED while the ORIGINAL PRINCIPAL's grants are revoked — the live consultation at the resume act must refuse (fail closed): " + JSON.stringify(rep));
      assert.equal(rep.code, "grants_revoked", "the refusal names the revoked grants (live consultation at resume): " + JSON.stringify(rep));
      assert.equal(journalLines(dir).filter((l) => l.kind === "dispatch_intent").length, intentsBefore, "ZERO intent writes — the continuation never starts on revoked grants");
      k2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // WITNESS (check 2): a grants view NOT bound to the mission's ORIGINAL
  // principal => the resume itself is REFUSED (a generic surface proves nothing).
  {
    const dir = tmp();
    try {
      const k1 = await preparedB003(dir, "w06-binding");
      const st1 = k1.journal.state("w06-binding")!;
      k1.close();
      const wrongView = mkView(true, "p-someone-else");
      const k2 = reattachB003(dir, "w06-binding", st1.deadlineAt!, st1.committedBudgets, { grantsView: wrongView });
      k2.openMission();
      const rep: any = (k2 as any).resumeMission("w06-binding", { operatorId: "op-2", authContext: {} });
      assert.equal(rep.ok, false, "W06 check 2 COUNTEREXAMPLE: a grants view bound to a FOREIGN principal was accepted at resume: " + JSON.stringify(rep));
      assert.match(JSON.stringify(rep), /principal|grant/i, "the refusal names the principal binding: " + JSON.stringify(rep));
      k2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ---------------------------------------------------------------------------
// W07 — verifier timeout cancels the underlying operation; late results are
// NEVER committed
// ---------------------------------------------------------------------------

test("INT-30-W07: verifier timeout cancels the underlying operation; a LATE result is NEVER committed (W07)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });
    let capturedToken: any;
    let cancelFired = false;
    const slow = mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] }, { verifierId: "v-w07" });
    const inner = slow.verify.bind(slow);
    const verifier = {
      ...slow,
      async verify(input: any): Promise<VerificationEvidence | null> {
        // W07: the kernel MUST hand the verifier a cooperative cancellation
        // token (frozen VerifierCancellationToken); the underlying operation
        // registers onCancel and is aborted by the timeout.
        capturedToken = input?.cancellationToken ?? input?.cancelToken;
        if (capturedToken && typeof capturedToken.onCancel === "function") {
          capturedToken.onCancel(() => { cancelFired = true; });
        }
        await gate; // the underlying operation stays in flight
        return inner(input);
      },
    };
    const kernel = mkB003Kernel(dir, "w07", {
      operatorAuthority: mkAuthority(true),
      verifiers: [verifier],
      verifyRefProvider: () => mkFsRef(),
      reconcileTimeoutMs: 100,
    });
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", verifyRef: mkFsRef() });
    assert.ok(c.ok);
    const rep: any = await (kernel as any).reconcileMission("w07", { operatorId: "op-1", authContext: {} });
    // (a) The timeout resolves the reconciliation with uncertainty preserved.
    assert.ok(rep.unknownRetained.includes(c.dispatchKey), "the timed-out verification retains the uncertainty: " + JSON.stringify(rep));
    assert.equal(rep.reconciled.length, 0);
    // (b) WITNESS: the underlying operation was CANCELLED by the timeout.
    assert.ok(capturedToken !== undefined, "W07 COUNTEREXAMPLE: verify() was NEVER handed a VerifierCancellationToken — the timeout cannot cancel the underlying operation (frozen interface b003-contracts.ts W07; Subagent C must wire it into the verify path)");
    assert.equal(capturedToken.aborted, true, "the cancellation token reports aborted after the timeout");
    assert.ok(cancelFired, "the verifier's onCancel callback FIRED (cooperative cancellation)");
    // (c) The LATE result is NEVER committed — even after it resolves.
    releaseGate();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(journalLines(dir).filter((l) => l.kind === "reconciled").length, 0, "a late verifier result is NEVER committed");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// W08 — snapshot revalidation (pure table + kernel ownership-change witness)
// ---------------------------------------------------------------------------

test("INT-30-W08-C: snapshotRevalidationOk — ALL dimensions compared (status/epoch/ownership/dispatch resolution) (W08)", () => {
  // FROZEN shape: AuthoritativeSnapshot { missionId, status, resumeEpoch,
  // ownershipHolderId?, resolvedDispatchKeys, unsettledDispatchKeys };
  // snapshotRevalidationOk(snap, current) => divergence reason | null.
  const base = {
    missionId: "m-w08",
    status: "RUNNING",
    resumeEpoch: 1,
    ownershipHolderId: "h-1",
    resolvedDispatchKeys: [],
    unsettledDispatchKeys: ["dk-1"],
  };
  assert.equal(snapshotRevalidationOk(base, { ...base }), null, "an identical snapshot revalidates");
  assert.match(String(snapshotRevalidationOk(base, { ...base, status: "QUARANTINED" })), /status_changed:RUNNING->QUARANTINED/, "a status change diverges");
  assert.match(String(snapshotRevalidationOk(base, { ...base, resumeEpoch: 2 })), /epoch_changed:1->2/, "an epoch change diverges");
  assert.match(String(snapshotRevalidationOk(base, { ...base, ownershipHolderId: "h-2" })), /ownership_changed/, "an ownership change diverges");
  assert.match(String(snapshotRevalidationOk(base, { ...base, ownershipHolderId: undefined })), /ownership_changed/, "a lost ownership diverges (set -> undefined)");
  assert.match(String(snapshotRevalidationOk({ ...base, ownershipHolderId: undefined }, { ...base, ownershipHolderId: "h-1" })), /ownership_changed/, "a gained ownership diverges (undefined -> set)");
  assert.match(String(snapshotRevalidationOk(base, { ...base, unsettledDispatchKeys: [] })), /dispatch_resolved_during_verify:dk-1/, "a dispatch settled during the verification window diverges");
});

test("INT-30-W08-K: ownership change inside the async verification window => revalidation refuses; evidence NOT applied (W08)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // TECHNIQUE DECLARED: delayed fake verifier transport (controlled) + a
  // REAL state change (another execution ACQUIRES the ownership) inside the
  // async window. The AuthoritativeSnapshot carries ownershipHolderId —
  // commit-time revalidation must REFUSE the stale verifier result.
  const dir = tmp();
  try {
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });
    const fast = mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] }, { verifierId: "v-w08" });
    const inner = fast.verify.bind(fast);
    const slowVerifier = { ...fast, verify: async (input: VerifierVerifyInput) => { await gate; return inner(input); } };
    const registry = new ModuleExecutionOwnershipRegistry();
    const kernel = mkB003Kernel(dir, "w08k", { operatorAuthority: mkAuthority(true), verifiers: [slowVerifier], verifyRefProvider: () => mkFsRef(), ownershipRegistry: registry });
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", deviceId: "dev-1" });
    assert.ok(c.ok);
    const st = kernel.journal.state("w08k")!;
    // W09.8 fix: reconcileMission is started SYNCHRONOUSLY — the snapshot
    // (ownershipHolderId = the initial execution's holder) is captured
    // BEFORE the ownership change inside the async window.
    const p = (kernel as any).reconcileMission("w08k", { operatorId: "op-1", authContext: {} });
    // STATE CHANGE inside the async window: the ACTIVE holder RELEASES its
    // ownership (frozen registry holder-binding — a foreign release is
    // refused) and a competitor ACQUIRES => AuthoritativeSnapshot.
    // ownershipHolderId divergence at commit-time revalidation.
    const active = registry.active("w08k");
    assert.ok(active, "setup: the initial execution holds the ownership");
    assert.ok(registry.release({ missionId: "w08k", holderId: active.holderId }), "setup: the holder released its ownership");
    const acq = registry.acquire({ missionId: "w08k", expectedEpoch: st.resumeEpoch, holderId: "h-competitor" });
    assert.ok(acq.ok, "the competitor acquisition succeeded: " + JSON.stringify(acq));
    releaseGate();
    let rep: any;
    try { rep = await p; } catch (err) { rep = { errors: [String(err)] }; }
    assert.equal(rep.reconciled?.length ?? 0, 0, "W08 COUNTEREXAMPLE: the stale verifier result was APPLIED after the ownership changed (evidence NOT applied required): " + JSON.stringify(rep));
    assert.ok(!journalLines(dir).some((l) => l.kind === "reconciled"), "ZERO records — the evidence was NOT applied");
    assert.match(JSON.stringify(rep.errors ?? []), /ownership|revalidat|refus|stale|snapshot/i, "the refusal is structured and names the divergence: " + JSON.stringify(rep));
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// W02 — ownership-bypass counterexamples (the directive's FIRST priority)
// ---------------------------------------------------------------------------

test("INT-30-W02-N1: a RECOVERED b003-v1 mission with NO holder is REFUSED by the entry gate (absence of ownership ≠ authorization); a crash after `resumed` requires a NEW explicit act (W02)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const k1 = await preparedB003(dir, "w02n1");
    const st1 = k1.journal.state("w02n1")!;
    const rep1: any = (k1 as any).resumeMission("w02n1", { operatorId: "op-1", authContext: {} });
    assert.equal(rep1.ok, true, "setup: resumed epoch 1: " + JSON.stringify(rep1));
    assert.equal(rep1.epoch, 1);
    k1.close(); // CRASH / process exit: the in-memory ownership is gone.
    // NEW process: CLEAN in-memory registry (NO holder) + re-attach.
    const k2 = reattachB003(dir, "w02n1", st1.deadlineAt!, st1.committedBudgets, { ownershipRegistry: new ModuleExecutionOwnershipRegistry() });
    k2.openMission();
    // W02(b): ABSENCE of ownership is NOT authorization — a normal
    // chat()/entry invocation on a recovered b003-v1 mission is REFUSED.
    const gate = (k2 as any).b003EntryGate();
    assert.equal(gate.ok, false, "W02 COUNTEREXAMPLE: a recovered b003-v1 mission with NO active holder was ADMITTED by the entry gate (absence of ownership treated as authorization) — spec §7.6 / OwnershipExecutionPrecondition(b)");
    assert.match(String(gate.reason ?? ""), /ownership|holder|resume|explicit|authoriz/i, "the refusal names the ownership precondition: " + JSON.stringify(gate));
    // W02(g): a NEW explicit act IS possible — a fresh authorized resume
    // consumes a NEW epoch (no automatic restart; B-N06).
    const rep2: any = (k2 as any).resumeMission("w02n1", { operatorId: "op-2", authContext: {} });
    assert.equal(rep2.ok, true, "a NEW explicit authorized act after the crash: " + JSON.stringify(rep2));
    assert.equal(rep2.epoch, 2, "the new act consumes a NEW epoch (monotonic)");
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30-W02-N2: a SECOND entry with the SAME holderId is REFUSED — no second launch (W02)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const k1 = await preparedB003(dir, "w02n2");
    const rep: any = (k1 as any).resumeMission("w02n2", { operatorId: "op-1", authContext: {} });
    assert.equal(rep.ok, true, "setup: resumed: " + JSON.stringify(rep));
    const holderId = rep.holderId;
    assert.ok(typeof holderId === "string" && holderId.length > 0, "the resume act binds an execution holder");
    // The FIRST holder entry starts THE execution (outcome implementation-
    // defined); a SECOND entry with the SAME holderId is a SECOND LAUNCH
    // => refused (spec §7.6(d): refuse a second concurrent launch even with
    // the SAME holderId).
    (k1 as any).b003EntryGate(holderId);
    const gate2 = (k1 as any).b003EntryGate(holderId);
    assert.equal(gate2.ok, false, "W02 COUNTEREXAMPLE: a second entry with the SAME holderId was admitted (no second launch allowed — spec §7.6(d))");
    k1.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30-W02-N3: commitElementary WITHOUT valid ownership => ZERO transport (W02)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // (a) An execution whose ownership is NO LONGER VALID for the current
  //     epoch (the epoch advanced under it via a NEW explicit act) must NOT
  //     admit a mutating dispatch — commitElementary WITHOUT VALID
  //     (epoch-bound) ownership => ZERO transport (spec §7.6(e), epoch
  //     binding (c)). NOTE: openMission on a b003-v1 mission ALWAYS acquires
  //     ownership (re-attach keys off the MISSION's persisted policy —
  //     policy_downgrade FORBIDDEN), so the invalid-ownership premise is
  //     built from an epoch advance, never from a skipped acquisition.
  {
    const dir = tmp();
    try {
      const k1 = await preparedB003(dir, "w02n3a");
      const st1 = k1.journal.state("w02n3a")!;
      const rep1: any = (k1 as any).resumeMission("w02n3a", { operatorId: "op-1", authContext: {} });
      assert.equal(rep1.ok, true);
      // The epoch advances UNDER this execution via a NEW authenticated
      // act on the journal (the source of truth). A second kernel CANNOT
      // open the same journal (exclusive lock, B001-LOCK-01 — no automatic
      // stale-lock reclamation), so the act is exercised through the
      // journal's own frozen resume writer.
      const epoch2 = (k1 as any).journal.resume({ missionId: "w02n3a", operatorId: "op-2" });
      assert.equal(epoch2, 2, "setup: the new explicit act consumed a new epoch: " + String(epoch2));
      // k1 STILL holds the EPOCH-1 ownership => its dispatch must be
      // REFUSED (ownership_epoch_stale) with ZERO writes/transport.
      const intentsBefore = journalLines(dir).filter((l) => l.kind === "dispatch_intent").length;
      const c = (k1 as any).commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/other" }, effectClass: "non_idempotent" });
      assert.equal(c.ok, false, "W02 COUNTEREXAMPLE: commitElementary ADMITTED a mutating dispatch WITHOUT valid (epoch-bound) ownership (spec §7.6(e): ZERO transport): " + JSON.stringify(c));
      assert.match(String(c.reason ?? ""), /ownership/i, "the refusal names the ownership precondition: " + JSON.stringify(c));
      assert.equal(journalLines(dir).filter((l) => l.kind === "dispatch_intent").length, intentsBefore, "ZERO intent writes without valid ownership");
      // ZERO transport through the REAL ExecutionAdapter:
      let deviceCalls = 0;
      const adapter = new ExecutionAdapter({
        callDevice: async () => { deviceCalls++; return { ok: true }; },
        memory: { add: () => ({ id: "m1" }), search: () => [] },
        sessions: {} as any,
        shareFile: () => null,
        webFetch: async () => ({}),
        runProcess: async () => ({}),
        chat: async () => ({ text: "", entries: 0 }),
        deviceToolNames: new Map(),
        durableHook: k1,
      } as any);
      let thrown: any = null;
      let r: any = null;
      try { r = await adapter.execute("exec", { command: "echo x", cwd: "." }, "tc-n3a"); } catch (err) { thrown = err; }
      assert.equal(deviceCalls, 0, "W02 COUNTEREXAMPLE: the transport was reached without valid ownership (ZERO transport required)");
      // The adapter surfaces the structured refusal as a not_dispatched
      // control error — the transport is NEVER called.
      assert.ok(thrown !== null || r?.isError === true, "the dispatch is refused through the adapter: " + JSON.stringify({ thrown: String(thrown?.message ?? thrown), result: JSON.stringify(r) }));
      if (thrown !== null) {
        assert.match(String(thrown.message ?? thrown), /ownership|not_dispatched|refus/i, "the refusal names the ownership precondition: " + String(thrown?.message ?? thrown));
      }
      k1.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // (b) A FOREIGN kernel instance while ANOTHER execution holds the
  //     ownership: it did not acquire it => it must NOT dispatch.
  {
    const dir = tmp();
    try {
      const k1 = await preparedB003(dir, "w02n3b");
      const rep: any = (k1 as any).resumeMission("w02n3b", { operatorId: "op-1", authContext: {} });
      assert.equal(rep.ok, true, "setup: the holder acquired ownership: " + JSON.stringify(rep));
      const intentsBefore = journalLines(dir).filter((l) => l.kind === "dispatch_intent").length;
      // The foreign instance shares the journal (same mission) but NEVER
      // acquired the ownership (the default module registry shows the
      // holder's acquisition).
      const kForeign = new DurableKernel({
        stateDir: dir,
        missionId: "w02n3b",
        sessionId: "s-w02n3b",
        principalId: "p-w02n3b",
        runId: "run-w02n3b",
        deadlineAt: k1.identity.deadlineAt,
        contextHash: "ctx-w02n3b",
        budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
        developmentOnly: true,
        authorityFor: () => true,
        sharedJournal: (k1 as any).journal,
        b003: { enabled: true, operatorAuthority: mkAuthority(true) },
      } as any);
      // W02-R (REV-B-003-05): a RE-ATTACH of a persisted mission LOADS and
      // validates the identity ONLY — it NEVER acquires ownership. The
      // foreign instance re-attaches READ_ONLY (openMission SUCCEEDS) but
      // holds NO ownership => its dispatch is refused (ownership_required).
      kForeign.openMission();
      // commitElementary must STILL refuse with ZERO transport — the
      // ownership precondition is NEVER optional (robust to the
      // mission-ready/acquisition ordering).
      let c: any = null;
      let cThrew: any = null;
      try { c = (kForeign as any).commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/foreign" }, effectClass: "non_idempotent" }); } catch (err) { cThrew = err; }
      assert.ok(c === null || c.ok === false, "W02 COUNTEREXAMPLE: a FOREIGN instance (no ownership acquired) dispatched on the mission: " + JSON.stringify(c));
      if (c !== null) {
        assert.match(String(c.reason ?? ""), /ownership/i, "the refusal names the ownership precondition: " + JSON.stringify(c));
      } else {
        assert.match(String(cThrew?.message ?? cThrew), /ownership|mission not opened|not_dispatched|refus/i, "the refusal names the ownership precondition: " + String(cThrew?.message ?? cThrew));
      }
      assert.equal(journalLines(dir).filter((l) => l.kind === "dispatch_intent").length, intentsBefore, "ZERO intent writes from the foreign instance");
      kForeign.close();
      k1.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("INT-30-W02-N4: a FOREIGN instance cannot release an active execution's ownership; the holder's release works (W02)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  // (a) Registry level (frozen semantics — anchor): release verifies the
  //     holder belongs to the terminating execution.
  {
    const reg = new ModuleExecutionOwnershipRegistry();
    const acq = reg.acquire({ missionId: "w02n4", expectedEpoch: 0, holderId: "h-owner" });
    assert.ok(acq.ok);
    assert.equal(reg.release({ missionId: "w02n4", holderId: "h-foreign" }), false, "a foreign release is refused");
    assert.equal(reg.active("w02n4").holderId, "h-owner", "the ownership is UNTOUCHED by the foreign release");
    assert.ok(reg.release({ missionId: "w02n4", holderId: "h-owner" }), "the holder's own release works");
    assert.equal(reg.active("w02n4"), undefined);
  }
  // (b) Kernel level: a FOREIGN instance's terminal path must NOT release
  //     the ACTIVE holder's ownership (spec §7.6(f): the holder release
  //     verifies the caller belongs to the terminating execution).
  {
    const dir = tmp();
    try {
      const k1 = await preparedB003(dir, "w02n4k");
      const rep: any = (k1 as any).resumeMission("w02n4k", { operatorId: "op-1", authContext: {} });
      assert.equal(rep.ok, true, "setup: the holder acquired the ownership: " + JSON.stringify(rep));
      const holderId = rep.holderId;
      const kForeign = new DurableKernel({
        stateDir: dir,
        missionId: "w02n4k",
        sessionId: "s-w02n4k",
        principalId: "p-w02n4k",
        runId: "run-w02n4k",
        deadlineAt: k1.identity.deadlineAt,
        contextHash: "ctx-w02n4k",
        budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
        developmentOnly: true,
        authorityFor: () => true,
        sharedJournal: (k1 as any).journal,
        b003: { enabled: true, operatorAuthority: mkAuthority(true) },
      } as any);
      // W04-R-B (REV-B-003-05): the OPERATIONAL close requires the caller
      // to HOLD execution ownership. A FOREIGN / READ_ONLY instance's
      // closeMission THROWS (ownership_required) — it can NEVER release the
      // active holder's ownership (spec §7.6(f): only the holder's
      // terminating execution may release).
      let closeErr: any = null;
      try { kForeign.closeMission("foreign-invocation-termination"); } catch (err) { closeErr = err; }
      assert.ok(closeErr !== null, "W04-R-B COUNTEREXAMPLE: the foreign instance's operational close was ADMITTED — it must be refused (ownership_required): a foreign/READ_ONLY instance can NEVER close a mission belonging to an active execution");
      assert.equal(closeErr && closeErr.code, "ownership_required", "the refusal names the ownership precondition: " + String(closeErr?.message ?? closeErr));
      // W02(f): the holder's ACTIVE execution ownership is UNTOUCHED.
      const active = defaultOwnershipRegistry.active("w02n4k");
      assert.ok(active && active.holderId === holderId, "W02 COUNTEREXAMPLE: the foreign instance RELEASED the active holder's ownership (only the holder's terminating execution may release — spec §7.6(f)): holder " + holderId + ", active now " + JSON.stringify(active));
      k1.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ---------------------------------------------------------------------------
// W01 — post-crash resume: reconstruction from the DURABLE checkpoint
// ---------------------------------------------------------------------------

test("INT-30-W01-R: CENTRAL INTEGRATED SCENARIO — the FULL authorized B-003 lifecycle as the central evidence: ChatRuntime execution → interruption → journal re-open WITHOUT automatic ownership → unauthorized refusal → authenticated reconciliation (actual verifier) → resume through chat() b003Resume → provider consumes the recovered context → dispatch through the runtime's INTERNAL adapter → cumulative checkpoint + coherent termination (W01; REV-B-003-05 P0_REAL_RUNTIME_RESUME_WITNESS)", async (t) => {
  // W09-R: NO conditional skip — every mandatory surface is asserted
  // explicitly (a missing surface FAILS the central witness, never skips).
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — the central integrated acceptance test MUST FAIL, never skip (W09-R)");
  // ONLY the provider transport is faked — the runtime, the OI loop, the
  // INTERNAL ExecutionAdapter, the kernel and the journal are the REAL ones.
  // The provider CAPTURES the request bodies so the recovered continuation
  // context can be verified in the ACTUAL request (STEP 7).
  const fake = await fakeProvider();
  const dir = tmp();
  const rigDir = tmp();
  const D = Date.now() + 3_600_000;
  // The pre-crash EXEC VERIFIER is the REAL landed ExecVerifier (B); ONLY
  // its host-injected ledger query is CONTROLLED (the designed seam): the
  // ledger attests the identifier the transport ACTUALLY carried — recorded
  // inside the callDevice stub below (the invocation identity the adapter
  // derived and bound into the derived dispatch context). The correlation
  // chain is DEMONSTRABLE end-to-end (REV-B-003-06):
  //   verifyRef.executionId == request.operationId (the provider ECHOES the
  //   ACTUAL transported id — W03-R1-A compares them AT the boundary) ==
  //   the transport-carried invocationId (recorded by the controlled
  //   ledger) => ledgerStatus attests "executed" for THAT id ONLY.
  // NO transported correlation => the provider yields NO ref => the
  // dispatch stays UNVERIFIABLE (kept non-verifiable, GPT verbatim).
  const execLedger = new Set<string>();
  const execVerifier = new ExecVerifier({
    verifierId: "v-w01-exec",
    deviceId: "local",
    provenanceFingerprint: "fp-v-w01-exec",
    ledgerStatus: async (executionId: string) => (execLedger.has(executionId) ? "executed" : "incomplete"),
  });
  // STEP 1 kernel (the ORIGINAL execution): b003-v1 + the exec verifier +
  // the verifyRef provider (the ref is sourced EXCLUSIVELY from the host).
  const kernel = new DurableKernel({
    stateDir: dir,
    missionId: "w01",
    sessionId: "main",
    principalId: "p-w01",
    runId: "run-w01",
    deadlineAt: D,
    contextHash: "ctx-w01",
    budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
    developmentOnly: true,
    authorityFor: () => true,
    b003: {
      enabled: true,
      operatorAuthority: mkAuthority(true),
      grantsView: mkDefaultGrantsView("w01"),
      verifiers: [execVerifier],
      verifyRefProvider: (req: any) => {
        // REV-B-003-06 (GPT verbatim): the ref correlates with the
        // operationId the transport ACTUALLY carries — ECHOED, never a
        // static id. If the transport provides NO correlatable identifier,
        // the dispatch stays UNVERIFIABLE (no ref => unknown_retained).
        if (typeof req?.operationId !== "string" || req.operationId.length === 0) return undefined;
        return {
          capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
          device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
          executionId: req.operationId,
          ledgerRef: "ledger-w01-exec",
        };
      },
    },
  } as any);
  const sessions = new SessionsStore(rigDir);
  sessions.create("t", "main");
  const memory = new MemoryStore(rigDir);
  const grants = new GrantsStore(rigDir);
  grants.grant("local", "exec");
  grants.grant("local", "read_file");
  grants.grant("device-1", "exec");
  let deviceCalls = 0;
  const events: Array<{ topic: string; data: any }> = [];
  const chat = new ChatRuntime({
    settings: {
      resolveDefault: () => ({
        provider: { id: "tp", name: "tp", baseUrl: fake.url, models: [], extra: {} },
        baseUrl: fake.url,
        apiKey: undefined,
        model: { id: "qwen-test", extra: { contextWindow: 131072 } },
        effort: "low" as const,
      }),
    } as any,
    sessions,
    memory,
    grants,
    callDevice: async (deviceId: string, method: string, params: unknown, ctx: any, capability?: string) => {
      deviceCalls++;
      // The CONTROLLED device execution ledger: record the operation
      // identity the TRANSPORT ACTUALLY received — the invocation id the
      // adapter bound into the derived dispatch context (the SAME value it
      // passed into the durable boundary as the request operationId).
      const transportId = (ctx && typeof ctx.invocationId === "string" && ctx.invocationId.length > 0)
        ? ctx.invocationId
        : (method + ":" + (capability ?? ""));
      execLedger.add(transportId);
      return { ok: true };
    },
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    broadcast: (topic: string, data: unknown) => { events.push({ topic, data }); },
    durableHook: kernel,
  } as any);
  try {
    // ============================ STEP 1 ============================
    // INITIAL MISSION through ChatRuntime: the REAL OI loop dispatches the
    // exec tool call through the runtime's INTERNAL ExecutionAdapter.
    fake.setResponses([
      { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo pre-crash" } }] },
      { content: "PRE-CRASH FINAL" },
    ]);
    let runErr: unknown = null;
    try {
      await chat.chat("main", "run echo pre-crash", { principalId: "p-w01" });
    } catch (err) { runErr = err; }
    assert.ok(runErr !== null, "STEP 1: the ordinary close of a b003-v1 mission with an unsettled effect is refused (§3.4.6) — the mission SURVIVES for the authenticated lifecycle");
    const lines0 = journalLines(dir);
    const intents0 = lines0.filter((l) => l.kind === "dispatch_intent");
    assert.ok(intents0.length >= 1, "STEP 1: the REAL loop dispatched through the durable boundary");
    assert.ok(lines0.some((l) => l.kind === "opened" && l.payload.durabilityPolicy === "b003-v1"), "STEP 1: the mission carries the persistent b003-v1 policy");
    assert.ok(deviceCalls >= 1, "STEP 1: the exec dispatch reached the transport through the INTERNAL adapter (deviceCalls=" + deviceCalls + ")");
    const st1 = kernel.journal.state("w01")!;
    assert.equal(st1.status, "RUNNING", "STEP 1: the mission survives the refused close (not CLOSED)");
    assert.ok(lines0.filter((l) => l.kind === "checkpoint").length >= 1, "STEP 1: the REAL loop persisted checkpoints");
    // ============================ STEP 2 ============================
    // INTERRUPTION with effects to reconcile: the pre-crash exec effect is
    // effect-unsettled (transport-acknowledged but UNVERIFIED); the process
    // is then KILLED (the crash — in-memory ownership/state are lost).
    const dk0 = intents0[0].payload.dispatchKey;
    const dPre = st1.dispatches.get(dk0)!;
    assert.ok(dPre, "STEP 2: the pre-crash dispatch recovered from the journal");
    assert.equal(dPre.effectSettled, false, "STEP 2: the exec effect is effect-unsettled (reconciliation is required)");
    const budgetBefore = st1.committedBudgets;
    const preCrashTurns = st1.lastCheckpoint?.goalRef?.turnCount ?? 0;
    kernel.close(); // CRASH.
    // ============================ STEP 3 ============================
    // JOURNAL RE-OPEN WITHOUT AUTOMATIC OWNERSHIP ACQUISITION: a NEW process
    // re-attaches (READ_ONLY — re-attach NEVER acquires ownership); the
    // journal is loaded but the mission holds NO execution ownership.
    const reg2 = new ModuleExecutionOwnershipRegistry();
    const k2 = reattachB003(dir, "w01", st1.deadlineAt!, budgetBefore, { ownershipRegistry: reg2, verifiers: [execVerifier] }, { sessionId: "main", principalId: "p-w01" });
    k2.openMission();
    const st2 = k2.journal.state("w01")!;
    assert.equal(st2.resumeEpoch, st1.resumeEpoch, "STEP 3: the re-open consumes NO epoch (resumeEpoch unchanged)");
    assert.equal(reg2.active("w01"), undefined, "STEP 3 COUNTEREXAMPLE: the journal re-open ACQUIRED ownership automatically (READ_ONLY required — re-attach is NOT authorization): " + JSON.stringify(reg2.active("w01")));
    // The durable reconstruction is intact (never restart at zero).
    const obs = st2.lastCheckpoint?.observations ?? [];
    assert.ok(obs.length >= 1, "STEP 3: the durable checkpoint carries recoverable observations");
    for (const o of obs) {
      assert.equal(typeof o.content, "string", "STEP 3: observation content is recoverable");
      assert.equal(stableHash(o.content!), o.contentHash, "STEP 3: the integrity hash recomputes from the durable content");
      assert.match(String(o.ref), /^loop:observation:/, "STEP 3: observation refs are loop-derived");
    }
    // ============================ STEP 4 ============================
    // UNAUTHORIZED EXECUTION ATTEMPT ⇒ REFUSAL: a normal chat() entry on the
    // recovered b003-v1 mission (NO b003Resume) is refused by the runtime
    // gate — the re-open alone authorizes NOTHING.
    const intentsBeforeUnauthorized = journalLines(dir).filter((l) => l.kind === "dispatch_intent").length;
    let unauthorizedErr: unknown = null;
    try {
      await chat.chat("main", "unauthorized continuation attempt", { principalId: "p-w01", durableHook: k2 });
    } catch (err) { unauthorizedErr = err; }
    assert.ok(unauthorizedErr !== null, "STEP 4 COUNTEREXAMPLE: a normal chat() entry on the recovered b003-v1 mission was ADMITTED without an authenticated resume (B003-CHAT-GATE required)");
    assert.match(String((unauthorizedErr as Error)?.message ?? unauthorizedErr), /B003-CHAT-GATE|resume|ownership/i, "STEP 4: the refusal names the authenticated-resume precondition");
    assert.equal(journalLines(dir).filter((l) => l.kind === "dispatch_intent").length, intentsBeforeUnauthorized, "STEP 4: ZERO dispatch writes from the unauthorized attempt");
    // ============================ STEP 5 ============================
    // AUTHENTICATED RECONCILIATION through the ACTUAL verifier: the operator
    // reconciles the pre-crash exec effect (the verifier logic is REAL; only
    // the device ledger transport is faked).
    const repR: any = await (k2 as any).reconcileMission("w01", { operatorId: "op-1", authContext: {} });
    assert.equal(repR.reconciled.length, 1, "STEP 5: the exec effect was reconciled through the actual verifier: " + JSON.stringify(repR));
    assert.equal(repR.reconciled[0].outcome, "applied", "STEP 5: the reconciled outcome is 'applied'");
    const d0 = k2.journal.state("w01")!.dispatches.get(dk0)!;
    assert.equal(d0.conclusiveAttestation, true, "STEP 5: the dispatch carries the conclusive attestation (resolved-effects history)");
    assert.equal(d0.effectSettled, false, "STEP 5: NO fabricated effect settlement");
    // ============================ STEP 6 ============================
    // RESUME through chat() with b003Resume: the REAL runtime path — the
    // authenticated resume (OperatorAuthority + epoch CAS + ownership) =>
    // recovery context => continuation seed => the OI cognitive loop.
    const contEpoch = k2.journal.state("w01")!.resumeEpoch;
    fake.setResponses([
      { content: "", tool_calls: [{ id: "call_c1", name: "read_file", args: { path: "/data/continue-check" } }] },
      { content: "POST-RESUME FINAL" },
    ]);
    const deviceCallsBeforeCont = deviceCalls;
    const contResult = await chat.chat("main", "continue the recovered work", {
      principalId: "p-w01",
      durableHook: k2,
      b003Resume: { operatorId: "op-1", authContext: {}, expectedEpoch: contEpoch },
    });
    // ============================ STEP 7 ============================
    // PROVIDER CONSUMES THE RECOVERED CONTEXT: the continuation request
    // carries the [continuation-state] durable reconstruction (cumulative
    // progress, recovered observations, resolved-effects history).
    assert.ok(contResult && typeof contResult.text === "string", "STEP 6/9: the continuation run returned coherently");
    const contRequests = fake.requests.filter((b) => b.includes("[continuation-state]"));
    assert.ok(contRequests.length >= 1, "STEP 7 COUNTEREXAMPLE: the provider NEVER received the recovered continuation context ([continuation-state] absent from every request)");
    const contBody = contRequests[contRequests.length - 1];
    assert.match(contBody, /cumulativeProgress/, "STEP 7: the recovered context carries the cumulative progress");
    assert.match(contBody, /recoveredObservations/, "STEP 7: the recovered context carries the recovered observations");
    assert.match(contBody, /resolvedEffects/, "STEP 7: the recovered context carries the resolved-effects history");
    assert.match(contBody, /turnCount/, "STEP 7: the cumulative turn counter is carried (NEVER restart at zero)");
    // The runtime broadcast the continuation seed (observable evidence).
    const contEvent = events.find((e) => e.topic === "oi.continuation");
    assert.ok(contEvent, "STEP 7: the runtime broadcast the oi.continuation seed");
    assert.ok((contEvent!.data.seedTurnCount ?? 0) >= 1, "STEP 7: the seed turn count is non-zero (NEVER restart at zero): " + JSON.stringify(contEvent!.data));
    assert.ok((contEvent!.data.recoveredObservations ?? 0) >= 1, "STEP 7: the recovered observations count is exposed");
    assert.ok((contEvent!.data.resolvedEffects ?? 0) >= 1, "STEP 7: the resolved-effects history is exposed");
    // ============================ STEP 8 ============================
    // DISPATCH through the runtime's INTERNAL adapter: the continuation tool
    // call (idempotent read_file) crossed the durable boundary via the
    // runtime's OWN ExecutionAdapter (NOT a separate adapter).
    assert.ok(deviceCalls > deviceCallsBeforeCont, "STEP 8 COUNTEREXAMPLE: the continuation dispatch NEVER reached the transport through the runtime's internal adapter (deviceCalls " + deviceCallsBeforeCont + " -> " + deviceCalls + ")");
    const intentsAfter = journalLines(dir).filter((l) => l.kind === "dispatch_intent");
    assert.ok(intentsAfter.length > intents0.length, "STEP 8: a NEW dispatch_intent crossed the durable boundary under the resumed mission");
    // ============================ STEP 9 ============================
    // CUMULATIVE CHECKPOINT + COHERENT TERMINATION: the turn counters are
    // MONOTONIC (never restart at zero), the budget floors survive, and the
    // mission closes COHERENTLY (every effect resolved => clean close).
    const stFin = k2.journal.state("w01")!;
    const finCp = stFin.lastCheckpoint;
    assert.ok(finCp, "STEP 9: the continuation persisted a checkpoint");
    assert.ok((finCp!.goalRef?.turnCount ?? 0) >= preCrashTurns, "STEP 9 COUNTEREXAMPLE: the cumulative turn counter REGRESSED at the continuation (restart at zero): pre=" + preCrashTurns + ", post=" + JSON.stringify(finCp!.goalRef?.turnCount));
    assert.ok(stFin.committedBudgets.stepsConsumed >= budgetBefore.stepsConsumed, "STEP 9: cumulative step counter floor");
    assert.ok(stFin.committedBudgets.toolCallsConsumed >= budgetBefore.toolCallsConsumed, "STEP 9: cumulative tool-call counter floor");
    assert.equal(stFin.status, "CLOSED", "STEP 9: the mission closed COHERENTLY (every effect resolved — clean terminal close): " + stFin.status);
    k2.close();
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(rigDir, { recursive: true, force: true });
  }
});

test("INT-30-W01-C: RecoveryContext / ContinuationSeed — the runtime CONSUMES the durable state (monotonic turn accounting, recovered observations, resolved-effects history, work units) (W01)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 surface missing (" + String(blocked) + ") — W09-R (REV-B-003-05): conditional skips are FORBIDDEN; a missing mandatory surface must FAIL the test loudly");
  const dir = tmp();
  try {
    const k1 = await preparedB003(dir, "w01c");
    const st1 = k1.journal.state("w01c")!;
    const rep1: any = (k1 as any).resumeMission("w01c", { operatorId: "op-1", authContext: {} });
    assert.equal(rep1.ok, true, "setup: resumed " + JSON.stringify(rep1));
    k1.close(); // crash
    const k2 = reattachB003(dir, "w01c", st1.deadlineAt!, st1.committedBudgets);
    k2.openMission();
    const build = (k2 as any).buildRecoveryContext;
    // W09-R: NO conditional skip — a missing mandatory surface FAILS the
    // integrated test (the runtime consumption path is REQUIRED; the frozen
    // RecoveryContext/ContinuationSeed contracts + the landed API are
    // mandatory, never an optional skip).
    assert.equal(typeof build, "function", "MANDATORY: DurableKernel.buildRecoveryContext — the runtime consumption path is required; this test FAILS, never skips (W09-R)");
    const rc: any = build.call(k2, "w01c");
    assert.equal(rc.missionId, "w01c", "RecoveryContext binds the mission");
    assert.ok(rc.resumeEpoch >= 1, "the consumed epoch is exposed: " + JSON.stringify(rc.resumeEpoch));
    assert.ok(rc.turnCount >= 1 && rc.turnsCompleted >= 1, "the loop CONTINUES from the durable counters (monotonic): " + JSON.stringify({ turnCount: rc.turnCount, turnsCompleted: rc.turnsCompleted }));
    assert.ok(Array.isArray(rc.observations), "recovered observations exposed");
    assert.ok(Array.isArray(rc.resolvedEffects) && rc.resolvedEffects.length >= 1, "resolved-effects history exposed: " + JSON.stringify(rc.resolvedEffects));
    assert.ok(rc.budgets && rc.budgets.stepsConsumed >= st1.committedBudgets.stepsConsumed, "budget floors carried: " + JSON.stringify(rc.budgets));
    assert.ok(Array.isArray(rc.goal?.workUnits), "work units exposed for the continuation: " + JSON.stringify(rc.goal));
    assert.equal(rc.deadlineAt, st1.deadlineAt, "the persisted deadline is carried (never extended)");
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


// ---------------------------------------------------------------------------
// REV-B-003-05 (GPT) — NEW ACCEPTANCE WITNESSES for Subagent C's LANDED
// behavior. W09-R: NO conditional skips — a missing mandatory surface FAILS
// the witness loudly (never skips). Each witness is a COUNTEREXAMPLE against
// the specific bypass C's rework closed.
// ---------------------------------------------------------------------------

test("INT-30-W02-R: re-attach WITHOUT resume is READ_ONLY (the journal re-open NEVER acquires ownership) and an unauthorized dispatch is REFUSED with ZERO writes; a resume DURING an active initial execution is refused EVEN FROM THE SAME instance (W02-R)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  const dir = tmp();
  try {
    // (a) RE-ATTACH WITHOUT RESUME => READ_ONLY: no ownership + dispatch refused.
    const k1 = await preparedB003(dir, "w02ra");
    const st1 = k1.journal.state("w02ra")!;
    k1.close(); // the interruption (the process is gone; in-memory ownership lost)
    const reg2 = new ModuleExecutionOwnershipRegistry();
    const k2 = reattachB003(dir, "w02ra", st1.deadlineAt!, st1.committedBudgets, { ownershipRegistry: reg2 });
    k2.openMission(); // READ_ONLY re-attach — NEVER acquires ownership
    assert.equal(reg2.active("w02ra"), undefined, "W02-R COUNTEREXAMPLE: the journal re-open ACQUIRED ownership automatically (re-attach is READ_ONLY — it is NOT authorization): " + JSON.stringify(reg2.active("w02ra")));
    const intentsBefore = journalLines(dir).filter((l) => l.kind === "dispatch_intent").length;
    const c = (k2 as any).commitElementary({ step: 2, elemIndex: 0, toolName: "fs.read", args: { path: "/data/ro" }, effectClass: "idempotent" });
    assert.equal(c.ok, false, "W02-R COUNTEREXAMPLE: a READ_ONLY re-attach (no authenticated resume) ADMITTED a dispatch");
    assert.match(String(c.reason ?? ""), /ownership/i, "the refusal names the ownership precondition: " + JSON.stringify(c));
    assert.equal(journalLines(dir).filter((l) => l.kind === "dispatch_intent").length, intentsBefore, "W02-R: ZERO dispatch writes from the unauthorized re-attach attempt");
    k2.close();
    // (b) RESUME DURING AN ACTIVE INITIAL EXECUTION => REFUSED even from the
    //     SAME instance (the ownership belonging to the same instance does NOT
    //     prove the original execution terminated).
    const dir2 = tmp();
    try {
      const k = mkB003Kernel(dir2, "w02rb", { operatorAuthority: mkAuthority(true) });
      k.openMission(); // INITIAL execution (acquires ownership, source "open")
      k.checkpointCognitive({ turnCount: 1, turnsCompleted: 1, remainingWork: { pendingIntents: [], openDirectives: 0 } });
      k.commitPreActivityBudget("test-activity"); // the runtime execution becomes ACTIVE
      const rep: any = (k as any).resumeMission("w02rb", { operatorId: "op-1", authContext: {} });
      assert.equal(rep.ok, false, "W02-R COUNTEREXAMPLE: a resume DURING an ACTIVE initial execution was admitted (refused even from the SAME instance)");
      assert.equal(rep.code, "resume_during_active_execution", "the refusal names the active-execution precondition: " + JSON.stringify(rep));
      k.close();
    } finally { rmSync(dir2, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30-W05-R: a post-resume MUTATIVE dispatch carrying a GENERIC workUnitId HALTs (solution A — a generic workUnitId / pendingIntent reference does NOT establish an authoritative work-unit binding); an idempotent continuation is still permitted (W05-R)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  const dir = tmp();
  try {
    const k = await preparedB003(dir, "w05r");
    const rep: any = (k as any).resumeMission("w05r", { operatorId: "op-1", authContext: {} });
    assert.equal(rep.ok, true, "W05-R setup: the authenticated resume succeeded: " + JSON.stringify(rep));
    // A post-resume MUTATIVE operation carrying a GENERIC workUnitId: the
    // generic claim does NOT constrain the mutation => HALT (solution A).
    const c = (k as any).commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/generic" }, effectClass: "non_idempotent", claimedWorkUnitId: "wu-generic" });
    assert.equal(c.ok, false, "W05-R COUNTEREXAMPLE: a post-resume mutation with a GENERIC workUnitId was ADMITTED (HALT required — solution A: no authoritative work_unit binding exists): " + JSON.stringify(c));
    assert.match(String(c.reason ?? ""), /ambiguous_post_resume_mutation|work_unit|halt/i, "the HALT names the missing authoritative work_unit binding: " + JSON.stringify(c));
    // CONTROL: an idempotent-class continuation cannot duplicate harmfully =>
    // permitted (frozen B-002 semantics preserved under the rework).
    const cIdem = (k as any).commitElementary({ step: 3, elemIndex: 0, toolName: "fs.read", args: { path: "/data/check" }, effectClass: "idempotent" });
    assert.ok(cIdem.ok, "W05-R control: an idempotent continuation is permitted after resume: " + JSON.stringify(cIdem));
    k.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30-W06-R: the grants surface ABSENT at the resume act => resume REFUSED fail-closed (missing_grants_surface) — ABSENCE is NEVER authorization, DISTINCT from present-but-denied (grants_revoked, witnessed in INT-30-W06); the refused resume consumes NO epoch (W06-R)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  const dir = tmp();
  try {
    // k1 prepared with the DEFAULT (authorized) grants view for the setup
    // dispatch; the ABSENCE is wired in the NEW process (post-interruption).
    const k1 = await preparedB003(dir, "w06-absent");
    const st1 = k1.journal.state("w06-absent")!;
    k1.close(); // the interruption
    // The NEW process wires NO grants view (ABSENT — fail-closed required).
    const k2 = reattachB003(dir, "w06-absent", st1.deadlineAt!, st1.committedBudgets, { grantsView: undefined });
    k2.openMission();
    const epochBefore = k2.journal.state("w06-absent")!.resumeEpoch;
    const rep: any = (k2 as any).resumeMission("w06-absent", { operatorId: "op-1", authContext: {} });
    assert.equal(rep.ok, false, "W06-R COUNTEREXAMPLE: the resume was ADMITTED with the grants surface ABSENT (fail-closed: absence is NEVER authorization): " + JSON.stringify(rep));
    assert.equal(rep.code, "missing_grants_surface", "the refusal names the ABSENT grants surface (DISTINCT from present-but-denied grants_revoked): " + JSON.stringify(rep));
    assert.equal(k2.journal.state("w06-absent")!.resumeEpoch, epochBefore, "W06-R: the refused resume consumed NO epoch");
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


// ---------------------------------------------------------------------------
// REV-B-003-06 (GPT) — INT-30 SUBCASES for the lead's 4 CONFINED kernel
// fixes in durable-kernel.ts. Each subcase INDEPENDENTLY exercises the
// refusal AND the acceptance path of the fix (no trust — proof). W09-R:
// NO conditional skips — a missing mandatory surface FAILS loudly.
// ---------------------------------------------------------------------------

test("INT-30-W02-R1: the cognitive PRECOMMIT (commitPreActivityBudget) REQUIRES operational ownership on a b003-v1 mission — a READ_ONLY re-attach is REFUSED with ZERO writes (no budget consumed, the execution-active flag NOT flipped); the OWNING kernel's precommit SUCCEEDS; B-002 (no persisted policy) is UNCHANGED (W02-R1)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  const dir = tmp();
  try {
    const k1 = await preparedB003(dir, "w02r1");
    // CONTRAST: the OWNING kernel's precommit SUCCEEDS (budget consumed +
    // the durable record appended).
    const stPre = k1.journal.state("w02r1")!;
    const stepsPre = stPre.committedBudgets.stepsConsumed;
    const linesPre = journalLines(dir).length;
    k1.commitPreActivityBudget("owning-activity");
    const stPost = k1.journal.state("w02r1")!;
    assert.ok(stPost.committedBudgets.stepsConsumed > stepsPre, "contrast: the OWNING kernel's commitPreActivityBudget SUCCEEDS (budget consumed): " + JSON.stringify({ stepsPre, stepsPost: stPost.committedBudgets.stepsConsumed }));
    assert.ok(journalLines(dir).length > linesPre, "contrast: the owning precommit appended the durable budget record");
    k1.close(); // the crash (the process is gone)
    // READ_ONLY re-attach (NO ownership): the precommit is REFUSED.
    const k2 = reattachB003(dir, "w02r1", stPost.deadlineAt!, stPost.committedBudgets, {});
    k2.openMission();
    const linesBefore = journalLines(dir).length;
    const budgetsBefore = { ...k2.journal.state("w02r1")!.committedBudgets };
    let err: unknown = null;
    try { k2.commitPreActivityBudget("read-only-activity"); } catch (e) { err = e; }
    assert.ok(err !== null, "W02-R1 COUNTEREXAMPLE: a READ_ONLY re-attach (no ownership) CONSUMED the cognitive precommit (refusal with ZERO writes required — W02-R1)");
    assert.match(String((err as Error)?.message ?? err), /B003-COGNITIVE-REFUSED/, "the refusal names the cognitive-precommit refusal");
    assert.match(String((err as Error)?.message ?? err), /ownership/i, "the refusal names the ownership requirement: " + String(err));
    assert.equal(journalLines(dir).length, linesBefore, "W02-R1: ZERO journal writes from the refused precommit");
    assert.deepEqual(k2.journal.state("w02r1")!.committedBudgets, budgetsBefore, "W02-R1: NO budget consumed by the refused precommit");
    // The execution-active flag was NOT flipped: the refused precommit left
    // the kernel resumable (a flipped flag would refuse the authenticated
    // resume with resume_during_active_execution).
    const rep: any = (k2 as any).resumeMission("w02r1", { operatorId: "op-2", authContext: {} });
    assert.equal(rep.ok, true, "W02-R1: the execution-active flag was NOT flipped by the refused precommit (the authenticated resume still proceeds): " + JSON.stringify(rep));
    k2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // B-002 CONTRAST: WITHOUT the persisted b003-v1 policy the SAME call is
  // UNAFFECTED (the check is keyed off the MISSION's persisted policy —
  // B-002 bit-identical).
  const dirB = tmp();
  try {
    const kb = new DurableKernel({ ...baseKernelOpts(dirB, "w02r1-b002") } as any); // NO b003 opt-in
    kb.openMission();
    kb.commitPreActivityBudget("b002-activity"); // SUCCEEDS — no ownership required on B-002
    const stB = kb.journal.state("w02r1-b002")!;
    assert.notEqual(stB.durabilityPolicy, "b003-v1", "B-002 contrast: the mission carries NO b003-v1 policy");
    kb.close();
  } finally { rmSync(dirB, { recursive: true, force: true }); }
});

test("INT-30-W03-R1-A: AUTHORITATIVE exec correlation — a verifyRef whose executionId != the ACTUAL transported operationId is DISCARDED at the boundary => the dispatch is UNVERIFIABLE (no verifyRef persisted, unknown_retained, resume BLOCKED); the POSITIVE case (executionId == the actual operationId + the controlled ledger attests THAT id) reconciles APPLIED through the REAL ExecVerifier (W03-R1-A)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  const mkLedgerVerifier = (verifierId: string, ledger: Set<string>) => new ExecVerifier({
    verifierId,
    deviceId: "local",
    provenanceFingerprint: "fp-" + verifierId,
    ledgerStatus: async (executionId: string) => (ledger.has(executionId) ? "executed" : "incomplete"),
  });
  // NEGATIVE: the provider supplies a STATIC executionId that NEVER
  // correlates with the transported operationId => the ref is DISCARDED
  // BEFORE persistence (the proof is verifyRef-vs-ACTUAL-request).
  const dirNeg = tmp();
  try {
    const ledgerNeg = new Set<string>();
    const k = mkB003Kernel(dirNeg, "w03ra-neg", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkLedgerVerifier("v-w03ra-neg", ledgerNeg)],
      verifyRefProvider: (req: any) => ({
        capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
        device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
        executionId: "static-unrelated-id", // NEVER equals the transported operationId
        ledgerRef: "ledger-w03ra-neg",
      }),
    });
    k.openMission();
    const c = (k as any).commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "echo neg" }, effectClass: "non_idempotent", deviceId: "local", operationId: "op-transported-77" });
    assert.ok(c.ok, "setup: the dispatch committed: " + JSON.stringify(c));
    k.settleTransport({ dispatchKey: c.dispatchKey, outcome: "ok" });
    // W03-R1-A: the mis-correlated ref was DISCARDED BEFORE persistence.
    const intentNeg = journalLines(dirNeg).find((l) => l.kind === "dispatch_intent" && l.payload.dispatchKey === c.dispatchKey);
    assert.ok(intentNeg, "setup: the dispatch intent was persisted");
    assert.equal(intentNeg.payload.verifyRef, undefined, "W03-R1-A COUNTEREXAMPLE: the MIS-CORRELATED verifyRef was PERSISTED (executionId != the actual transported operationId => DISCARD required)");
    const repNeg: any = await (k as any).reconcileMission("w03ra-neg", { operatorId: "op-1", authContext: {} });
    assert.equal(repNeg.reconciled.length, 0, "W03-R1-A COUNTEREXAMPLE: the mis-correlated dispatch was reconciled (authoritative correlation required): " + JSON.stringify(repNeg));
    assert.deepEqual(repNeg.unknownRetained, [c.dispatchKey], "W03-R1-A: the dispatch stays UNVERIFIABLE (unknown_retained)");
    // resume BLOCKED while the dispatch is unresolved.
    const repResumeNeg: any = (k as any).resumeMission("w03ra-neg", { operatorId: "op-1", authContext: {} });
    assert.equal(repResumeNeg.ok, false, "W03-R1-A: resume is BLOCKED while the dispatch is unresolved");
    assert.equal(repResumeNeg.code, "unresolved_effects", "the refusal names the unresolved effect: " + JSON.stringify(repResumeNeg));
    k.close();
  } finally { rmSync(dirNeg, { recursive: true, force: true }); }
  // POSITIVE: the provider ECHOES the actual transported operationId and
  // the controlled ledger attests THAT EXACT id => reconciled APPLIED
  // through the REAL ExecVerifier. (The end-to-end positive is the fixed
  // CENTRAL fixture — STEP 5 of INT-30-W01-R.)
  const dirPos = tmp();
  try {
    const ledgerPos = new Set<string>(["op-transported-77"]); // the controlled ledger attests the transported id
    const k2 = mkB003Kernel(dirPos, "w03ra-pos", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkLedgerVerifier("v-w03ra-pos", ledgerPos)],
      verifyRefProvider: (req: any) => {
        if (typeof req?.operationId !== "string" || req.operationId.length === 0) return undefined; // no correlation => unverifiable
        return {
          capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
          device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
          executionId: req.operationId, // ECHO the ACTUAL transported operationId
          ledgerRef: "ledger-w03ra-pos",
        };
      },
    });
    k2.openMission();
    const c2 = (k2 as any).commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "echo pos" }, effectClass: "non_idempotent", deviceId: "local", operationId: "op-transported-77" });
    assert.ok(c2.ok, "setup: the dispatch committed: " + JSON.stringify(c2));
    k2.settleTransport({ dispatchKey: c2.dispatchKey, outcome: "ok" });
    const intentPos = journalLines(dirPos).find((l) => l.kind === "dispatch_intent" && l.payload.dispatchKey === c2.dispatchKey);
    assert.ok(intentPos && intentPos.payload.verifyRef, "W03-R1-A positive: the CORRELATED verifyRef WAS persisted");
    assert.equal(intentPos.payload.verifyRef.executionId, "op-transported-77", "the persisted executionId EQUALS the actual transported operationId");
    const repPos: any = await (k2 as any).reconcileMission("w03ra-pos", { operatorId: "op-1", authContext: {} });
    assert.equal(repPos.reconciled.length, 1, "W03-R1-A positive: executionId == actual operationId => reconciled through the REAL ExecVerifier: " + JSON.stringify(repPos));
    assert.equal(repPos.reconciled[0].outcome, "applied", "the outcome is APPLIED (the ledger attested the transported id)");
    assert.equal(repPos.reconciled[0].semanticLevel, "executed", "the evidence level is the verifier-DECLARED 'executed'");
    k2.close();
  } finally { rmSync(dirPos, { recursive: true, force: true }); }
});

test("INT-30-W03-R2: MISSING_EXEC_CORRELATION_FAIL_CLOSED — for EXEC the correlation is IMPPOSED BY THE KERNEL: an ABSENT operationId at the boundary (or an absent/non-string executionId) is NOT a valid correlation => the verifyRef is DISCARDED (NO persisted ref), the dispatch stays UNVERIFIABLE (unknown_retained) and resume is BLOCKED — even when the provider returns a static executionId anyway (an unknown condition is NEVER read as favourable); a VALID correlation (operationId present + executionId === operationId) IS persisted and reconciled APPLIED through the REAL ExecVerifier (W03-R2)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  const mkLedgerVerifier = (verifierId: string, ledger: Set<string>) => new ExecVerifier({
    verifierId,
    deviceId: "local",
    provenanceFingerprint: "fp-" + verifierId,
    ledgerStatus: async (executionId: string) => (ledger.has(executionId) ? "executed" : "incomplete"),
  });
  // BLOCK A — operationId ABSENT at the boundary + the provider returns a
  // STATIC executionId anyway. The KERNEL (not the provider's goodwill)
  // enforces the correlation: the ref is DISCARDED => UNVERIFIABLE.
  const dirA = tmp();
  try {
    const ledgerA = new Set<string>();
    const kA = mkB003Kernel(dirA, "w03r2-absent-op", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkLedgerVerifier("v-w03r2-a", ledgerA)],
      verifyRefProvider: (req: any) => ({
        capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
        device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
        executionId: "static-unrelated-id", // returned REGARDLESS of the (absent) operationId
        ledgerRef: "ledger-w03r2-a",
      }),
    });
    kA.openMission();
    const cA = (kA as any).commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "echo a" }, effectClass: "non_idempotent", deviceId: "local" }); // NO operationId
    assert.ok(cA.ok, "setup: the dispatch committed: " + JSON.stringify(cA));
    kA.settleTransport({ dispatchKey: cA.dispatchKey, outcome: "ok" });
    const intentA = journalLines(dirA).find((l) => l.kind === "dispatch_intent" && l.payload.dispatchKey === cA.dispatchKey);
    assert.ok(intentA, "setup: the dispatch intent was persisted");
    assert.equal(intentA.payload.verifyRef, undefined, "W03-R2 COUNTEREXAMPLE: with operationId ABSENT the static-executionId verifyRef was PERSISTED (the kernel must IMPPOSE the exec correlation => DISCARD)");
    const repA: any = await (kA as any).reconcileMission("w03r2-absent-op", { operatorId: "op-1", authContext: {} });
    assert.equal(repA.reconciled.length, 0, "W03-R2 COUNTEREXAMPLE: the absent-correlation dispatch was reconciled: " + JSON.stringify(repA));
    assert.deepEqual(repA.unknownRetained, [cA.dispatchKey], "W03-R2: unknown_retained (the dispatch stays UNVERIFIABLE)");
    const resA: any = (kA as any).resumeMission("w03r2-absent-op", { operatorId: "op-1", authContext: {} });
    assert.equal(resA.ok, false, "W03-R2: resume is BLOCKED while the dispatch is unresolved");
    assert.equal(resA.code, "unresolved_effects", "the refusal names the unresolved effect: " + JSON.stringify(resA));
    kA.close();
  } finally { rmSync(dirA, { recursive: true, force: true }); }
  // BLOCK B — operationId PRESENT but the provider's ref carries NO
  // executionId => the kernel still DISCARDS it (an absent correlation is
  // never read as favourable).
  const dirB = tmp();
  try {
    const ledgerB = new Set<string>();
    const kB = mkB003Kernel(dirB, "w03r2-absent-exec", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkLedgerVerifier("v-w03r2-b", ledgerB)],
      verifyRefProvider: (req: any) => ({
        capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
        device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
        // NO executionId
        ledgerRef: "ledger-w03r2-b",
      }),
    });
    kB.openMission();
    const cB = (kB as any).commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "echo b" }, effectClass: "non_idempotent", deviceId: "local", operationId: "op-b" });
    assert.ok(cB.ok, "setup: the dispatch committed: " + JSON.stringify(cB));
    kB.settleTransport({ dispatchKey: cB.dispatchKey, outcome: "ok" });
    const intentB = journalLines(dirB).find((l) => l.kind === "dispatch_intent" && l.payload.dispatchKey === cB.dispatchKey);
    assert.ok(intentB, "setup: the dispatch intent was persisted");
    assert.equal(intentB.payload.verifyRef, undefined, "W03-R2: with executionId ABSENT the verifyRef was PERSISTED (the kernel must IMPPOSE the exec correlation => DISCARD)");
    const repB: any = await (kB as any).reconcileMission("w03r2-absent-exec", { operatorId: "op-1", authContext: {} });
    assert.equal(repB.reconciled.length, 0, "W03-R2: the absent-executionId dispatch was reconciled: " + JSON.stringify(repB));
    assert.deepEqual(repB.unknownRetained, [cB.dispatchKey], "W03-R2: unknown_retained");
    kB.close();
  } finally { rmSync(dirB, { recursive: true, force: true }); }
  // BLOCK C — ACCEPTANCE: operationId PRESENT + the provider ECHOES it as
  // executionId => the correlation is VALID => the ref IS persisted and the
  // dispatch reconciles APPLIED through the REAL ExecVerifier.
  const dirC = tmp();
  try {
    const ledgerC = new Set<string>(["op-echo"]); // the controlled ledger attests the transported id
    const kC = mkB003Kernel(dirC, "w03r2-ok", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkLedgerVerifier("v-w03r2-c", ledgerC)],
      verifyRefProvider: (req: any) => {
        if (typeof req?.operationId !== "string" || req.operationId.length === 0) return undefined;
        return {
          capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
          device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
          executionId: req.operationId, // ECHO the actual transported operationId
          ledgerRef: "ledger-w03r2-c",
        };
      },
    });
    kC.openMission();
    const cC = (kC as any).commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "echo c" }, effectClass: "non_idempotent", deviceId: "local", operationId: "op-echo" });
    assert.ok(cC.ok, "setup: the dispatch committed: " + JSON.stringify(cC));
    kC.settleTransport({ dispatchKey: cC.dispatchKey, outcome: "ok" });
    const intentC = journalLines(dirC).find((l) => l.kind === "dispatch_intent" && l.payload.dispatchKey === cC.dispatchKey);
    assert.ok(intentC && intentC.payload.verifyRef, "W03-R2 positive: the VALID-correlation verifyRef WAS persisted");
    assert.equal(intentC.payload.verifyRef.executionId, "op-echo", "the persisted executionId EQUALS the transported operationId");
    const repC: any = await (kC as any).reconcileMission("w03r2-ok", { operatorId: "op-1", authContext: {} });
    assert.equal(repC.reconciled.length, 1, "W03-R2 positive: valid correlation => reconciled APPLIED through the REAL ExecVerifier: " + JSON.stringify(repC));
    assert.equal(repC.reconciled[0].outcome, "applied", "the outcome is APPLIED");
    assert.equal(repC.reconciled[0].semanticLevel, "executed", "the verifier-DECLARED level");
    kC.close();
  } finally { rmSync(dirC, { recursive: true, force: true }); }
});

test("INT-30-W03-R1-B: the writer gate cross-checks the emitted semanticLevel against the REGISTERED verifier's DECLARED levels — a HOST-PROVIDED verifier emitting an UNDECLARED level is REFUSED (evidence_semantic_level_undeclared, per-dispatch, ZERO writes, dispatch stays unresolved); a verifier emitting a DECLARED level passes the gate and is ATTESTED (W03-R1-B)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  // Minimal HOST-PROVIDED EffectVerifier stub: emits the requested level on
  // demand; the registry binding is complete (verifierId/capability/
  // deviceId/provenanceFingerprint + the declared level set). The evidence
  // digest is computed from the ACTUAL persisted verifyRef (the SAME
  // canonicalization as the writer) so a DECLARED level reaches
  // reconcileAttest cleanly (A never fabricates a binding).
  const mkStub = (verifierId: string, declared: readonly string[], emitted: string) => ({
    verifierId,
    capability: "exec",
    deviceId: "local",
    provenanceFingerprint: "fp-" + verifierId,
    semanticLevels: declared,
    guarantees: "host-provided stub verifier (W03-R1-B witness)",
    async verify(input: any): Promise<VerificationEvidence | null> {
      if (!input?.verifyRef) return null; // no host-supplied verifyRef => unverifiable
      return mkEvidence({
        missionId: input.missionId,
        dispatchKey: input.dispatchKey,
        capability: "exec",
        deviceId: "local",
        semanticLevel: emitted,
        verifierId,
        provenanceFingerprint: "fp-" + verifierId,
        verifyRefDigest: verifyRefDigest(input.verifyRef),
      });
    },
  });
  // The provider ECHOES the actual transported operationId => the ref IS
  // persisted and the W03-R1-A boundary comparison passes (executionId ==
  // the actual operationId). NO transported correlation => NO ref.
  const mkProvider = (req: any) => {
    if (typeof req?.operationId !== "string" || req.operationId.length === 0) return undefined;
    return {
      capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
      device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
      executionId: req.operationId,
      ledgerRef: "ledger-w03rb",
    };
  };
  // UNDECLARED: the stub declares ONLY "executed" but emits
  // "postcondition+correlation" => the writer gate REFUSES (ZERO writes).
  const dirUnd = tmp();
  try {
    const k = mkB003Kernel(dirUnd, "w03rb-und", { operatorAuthority: mkAuthority(true), verifiers: [mkStub("v-stub-und", ["executed"], "postcondition+correlation")], verifyRefProvider: mkProvider });
    k.openMission();
    const c = (k as any).commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "x" }, effectClass: "non_idempotent", deviceId: "local", operationId: "op-w03rb-und" });
    assert.ok(c.ok, "setup: the dispatch committed: " + JSON.stringify(c));
    k.settleTransport({ dispatchKey: c.dispatchKey, outcome: "ok" });
    const linesBefore = journalLines(dirUnd).length;
    const rep: any = await (k as any).reconcileMission("w03rb-und", { operatorId: "op-1", authContext: {} });
    assert.equal(rep.reconciled.length, 0, "W03-R1-B COUNTEREXAMPLE: an UNDECLARED semanticLevel was ATTESTED (a host verifier can NEVER attest a level it did not declare): " + JSON.stringify(rep));
    assert.equal(rep.errors.length, 1, "W03-R1-B: the refusal is per-dispatch structured: " + JSON.stringify(rep.errors));
    assert.ok(String(rep.errors[0]).includes("evidence_semantic_level_undeclared"), "the refusal names the undeclared-level violation: " + String(rep.errors[0]));
    assert.ok(String(rep.errors[0]).includes("postcondition+correlation"), "the refusal quotes the undeclared emitted level");
    assert.equal(journalLines(dirUnd).length, linesBefore, "W03-R1-B: ZERO writes (the refused evidence was NOT applied)");
    // The dispatch stays UNRESOLVED => resume blocked.
    const repResume: any = (k as any).resumeMission("w03rb-und", { operatorId: "op-1", authContext: {} });
    assert.equal(repResume.ok, false, "W03-R1-B: the dispatch stays unresolved after the refusal");
    assert.equal(repResume.code, "unresolved_effects", "the refusal names the unresolved effect: " + JSON.stringify(repResume));
    k.close();
  } finally { rmSync(dirUnd, { recursive: true, force: true }); }
  // DECLARED: the SAME stub shape emitting its DECLARED level => the gate
  // PASSES and the evidence is ATTESTED (reconciled applied).
  const dirOk = tmp();
  try {
    const k2 = mkB003Kernel(dirOk, "w03rb-ok", { operatorAuthority: mkAuthority(true), verifiers: [mkStub("v-stub-ok", ["executed"], "executed")], verifyRefProvider: mkProvider });
    k2.openMission();
    const c2 = (k2 as any).commitElementary({ step: 1, elemIndex: 0, toolName: "exec", args: { command: "y" }, effectClass: "non_idempotent", deviceId: "local", operationId: "op-w03rb-ok" });
    assert.ok(c2.ok, "setup: the dispatch committed: " + JSON.stringify(c2));
    k2.settleTransport({ dispatchKey: c2.dispatchKey, outcome: "ok" });
    const rep2: any = await (k2 as any).reconcileMission("w03rb-ok", { operatorId: "op-1", authContext: {} });
    assert.equal(rep2.reconciled.length, 1, "W03-R1-B: a DECLARED level PASSES the writer gate and is ATTESTED: " + JSON.stringify(rep2));
    assert.equal(rep2.reconciled[0].outcome, "applied", "the evidence is applied");
    assert.equal(rep2.reconciled[0].semanticLevel, "executed", "the emitted level is the declared one");
    k2.close();
  } finally { rmSync(dirOk, { recursive: true, force: true }); }
});

test("INT-30-W04-R1: closeMissionByOperator REFUSES while the mission has ACTIVE operational ownership (effect resolution != execution termination — the mission stays RUNNING, ZERO close writes); AFTER the ownership is released (the execution stopped) the operator close SUCCEEDS (CLOSED) (W04-R1)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  const dir = tmp();
  try {
    const reg = new ModuleExecutionOwnershipRegistry();
    // preparedB003: the dispatch is RECONCILED (every effect resolved) and
    // the kernel HOLDS the initial operational ownership.
    const k1 = await preparedB003(dir, "w04r1", { ownershipRegistry: reg });
    const holder = reg.active("w04r1");
    assert.ok(holder, "setup: the kernel holds ACTIVE operational ownership");
    // WHILE the ownership is ACTIVE => the operator close is REFUSED even
    // though every effect is resolved (resolution != termination).
    const linesBefore = journalLines(dir).length;
    const repActive: any = k1.closeMissionByOperator({ missionId: "w04r1", operatorId: "op-1", authContext: {}, terminalReason: "operator-done" });
    assert.equal(repActive.ok, false, "W04-R1 COUNTEREXAMPLE: an explicit operator close was ADMITTED while an execution was ACTIVE (effect resolution != execution termination)");
    assert.equal(repActive.code, "active_ownership", "the refusal names the active ownership: " + JSON.stringify(repActive));
    assert.ok(String(repActive.reason ?? "").includes("active operational ownership"), "the refusal explains the precondition");
    assert.equal(k1.journal.state("w04r1")!.status, "RUNNING", "the mission stays RUNNING");
    assert.equal(journalLines(dir).length, linesBefore, "W04-R1: ZERO close writes while the execution is active");
    // STOP the execution: release the operational ownership (holder-verified).
    assert.equal(reg.release({ missionId: "w04r1", holderId: holder!.holderId }), true, "the ownership release succeeded");
    // AFTER the release => the operator close SUCCEEDS (CLOSED).
    const repDone: any = k1.closeMissionByOperator({ missionId: "w04r1", operatorId: "op-1", authContext: {}, terminalReason: "operator-done" });
    assert.equal(repDone.ok, true, "W04-R1: after the execution stopped (ownership released) the operator close SUCCEEDS: " + JSON.stringify(repDone));
    assert.equal(k1.journal.state("w04r1")!.status, "CLOSED", "the mission is CLOSED");
    k1.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30-W04-R2: OWNERSHIP_LOOKUP_FAILURE_FAIL_CLOSED — closeMissionByOperator with a CONTROLLED ownership registry that THROWS during active() returns a STRUCTURED refusal (ownership_registry_unavailable), ZERO writes, and the mission is NOT closed (an unknown condition is NEVER read as favourable); when the lookup SUCCEEDS and finds NO holder, the close PROCEEDS (CLOSED) (W04-R2)", async (t) => {
  const blocked = kernelB003Blocked();
  assert.equal(blocked, null, "MANDATORY B-003 kernel surface missing (" + String(blocked) + ") — W09-R: FAIL, never skip");
  // REJECTION: a CONTROLLED registry whose active() THROWS. Injected via
  // b003.ownershipRegistry (NO changes to the registry itself). acquire
  // succeeds so openMission can bind the initial ownership.
  const throwingRegistry = {
    acquire: (input: { missionId: string; expectedEpoch: number; holderId: string }) => ({ ok: true as const, ownership: { missionId: input.missionId, holderId: input.holderId, resumeEpoch: input.expectedEpoch } }),
    release: (_input: { missionId: string; holderId: string }) => true,
    active: (_missionId: string) => { throw new Error("simulated ownership-registry lookup failure (W04-R2 witness)"); },
  };
  const dirRef = tmp();
  try {
    const k = mkB003Kernel(dirRef, "w04r2-refuse", { ownershipRegistry: throwingRegistry as any, operatorAuthority: mkAuthority(true) });
    k.openMission(); // writes "opened" (b003-v1); acquire succeeds via the controlled registry
    const stBefore = k.journal.state("w04r2-refuse")!;
    assert.notEqual(stBefore.status, "CLOSED", "setup: the mission is open (not CLOSED)");
    const linesBefore = journalLines(dirRef).length;
    const rep: any = k.closeMissionByOperator({ missionId: "w04r2-refuse", operatorId: "op-1", authContext: {}, terminalReason: "operator-done" });
    assert.equal(rep.ok, false, "W04-R2 COUNTEREXAMPLE: a registry lookup FAILURE was read as absence of ownership and the close PROCEEDED (an unknown condition must NEVER be read as favourable)");
    assert.equal(rep.code, "ownership_registry_unavailable", "the refusal is STRUCTURED: " + JSON.stringify(rep));
    assert.ok(String(rep.reason ?? "").includes("Cannot establish absence of active ownership"), "the refusal explains the precondition");
    assert.equal(k.journal.state("w04r2-refuse")!.status, stBefore.status, "the mission status is UNCHANGED (NOT closed)");
    assert.notEqual(k.journal.state("w04r2-refuse")!.status, "CLOSED", "the mission is NOT closed");
    assert.equal(journalLines(dirRef).length, linesBefore, "W04-R2: ZERO writes from the refused close");
    k.close(); // #releaseExecutionOwnership catches the throwing active() => safe teardown
  } finally { rmSync(dirRef, { recursive: true, force: true }); }
  // ACCEPTANCE: the lookup SUCCEEDS and finds NO holder => the close PROCEEDS.
  const noHolderRegistry = {
    acquire: (input: { missionId: string; expectedEpoch: number; holderId: string }) => ({ ok: true as const, ownership: { missionId: input.missionId, holderId: input.holderId, resumeEpoch: input.expectedEpoch } }),
    release: (_input: { missionId: string; holderId: string }) => true,
    active: (_missionId: string) => undefined, // NO holder, NO throw
  };
  const dirOk = tmp();
  try {
    const k2 = mkB003Kernel(dirOk, "w04r2-ok", { ownershipRegistry: noHolderRegistry as any, operatorAuthority: mkAuthority(true) });
    k2.openMission();
    const rep2: any = k2.closeMissionByOperator({ missionId: "w04r2-ok", operatorId: "op-1", authContext: {}, terminalReason: "operator-done" });
    assert.equal(rep2.ok, true, "W04-R2 ACCEPTANCE: the lookup SUCCEEDS and finds NO holder => the close PROCEEDS (NOT ownership_registry_unavailable): " + JSON.stringify(rep2));
    assert.equal(k2.journal.state("w04r2-ok")!.status, "CLOSED", "the mission is CLOSED");
    k2.close();
  } finally { rmSync(dirOk, { recursive: true, force: true }); }
});
