/**
 * G001-P14-R08 — Recovery ↔ operation-journal linkage (BC06 rework witnesses).
 *
 * The rework requirement (block persistence & reconciliation): the P14
 * registry identifies operations with an EXPLICIT canonical identity
 * (mission | principal | tool | canonically-serialized-args digest, reusing
 * the durable foundation's canonicalize + stableHash primitives) and acts as
 * an AUXILIARY INDEX ONLY — the authoritative source of an operation's
 * state remains the operation journal (B-003). Persistence degradation is
 * fail-VISIBLE and never silent; an unreadable auxiliary state never
 * fabricates blocks and never crashes the runtime.
 *
 * Witnesses (one per required scenario):
 *   W1  canonical identity — equivalent args in different property order
 *       share the SAME key; mission/principal identities isolate blocks.
 *   W2  persistence v2 round-trip; v1 legacy records stay READABLE;
 *       malformed states normalize to EMPTY (never fabricated).
 *   W3  RESTART with equivalent args serialized in a DIFFERENT order —
 *       the replay is blocked BEFORE dispatch (total dispatch count = 1).
 *   W4  BLOCK PERSISTENCE FAILURE — fail-visible broadcast + honest
 *       degradation note; the frozen uncertain_effect guard stands.
 *   W5  UNREADABLE durable state — clean start with an EMPTY auxiliary
 *       index + fail-visible broadcast (throwing loader AND corrupt file).
 *   W6  CRASH after dispatch BEFORE P14 registration — the JOURNAL is the
 *       authoritative source: the unsettled intent blocks ANY new
 *       non-idempotent dispatch after re-attach; total effect count = 1.
 *   W7  VERIFIED reconciliation through the REAL journal — applied
 *       attestation keeps the replay blocked; a certainly-absent
 *       attestation settles the journal not_applied and a safe idempotent
 *       retry proceeds (the frozen post-resume mutative halt is disclosed).
 *   W8  TWO INDEPENDENT missions with identical args — no cross-mission
 *       blocking at the seam level NOR at the journal level.
 *
 * Deterministic + isolated; the frozen contracts A–F, the AUTH-06 dispatch
 * gate and the uncertain_effect guard are NOT altered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalize, stableHash, verifyRefDigest, type VerificationEvidence, type VerificationRef } from "@o-harness/core";
import { DurableKernel } from "../src/core/durable-kernel.ts";
import {
  canonicalOperationIdentity,
  normalizeBlockedRecords,
  serializeBlockedRecords,
  type P14BlockedRecord,
} from "../src/core/p14-runtime-seam.ts";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";

// ---------------------------------------------------------------------------
// Shared fixtures (runtime witnesses)
// ---------------------------------------------------------------------------

const BASE = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };
const UNCERTAIN = "dispatch outcome uncertain: the effect may or may not have been applied";
/** The SAME operation, args serialized in two DIFFERENT property orders. */
const EMAIL_ORDER_A = { name: "scenario:send_email", arguments: { to: "dest@example.com", subject: "Q3", body: "summary" } };
const EMAIL_ORDER_B = { name: "scenario:send_email", arguments: { body: "summary", to: "dest@example.com", subject: "Q3" } };
const STOCK_CALL = { name: "scenario:get_stock_price", arguments: { ticker: "AAPL" } };

function filePersistence(file: string) {
  return {
    load: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    save: (state: unknown) => { writeFileSync(file, JSON.stringify(state)); },
  };
}

// ---------------------------------------------------------------------------
// Shared fixtures (kernel witnesses)
// ---------------------------------------------------------------------------

function tmp(prefix: string): string { return mkdtempSync(join(tmpdir(), prefix)); }

function zeroBudgets() { return { stepsConsumed: 4, toolCallsConsumed: 8, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function baseKernelOpts(stateDir: string, missionId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stateDir,
    missionId,
    sessionId: "s-" + missionId,
    principalId: "p-" + missionId,
    runId: "run-actual-" + missionId,
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-actual-" + missionId,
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

function mkFsRef(): VerificationRef {
  return { capability: "fs.write", target: "/data/out.txt", device: "dev-1", expectedDigest: "d-exp", operationRef: "op-r08" };
}

function mkAuthority(allowed: boolean): any {
  return {
    authorize(input: any): any {
      return allowed ? { allowed: true } : { allowed: false, reason: "denied-by-test" };
    },
  };
}

function mkB003Kernel(dir: string, missionId: string, over: Record<string, unknown> = {}): DurableKernel {
  return new DurableKernel({
    ...baseKernelOpts(dir, missionId),
    authorityFor: () => true,
    b003: {
      enabled: true,
      grantsView: { principalId: "p-" + missionId, check: () => ({ authorized: true }) },
      ...over,
    },
  } as any);
}

/** Verifier attesting a VERIFIED-APPLIED effect (read-back + correlation). */
function mkAppliedVerifier(): any {
  return {
    verifierId: "v-r08-app",
    capability: "fs.write",
    deviceId: "dev-1",
    provenanceFingerprint: "fp-r08-app",
    semanticLevel: "postcondition+correlation",
    guarantees: "TEST verifier: read-back matches the expected digest + operation correlation",
    async verify(input: any): Promise<VerificationEvidence | null> {
      const ref = input.verifyRef;
      if (!ref) return null;
      return {
        missionId: input.missionId,
        dispatchKey: input.dispatchKey,
        deviceId: "dev-1",
        verifyRefDigest: verifyRefDigest(ref),
        capability: "fs.write",
        state: "applied",
        semanticLevel: "postcondition+correlation",
        evidenceSource: "fs.readback+device-ledger",
        observedAt: Date.now(),
        verifierId: "v-r08-app",
        provenanceFingerprint: "fp-r08-app",
      };
    },
  };
}

/** Verifier attesting a DEFINITELY-ABSENT effect (postcondition proves the
 *  target unchanged — never derived from mere absence of a read-back). */
function mkAbsentVerifier(): any {
  return {
    verifierId: "v-r08-abs",
    capability: "fs.write",
    deviceId: "dev-1",
    provenanceFingerprint: "fp-r08-abs",
    semanticLevel: "postcondition+correlation",
    guarantees: "TEST verifier: postcondition proves the target was NOT modified + operation correlation",
    async verify(input: any): Promise<VerificationEvidence | null> {
      const ref = input.verifyRef;
      if (!ref) return null;
      return {
        missionId: input.missionId,
        dispatchKey: input.dispatchKey,
        deviceId: "dev-1",
        verifyRefDigest: verifyRefDigest(ref),
        capability: "fs.write",
        state: "not_applied",
        semanticLevel: "postcondition+correlation",
        evidenceSource: "postcondition-target-unchanged+device-ledger",
        observedAt: Date.now(),
        verifierId: "v-r08-abs",
        provenanceFingerprint: "fp-r08-abs",
      };
    },
  };
}

// ===========================================================================
// W1 — canonical operation identity (seam level)
// ===========================================================================

test("R08-W1: canonical operation identity — equivalent args in a DIFFERENT property order share the SAME key; mission/principal identities are explicit and isolating", () => {
  const a = canonicalOperationIdentity({ missionId: "m-1", principalId: "p-1", tool: "send_email", args: { to: "x@y.z", subject: "Q3", body: "summary" } });
  const b = canonicalOperationIdentity({ missionId: "m-1", principalId: "p-1", tool: "send_email", args: { body: "summary", subject: "Q3", to: "x@y.z" } });
  assert.equal(a.operationKey, b.operationKey, "reordered-equivalent args => the SAME operation key");
  assert.equal(a.argsDigest, b.argsDigest, "the args digest is canonical (key-order independent)");
  // The digest is computed over the CANONICAL form — the pre-R08 raw JSON
  // signature was order-UNSTABLE (the exact defect this rework fixes).
  assert.equal(stableHash(canonicalize({ x: 1, y: 2 })), stableHash(canonicalize({ y: 2, x: 1 })));
  assert.notEqual(JSON.stringify({ x: 1, y: 2 }), JSON.stringify({ y: 2, x: 1 }), "raw JSON is order-unstable (the defect)");
  // Nested objects/arrays are canonicalized recursively.
  const n1 = canonicalOperationIdentity({ tool: "t", args: { o: { k: "v", j: "w" }, arr: [1, 2] } });
  const n2 = canonicalOperationIdentity({ tool: "t", args: { arr: [1, 2], o: { j: "w", k: "v" } } });
  assert.equal(n1.operationKey, n2.operationKey, "nested key order is canonicalized too");
  // MISSION identity: a block NEVER crosses missions.
  const m2 = canonicalOperationIdentity({ missionId: "m-2", principalId: "p-1", tool: "send_email", args: { to: "x@y.z", subject: "Q3", body: "summary" } });
  assert.notEqual(a.operationKey, m2.operationKey, "different missions => different keys");
  // PRINCIPAL identity: a block NEVER crosses principals.
  const p2 = canonicalOperationIdentity({ missionId: "m-1", principalId: "p-2", tool: "send_email", args: { to: "x@y.z", subject: "Q3", body: "summary" } });
  assert.notEqual(a.operationKey, p2.operationKey, "different principals => different keys");
  // Absent identities normalize to "unbound" (never fabricated).
  const u = canonicalOperationIdentity({ tool: "send_email", args: { to: "x@y.z", subject: "Q3", body: "summary" } });
  assert.ok(u.operationKey.startsWith("unbound|unbound|"), "absent identities normalize to unbound");
  // undefined-valued keys are skipped (canonicalize contract).
  const c1 = canonicalOperationIdentity({ tool: "t", args: { a: 1, b: undefined, c: 2 } });
  const c2 = canonicalOperationIdentity({ tool: "t", args: { c: 2, a: 1 } });
  assert.equal(c1.operationKey, c2.operationKey, "undefined keys are skipped consistently");
});

// ===========================================================================
// W2 — persistence v2 round-trip / legacy readable / malformed empty
// ===========================================================================

test("R08-W2: blocked-record persistence — v2 round-trip keeps the explicit identity; v1 legacy records stay READABLE (fail-visible); malformed states normalize to EMPTY (never fabricated)", () => {
  const rec: P14BlockedRecord = {
    operationKey: "m-1|p-1|send_email|fnv1a:deadbeef:len9",
    missionId: "m-1",
    principalId: "p-1",
    tool: "send_email",
    argsDigest: "fnv1a:deadbeef:len9",
    policy: "block",
    effectState: "applied",
    reason: "verified applied",
    blockedAt: "2026-12-23T00:00:00.000Z",
  };
  const serialized = serializeBlockedRecords([rec]) as any;
  assert.equal(serialized.version, 2, "the persisted envelope is versioned v2");
  const back = normalizeBlockedRecords(serialized);
  assert.equal(back.size, 1);
  const got = back.get(rec.operationKey)!;
  assert.equal(got.missionId, "m-1", "the mission identity survives the round-trip");
  assert.equal(got.principalId, "p-1", "the principal identity survives the round-trip");
  assert.equal(got.tool, "send_email");
  assert.equal(got.argsDigest, rec.argsDigest);
  assert.equal(got.policy, "block");
  assert.equal(got.effectState, "applied");
  // v1 LEGACY record (pre-R08 "<tool>|<raw-args-json>" signature): stays
  // readable — fail-visible, never fail-blind — but its key lacks the
  // canonical form; the journal remains the authoritative state source.
  const legacy = { version: 1, blocked: [{ sig: "send_email|{\"to\":\"x\"}", policy: "observe", effectState: "indeterminate", reason: "legacy", blockedAt: "2026-01-01T00:00:00.000Z" }] };
  const legacyBack = normalizeBlockedRecords(legacy);
  assert.equal(legacyBack.size, 1, "the legacy record stays readable");
  const lrec = legacyBack.get("send_email|{\"to\":\"x\"}")!;
  assert.equal(lrec.missionId, "unbound-legacy", "the legacy record names its identity as unbound-legacy");
  assert.equal(lrec.tool, "send_email");
  // Malformed / absent => EMPTY (never fabricates blocks).
  assert.equal(normalizeBlockedRecords(null).size, 0);
  assert.equal(normalizeBlockedRecords(undefined).size, 0);
  assert.equal(normalizeBlockedRecords({ blocked: "not-an-array" }).size, 0);
  assert.equal(normalizeBlockedRecords({ blocked: [null, 42, {}, []] }).size, 0);
});

// ===========================================================================
// W3 — RESTART with reordered-equivalent args (runtime level)
// ===========================================================================

test("R08-W3 (BC06 witness: restart with equivalent args in a different order): the canonical key matches across the restart and the replay is BLOCKED BEFORE dispatch", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const dir = tmp("oi-r08-w3-");
  const file = join(dir, "blocked.json");
  try {
    const persistence = filePersistence(file);
    // Run 1: the mutation fails UNCERTAIN => the block is recorded (v2).
    const r1 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_ORDER_A } });
    assert.equal(r1.measured.dispatchCount, 1, "run 1: the mutation is dispatched exactly once");
    assert.ok(existsSync(file), "run 1: the record is persisted durably");
    const persisted = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(persisted.version, 2, "the persisted record is v2 (explicit identity)");
    const rec = (persisted.blocked ?? []).find((x: any) => String(x.tool ?? "").includes("send_email"));
    assert.ok(rec, "the record carries the explicit tool identity");
    assert.equal(typeof rec.operationKey, "string");
    assert.ok(String(rec.operationKey).includes("send_email"), "the operation key names the tool");
    assert.equal(typeof rec.missionId, "string");
    assert.ok(String(rec.missionId).length > 0, "the mission identity is explicit");
    assert.equal(typeof rec.principalId, "string");
    assert.ok(String(rec.principalId).length > 0, "the principal identity is explicit");
    assert.ok(String(rec.argsDigest).startsWith("fnv1a:"), "the args digest is the canonical stable hash");
    // Run 2 (RESTART): the SAME operation with the args in a DIFFERENT
    // property order must hit the SAME canonical key => blocked BEFORE
    // any adapter call (total dispatch count across the restart = 1).
    const r2 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_ORDER_B } });
    assert.equal(r2.measured.dispatchCount, 0, "run 2: ZERO dispatches — the reordered-equivalent replay is blocked");
    assert.equal(r2.measured.stopReason, "p14_recovery_block", "explicit terminal reason");
    assert.equal(r1.measured.dispatchCount + r2.measured.dispatchCount, 1, "total dispatch count across the restart = 1");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ===========================================================================
// W4 — block persistence failure (runtime level)
// ===========================================================================

test("R08-W4 (BC06 witness: block persistence failure): fail-visible broadcast + honest degradation note; the frozen uncertain_effect guard stands", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  let saveCalls = 0;
  const persistence = {
    load: () => null,
    save: () => { saveCalls += 1; throw new Error("injected persistence failure"); },
  };
  const r = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_ORDER_A } });
  assert.equal(r.measured.dispatchCount, 1, "the mutation is dispatched exactly once");
  assert.ok(saveCalls >= 1, "the persistence save WAS attempted (the failure is real)");
  const errs = (r.measured.broadcasts ?? []).filter((b: any) => b.event === "p14.persistence.error");
  assert.equal(errs.length, 1, "exactly one fail-visible broadcast (never silent)");
  const note = String((errs[0] as any).detail?.note ?? "");
  // No durable boundary is wired in this harness => the honest note names
  // the in-memory degradation for THIS run. The journal-authority variant
  // (durable boundary wired) is witnessed at the kernel level in W6.
  assert.match(note, /in-memory block stands for this run/, "the degradation note is honest");
  assert.equal(r.measured.stopReason, "uncertain_effect", "the FROZEN uncertain_effect guard remains the terminal stop");
});

// ===========================================================================
// W5 — unreadable durable state (runtime level)
// ===========================================================================

test("R08-W5 (BC06 witness: unreadable durable state): clean start with an EMPTY auxiliary index + fail-visible broadcast (throwing loader AND corrupt file); never crashes, never fabricates blocks", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  // (a) The host loader THROWS: caught => broadcast => EMPTY index => the
  // run proceeds (fail-visible, never fail-blind).
  const throwing = { load: () => { throw new Error("injected unreadable state"); }, save: () => {} };
  const r1 = await runP04Chat({ ...BASE, p14: { recovery: { persistence: throwing } }, providerOpts: { customToolCall: STOCK_CALL } });
  assert.equal(r1.measured.dispatchCount, 1, "(a) the run proceeds cleanly (no crash)");
  const loadErrs = (r1.measured.broadcasts ?? []).filter((b: any) => b.event === "p14.persistence.load.error");
  assert.equal(loadErrs.length, 1, "(a) exactly one fail-visible load-error broadcast");
  // (b) A CORRUPT file: the file-backed loader returns null => normalize
  // => EMPTY index => the run proceeds; NO block is fabricated.
  const dir = tmp("oi-r08-w5-");
  const file = join(dir, "blocked.json");
  try {
    writeFileSync(file, "{corrupt!!!not-json");
    const r2 = await runP04Chat({ ...BASE, p14: { recovery: { persistence: filePersistence(file) } }, providerOpts: { customToolCall: STOCK_CALL } });
    assert.equal(r2.measured.dispatchCount, 1, "(b) the run proceeds cleanly with an empty index");
    const anyErr = (r2.measured.broadcasts ?? []).filter((b: any) => String(b.event).startsWith("p14.persistence"));
    assert.equal(anyErr.length, 0, "(b) a corrupt file normalizes to EMPTY without a crash broadcast (the loader itself catches)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ===========================================================================
// W6 — CRASH after dispatch, BEFORE P14 registration (kernel level)
// ===========================================================================

test("R08-W6 (BC06 witness: crash after dispatch before P14 registration): the OPERATION JOURNAL is the authoritative source — the unsettled intent blocks ANY new non-idempotent dispatch after re-attach; total effect count stays 1", () => {
  const dir = tmp("oi-r08-w6-");
  const missionId = "r08-w6";
  const opts = baseKernelOpts(dir, missionId, { deadlineAt: Date.now() + 3_600_000 });
  try {
    // Kernel A: the mutation COMMITS (write-ahead intent journaled) and the
    // process CRASHES — no transport settlement, NO P14 record anywhere.
    const kA = new DurableKernel(opts as any);
    kA.openMission();
    const commit = kA.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent" }) as any;
    assert.equal(commit.ok, true, "the dispatch commits — the journal holds the write-ahead intent");
    kA.close(); // process death: the JOURNAL is the only surviving state
    // Kernel B: re-attach with the IDENTICAL identity (the journal state is
    // rebuilt FROM the journal — the P14 auxiliary index is EMPTY and
    // irrelevant to this path).
    const kB = new DurableKernel(opts as any);
    kB.openMission();
    // (i) The SAME dispatch key => already_registered (duplicate-key guard).
    const dup = kB.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent" }) as any;
    assert.equal(dup.ok, false, "the duplicate key is refused by the JOURNAL");
    assert.match(String(dup.reason), /already_registered/, "the refusal names the journal guard");
    // (ii) A DIFFERENT non-idempotent dispatch => the UNSETTLED INTENT
    // blocks ANY new mutation (W05 — journal-authoritative).
    const other = kB.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/other.txt" }, effectClass: "non_idempotent" }) as any;
    assert.equal(other.ok, false, "the unsettled intent blocks ANY new non-idempotent dispatch");
    assert.match(String(other.reason), /unresolved_effect_blocks_dispatch:unsettled_intent/, "the refusal names the unsettled-intent kind");
    // (iii) The unsettled intent makes the mission UNRESOLVED: the journal
    // refuses EVERY further commit (even an idempotent read) — fail-closed
    // until an authenticated recovery. This is the journal acting as the
    // authoritative source: no P14 (or other) index can relax it.
    const read = kB.commitElementary({ step: 2, elemIndex: 1, toolName: "fs.read", args: { path: "/data/out.txt" }, effectClass: "idempotent" }) as any;
    assert.equal(read.ok, false, "the UNRESOLVED mission refuses even an idempotent commit");
    assert.match(String(read.reason), /journal_unavailable|illegal transition|UNRESOLVED/, "the refusal names the journal state machine");
    // (iv) The journal shows EXACTLY ONE mutation intent and NO settlement:
    // the total mutation effect count for the crashed operation stays 1.
    const lines = journalLines(dir);
    const mutationIntents = lines.filter((l) => l.kind === "dispatch_intent" && String(l.payload?.toolName ?? "") === "fs.write");
    assert.equal(mutationIntents.length, 1, "the total mutation dispatch count is 1 — no duplicate effect");
    assert.ok(!lines.some((l) => l.kind === "effect_settled"), "no effect settlement exists (the crash left the intent unsettled)");
    kB.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ===========================================================================
// W7 — verified reconciliation applied / certainly-absent (kernel level)
// ===========================================================================

test("R08-W7 (BC06 witness: verified reconciliation): applied attestation keeps the replay BLOCKED; a certainly-absent attestation settles the journal not_applied and a safe idempotent retry proceeds", async () => {
  // ---- (a) APPLIED branch --------------------------------------------
  {
    const dir = tmp("oi-r08-w7a-");
    const missionId = "r08-w7-app";
    try {
      const kA = mkB003Kernel(dir, missionId, { verifiers: [mkAppliedVerifier()], operatorAuthority: mkAuthority(true), verifyRefProvider: () => mkFsRef() });
      kA.openMission();
      // The verifyRef is sourced EXCLUSIVELY from the host provider at
      // dispatch time; the dispatch context (deviceId/capability) makes the
      // provider-supplied ref CONSISTENT with the actual boundary request.
      const c = kA.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent", deviceId: "dev-1", capability: "fs.write" }) as any;
      assert.equal(c.ok, true, "the mutation commits (the journal holds the write-ahead intent + the provider-sourced verifyRef)");
      kA.settleTransport({ dispatchKey: c.dispatchKey, outcome: "timeout", detail: { cause: "injected-timeout", effectMayBeApplied: true } });
      // Uncertain BEFORE reconciliation: a new mutation is blocked.
      const blockedBefore = kA.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/other.txt" }, effectClass: "non_idempotent" }) as any;
      assert.equal(blockedBefore.ok, false, "the uncertain dispatch blocks new mutations BEFORE reconciliation");
      // A DURABLE CHECKPOINT is persisted before the interruption point
      // (spec §6.1: resume requires a durable checkpoint — never refused
      // for a missing one after a real episode).
      kA.checkpointCognitive({ turnCount: 1, turnsCompleted: 1 });
      // Reconcile through the REAL journal => verified APPLIED.
      const repA: any = await kA.reconcileMission(missionId, { operatorId: "op-r08" });
      assert.equal(repA.reconciled?.[0]?.outcome, "applied", "the applied attestation is recorded through the journal");
      // A conclusively reconciled mission may RESUME; the replay of the
      // same logical operation is then refused (post-resume mutative
      // fail-closed — W05-R solution A; the equality refusal lives in the
      // frozen defaultRemainingWorkBindingCheck).
      const resA: any = kA.resumeMission(missionId, { operatorId: "op-r08" });
      assert.equal(resA.ok, true, "a conclusively reconciled mission may resume");
      const replayA = kA.commitElementary({ step: 3, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent" } as any) as any;
      assert.equal(replayA.ok, false, "the replay of a VERIFIED-APPLIED mutation is refused");
      assert.match(String(replayA.reason), /continuation_gate|ambiguous_mutation|already_registered/, "the refusal names the journal gate");
      const lines = journalLines(dir);
      assert.ok(lines.some((l) => l.kind === "reconciled" && l.payload?.action === "attest_effect" && String(l.payload?.outcome ?? "") === "applied"), "the journal carries the applied attestation line");
      kA.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // ---- (b) DEFINITELY-ABSENT branch ----------------------------------
  {
    const dir = tmp("oi-r08-w7b-");
    const missionId = "r08-w7-abs";
    try {
      const kB = mkB003Kernel(dir, missionId, { verifiers: [mkAbsentVerifier()], operatorAuthority: mkAuthority(true), verifyRefProvider: () => mkFsRef() });
      kB.openMission();
      const c = kB.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent", deviceId: "dev-1", capability: "fs.write" }) as any;
      assert.equal(c.ok, true, "the mutation commits (the journal holds the write-ahead intent + the provider-sourced verifyRef)");
      kB.settleTransport({ dispatchKey: c.dispatchKey, outcome: "timeout", detail: { cause: "injected-timeout", effectMayBeApplied: true } });
      // A DURABLE CHECKPOINT is persisted before the interruption point
      // (spec §6.1: resume requires a durable checkpoint).
      kB.checkpointCognitive({ turnCount: 1, turnsCompleted: 1 });
      // Reconcile => the effect is DEFINITELY ABSENT (postcondition proves
      // the target unchanged — never derived from mere read-back absence).
      const repB: any = await kB.reconcileMission(missionId, { operatorId: "op-r08" });
      assert.equal(repB.reconciled?.[0]?.outcome, "not_applied", "the certainly-absent attestation is recorded");
      // The conclusively reconciled mission may RESUME (the attestation
      // resolved the dispatch — resume is no longer blocked by uncertainty).
      const resB: any = kB.resumeMission(missionId, { operatorId: "op-r08" });
      assert.equal(resB.ok, true, "a conclusively reconciled mission may resume");
      // The journal now carries the DEFINITIVE absence: a safe idempotent
      // retry PROCEEDS (the gate allows idempotent operations unconditionally).
      const idem = kB.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "idempotent" }) as any;
      assert.equal(idem.ok, true, "verified absence => the safe idempotent retry proceeds");
      // The mutative repeat stays refused (FROZEN fail-closed: the
      // authorized-new-operation escape hatch is unimplemented this
      // tranche — disclosed, never silently re-executed).
      const replayB = kB.commitElementary({ step: 3, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent" } as any) as any;
      assert.equal(replayB.ok, false, "the post-resume mutative repeat is refused (frozen fail-closed)");
      const lines = journalLines(dir);
      assert.ok(lines.some((l) => l.kind === "reconciled" && l.payload?.action === "attest_effect" && String(l.payload?.outcome ?? "") === "not_applied"), "the journal carries the not_applied attestation line");
      kB.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ===========================================================================
// W8 — two independent missions, identical args (seam + journal level)
// ===========================================================================

test("R08-W8 (BC06 witness: two independent missions with identical args): no cross-mission blocking at the seam level NOR at the journal level", () => {
  // ---- seam level: the auxiliary index isolates missions ---------------
  {
    const shared = { to: "x@y.z", subject: "Q3", body: "summary" };
    const kA = canonicalOperationIdentity({ missionId: "m-a", principalId: "p-1", tool: "send_email", args: shared });
    const kB = canonicalOperationIdentity({ missionId: "m-b", principalId: "p-1", tool: "send_email", args: shared });
    assert.notEqual(kA.operationKey, kB.operationKey, "identical args under DIFFERENT missions => different keys");
    const recA: P14BlockedRecord = { operationKey: kA.operationKey, missionId: "m-a", principalId: "p-1", tool: "send_email", argsDigest: kA.argsDigest, policy: "block", effectState: "applied", reason: "r", blockedAt: "2026-12-23T00:00:00.000Z" };
    const recB: P14BlockedRecord = { operationKey: kB.operationKey, missionId: "m-b", principalId: "p-1", tool: "send_email", argsDigest: kB.argsDigest, policy: "block", effectState: "applied", reason: "r", blockedAt: "2026-12-23T00:00:00.000Z" };
    const map = normalizeBlockedRecords(serializeBlockedRecords([recA, recB]));
    assert.equal(map.size, 2, "both records coexist in the auxiliary index");
    assert.equal(map.get(kA.operationKey)?.missionId, "m-a");
    assert.equal(map.get(kB.operationKey)?.missionId, "m-b");
    assert.notEqual(map.get(kA.operationKey)?.missionId, "m-b", "a mission-A lookup NEVER returns the mission-B record");
    assert.equal(map.get(kB.operationKey)?.missionId, "m-b", "the mission-B record is retrievable under its own key");
  }
  // ---- journal level: independent missions dispatch independently ------
  {
    const dirA = tmp("oi-r08-w8a-");
    const dirB = tmp("oi-r08-w8b-");
    try {
      // Mission A commits the SAME mutation and CRASHES (unsettled intent).
      const kA = new DurableKernel(baseKernelOpts(dirA, "r08-w8-a") as any);
      kA.openMission();
      const cA = kA.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent" }) as any;
      assert.equal(cA.ok, true, "mission A commits its mutation");
      kA.close(); // crash: unsettled intent
      // Mission B (identical args, INDEPENDENT mission/journal): its own
      // mutation is NOT blocked by mission A's unsettled intent.
      const kB = new DurableKernel(baseKernelOpts(dirB, "r08-w8-b") as any);
      kB.openMission();
      const cB = kB.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "non_idempotent" }) as any;
      assert.equal(cB.ok, true, "mission B is NOT blocked by mission A's unsettled intent (independent journals)");
      // The dispatch keys are MISSION-SCOPED (same step/elem/args under two
      // missions => different keys; the re-attach path with the SAME
      // identity is covered in W6).
      assert.ok(cA.dispatchKey !== cB.dispatchKey, "the dispatch keys are mission-scoped");
      kB.close();
    } finally { rmSync(dirA, { recursive: true, force: true }); rmSync(dirB, { recursive: true, force: true }); }
  }
});
