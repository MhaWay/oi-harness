// OI — C-W04-R (REV-C-001-06 residual, PROVIDER_AND_MISSION_ACCOUNTING):
// EVERY inference must have a MANDATORY VERIFIED reservation, and the
// reservation envelope must be tied to the REAL B-003 missionId (NOT a
// synthetic/eval one).
//
// MANDATORY criterion: an envelope-EXHAUSTED mission must cause the
// provider to receive ZERO additional requests (provider calls are
// counted; the refusal happens BEFORE execute — the provider callback
// NEVER runs behind a refused reservation).
//
// Fail-closed matrix covered:
//   1. first inference: verified reservation + provider runs ONCE;
//   2. MANDATORY: exhausted envelope => ZERO additional provider requests;
//   3. synthetic/eval missionIds ("eval:", "wake:") are NEVER reservable
//      (the envelope is tied to the REAL B-003 missionId only);
//   4. launch-binding verification (the gateway's pre-open path): only a
//      routing-issued MissionLaunchReservation with a MATCHING missionId
//      verifies; mismatch/forgery REFUSE;
//   5. no evidence port + no launch binding => REFUSE (unverifiable);
//   6. terminal objective (PO-7) => REFUSE;
//   7. the envelope is DURABLE + MONOTONIC: after restart the exhausted
//      envelope still refuses (no re-credit, B-N05);
//   8. the consumeAggregate chokepoint refuses inference accounting
//      without a verified reservation tied to the missionId.
//
// NO frozen file is modified; the runtime primitives are REUSED (no new
// deps). Node --experimental-strip-types: NO enums, NO parameter
// properties, NO namespaces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MissionReservationRefusalError,
  ObjectiveLifecycleError,
  ObjectiveRuntime,
} from "../src/objective-runtime.ts";
import type { MissionInferenceReservation, ObjectiveMissionEvidence } from "../src/objective-runtime.ts";

// ============================================================================
// Fixtures
// ============================================================================

/** The REAL B-003 missionId the journal knows (the authoritative
 *  identity a reservation may be tied to). */
const REAL_MISSION = "presence-mission-real-001";

/** The journal stub: the authoritative evidence BY VALUE — it knows ONLY
 *  the REAL mission (a synthetic "eval:"/"wake:" id is UNKNOWN, exactly
 *  like the real fold: an unopened/never-routed mission is absent). */
function makeEvidence(journal: Map<string, ObjectiveMissionEvidence>) {
  return { missionState: (missionId: string) => journal.get(missionId) };
}

function freshJournal(): Map<string, ObjectiveMissionEvidence> {
  const j = new Map<string, ObjectiveMissionEvidence>();
  j.set(REAL_MISSION, { status: "RUNNING", principalId: "owner-1" });
  return j;
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "c-w04r-"));
}

/** A counting provider — the ONLY way the "provider" is reached is
 *  through a verified reservation (execute runs behind the gate). */
function countingProvider() {
  let calls = 0;
  return {
    get count() { return calls; },
    run: () => { calls += 1; return "provider-response"; },
  };
}

// ============================================================================
// 1+2. the FIRST inference is verified; an EXHAUSTED envelope => ZERO
//     additional provider requests (MANDATORY criterion).
// ============================================================================

test("C-W04-R: the first mission inference is VERIFIED + reserved; the exhausted envelope causes ZERO additional provider requests (MANDATORY)", async (t) => {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rt = new ObjectiveRuntime({
    stateDir: dir,
    evidence: makeEvidence(freshJournal()),
    // The per-mission envelope: ONE inference per REAL mission (BI-10:
    // retries are not unlimited).
    missionEnvelope: { inferences: 1 },
  });
  rt.createObjective({ objectiveId: "obj-w04r", goal: "g", ownerPrincipalId: "owner-1" });
  const provider = countingProvider();

  // --- first inference: admitted, verified, tied to the REAL missionId ---
  let seen: MissionInferenceReservation | undefined;
  const first = await rt.runMissionInference("obj-w04r", {
    missionId: REAL_MISSION,
    execute: (r) => { seen = r; return provider.run(); },
  });
  assert.equal(first, "provider-response", "the provider ran behind the verified reservation");
  assert.equal(provider.count, 1, "the provider received exactly ONE request");
  assert.ok(seen, "the reservation was handed to the provider call");
  assert.equal(seen!.verified, true, "the reservation is VERIFIED");
  assert.equal(seen!.missionId, REAL_MISSION, "the envelope is tied to the REAL B-003 missionId");
  assert.equal(seen!.schemaVersion, "mission-inference-reservation-v1");
  // the envelope accumulated + the objective accounting rode consumeAggregate
  const usage = rt.missionEnvelopeUsage("obj-w04r", REAL_MISSION);
  assert.equal(usage.reserved.inferences, 1);
  assert.deepEqual(usage.remaining, { inferences: 0 }, "the envelope is EXHAUSTED");
  assert.equal(rt.aggregateAccounting("obj-w04r").inferencesUsed, 1, "the aggregate accounting is monotonic (PO-5/PO-9)");

  // --- MANDATORY: the envelope is EXHAUSTED => ZERO additional requests ---
  await assert.rejects(
    () => rt.runMissionInference("obj-w04r", { missionId: REAL_MISSION, execute: () => provider.run() }),
    (err: unknown) => {
      assert.ok(err instanceof MissionReservationRefusalError, "the refusal is a MissionReservationRefusalError");
      assert.match(String((err as Error).message), /envelope EXHAUSTED/);
      return true;
    },
    "the exhausted-envelope inference is REFUSED (fail closed)",
  );
  assert.equal(provider.count, 1, "MANDATORY: the provider received ZERO ADDITIONAL requests (still 1)");
});

// ============================================================================
// 3. synthetic/eval missionIds are NEVER reservable — the envelope is tied
//    to the REAL B-003 missionId ONLY.
// ============================================================================

test("C-W04-R: a synthetic/eval missionId is NEVER reservable (the journal does not know it — fail closed)", async (t) => {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rt = new ObjectiveRuntime({
    stateDir: dir,
    evidence: makeEvidence(freshJournal()),
    missionEnvelope: { inferences: 5 },
  });
  rt.createObjective({ objectiveId: "obj-synth", goal: "g", ownerPrincipalId: "owner-1" });
  const provider = countingProvider();

  for (const synthetic of ["eval:watch-9", "wake:watch-9", "eval:control-plane"]) {
    await assert.rejects(
      () => rt.runMissionInference("obj-synth", { missionId: synthetic, execute: () => provider.run() }),
      (err: unknown) => {
        assert.ok(err instanceof MissionReservationRefusalError);
        assert.match(String((err as Error).message), /UNKNOWN to the authoritative B-003 journal/);
        return true;
      },
      `the synthetic missionId ${synthetic} is REFUSED`,
    );
  }
  assert.equal(provider.count, 0, "the provider received ZERO requests for synthetic/eval ids");
  // the REAL missionId on the SAME runtime is still reservable.
  const ok = await rt.runMissionInference("obj-synth", { missionId: REAL_MISSION, execute: () => provider.run() });
  assert.equal(ok, "provider-response");
  assert.equal(provider.count, 1, "only the REAL missionId reaches the provider");
});

// ============================================================================
// 4. launch-binding verification (the gateway's pre-open path): only a
//    routing-issued MissionLaunchReservation with a MATCHING missionId
//    verifies; a forged/mismatched binding REFUSES.
// ============================================================================

test("C-W04-R: the launch binding must be the routing-issued MissionLaunchReservation with a MATCHING missionId", async (t) => {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rt = new ObjectiveRuntime({
    stateDir: dir,
    evidence: makeEvidence(freshJournal()),
    missionEnvelope: { inferences: 1 },
  });
  rt.createObjective({ objectiveId: "obj-bind", goal: "g", ownerPrincipalId: "owner-1" });
  const provider = countingProvider();
  // A mission the journal does NOT know yet (pre-open — B3-1: the mission
  // is opened INSIDE chat): the launch binding is the authoritative
  // pre-open identity.
  const PREOPEN_MISSION = "presence-mission-preopen-77";
  const binding = {
    schemaVersion: "mission-launch-reservation-v1" as const,
    wakeId: "wake-1",
    missionId: PREOPEN_MISSION,
  };

  // (a) forged schemaVersion => REFUSE.
  await assert.rejects(
    () => rt.runMissionInference("obj-bind", {
      missionId: PREOPEN_MISSION,
      launchBinding: { ...binding, schemaVersion: "whatever-v9" },
      execute: () => provider.run(),
    }),
    /mission-launch-reservation-v1/,
    "a forged launch-binding schemaVersion is REFUSED",
  );
  // (b) missionId mismatch => REFUSE (the envelope is tied to the REAL
  //     missionId of the binding, never to a caller-chosen string).
  await assert.rejects(
    () => rt.runMissionInference("obj-bind", {
      missionId: "eval:watch-9",
      launchBinding: binding,
      execute: () => provider.run(),
    }),
    /REAL B-003 missionId ONLY/,
    "a missionId that does not match the launch binding is REFUSED",
  );
  assert.equal(provider.count, 0, "no provider request happened for the refused bindings");

  // (c) the VALID binding: admitted (pre-open), envelope accumulates on
  //     the REAL missionId; the SECOND inference exhausts the envelope =>
  //     ZERO additional provider requests.
  const r1 = await rt.runMissionInference("obj-bind", {
    missionId: PREOPEN_MISSION,
    launchBinding: binding,
    execute: () => provider.run(),
  });
  assert.equal(r1, "provider-response");
  assert.equal(provider.count, 1);
  await assert.rejects(
    () => rt.runMissionInference("obj-bind", {
      missionId: PREOPEN_MISSION,
      launchBinding: binding,
      execute: () => provider.run(),
    }),
    /envelope EXHAUSTED/,
    "the exhausted envelope refuses the second inference (fail closed)",
  );
  assert.equal(provider.count, 1, "MANDATORY: ZERO additional provider requests after exhaustion");
});

// ============================================================================
// 5+6. fail-closed: no evidence port + no binding => REFUSE; terminal
//      objective (PO-7) => REFUSE.
// ============================================================================

test("C-W04-R: an unverifiable reservation FAILS CLOSED (no evidence port; terminal objective)", async (t) => {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const provider = countingProvider();

  // (a) NO evidence port wired + NO launch binding => the reservation
  //     CANNOT be verified => REFUSE (fail closed).
  const rtNoEvidence = new ObjectiveRuntime({ stateDir: dir });
  rtNoEvidence.createObjective({ objectiveId: "obj-noev", goal: "g", ownerPrincipalId: "owner-1" });
  await assert.rejects(
    () => rtNoEvidence.runMissionInference("obj-noev", { missionId: REAL_MISSION, execute: () => provider.run() }),
    /CANNOT be verified/,
    "an unverified reservation is REFUSED (fail closed)",
  );
  assert.equal(provider.count, 0, "the provider received ZERO requests");

  // (b) terminal objective (PO-7 authorizes no new work).
  const rt = new ObjectiveRuntime({ stateDir: join(dir, "b"), evidence: makeEvidence(freshJournal()) });
  rt.createObjective({ objectiveId: "obj-term", goal: "g", ownerPrincipalId: "owner-1" });
  rt.setLifecycle("obj-term", "completed", "test terminal");
  await assert.rejects(
    () => rt.runMissionInference("obj-term", { missionId: REAL_MISSION, execute: () => provider.run() }),
    ObjectiveLifecycleError,
    "a terminal objective authorizes NO new work (PO-7)",
  );
  assert.equal(provider.count, 0, "the provider received ZERO requests");
});

// ============================================================================
// 7. the envelope is DURABLE + MONOTONIC: after restart the exhausted
//    envelope still refuses (no re-credit, B-N05).
// ============================================================================

test("C-W04-R: the exhausted envelope survives restart (durable + monotonic — no re-credit)", async (t) => {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const evidence = makeEvidence(freshJournal());

  // --- instance 1: exhaust the envelope ---
  const rt1 = new ObjectiveRuntime({ stateDir: dir, evidence, missionEnvelope: { inferences: 1 } });
  rt1.createObjective({ objectiveId: "obj-restart", goal: "g", ownerPrincipalId: "owner-1" });
  const p1 = countingProvider();
  await rt1.runMissionInference("obj-restart", { missionId: REAL_MISSION, execute: () => p1.run() });
  assert.equal(p1.count, 1);

  // --- instance 2 (restart): the envelope is STILL exhausted ---
  const rt2 = new ObjectiveRuntime({ stateDir: dir, evidence, missionEnvelope: { inferences: 1 } });
  const p2 = countingProvider();
  await assert.rejects(
    () => rt2.runMissionInference("obj-restart", { missionId: REAL_MISSION, execute: () => p2.run() }),
    /envelope EXHAUSTED/,
    "the restarted runtime sees the DURABLE exhausted envelope (fail closed)",
  );
  assert.equal(p2.count, 0, "MANDATORY: after restart the provider receives ZERO requests");
  assert.equal(rt2.missionEnvelopeUsage("obj-restart", REAL_MISSION).reserved.inferences, 1, "the reserved total never re-credits");
});

// ============================================================================
// 8. the consumeAggregate chokepoint: inference accounting without a
//    verified reservation tied to the missionId is REFUSED.
// ============================================================================

test("C-W04-R: consumeAggregate refuses inference accounting without a verified mission reservation", async (t) => {
  const dir = tempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rt = new ObjectiveRuntime({ stateDir: dir, evidence: makeEvidence(freshJournal()) });
  rt.createObjective({ objectiveId: "obj-choke", goal: "g", ownerPrincipalId: "owner-1" });

  // (a) inferences WITHOUT a missionId => REFUSE.
  assert.throws(
    () => rt.consumeAggregate("obj-choke", { inferences: 1 }),
    (err: unknown) => {
      assert.ok(err instanceof MissionReservationRefusalError);
      assert.match(String((err as Error).message), /WITHOUT a missionId/);
      return true;
    },
    "inference accounting without a missionId is REFUSED",
  );
  // (b) a missionId with NO verified reservation => REFUSE.
  assert.throws(
    () => rt.consumeAggregate("obj-choke", { inferences: 1, missionId: REAL_MISSION }),
    /NO verified reservation/,
    "inference accounting without a verified reservation is REFUSED",
  );
  assert.equal(rt.aggregateAccounting("obj-choke").inferencesUsed, 0, "nothing was consumed by the refusals");
  // (c) after the verified reservation the accounting rides through.
  void rt.runMissionInference("obj-choke", { missionId: REAL_MISSION, execute: () => "x" });
  // (d) non-inference deltas are UNAFFECTED (missionsAuthorized).
  rt.consumeAggregate("obj-choke", { missionsAuthorized: 1 });
  assert.equal(rt.aggregateAccounting("obj-choke").missionsAuthorized, 1);
});