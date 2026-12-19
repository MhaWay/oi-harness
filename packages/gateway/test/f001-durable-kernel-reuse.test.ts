// F-001 Tranche F — F-BC05 rework: DURABLE_KERNEL_REUSE_AND_EFFECT_VERIFICATION
// (F-S05 / F-CE-10 / F-CE-18) — the counterexample series for the four
// criticalities (F-BC05.1..4). ONE new series; NO existing test modified.
//
// WITNESS DISCLOSURE: REAL primitives — the REAL Tranche B MissionJournal
// (the write-ahead intent / transport settlement / effect settlement /
// quarantine / reconcileAttest lifecycle, verified through a REAL reopen +
// fold), REAL atomicWrite settlement store, REAL stableHash / verifyRefDigest
// (the frozen contracts). The ONLY constructed elements are the deterministic
// host-supplied verification-surface doubles: an EffectVerifier double (a
// programmable conclusive-evidence / null fixture at the verifier boundary —
// the SAME host-injection discipline the B-003 suites apply) and a
// deterministic verifyRefProvider (the host-sourced persistent verification
// input fixture). NO transport double, NO model double, NO platform-API
// double. Development-phase witness (real_platform_validation: NOT_PERFORMED).
//
// Journal-lock note: the Tranche B writer lock is EXCLUSIVE and fails
// closed (B001-LOCK-01: NO automatic stale-lock reclamation) — every fold
// verification here closes the seam's journal FIRST (the graceful-stop
// simulation) and reopens it through a REAL fold; the seam re-ensures the
// journal lazily (the close/reopen cycle keeps the settlement durable).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MissionJournal, stableHash, verifyRefDigest } from "@o-harness/core";
import type { VerificationRef, VerificationEvidence, OperatorAuthority } from "@o-harness/core";
import { DeviceEffectDurabilitySeam } from "../src/ordis-device-effect-durability.ts";
import type {
  DeviceEffectDurabilityOptions,
  DeviceEffectRecord,
} from "../src/ordis-device-effect-durability.ts";
import type { EffectVerifier } from "../src/core/b003-verification.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-bc05-")); tmps.push(d); return d; };
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

// ---------------------------------------------------------------------------
// The declared doubles (see the disclosure header).
// ---------------------------------------------------------------------------

/** The DECLARED verifier double: a programmable evidence fixture at the
 *  verifier boundary (conclusive evidence OR null — the B-003 conservative
 *  direction). It stamps its OWN verifierId/provenanceFingerprint (the CE-1
 *  discipline: the identity is the verifier's, never the caller's). */
function mkVerifierDouble(o: { verifierId: string; deviceId: string; capability: string; evidence: "applied" | "not_applied" | null }): EffectVerifier {
  return {
    verifierId: o.verifierId,
    capability: o.capability,
    deviceId: o.deviceId,
    provenanceFingerprint: stableHash({ fp: o.verifierId }),
    semanticLevel: "device-effect-readback",
    semanticLevels: ["device-effect-readback"],
    guarantees: "DECLARED DOUBLE (test fixture): attests the effect state from a programmable read-back fixture.",
    async verify(input) {
      if (o.evidence === null) return null; // the conservative direction
      const ref = input.verifyRef;
      if (!ref) return null;
      return {
        missionId: input.missionId,
        dispatchKey: input.dispatchKey,
        capability: ref.capability,
        deviceId: ref.deviceId ?? ref.device ?? o.deviceId,
        verifyRefDigest: verifyRefDigest(ref),
        state: o.evidence,
        semanticLevel: "device-effect-readback",
        evidenceSource: "declared-verifier-double-readback",
        observedAt: Date.now(),
        verifierId: o.verifierId,
        provenanceFingerprint: stableHash({ fp: o.verifierId }),
        detailHash: stableHash({ state: o.evidence, dispatchKey: input.dispatchKey }),
      } as VerificationEvidence;
    },
  };
}

/** The DECLARED host-supplied verification input (the verifyRef provider
 *  fixture): the persistent verification input the boundary sources. */
function mkVerifyRefProvider() {
  return () => ({
    capability: "t1",
    deviceId: "dev-target",
    target: "dev-target",
  } as VerificationRef);
}

interface Rig {
  seam: DeviceEffectDurabilitySeam;
  dir: string;
  audits: Array<{ event: string; meta: Record<string, unknown> }>;
  interventions: Array<{ interventionId: string; kind: string; detail: string }>;
  close(): void;
}

interface RigOpts {
  maxRecords?: number;
  verifier?: EffectVerifier | null; // null => NO verification surface at all
  noProvider?: boolean; // true => a verifier but NO verifyRefProvider
  journal?: boolean; // default true
  journalBlocked?: boolean; // journalStateDir points at an existing FILE
  authority?: OperatorAuthority;
}

function rig(dir: string, opts: RigOpts = {}): Rig {
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const interventions: Array<{ interventionId: string; kind: string; detail: string }> = [];
  const defaultVerifier = mkVerifierDouble({ verifierId: "v-double", deviceId: "dev-target", capability: "t1", evidence: "applied" });
  const verifier = opts.verifier === undefined ? defaultVerifier : opts.verifier;
  const o: DeviceEffectDurabilityOptions = {
    storeFile: join(dir, "device-effect-settlement.json"),
    semanticsOf: (m: string) => (m === "fs.read" ? "read_only" : "non_idempotent"),
    audit: (event, meta) => audits.push({ event, meta }),
    deliverIntervention: (request) => interventions.push({ interventionId: request.interventionId, kind: request.kind, detail: request.detail }),
    ...(opts.journal === false ? {} : { journalStateDir: join(dir, "device-effect-journal") }),
    ...(verifier !== null
      ? { verifierFor: (input: { targetDeviceId: string }) => (input.targetDeviceId === "dev-target" ? verifier! : undefined) }
      : {}),
    ...(opts.noProvider ? {} : { verifyRefProvider: mkVerifyRefProvider() }),
    ...(opts.authority !== undefined ? { operatorAuthority: opts.authority, operatorId: "op-1" } : {}),
    ...(opts.maxRecords !== undefined ? { maxRecords: opts.maxRecords } : {}),
  };
  const seam = new DeviceEffectDurabilitySeam(o);
  if (opts.journalBlocked) {
    // make the journal directory path UN-CREATABLE (an existing FILE):
    // the journal open FAILS CLOSED.
    writeFileSync(join(dir, "blocker"), "not a directory", "utf8");
    // (re-point the seam's journal directory at the blocker through a
    // fresh rig construction — see the caller.)
  }
  return { seam, dir, audits, interventions, close: () => seam.close() };
}

/** Reopen the Tranche B journal through a REAL fold (the recovery view).
 *  The caller MUST have closed the seam's journal first (the exclusive
 *  writer lock fails closed). */
function foldJournal(dir: string): MissionJournal {
  const j = new MissionJournal(join(dir, "device-effect-journal"));
  j.open();
  return j;
}

function storeRecords(dir: string): DeviceEffectRecord[] {
  const file = join(dir, "device-effect-settlement.json");
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, "utf8")) as { records?: DeviceEffectRecord[] };
  return Array.isArray(j.records) ? j.records : [];
}

const GATE = (capability: string) => ({ callerDeviceId: "dev-caller", targetDeviceId: "dev-target", method: "device.tools.call", capability });

// ===========================================================================
// F-BC05.1 — the settlement cycle IS the Tranche B lifecycle (NOT an
// autonomous less-rigorous protocol): the write-ahead intent + the
// transport settlement ride the REAL mission journal; the mission carries
// the persistent "b003-v1" policy; the verifyRef is persisted with its
// canonical digest.
// ===========================================================================

test("F-BC05.1: the write-ahead intent + the transport settlement ride the REAL Tranche B mission journal (b003-v1 policy + persisted verifyRef + digest); transport success NEVER writes effect_settled", () => {
  const dir = tmp();
  const r = rig(dir);
  const g = r.seam.gate(GATE("t1"));
  assert.equal(g.ok, true, "the gated NON-IDEMPOTENT effect is admitted: " + JSON.stringify(g));
  if (!g.ok) return;
  // The write-ahead intent is durable BEFORE the transport is invoked
  // (the journal line exists at this point — verified through the REAL
  // fold below AFTER the settlement, the same process lifetime).
  // The transport settlement rides the journal TOO — and NEVER settles
  // the effect (F-BC05.3: transport conclusion != effect verification).
  r.seam.settle({ dispatchKey: g.dispatchKey, outcome: "delivered", detail: "invoked" });
  // The REAL journal fold (the seam's journal is closed first — the
  // exclusive-lock discipline; the reopened fold is the recovery view).
  r.close();
  const j2 = foldJournal(dir);
  try {
    const m = j2.state(g.dispatchKey);
    assert.ok(m, "the per-effect mission EXISTS in the journal");
    assert.equal(m!.durabilityPolicy, "b003-v1", "the mission carries the persistent B-003 policy (policy_downgrade FORBIDDEN)");
    const d = m!.dispatches.get(g.dispatchKey);
    assert.ok(d, "the write-ahead dispatch_intent is recorded");
    assert.equal(d!.effectClass, "non_idempotent");
    assert.equal(d!.toolName, "device.tools.call");
    assert.ok(d!.verifyRef, "the host-sourced verifyRef IS persisted (the kernel NEVER synthesizes one)");
    assert.equal(d!.verifyRefDigest, verifyRefDigest(d!.verifyRef!), "the canonical verifyRefDigest is persisted");
    assert.equal(d!.transportSettled, true, "the transport settlement is recorded THE MOMENT the transport concluded");
    assert.equal(d!.transportOutcome, "ok");
    assert.equal(d!.effectSettled, false, "transport success NEVER writes effect_settled");
    assert.equal(d!.conclusiveAttestation, false);
  } finally { j2.close(); }
  // The additive record carries the journal binding + the SEPARATE
  // verification state.
  const rec = storeRecords(dir)[0];
  assert.equal(rec.journalMissionId, g.dispatchKey);
  assert.equal(rec.state, "delivered");
  assert.equal(rec.effectVerification?.status, "unverified", "the effect verification is SEPARATE from the transport conclusion");
});

test("F-BC05.1: an UNAVAILABLE journal FAILS CLOSED — the NON-IDEMPOTENT effect is REFUSED (NO autonomous settlement fallback); an idempotent effect stays retry-safe", () => {
  const dir = tmp();
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const interventions: Array<{ interventionId: string; kind: string; detail: string }> = [];
  const seam = new DeviceEffectDurabilitySeam({
    storeFile: join(dir, "device-effect-settlement.json"),
    semanticsOf: (m: string) => (m === "fs.read" ? "read_only" : "non_idempotent"),
    audit: (event, meta) => audits.push({ event, meta }),
    deliverIntervention: (request) => interventions.push({ interventionId: request.interventionId, kind: request.kind, detail: request.detail }),
    // the journal directory path is an UN-CREATABLE FILE => the journal
    // open FAILS CLOSED.
    journalStateDir: join(dir, "blocker"),
    verifierFor: () => mkVerifierDouble({ verifierId: "v-double", deviceId: "dev-target", capability: "t1", evidence: "applied" }),
    verifyRefProvider: mkVerifyRefProvider(),
  });
  writeFileSync(join(dir, "blocker"), "not a directory", "utf8");
  const g = seam.gate(GATE("t1"));
  assert.equal(g.ok, false, "the journal-unavailable NON-IDEMPOTENT effect is REFUSED");
  assert.match(String((g as { reason?: string }).reason), /MISSION JOURNAL is UNAVAILABLE/i);
  assert.match(String((g as { reason?: string }).reason), /REFUSED BEFORE any transport invocation/i);
  assert.ok(audits.some((a) => a.event === "device.effect_refused"), "the refusal is audited (never silent)");
  // The idempotent effect needs NO journal guarantee (retry-safe).
  const idem = seam.gate({ callerDeviceId: "dev-caller", targetDeviceId: "dev-target", method: "fs.read" });
  assert.equal(idem.ok, true, "the IDEMPOTENT effect stays admitted (no guarantee required)");
  seam.close();
});

test("F-BC05.1: the CONCLUSIVE ATTESTATION rides the SINGLE reconcileAttest/attest_effect path with the HOST authority surface — denied authority => refusal", () => {
  const dir = tmp();
  const allow: OperatorAuthority = { authorize: () => ({ allowed: true }) };
  const r = rig(dir, { authority: allow });
  const g = r.seam.gate(GATE("t1"));
  assert.equal(g.ok, true);
  if (!g.ok) return;
  r.seam.settle({ dispatchKey: g.dispatchKey, outcome: "delivered", detail: "invoked" });
  // The persisted verifyRef + its canonical digest (the fold rule).
  r.close();
  const j0 = foldJournal(dir);
  const persistedDigest = j0.state(g.dispatchKey)!.dispatches.get(g.dispatchKey)!.verifyRefDigest!;
  j0.close();
  // The operator-driven attestation through the journal's frozen rule.
  const evidence: VerificationEvidence = {
    missionId: g.dispatchKey,
    dispatchKey: g.dispatchKey,
    capability: "t1",
    deviceId: "dev-target",
    verifyRefDigest: persistedDigest,
    state: "applied",
    semanticLevel: "device-effect-readback",
    evidenceSource: "operator-attestation",
    observedAt: Date.now(),
    verifierId: "op-verifier",
    provenanceFingerprint: stableHash({ fp: "op" }),
  };
  const res = r.seam.reconcileWithAuthority({ dispatchKey: g.dispatchKey, outcome: "applied", operatorId: "op-1", evidence });
  assert.equal(res.ok, true, "the authorized attestation succeeds: " + JSON.stringify(res));
  r.close();
  const j = foldJournal(dir);
  try {
    const d = j.state(g.dispatchKey)!.dispatches.get(g.dispatchKey)!;
    assert.equal(d.conclusiveAttestation, true, "the SINGLE reconcileAttest/attest_effect path recorded the conclusive attestation");
    assert.equal(d.attestedOutcome, "applied");
  } finally { j.close(); }
  assert.ok(r.audits.some((a) => a.event === "device.effect_reconciled_attested"), "the attestation is audited");

  // A DENIED authority refuses the act (the seam NEVER performs IAM).
  const r2 = rig(dir, { authority: { authorize: () => ({ allowed: false, reason: "the operator surface denied the act" }) } });
  const g2 = r2.seam.gate({ callerDeviceId: "dev-caller", targetDeviceId: "dev-target", method: "device.tools.call", capability: "t1" });
  // (the SAME identity is a semantic replay of the reconciled record? —
  // the prior is now TERMINAL (delivered) => the admission proceeds.)
  assert.equal(g2.ok, true, "a terminal prior record authorizes the new operation");
  if (!g2.ok) return;
  r2.seam.settle({ dispatchKey: g2.dispatchKey, outcome: "delivered", detail: "invoked" });
  const ev2: VerificationEvidence = { ...evidence, missionId: g2.dispatchKey, dispatchKey: g2.dispatchKey };
  const denied = r2.seam.reconcileWithAuthority({ dispatchKey: g2.dispatchKey, outcome: "applied", operatorId: "op-1", evidence: ev2 });
  assert.equal(denied.ok, false, "a DENIED authority refuses the attestation");
  assert.match(String(denied.reason), /DENIED/i);
  r2.close();
  r.close();
});

// ===========================================================================
// F-BC05.2 — CONSERVATIVE REFUSAL: persisting the write-ahead intent is
// NEVER sufficient by itself; the gate must establish the TARGET's
// ability to produce durable evidence correlated to the effect.
// ===========================================================================

test("F-BC05.2: with a verification surface configured, a NON-IDEMPOTENT effect NO verifier covers is REFUSED BEFORE any transport invocation (zero records; audited)", () => {
  const dir = tmp();
  // The verifier double is bound to "dev-target" ONLY: a DIFFERENT target
  // carries NO registered verifier => the effect is UNVERIFIABLE.
  const r = rig(dir);
  const g = r.seam.gate({ callerDeviceId: "dev-caller", targetDeviceId: "dev-OTHER", method: "device.tools.call", capability: "t1" });
  assert.equal(g.ok, false, "the UNVERIFIABLE NON-IDEMPOTENT effect is REFUSED");
  const reason = String((g as { reason?: string }).reason);
  assert.match(reason, /conservative refusal/i);
  assert.match(reason, /UNVERIFIABLE/i);
  assert.match(reason, /REFUSED BEFORE any transport invocation/i);
  assert.equal(storeRecords(dir).length, 0, "ZERO records: the refusal happens BEFORE any admitted intent is persisted");
  const refusal = r.audits.find((a) => a.event === "device.effect_refused");
  assert.ok(refusal, "the refusal is audited");
  assert.equal(refusal!.meta.reason, "unverifiable_no_verifier");
  r.close();
});

test("F-BC05.2: a verifier WITHOUT a host-supplied verifyRef is REFUSED (the seam NEVER synthesizes one); with BOTH the effect is admitted and the verifyRef is persisted", () => {
  const dir = tmp();
  // (1) a verifier but NO verifyRefProvider => UNVERIFIABLE => REFUSED.
  const r1 = rig(dir, { noProvider: true });
  const g1 = r1.seam.gate(GATE("t1"));
  assert.equal(g1.ok, false, "no verifyRefProvider => REFUSED (the seam NEVER synthesizes a verifyRef)");
  assert.match(String((g1 as { reason?: string }).reason), /UNVERIFIABLE/i);
  assert.equal(storeRecords(dir).length, 0, "ZERO records");
  r1.close();
  // (2) BOTH => admitted; the journal carries the persisted verifyRef.
  const dir2 = tmp();
  const r2 = rig(dir2);
  const g2 = r2.seam.gate(GATE("t1"));
  assert.equal(g2.ok, true, "verifier + verifyRef => admitted");
  if (!g2.ok) return;
  r2.close();
  const j = foldJournal(dir2);
  try {
    const d = j.state(g2.dispatchKey)!.dispatches.get(g2.dispatchKey)!;
    assert.ok(d.verifyRef, "the host-sourced verifyRef IS persisted on the write-ahead intent");
    assert.equal(d.verifyRef!.capability, "t1");
  } finally { j.close(); }
  r2.close();
});

// ===========================================================================
// F-BC05.3 — TRANSPORT CONCLUSION != EFFECT VERIFICATION: the required
// chain is transport response -> B-003 verifier -> conclusive evidence;
// the recovery reconciliation NEVER consults the audit trail (circular).
// ===========================================================================

test("F-BC05.3: transport success ALONE does NOT settle the effect as verified — the journal shows dispatch_settled(ok) WITHOUT effect_settled; the verifier path (conclusive evidence OR null) is the ONLY effect settlement", async () => {
  const dir = tmp();
  const r = rig(dir, { verifier: mkVerifierDouble({ verifierId: "v-null", deviceId: "dev-target", capability: "t1", evidence: null }) });
  const g = r.seam.gate(GATE("t1"));
  assert.equal(g.ok, true);
  if (!g.ok) return;
  r.seam.settle({ dispatchKey: g.dispatchKey, outcome: "delivered", detail: "invoked" });
  // The journal: transport settled, effect UNSETTLED.
  r.close();
  let j = foldJournal(dir);
  try {
    const d = j.state(g.dispatchKey)!.dispatches.get(g.dispatchKey)!;
    assert.equal(d.transportSettled, true);
    assert.equal(d.transportOutcome, "ok");
    assert.equal(d.effectSettled, false, "transport success NEVER settles the effect");
  } finally { j.close(); }
  // The record: the transport conclusion + the SEPARATE unverified
  // effect-verification state.
  let rec = storeRecords(dir)[0];
  assert.equal(rec.state, "delivered");
  assert.equal(rec.effectVerification?.status, "unverified");
  // A verifier returning NULL => UNVERIFIED (uncertainty preserved;
  // NEVER not_applied).
  const v1 = await r.seam.verifyEffect({ dispatchKey: g.dispatchKey });
  assert.equal(v1.ok, false, "an inconclusive verifier NEVER settles the effect");
  assert.match(String(v1.reason), /UNVERIFIED/i);
  rec = storeRecords(dir)[0];
  assert.equal(rec.effectVerification?.status, "unverified", "the uncertainty is preserved");
  assert.ok(r.audits.some((a) => a.event === "device.effect_verification_inconclusive"), "the inconclusive verification is audited");
  // The CONCLUSIVE verifier => the journal effect_settled with the
  // trusted verifiedBy + the additive record update.
  const dir2 = tmp();
  const r2 = rig(dir2, { verifier: mkVerifierDouble({ verifierId: "v-applied", deviceId: "dev-target", capability: "t1", evidence: "applied" }) });
  const g2 = r2.seam.gate(GATE("t1"));
  assert.equal(g2.ok, true);
  if (!g2.ok) return;
  r2.seam.settle({ dispatchKey: g2.dispatchKey, outcome: "delivered", detail: "invoked" });
  const v2 = await r2.seam.verifyEffect({ dispatchKey: g2.dispatchKey });
  assert.equal(v2.ok, true, "the conclusive verifier settles the effect: " + JSON.stringify(v2));
  assert.equal(v2.outcome, "applied");
  r2.close();
  const j2 = foldJournal(dir2);
  try {
    const d = j2.state(g2.dispatchKey)!.dispatches.get(g2.dispatchKey)!;
    assert.equal(d.effectSettled, true, "the effect settlement rides effect_settled with a trusted verifiedBy");
    assert.equal(d.effectState, "applied");
    assert.match(String(d.verifiedBy), /device-effect-readback:v-applied/, "verifiedBy names the semantic level + the verifier");
  } finally { j2.close(); }
  const rec2 = storeRecords(dir2)[0];
  assert.equal(rec2.effectVerification?.status, "applied");
  assert.ok(rec2.effectVerification?.evidenceDigest, "the sanitized evidence digest (identifiers/hashes ONLY)");
  assert.ok(r2.audits.some((a) => a.event === "device.effect_verified"), "the verification is audited");
  r2.close();
});

test("F-BC05.3: the recovery reconciliation is the DURABLE KERNEL fold — an audit-derived 'delivered' note NEVER proves the effect (NO circular attestation); the journal quarantine is raised", () => {
  const dir = tmp();
  // Phase 1: the effect is dispatched; the outcome stays UNCERTAIN.
  const r1 = rig(dir);
  const g = r1.seam.gate(GATE("t1"));
  assert.equal(g.ok, true);
  if (!g.ok) return;
  r1.seam.settle({ dispatchKey: g.dispatchKey, outcome: "uncertain", detail: "the response was lost" });
  // The audit sink carries a delivered settlement note for the SAME
  // dispatchKey (the OLD circular source: the seam's OWN note).
  const circularAudits: Array<{ event: string; meta: Record<string, unknown> }> = [
    { event: "device.effect_settled", meta: { dispatchKey: g.dispatchKey, outcome: "delivered" } },
  ];
  const circularHook = (rec: DeviceEffectRecord): "applied" | "not_applied" | "unknown" => {
    // The OLD (pre-fix) reconciliation: the audit trail consulted BY
    // VALUE — circular attestation.
    for (const note of circularAudits) {
      if (note.event !== "device.effect_settled") continue;
      if (note.meta.dispatchKey !== rec.dispatchKey) continue;
      if (note.meta.outcome === "delivered") return "applied";
    }
    return "unknown";
  };
  r1.close(); // the graceful stop releases the journal (the restart sim)
  // Phase 2 (the restart): the NEW seam over the SAME store + journal.
  // The injected hook STILL carries the circular audit logic — over a
  // journal-KNOWN dispatch the fold is AUTHORITATIVE: the hook is
  // NEVER consulted.
  const audits2: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const interventions2: Array<{ interventionId: string; kind: string; detail: string }> = [];
  const r2 = new DeviceEffectDurabilitySeam({
    storeFile: join(dir, "device-effect-settlement.json"),
    semanticsOf: (m: string) => (m === "fs.read" ? "read_only" : "non_idempotent"),
    audit: (event, meta) => audits2.push({ event, meta }),
    deliverIntervention: (request) => interventions2.push({ interventionId: request.interventionId, kind: request.kind, detail: request.detail }),
    journalStateDir: join(dir, "device-effect-journal"),
  });
  const summary = r2.recover({ reconcile: circularHook });
  assert.equal(summary.checked, 1, "the sweep examined the ONE uncertain record");
  assert.equal(summary.interventionsRaised, 1, "the intervention is raised from the journal fold (NOT the audit note)");
  assert.equal(summary.reconciledApplied, 0, "the circular audit 'delivered' note NEVER reconciles the effect");
  const rec = storeRecords(dir)[0];
  assert.equal(rec.state, "uncertain", "the uncertainty is preserved (NEVER smoothed)");
  r2.close();
  // The journal quarantine is raised (the Tranche B quarantine).
  const j = foldJournal(dir);
  try {
    assert.equal(j.state(g.dispatchKey)!.status, "QUARANTINED", "the journal mission is QUARANTINED (effect_unknown)");
  } finally { j.close(); }
  assert.ok(audits2.some((a) => a.event === "device.effect_quarantined"), "the quarantine is audited");
});

// ===========================================================================
// F-BC05.4 — UNRESOLVED RECORDS + SEMANTIC REPLAY PROTECTION.
// ===========================================================================

test("F-BC05.4 (reproduction 1): compaction NEVER deletes an UNRESOLVED record — an uncertain effect + an unsettled intent survive the bound cycle; ONLY terminal records age out", () => {
  const dir = tmp();
  // No journal (the unit baseline): the store bound is exercised alone.
  const r = rig(dir, { journal: false, maxRecords: 3 });
  const keys: string[] = [];
  // The realistic interleaving: each effect is gated AND settled before
  // the next is gated (the settlement lifecycle order).
  for (const cap of ["c1", "c2", "c3"]) {
    const g = r.seam.gate(GATE(cap));
    assert.equal(g.ok, true);
    if (g.ok) keys.push(g.dispatchKey);
    if (g.ok) r.seam.settle({ dispatchKey: g.dispatchKey, outcome: "delivered", detail: "x" });
  }
  // c4 stays UNCERTAIN (the transport concluded with an unknown outcome).
  {
    const g = r.seam.gate(GATE("c4"));
    assert.equal(g.ok, true);
    if (g.ok) keys.push(g.dispatchKey);
    if (g.ok) r.seam.settle({ dispatchKey: g.dispatchKey, outcome: "uncertain", detail: "the response was lost" });
  }
  // c5 stays an unsettled intent (intent_committed — the crash window).
  {
    const g = r.seam.gate(GATE("c5"));
    assert.equal(g.ok, true);
    if (g.ok) keys.push(g.dispatchKey);
  }
  assert.equal(keys.length, 5);
  const recs = storeRecords(dir);
  const byKey = new Map(recs.map((x) => [x.dispatchKey, x]));
  assert.ok(byKey.has(keys[3]), "the UNCERTAIN record SURVIVES the compaction (NEVER deleted)");
  assert.equal(byKey.get(keys[3])!.state, "uncertain");
  assert.ok(byKey.has(keys[4]), "the UNSETTLED intent SURVIVES the compaction (NEVER deleted)");
  assert.equal(byKey.get(keys[4])!.state, "intent_committed");
  assert.ok(byKey.has(keys[2]), "the NEWEST terminal record is retained");
  assert.ok(!byKey.has(keys[0]) || !byKey.has(keys[1]), "the OLDEST terminal records aged out (the bounded buffer)");
  assert.ok(r.audits.some((a) => a.event === "device.effect_records_compacted" && a.meta.retainedUnresolved === 2), "the compaction is audited with the retained-unresolved count");
  // The recovery sweep examines BOTH unresolved records (the cap never
  // hid them): checked 2 => 2 interventions (no journal: unknown).
  const summary = r.seam.recover();
  assert.equal(summary.checked, 2, "the sweep examines BOTH unresolved records");
  assert.equal(summary.interventionsRaised, 2, "each unresolved record raises the operator-visible intervention");
  r.close();
});

test("F-BC05.4 (reproduction 2): a semantic replay — a NEW admission with the SAME identifying parameters as an unreconciled UNCERTAIN intent — is REFUSED (NO new dispatchKey); the reconciliation IS the new-operation authorization", async () => {
  const dir = tmp();
  const r = rig(dir, { verifier: mkVerifierDouble({ verifierId: "v-applied", deviceId: "dev-target", capability: "t1", evidence: "applied" }) });
  // (1) the effect is dispatched; the outcome stays UNCERTAIN.
  const g1 = r.seam.gate(GATE("t1"));
  assert.equal(g1.ok, true);
  if (!g1.ok) return;
  r.seam.settle({ dispatchKey: g1.dispatchKey, outcome: "uncertain", detail: "the response was lost" });
  // (2) the SEMANTIC REPLAY: a NEW admission with the SAME identifying
  // parameters is REFUSED — NO new dispatchKey is minted.
  const replay = r.seam.gate(GATE("t1"));
  assert.equal(replay.ok, false, "the semantic replay of an unreconciled UNCERTAIN intent is REFUSED");
  const reason = String((replay as { reason?: string }).reason);
  assert.match(reason, /semantic replay/i);
  assert.match(reason, /UNRECONCILED/i);
  assert.match(reason, /REFUSED/i);
  assert.equal(storeRecords(dir).length, 1, "NO new record: NO new dispatchKey was minted");
  const refusal = r.audits.find((a) => a.event === "device.effect_refused" && a.meta.reason === "semantic_replay");
  assert.ok(refusal, "the replay refusal is audited with the prior dispatchKey");
  assert.equal(refusal!.meta.priorDispatchKey, g1.dispatchKey);
  // (3) the RECONCILIATION authorizes the NEW operation: the conclusive
  // verifier settles the prior effect => a subsequent admission with the
  // SAME identifying parameters is admitted under a NEW dispatchKey.
  const v = await r.seam.verifyEffect({ dispatchKey: g1.dispatchKey });
  assert.equal(v.ok, true, "the prior effect is conclusively settled");
  const g2 = r.seam.gate(GATE("t1"));
  assert.equal(g2.ok, true, "after the reconciliation the NEW operation is authorized");
  if (g2.ok) assert.notEqual(g2.dispatchKey, g1.dispatchKey, "the new operation carries a NEW dispatchKey");
  assert.equal(storeRecords(dir).length, 2, "the reconciled record + the new operation");
  r.close();
});

test("F-BC05.4 (scope guard): an IDEMPOTENT effect stays retry-safe — a repeated admission is NEVER replay-refused", () => {
  const dir = tmp();
  const r = rig(dir, { journal: false });
  const g1 = r.seam.gate({ callerDeviceId: "dev-caller", targetDeviceId: "dev-target", method: "fs.read" });
  assert.equal(g1.ok, true, "the first idempotent admission");
  const g2 = r.seam.gate({ callerDeviceId: "dev-caller", targetDeviceId: "dev-target", method: "fs.read" });
  assert.equal(g2.ok, true, "the repeated idempotent admission (retry-safe — NO replay refusal)");
  r.close();
});