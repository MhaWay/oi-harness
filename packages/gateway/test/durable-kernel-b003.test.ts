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
// the landed APIs RUN; any test still SKIPped carries an explicit
// "blocked-on-implementation" reason naming the missing API. A signature
// mismatch against the landed code surfaces as a loud failure, never as a
// silent skip.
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
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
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
  type VerificationEvidence,
  type VerificationRef,
  type ReconciledPayload,
} from "@o-harness/core";
import { DurableKernel, ModuleExecutionOwnershipRegistry } from "../src/core/durable-kernel.ts";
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blockedKernel || blockedJournal) return t.skip("blocked-on-implementation: " + (blockedKernel ?? blockedJournal));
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
    b003: { enabled: true, ...(over as any) },
  } as any);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
      const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", verifyRef: mkFsRef() });
      assert.ok(c.ok);
      let refused = false;
      try {
        await (kernel as any).reconcileMission(cs.dirMission, { operatorId: "op-1", authContext: {} });
        // If the kernel did NOT refuse, the tampered evidence must NOT be
        // durable in that form (the binding checks are the invariant).
        const rec = journalLines(dir).find((l) => l.kind === "reconciled");
        if (!rec) {
          refused = true; // refusal => no record: the strongest outcome
        } else {
          const e = rec.payload.evidence;
          if (cs.spec.wrongDispatchKey) refused = e.dispatchKey !== c.dispatchKey;
          if (cs.spec.wrongCapability) refused = e.capability !== "fs.write";
        }
      } catch {
        refused = true;
      }
      assert.ok(refused, cs.name + ": misbound evidence must be refused at the writer gate");
      assert.ok(!journalLines(dir).some((l) => l.kind === "reconciled"), cs.name + ": ZERO reconciled records on refusal");
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("INT-30N-10 COUNTEREXAMPLE (spec §2.2 gap): evidence carrying a FORGED verifierId is ACCEPTED by the kernel writer gate", async (t) => {
  const blocked = kernelB003Blocked();
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
  // SPEC REQUIREMENT (§2.2): the writer checks, before appending, that the
  // verifierId is REGISTERED AND BOUND to the dispatch's capability/device.
  // This test injects a REGISTERED verifier that returns evidence claiming
  // a DIFFERENT (unregistered) verifierId. If the kernel persists that
  // evidence, the durable record carries a verifier identity that was never
  // registered — the persistent provenance binding (§2.3) is broken.
  const dir = tmp();
  try {
    const kernel = mkB003Kernel(dir, "n10-counter", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }], forgedVerifierId: "v-forged" }, { verifierId: "v-registered" })],
      verifyRefProvider: () => mkFsRef(),
    });
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent" });
    assert.ok(c.ok);
    await (kernel as any).reconcileMission("n10-counter", { operatorId: "op-1", authContext: {} });
    const rec = journalLines(dir).find((l) => l.kind === "reconciled");
    // SPEC behavior (desired): the forged verifierId must be refused =>
    // either NO record, or a record carrying the REGISTERED identity.
    const ok = !rec || rec.payload.evidence.verifierId === "v-registered";
    assert.ok(ok,
      "COUNTEREXAMPLE: evidence with an UNREGISTERED verifierId was persisted as '" + (rec ? rec.payload.evidence.verifierId : "?") + "' — the writer gate does not bind evidence.verifierId to the registered verifier identity (spec §2.2: 'verifierId registered AND bound'; §2.3 persistent provenance)");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30N-12: verifier REMOVED from the registry AFTER a valid settlement => the old journal folds VALID (persistent provenance); a NEW settlement by it => refusal", async (t) => {
  const blocked = kernelB003Blocked();
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
  const dir = tmp();
  try {
    // Phase 1: settle with the verifier REGISTERED.
    const k1 = mkB003Kernel(dir, "n12", {
      operatorAuthority: mkAuthority(true),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] }, { verifierId: "v-doomed" })],
      verifyRefProvider: () => mkFsRef(),
    });
    k1.openMission();
    const c12 = k1.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent" });
    assert.ok(c12.ok);
    const rep12: any = await (k1 as any).reconcileMission("n12", { operatorId: "op-1", authContext: {} });
    assert.equal(rep12.reconciled.length, 1, "the settlement went through while the verifier was registered: " + JSON.stringify(rep12));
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
    const k2 = new DurableKernel({ ...baseKernelOpts(dir, "n12"), deadlineAt: boundDeadline, b003: { enabled: true, operatorAuthority: mkAuthority(true) } } as any);
    k2.openMission(); // re-attach; NO verifiers registered
    const st = k2.journal.state("n12")!;
    assert.notEqual(st.status, "JOURNAL_INCONSISTENT", "the historical journal folds VALID after verifier removal");
    assert.equal(st.status, "RUNNING", "the attestation still resolves the dispatch");
    // A NEW settlement attempt in the absence of the removed verifier =>
    // unknown_retained, NO new record (the write-time registry gate).
    const c12b = k2.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/other.txt" }, effectClass: "non_idempotent" });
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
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
    const kernel = mkB003Kernel(dir, "f4", { operatorAuthority: mkAuthority(true), verifiers: [slowVerifier] });
    kernel.openMission();
    const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent", verifyRef: mkFsRef() });
    assert.ok(c.ok);
    // Start reconciliation; the verifier completes only AFTER the gate.
    const p = Promise.resolve().then(() => (kernel as any).reconcileMission("f4", { operatorId: "op-1", authContext: {} }));
    // STATE CHANGE inside the async window: the mission is quarantined
    // while the verifier is running.
    kernel.journal.quarantine({ missionId: "f4", reason: "effect_unknown", dispatchKey: c.dispatchKey });
    releaseGate();
    // Revalidation at commit must REFUSE the stale verifier result.
    let refused = false;
    try {
      const rep: any = await p;
      const s = JSON.stringify(rep);
      refused = /refus|stale|revalidat|unknown|quarantin/.test(s);
    } catch { refused = true; }
    assert.ok(refused, "the stale verifier result is refused at revalidation");
    assert.ok(!journalLines(dir).some((l) => l.kind === "reconciled"), "the evidence was NOT applied: ZERO records");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("INT-30R-4: authenticated resume of a reconciled mission => resumed epoch 1 (operator provenance) => re-attach + NEW dispatch under the bound identity; continuation gate guards semantic replay", async (t) => {
  const blocked = kernelB003Blocked();
  if (blocked) return t.skip("blocked-on-implementation: " + blocked);
  const dir = tmp();
  try {
    const seen: string[] = [];
    const k1 = mkB003Kernel(dir, "r4", {
      operatorAuthority: mkAuthority(true, seen),
      verifiers: [mkFakeVerifier({ readback: "d-exp", ledger: [{ operationRef: "op-1" }] })],
      verifyRefProvider: () => mkFsRef(),
    });
    k1.openMission();
    const c = k1.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent" });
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
    const k2 = new DurableKernel({ ...baseKernelOpts(dir, "r4"), deadlineAt: boundDeadline, b003: { enabled: true } } as any);
    k2.openMission();
    assert.equal(k2.identity.deadlineAt, boundDeadline);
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
  if (!factory) return t.skip("blocked-on-implementation: ExecutionOwnershipRegistry factory (Subagent C: frozen interface, implementation not landed)");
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
  const blockedKernel = kernelB003Blocked();
  if (blockedKernel) {
    // The registry-level invariants above stand on their own; the kernel
    // act-level assertion is reported as blocked-on-implementation.
    return;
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
    const c1 = k1.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: FS_REF_ARGS, effectClass: "non_idempotent" });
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
      b003: { enabled: true, operatorAuthority: mkAuthority(true, seen2), ownershipRegistry: new ModuleExecutionOwnershipRegistry() },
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
});