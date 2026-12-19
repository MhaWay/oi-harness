// F-001 Tranche F — F-R07 (FINAL VALIDATION PHASE): FAULT INJECTION.
//
// Fail-closed witnesses: injected failures MUST produce EXPLICIT refusals /
// quarantines / interventions — NEVER a silent success, NEVER a blind
// replay, NEVER a smoothed outcome.
//
// WITNESS DISCLOSURE (transport_doubles: DISCLOSE): REAL primitives — the
// REAL DeviceEffectDurabilitySeam + the REAL Tranche B MissionJournal +
// the REAL atomicWrite settlement store + the REAL PresenceEventLog +
// the REAL GovernedDeviceRegistry + the REAL PairingStore. DOUBLING
// (declared, per witness): FI-1..FI-3/FI-5 construct the seam directly
// with deterministic audit/intervention sinks (the host-injection
// discipline the B-003 suites apply); FI-4 constructs the ambient seam
// with the REAL PresenceEventLog + the REAL GovernedDeviceRegistry over
// the REAL PairingStore, and declares the wake-feed control-plane port +
// the governed-completion port as programmable fault fixtures (the
// completion port THROWS on demand — the fault under test). NO
// platform-API doubles. A doubled surface is NEVER presented as
// real-device or real-platform validation (real_platform_validation:
// NOT_PERFORMED; development-phase witness).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MissionJournal, PairingStore, GrantsStore, Registry, PresenceEventLog } from "@o-harness/core";
import { DeviceEffectDurabilitySeam } from "../src/ordis-device-effect-durability.ts";
import type { DeviceEffectDurabilityOptions, DeviceEffectRecord } from "../src/ordis-device-effect-durability.ts";
import type { EffectVerifier } from "../src/core/b003-verification.ts";
import { stableHash, verifyRefDigest } from "@o-harness/core";
import type { VerificationRef } from "@o-harness/core";
import { DeviceAmbientPresenceSeam } from "../src/ordis-ambient-presence.ts";
import type { AmbientWakeRequestOutcome } from "../src/ordis-ambient-presence.ts";
import { GovernedDeviceRegistry } from "../src/ordis-device-surface.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-fr07-fi-")); tmps.push(d); return d; };
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

// ---------------------------------------------------------------------------
// rig helpers (the deterministic sinks; the DECLARED doubles per witness).
// ---------------------------------------------------------------------------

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
      if (o.evidence === null) return null;
      const ref = input.verifyRef;
      if (!ref) return null;
      return {
        missionId: input.missionId,
        dispatchKey: input.dispatchKey,
        capability: ref.capability,
        deviceId: ref.deviceId ?? o.deviceId,
        verifyRefDigest: verifyRefDigest(ref),
        state: o.evidence,
        semanticLevel: "device-effect-readback",
        evidenceSource: "declared-verifier-double-readback",
        observedAt: Date.now(),
        verifierId: o.verifierId,
        provenanceFingerprint: stableHash({ fp: o.verifierId }),
        detailHash: stableHash({ state: o.evidence, dispatchKey: input.dispatchKey }),
      } as never;
    },
  } as unknown as EffectVerifier;
}

function mkVerifyRefProvider(): (input: { callerDeviceId: string; targetDeviceId: string; capability?: string; method: string }) => VerificationRef {
  return () => ({ capability: "t1", deviceId: "dev-target", target: "dev-target" } as VerificationRef);
}

interface Rig {
  seam: DeviceEffectDurabilitySeam;
  dir: string;
  audits: Array<{ event: string; meta: Record<string, unknown> }>;
  interventions: Array<{ interventionId: string; kind: string; detail: string }>;
  close(): void;
}

function rig(dir: string, opts: {
  semantics?: (m: string) => string;
  journal?: boolean;
  journalDirName?: string;
  verifier?: EffectVerifier | null;
  verifyRefProvider?: ((input: { callerDeviceId: string; targetDeviceId: string; capability?: string; method: string }) => VerificationRef) | null;
} = {}): Rig {
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const interventions: Array<{ interventionId: string; kind: string; detail: string }> = [];
  const verifier = opts.verifier === undefined ? mkVerifierDouble({ verifierId: "v-fi", deviceId: "dev-target", capability: "t1", evidence: "applied" }) : opts.verifier;
  const o: DeviceEffectDurabilityOptions = {
    storeFile: join(dir, "device-effect-settlement.json"),
    semanticsOf: opts.semantics ?? ((m: string) => (m === "fs.read" ? "read_only" : "non_idempotent")),
    audit: (event, meta) => audits.push({ event, meta }),
    deliverIntervention: (request) => interventions.push({ interventionId: request.interventionId, kind: request.kind, detail: request.detail }),
    ...(opts.journal === false ? {} : { journalStateDir: join(dir, opts.journalDirName ?? "device-effect-journal") }),
    ...(verifier !== null && verifier !== undefined
      ? { verifierFor: (input: { targetDeviceId: string }) => (input.targetDeviceId === "dev-target" ? verifier! : undefined) }
      : {}),
    ...(opts.verifyRefProvider ? { verifyRefProvider: opts.verifyRefProvider } : { verifyRefProvider: mkVerifyRefProvider() }),
  };
  const seam = new DeviceEffectDurabilitySeam(o);
  return { seam, dir, audits, interventions, close: () => seam.close() };
}

function storeRecords(dir: string): DeviceEffectRecord[] {
  const file = join(dir, "device-effect-settlement.json");
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, "utf8")) as { records?: DeviceEffectRecord[] };
  return Array.isArray(j.records) ? j.records : [];
}

function foldJournal(dir: string, name = "device-effect-journal"): MissionJournal {
  const j = new MissionJournal(join(dir, name));
  j.open();
  return j;
}

const GATE = (capability: string) => ({ callerDeviceId: "dev-caller-fi", targetDeviceId: "dev-target", method: "device.tools.call", capability });

// ===========================================================================
// FI-1 — a crash BETWEEN the effect dispatch and its settlement: the
// recovery QUARANTINES the journal mission + raises an intervention; NO
// automatic resume; NO blind effect replay (the sweep NEVER dispatches).
// ===========================================================================

test("F-R07/FI-1: crash between dispatch and settlement => recovery QUARANTINES + intervenes (NO automatic resume, NO blind replay; the intent record is NEVER smoothed)", () => {
  const dir = tmp();
  // Phase 1: the NON-IDEMPOTENT effect passes the gate (the write-ahead
  // intent committed to the REAL journal). The transport NEVER concludes
  // (the crash): NO settle() call.
  const r1 = rig(dir);
  const g = r1.seam.gate(GATE("t1"));
  assert.equal(g.ok, true, "the gate admits the effect (the write-ahead intent committed): " + JSON.stringify(g));
  if (!g.ok) { r1.close(); return; }
  const dispatchKey = g.dispatchKey!;
  assert.equal(storeRecords(dir)[0].state, "intent_committed", "the write-ahead record is the in-flight intent");
  r1.close(); // the crash simulation: the graceful stop releases the journal.
  // Phase 2 (the restart): a NEW seam over the SAME store + journal.
  // The recovery sweep examines the INTERRUPTED record: the journal fold
  // proves NOTHING (the transport NEVER settled) => the verdict is UNKNOWN
  // => the mission is QUARANTINED + the intervention is raised.
  const r2 = rig(dir);
  const summary = r2.seam.recover({}); // NO reconcile hook => the fail-closed default.
  assert.equal(summary.checked, 1, "the sweep examined the ONE interrupted record");
  assert.equal(summary.interventionsRaised, 1, "the intervention is raised");
  assert.equal(summary.reconciledApplied, 0, "the interrupted effect is NEVER reconciled as applied (NO silent success)");
  assert.equal(summary.reconciledNotApplied, 0, "the interrupted effect is NEVER reconciled as not_applied (NO blind negative)");
  assert.equal(r2.interventions.length, 1, "exactly ONE operator-visible intervention");
  assert.equal(r2.interventions[0].kind, "launch_uncertain", "the intervention kind is launch_uncertain");
  assert.ok(r2.interventions[0].detail.includes("NO automatic resume"), "the intervention names the FORBIDDEN automatic resume explicitly");
  assert.ok(r2.interventions[0].detail.includes("NO blind effect replay"), "the intervention names the FORBIDDEN blind replay explicitly");
  // the record is NEVER smoothed (it stays the interrupted intent).
  const rec = storeRecords(dir).find((x) => x.dispatchKey === dispatchKey);
  assert.ok(rec);
  assert.equal(rec.state, "intent_committed", "the interrupted record SURVIVES (NEVER smoothed)");
  // the journal mission is QUARANTINED (the Tranche B quarantine).
  const quarantineAudits = r2.audits.filter((a) => a.event === "device.effect_quarantined" && a.meta.dispatchKey === dispatchKey);
  assert.equal(quarantineAudits.length, 1, "the quarantine is audited EXACTLY ONCE");
  r2.close();
  // the fold verification: the journal mission carries the quarantine.
  const j = foldJournal(dir);
  try {
    assert.equal(j.state(dispatchKey)!.status, "QUARANTINED", "the journal mission is QUARANTINED (effect_unknown)");
  } finally { j.close(); }
  // NO blind replay: the intent was committed EXACTLY ONCE (the sweep
  // NEVER re-dispatched the effect; recovery via legacy dispatch is
  // FORBIDDEN — the seam holds NO transport reference).
  const intentAudits = r2.audits.filter((a) => a.event === "device.effect_intent_committed" && a.meta.dispatchKey === dispatchKey);
  assert.equal(intentAudits.length, 0, "the restart sweep NEVER re-committed the intent (NO blind replay)");
});

// ===========================================================================
// FI-2 — a CORRUPT / UNREADABLE settlement store: the NON-IDEMPOTENT effect
// is REFUSED (fail closed); the recognition treats it as PERSISTED governed
// (a corrupt recognition can NEVER certify "never governed"); the recovery
// raises an intervention; the IDEMPOTENT effect stays retry-safe.
// ===========================================================================

test("F-R07/FI-2: a CORRUPT settlement store => the non-idempotent effect is REFUSED (fail closed) + the recognition treats it as PERSISTED governed (corrupt) + recovery intervenes; the idempotent effect stays retry-safe", () => {
  const dir = tmp();
  // the CORRUPTION: the store file carries garbage (an UNREADABLE shape).
  writeFileSync(join(dir, "device-effect-settlement.json"), "{ this is NOT a valid settlement store ]]] ", "utf8");
  const r = rig(dir);
  // (1) the NON-IDEMPOTENT effect: the replay state CANNOT be examined =>
  // REFUSED (fail closed; ZERO device effects — refused BEFORE any
  // transport invocation).
  const g = r.seam.gate(GATE("t1"));
  assert.equal(g.ok, false, "the non-idempotent effect is REFUSED under a corrupt store");
  assert.match(String((g as { reason?: string }).reason ?? ""), /UNREADABLE|CORRUPT/i);
  // (2) the recognition: a CORRUPT store FAILS CLOSED — persisted:true +
  // corrupt:true (it can NEVER certify "never governed"; the legacy
  // fallback is FORBIDDEN).
  const rec = r.seam.recognizePersistedGovernance();
  assert.equal(rec.persisted, true, "the corrupt recognition treats the install as PERSISTED governed (fail closed)");
  assert.equal(rec.corrupt, true, "the recognition reports the corruption EXPLICITLY");
  // (3) the recovery: the corrupt store produces an EXPLICIT error + an
  // intervention (NEVER a silent pass).
  const summary = r.seam.recover({});
  assert.equal(summary.errors.length, 1, "the recovery reports the corrupt-store error EXPLICITLY");
  assert.equal(summary.interventionsRaised, 1, "the recovery raises the intervention");
  assert.ok(r.interventions[0].detail.includes("CORRUPT/UNREADABLE"), "the intervention names the corruption");
  // (4) the IDEMPOTENT effect stays retry-safe (the best-effort record;
  // the persistence failure NEVER refuses it).
  const gi = r.seam.gate({ callerDeviceId: "dev-caller-fi", targetDeviceId: "dev-target", method: "fs.read" });
  assert.equal(gi.ok, true, "the idempotent effect stays admitted under a corrupt store (retry-safe)");
  assert.ok(r.audits.some((a) => a.event === "device.effect_record_best_effort_failed"), "the best-effort record failure is audited (never silent)");
  r.close();
});

// ===========================================================================
// FI-3 — an UNAVAILABLE mission journal: the NON-IDEMPOTENT effect is
// REFUSED (fail closed — no dispatch without a durable kernel intent); the
// write-ahead record stays a recovery target; the IDEMPOTENT effect is
// admitted (NO journal requirement); the recovery intervenes EVEN when the
// journal is unavailable (the intervention is NEVER silenced).
// ===========================================================================

test("F-R07/FI-3: an UNAVAILABLE journal => the non-idempotent effect is REFUSED (fail closed); the write-ahead record stays a recovery target; the idempotent effect is admitted; the recovery intervenes even with the journal down", () => {
  const dir = tmp();
  // the journal directory path is made UN-CREATABLE (an existing FILE at
  // its path): the MissionJournal open FAILS CLOSED.
  writeFileSync(join(dir, "device-effect-journal"), "not a directory", "utf8");
  const r = rig(dir);
  // (1) the NON-IDEMPOTENT effect: the journal write FAILED => the intent
  // is NOT durable => the dispatch is REFUSED (fail closed).
  const g = r.seam.gate(GATE("t1"));
  assert.equal(g.ok, false, "the non-idempotent effect is REFUSED when the journal is unavailable");
  assert.match(String((g as { reason?: string }).reason ?? ""), /journal/i);
  assert.ok(r.audits.some((a) => a.event === "device.effect_refused" && /journal/i.test(String(a.meta.reason ?? ""))), "the journal refusal is audited");
  // the write-ahead record PERSISTED before the journal write (the
  // conservative direction): it stays an explicit recovery target.
  const recs = storeRecords(dir);
  assert.equal(recs.length, 1, "the write-ahead record SURVIVES as a recovery target (never silently dropped)");
  assert.equal(recs[0].state, "intent_committed", "the record stays the in-flight intent (recovery target)");
  // (2) the IDEMPOTENT effect: NO journal requirement => ADMITTED
  // (retry-safe; the record is best-effort).
  const gi = r.seam.gate({ callerDeviceId: "dev-caller-fi", targetDeviceId: "dev-target", method: "fs.read" });
  assert.equal(gi.ok, true, "the idempotent effect is admitted with the journal down");
  r.close();
  // (3) the recovery: the journal is STILL unavailable => the fold proves
  // NOTHING => the verdict is UNKNOWN => the intervention is raised EVEN
  // with the journal down (the operator intervention is NEVER silenced by
  // a journal failure).
  const r2 = rig(dir);
  const summary = r2.seam.recover({});
  // BOTH records are recovery targets (the interrupted non-idempotent
  // intent + the best-effort idempotent record): the sweep examines BOTH.
  assert.equal(summary.checked, 2, "the recovery examined BOTH recovery-target records");
  assert.equal(summary.interventionsRaised, 2, "the interventions are raised EVEN with the journal unavailable (NEVER silenced)");
  assert.equal(r2.interventions[0].kind, "launch_uncertain", "the intervention kind is launch_uncertain");
  assert.equal(r2.interventions[1].kind, "launch_uncertain", "the second intervention kind is launch_uncertain");
  r2.close();
});

// ===========================================================================
// FI-4 — the ambient governed completion port THROWS (an unavailable /
// failing completion surface): the failure is EXPLICIT (audited;
// completion_exception); the wake feed outcome is NEVER smoothed (the
// wake stays where the pipeline left it; the EI-8 recovery owns it).
// ===========================================================================

test("F-R07/FI-4: a THROWING governed-completion port => the ambient completion failure is EXPLICIT (completion_exception; audited); the wake feed outcome is NEVER smoothed", async () => {
  const dir = tmp();
  // REAL primitives: the REAL PresenceEventLog + the REAL PairingStore +
  // the REAL GovernedDeviceRegistry. DECLARED doubles: the wake-feed
  // control-plane port (accepts) + the governed-completion port (THROWS —
  // the fault under test) + the watch resolver.
  const pairing = new PairingStore(join(dir, "pairing-store"));
  const code = pairing.createCode({ kind: "remote", scopes: ["read"] });
  const { device } = pairing.redeem(code.code, "fi4-dev");
  const registry = new Registry();
  const govRegistry = new GovernedDeviceRegistry({ pairing, registry, audit: () => { /* sink */ } });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "presence-events") });
  const wakeRequests: unknown[] = [];
  let completionCalls = 0;
  const seam = new DeviceAmbientPresenceSeam({
    eventLog,
    controlPlane: {
      requestWake: async (req) => { wakeRequests.push(req); return { accepted: true, reason: "fi4 double: accepted" } as AmbientWakeRequestOutcome; },
    },
    registry: govRegistry,
    audit: () => { /* sink asserted via the completion result */ },
    resolveAmbientWatch: () => "watch-fi4",
    governedCompletion: async () => {
      completionCalls += 1;
      // THE FAULT: the completion surface is UNAVAILABLE (throws).
      throw new Error("fi4 injected fault: the completion surface is unavailable");
    },
    now: () => Date.now(),
  });
  const result = await seam.ingest(
    { authDeviceId: device.id, authPrincipalId: device.id },
    { kind: "ambient.motion", occurrenceRef: "fi4-occ-1", payload: { note: "fi4" } },
  );
  // the event is durable + the wake feed ran (the EXISTING pipeline).
  assert.equal(result.status, "persisted", "the event is persisted");
  assert.ok(result.wake && result.wake.fed === true, "the wake feed ran");
  assert.ok(result.wake && result.wake.accepted === true, "the wake pipeline outcome is NOT smoothed (accepted stands)");
  assert.equal(wakeRequests.length, 1, "the wake feed delegated to the EXISTING control plane ONCE");
  // the completion port was invoked ONCE and its failure is EXPLICIT.
  assert.equal(completionCalls, 1, "the governed completion was attempted ONCE");
  assert.ok(result.completion, "the completion failure is REPORTED (never silent)");
  assert.equal(result.completion!.ok, false, "the completion failure is explicit (ok:false)");
  assert.equal(result.completion!.stage, "completion_exception", "the failure stage names the exception");
  assert.match(String(result.completion!.reason ?? ""), /governed completion failed|fi4 injected fault/i);
  // the failure is NEVER smoothed into the wake feed outcome (the two
  // surfaces stay DISTINCT: the wake feed stands; the completion failure
  // is reported separately — the EI-8 recovery owns the wake).
  assert.equal(result.wake!.accepted, true, "the wake feed outcome is UNTOUCHED by the completion failure");
  // a SECOND occurrence (a different reference) is NOT affected by the
  // first failure (no cross-occurrence contamination).
  const result2 = await seam.ingest(
    { authDeviceId: device.id, authPrincipalId: device.id },
    { kind: "ambient.motion", occurrenceRef: "fi4-occ-2", payload: { note: "fi4" } },
  );
  assert.equal(result2.status, "persisted", "the second occurrence is persisted");
  assert.equal(completionCalls, 2, "the completion was attempted for the second occurrence too");
  assert.ok(result2.completion && result2.completion.ok === false, "the second completion failure is explicit too");
});

// ===========================================================================
// FI-5 — a THROWING verifyRefProvider under a CONFIGURED verification
// surface: the gate FAILS CLOSED (the effect is NEVER dispatched; ZERO
// records persisted). OBSERVATION (reported, NOT fixed): the throwing
// provider surfaces as an UNSTRUCTURED throw from gate() (the direction
// stays fail-closed: zero dispatch, zero records).
// ===========================================================================

test("F-R07/FI-5: a THROWING verifyRefProvider under a configured verification surface => the gate FAILS CLOSED (zero records; zero dispatch)", () => {
  const dir = tmp();
  const r = rig(dir, {
    verifyRefProvider: (() => {
      throw new Error("fi5 injected fault: the verifyRef provider is unavailable");
    }) as never,
  });
  // the gate fails closed: the throw surfaces (the effect is NEVER
  // dispatched; the write-ahead record is NEVER committed — the provider
  // check PRECEDES the persistence).
  let threw = false;
  let gateResult: { ok: boolean; reason?: string } | undefined;
  try {
    gateResult = r.seam.gate(GATE("t1")) as { ok: boolean; reason?: string };
  } catch {
    threw = true;
  }
  assert.ok(threw || gateResult?.ok === false, "the gate FAILS CLOSED under a throwing verifyRef provider (throw or structured refusal)");
  // ZERO records persisted (the dispatch NEVER happened; the write-ahead
  // intent was NEVER committed).
  assert.equal(storeRecords(dir).length, 0, "ZERO records persisted under a throwing provider (fail closed)");
  // the IDEMPOTENT effect is UNAFFECTED (NO verification requirement).
  const gi = r.seam.gate({ callerDeviceId: "dev-caller-fi", targetDeviceId: "dev-target", method: "fs.read" });
  assert.equal(gi.ok, true, "the idempotent effect stays admitted (NO verification requirement)");
  r.close();
});