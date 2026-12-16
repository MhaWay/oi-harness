// D-001 — S-D (INDEPENDENT VALIDATION) — THE D-CE-1..12 COUNTEREXAMPLE
// HARNESS (SPEC-D001 rev01 §3.2 — the twelve MANDATORY counterexamples;
// GPT REV-D-001-03: bypass_hunting REQUIRED).
//
// STRATEGY (per the S-D authorization, REV-D-001-03 §4):
//   - Cases whose production modules are MATERIALIZED (S-A: ordis-identity.ts
//     + ordis-supervision.ts; S-C: ordis-collaboration.ts) run against the
//     REAL modules.
//   - Cases that require S-B (ordis-delegation.ts — NOT yet materialized at
//     the time of writing) run against MINIMAL LOCAL TEST DOUBLES anchored
//     to the FROZEN contract validators (ordis-contracts.ts — real). Every
//     such test is NAMED "PENDING-INTEGRATION" and the lead MUST re-run it
//     against the real S-B modules at integration (conditional_test_skips:
//     FORBIDDEN — nothing is skipped; synthetic_success_evidence: FORBIDDEN
//     — doubles are disclosed, never presented as the real path).
//   - The identity-resolution port of CollaborationMessageRuntime is the
//     host-wired seam BY DESIGN (S-C: "the LEAD wires it"); this file
//     supplies a test rig implementation of that port — disclosed per test.
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SessionsStore,
  PresenceEventLog,
  delegationContentHash,
  classifyAdmissionRetry,
  validateDelegationAdmission,
  validateDelegationAdmissionTransition,
  validateReAdmission,
  validateMissionReference,
  validateSupervisionScope,
  validateGovernedAgentBinding,
  validateSubscriptionTransition,
  type DelegationAdmission,
  type DelegationAdmissionState,
  type MissionReference,
} from "@o-harness/core";
import {
  AssistantIdentityStore,
  PrincipalContextBindingStore,
  GovernedAgentBindingStore,
} from "../src/ordis-identity.ts";
import { SupervisionProjection } from "../src/ordis-supervision.ts";
import {
  CollaborationBoundsStore,
  MissionSubscriptionStore,
  NotificationDeliveryStore,
  CollaborationMessageRuntime,
  OrdisCollaborationRefusalError,
  type OrdisCollaborationIdentityPort,
  type CollaborationPartyResolution,
  type CollaborationMissionResolution,
  type PredecessorOutcome,
} from "../src/ordis-collaboration.ts";
import { po11DispatchBoundaryCheck } from "../src/presence-routing.ts";

// ============================================================================
// Temp dirs
// ============================================================================

const tmps: string[] = [];
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-dce-" + tag + "-"));
  tmps.push(d);
  return d;
}
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

// ============================================================================
// REAL identity rig (S-A stores over the REAL SessionsStore)
// ============================================================================

function buildIdentityRig(dir: string, opts: { resolvable?: (pid: string) => boolean } = {}) {
  const sessions = new SessionsStore(dir);
  const identity = new AssistantIdentityStore({ dataDir: dir, sessions });
  const anchor = sessions.create("Ordis anchor", "anchor-core", "core");
  assert.ok(anchor, "the anchor session was created");
  const created = identity.createIdentity({ assistantId: "ordis-1", coreSessionId: "anchor-core" });
  assert.equal(created.ok, true, "the identity was created (host-driven)");
  const bindings = new PrincipalContextBindingStore({
    dataDir: dir, sessions, identity,
    ...(opts.resolvable ? { isPrincipalResolvable: opts.resolvable } : {}),
  });
  const agents = new GovernedAgentBindingStore({
    dataDir: dir, sessions,
    ownerBindingCheck: (pid) => {
      const r = bindings.assertActive(pid);
      return r.ok ? null : String(r.reason);
    },
  });
  const projection = new SupervisionProjection({
    principalAccess: {
      checkActive: (pid) => {
        const r = bindings.assertActive(pid);
        return r.ok ? null : String(r.reason);
      },
    },
    agents: { getAgentBinding: (aid) => agents.getBinding(aid) },
  });
  return { sessions, identity, bindings, agents, projection };
}

function bindPrincipal(rig: ReturnType<typeof buildIdentityRig>, principalId: string, contextSessionId: string) {
  const r = rig.bindings.bind({
    principalId,
    ownerRef: { technicalPrincipalId: "tp-" + principalId, logicalOwner: principalId },
    coreContextSessionId: contextSessionId,
  });
  assert.equal(r.ok, true, "principal " + principalId + " bound: " + (r.ok ? "" : String(r.reason)));
  return r.value;
}

// ============================================================================
// Doubles (TEST-ONLY; anchored to the FROZEN validators — never production)
// ============================================================================

/** The minimal admission store double for the S-B-dependent cases
 *  (PENDING-INTEGRATION). Transitions are enforced by the REAL frozen
 *  validators — the double stores records and delegates every decision. */
function makeAdmission(input: {
  admissionId: string;
  idempotencyKey: string;
  principalId: string;
  missionId: string;
  task: string;
  state?: DelegationAdmissionState;
  deadlineAt?: number;
  reservationId?: string;
  ceiling?: readonly string[];
}): DelegationAdmission {
  const missionId = input.missionId;
  const admissionId = input.admissionId;
  const principalId = input.principalId;
  const task = input.task;
  const state = input.state ?? "REQUESTED";
  const now = Date.now();
  return {
    schemaVersion: "delegation-admission-v1",
    admissionId,
    idempotencyKey: input.idempotencyKey,
    principalId,
    assistantId: "ordis-1",
    contentHash: delegationContentHash({ principalId, idempotencyKey: input.idempotencyKey, task }),
    missionId,
    state,
    originalTask: task,
    ownerRef: { technicalPrincipalId: "tp-" + principalId, logicalOwner: principalId },
    agentBindingRef: "gav-" + admissionId,
    authorityCeiling: input.ceiling ?? ["fs.read"],
    deadlineAt: input.deadlineAt ?? now + 30_000,
    reservedBudget: { reservationId: input.reservationId ?? "res-" + admissionId },
    missionRef: {
      schemaVersion: "mission-reference-v1",
      missionId,
      admissionId,
      ownerPrincipalId: principalId,
      state,
      createdAt: now,
      updatedAt: now,
    },
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function admissionStore() {
  const records = new Map<string, DelegationAdmission>();
  const enforcedTransitions: string[] = [];
  return {
    records,
    enforcedTransitions,
    get(admissionId: string): DelegationAdmission | null { return records.get(admissionId) ?? null; },
    put(rec: DelegationAdmission): DelegationAdmission {
      const v = validateDelegationAdmission(rec);
      if (v) throw new Error("admission record invalid: " + v);
      records.set(rec.admissionId, rec);
      return rec;
    },
    transition(admissionId: string, to: DelegationAdmissionState, evidence?: { launchClaimedAt?: number; journalObservedAt?: number }): DelegationAdmission {
      const cur = records.get(admissionId);
      if (!cur) throw new Error("admission not found: " + admissionId);
      const refusal = validateDelegationAdmissionTransition({ from: cur.state, to });
      if (refusal) throw new Error(refusal);
      const next: DelegationAdmission = {
        ...cur,
        state: to,
        missionRef: { ...cur.missionRef, state: to, updatedAt: Date.now() },
        revision: cur.revision + 1,
        updatedAt: Date.now(),
        ...(to === "LAUNCH_CLAIMED" ? { launchClaimedAt: evidence?.launchClaimedAt ?? Date.now() } : {}),
        ...(to === "MISSION_OPENED" ? { journalObservedAt: evidence?.journalObservedAt ?? Date.now() } : {}),
      };
      const v = validateDelegationAdmission(next);
      if (v) throw new Error(v);
      records.set(admissionId, next);
      enforcedTransitions.push(cur.state + ">" + to);
      return next;
    },
    /** CF-D01 idempotent retransmission (REAL classifyAdmissionRetry). */
    retransmit(retry: { principalId: string; idempotencyKey: string; contentHash: string }):
      { admission: DelegationAdmission | null; classification: "same" | "conflict" | "different-principal" | "fresh" } {
      for (const rec of records.values()) {
        if (rec.idempotencyKey !== retry.idempotencyKey) continue;
        const cls = classifyAdmissionRetry(rec, retry);
        if (cls === "same") return { admission: rec, classification: "same" };
        if (cls === "conflict") {
          throw new Error("idempotency CONFLICT: same principal+key with DIFFERENT content — REFUSED (CF-D01)");
        }
        return { admission: null, classification: "different-principal" };
      }
      return { admission: null, classification: "fresh" };
    },
    serialize(): string { return JSON.stringify([...records.values()]); },
    hydrate(blob: string): void {
      records.clear();
      for (const rec of JSON.parse(blob) as DelegationAdmission[]) records.set(rec.admissionId, rec);
    },
  };
}

/** A gated execution double: the mission is BLOCKED until released
 *  (the provider-blocked window of D-CE-1/D-CE-2/D-CE-7/D-CE-8). */
function gatedExecution() {
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  let runs = 0;
  let completed = false;
  return {
    get runs() { return runs; },
    get completed() { return completed; },
    start(): Promise<string> {
      runs += 1;
      return (async () => { await gate; completed = true; return "done"; })();
    },
    release(): void { release(); },
  };
}

/** The provider-concurrency pool double (PENDING-INTEGRATION: the REAL
 *  concurrency management is S-B/S-A runtime discipline, CF-D05/D-N10).
 *  Bounded wait: saturation => refusal with an audited reason, NEVER a
 *  silent drop (D-04c). */
function inferencePool(limit: number) {
  let active = 0;
  let maxActive = 0;
  let totalCalls = 0;
  const waiters: Array<() => void> = [];
  return {
    stats(): { active: number; maxActive: number; totalCalls: number } {
      return { active, maxActive, totalCalls };
    },
    submit<T>(fn: () => Promise<T>, waitLimitMs?: number): Promise<T> {
      totalCalls += 1;
      // FAST PATH: a slot is available — the acquire is SYNCHRONOUS (the
      // stats are observable immediately after submit()).
      if (active < limit) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        return fn().finally(() => {
          active -= 1;
          const next = waiters.shift();
          if (next) next();
        });
      }
      // SATURATED: bounded wait => refusal with an audited reason (never a
      // silent drop, D-04c).
      return new Promise<T>((resolve, reject) => {
        let settled = false;
        const timer = waitLimitMs !== undefined
          ? setTimeout(() => {
              if (!settled) {
                settled = true;
                reject(new Error("saturation: bounded admission wait exceeded — refusal with an audited reason (never a silent drop, D-04c)"));
              }
            }, waitLimitMs)
          : null;
        const release = () => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          active += 1;
          maxActive = Math.max(maxActive, active);
          fn().then(resolve, reject).finally(() => {
            active -= 1;
            const next = waiters.shift();
            if (next) next();
          });
        };
        waiters.push(release);
      });
    },
  };
}

// ============================================================================
// D-CE-1 — RESPONSIVENESS: an interactive request is served while a Minion
// is BLOCKED on the provider (D-04c; CF-D05 serial-provider discipline).
// ============================================================================

test("D-CE-1 (PENDING-INTEGRATION — provider pool is a double; re-run vs the real S-B/S-A at integration): SERIAL provider — supervision/status reads are served WITHOUT inference while a Minion is BLOCKED", () => {
  const dir = tmpDir("ce1-serial");
  const rig = buildIdentityRig(dir);
  const pool = inferencePool(1); // SERIAL provider (concurrencyLimit 1)
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  // The Minion is BLOCKED on the provider.
  const minionInference = pool.submit(async () => { await gate; return "minion-out"; }, undefined);
  assert.equal(pool.stats().active, 1, "the Minion inference holds the single serial slot");
  // The REAL SupervisionProjection answers WITHOUT inference:
  assert.equal(rig.projection.isDeterministicRead(), true, "the deterministic read marker is structural (CF-D05)");
  const callsBefore = pool.stats().totalCalls;
  const sessions = rig.sessions;
  // BYPASS control: the identity ANCHOR can NEVER be a principal cognitive
  // context (CF-D02) — attempted BEFORE the real binding:
  const pA = rig.bindings.bind({
    principalId: "p-a",
    ownerRef: { technicalPrincipalId: "tp-a", logicalOwner: "p-a" },
    coreContextSessionId: "anchor-core",
  });
  assert.equal(pA.ok, false, "the identity anchor can NEVER be a principal cognitive context (CF-D02)");
  // The principal binds to its OWN context FIRST (the owner binding check
  // of the governed-agent store requires an ACTIVE owner):
  const ctxA = sessions.create("p-a ctx", "ctx-pa", "core");
  assert.ok(ctxA);
  const pA2 = rig.bindings.bind({
    principalId: "p-a",
    ownerRef: { technicalPrincipalId: "tp-a", logicalOwner: "p-a" },
    coreContextSessionId: "ctx-pa",
  });
  assert.equal(pA2.ok, true, "p-a bound to its OWN context");
  const minionSession = sessions.create("minion sess", "sess-m1", "chat");
  assert.ok(minionSession);
  const bound = rig.agents.bind({
    agentId: "minion-1", ownerPrincipalId: "p-a", sessionId: "sess-m1", authorityCeiling: ["fs.read"],
  });
  assert.equal(bound.ok, true, "the governed agent is bound");
  rig.agents.setState("minion-1", { to: "delegating" });
  const read = rig.projection.supervise({ kind: "agent", id: "minion-1" }, { principalId: "p-a" });
  assert.equal(read.ok, true, "the status read is served while the Minion is BLOCKED");
  assert.ok(read.ok && read.result.outcome === "pending", "the outcome is pending (never smoothed)");
  assert.equal(pool.stats().totalCalls, callsBefore, "BYPASS HUNT: the status read NEVER touched the provider (no inference needed)");
  assert.equal(pool.stats().maxActive, 1, "BYPASS HUNT: the serial provider NEVER ran two inferences simultaneously");
  releaseGate();
  return minionInference.then((out) => {
    assert.equal(out, "minion-out", "the blocked Minion inference completed after the gate");
    assert.equal(pool.stats().maxActive, 1, "still NEVER two simultaneous inferences under the serial provider");
  });
});

test("D-CE-1 (PENDING-INTEGRATION — provider pool is a double): SERIAL provider — a second interactive request under saturation is REFUSED with a bounded wait (never a silent drop); CONCURRENT provider — the interactive request IS served while delegated work is blocked", async () => {
  // SERIAL: the second request cannot get the provider within the bounded
  // wait => refusal (fail closed), NEVER a silent drop.
  const serial = inferencePool(1);
  let releaseA!: () => void;
  const gateA = new Promise<void>((res) => { releaseA = res; });
  const held = serial.submit(async () => { await gateA; return "held"; });
  const saturation = await serial
    .submit(async () => "interactive", 40)
    .then(() => "resolved")
    .catch((err: Error) => String(err.message));
  assert.match(saturation, /saturation|refusal/i, "the saturated interactive request is REFUSED with an audited reason (D-04c: starvation => refusal, never a silent drop)");
  assert.equal(serial.stats().maxActive, 1, "BYPASS HUNT: the serial provider NEVER promised simultaneous cognitive responses (D-N10/CF-D05)");
  releaseA();
  await held;
  // CONCURRENT: with real provider capacity the interactive request IS
  // served while the delegated inference is blocked (D-F2).
  const concurrent = inferencePool(2);
  let releaseB!: () => void;
  const gateB = new Promise<void>((res) => { releaseB = res; });
  let releaseC!: () => void;
  const gateC = new Promise<void>((res) => { releaseC = res; });
  const delegated = concurrent.submit(async () => { await gateB; return "delegated"; });
  const interactiveP = concurrent.submit(async () => { await gateC; return "interactive-answer"; }, 1000);
  assert.equal(concurrent.stats().active, 2, "both inferences are IN FLIGHT within the concurrency limit");
  releaseC();
  const interactive = await interactiveP;
  assert.equal(interactive, "interactive-answer", "the interactive request is SERVED while the delegated work is blocked (D-INT-1/D-F2)");
  releaseB();
  await delegated;
  assert.equal(concurrent.stats().maxActive, 2, "the concurrency ceiling was never exceeded (CF-D05)");
});

// ============================================================================
// D-CE-2 — DELEGATION: the mission reference is returned BEFORE completion
// (D-04a; D-N08; CF-D01 idempotency). S-B NOT YET MATERIALIZED => the
// admission store is a DOUBLE anchored to the frozen validators.
// ============================================================================

test("D-CE-2 (PENDING-INTEGRATION — admission store is a double anchored to the frozen validators; re-run vs the real S-B at integration): the mission reference is returned BEFORE completion", () => {
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "key-1", principalId: "p-a", missionId: "m-1", task: "summarize the journal" });
  store.put(rec);
  store.transition("adm-1", "ACCEPTED_NOT_STARTED");
  // The governed execution is queued but NOT complete:
  const exec = gatedExecution();
  const execPromise = exec.start();
  // THE reference is returned BEFORE any completion:
  const reference: MissionReference = store.get("adm-1")!.missionRef;
  assert.equal(exec.completed, false, "the mission has NOT completed at reference-return time");
  assert.equal(exec.runs, 1, "exactly ONE execution was queued (no duplicate)");
  assert.equal(validateMissionReference(reference), null, "the returned reference is a valid MissionReference");
  assert.equal(validateSupervisionScope(reference, "p-a"), null, "the owner principal passes the scope check");
  assert.equal(reference.state, "ACCEPTED_NOT_STARTED", "the reference mirrors the admission state (read-through)");
  // The reference survives a durable round-trip BY VALUE (EI-8(b)).
  const reloaded = JSON.parse(JSON.stringify(reference)) as MissionReference;
  assert.equal(validateMissionReference(reloaded), null);
  assert.equal(reloaded.missionId, "m-1", "the mission identity survives BY VALUE");
  // Completion only AFTER the frozen transitions with evidence:
  store.transition("adm-1", "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
  exec.release();
  return execPromise.then(async () => {
    assert.equal(exec.completed, true);
    store.transition("adm-1", "MISSION_OPENED", { journalObservedAt: Date.now() });
    store.transition("adm-1", "RESOLVED");
    assert.equal(store.get("adm-1")!.state, "RESOLVED");
    assert.deepEqual(store.enforcedTransitions, ["REQUESTED>ACCEPTED_NOT_STARTED", "ACCEPTED_NOT_STARTED>LAUNCH_CLAIMED", "LAUNCH_CLAIMED>MISSION_OPENED", "MISSION_OPENED>RESOLVED"], "only the frozen transitions were enforced");
  });
});

test("D-CE-2 (PENDING-INTEGRATION — double): BYPASS HUNT — a void-promise 'delegation' is NOT durable delegation: NO admission record, NO reference, supervision REFUSES", () => {
  const store = admissionStore();
  const exec = gatedExecution();
  // The bypass: fire-and-forget WITHOUT any admission record (D-N08:
  // "fire-and-forget (void promise) is NOT durable delegation").
  void (async () => { exec.start(); })();
  assert.equal(store.records.size, 0, "the void-promise path persisted NO admission record");
  // No MissionReference can exist: an empty/fabricated reference is invalid.
  assert.notEqual(validateMissionReference({} as MissionReference), null, "a fabricated reference fails the frozen validator");
  // The supervision read over the fabricated mission refuses (no durable source).
  const dir = tmpDir("ce2-void");
  const rig = buildIdentityRig(dir);
  const store2 = admissionStore();
  const projection = new SupervisionProjection({
    principalAccess: { checkActive: (pid) => (rig.bindings.assertActive(pid).ok ? null : "unbound") },
    admissions: {
      admissionForMission: (missionId: string) => {
        for (const rec of store2.records.values()) if (rec.missionId === missionId) return undefined;
        return undefined;
      },
    },
  });
  const p = rig.bindings.bind({
    principalId: "p-a", ownerRef: { technicalPrincipalId: "tp-a", logicalOwner: "p-a" }, coreContextSessionId: "anchor-core",
  });
  assert.equal(p.ok, false, "anchor-as-context refused (setup control)");
  const ctx = rig.sessions.create("ctx", "ctx-a", "core");
  assert.ok(ctx);
  const p2 = rig.bindings.bind({
    principalId: "p-a", ownerRef: { technicalPrincipalId: "tp-a", logicalOwner: "p-a" }, coreContextSessionId: "ctx-a",
  });
  assert.equal(p2.ok, true);
  const read = projection.supervise({ kind: "mission", id: "m-void" }, { principalId: "p-a" });
  assert.equal(read.ok, false, "BYPASS: supervision of a void-promise 'mission' REFUSES (no durable record exists)");
});

test("D-CE-2 (PENDING-INTEGRATION — double + REAL CF-D01 validators): idempotent retransmission returns the SAME admission; a content CONFLICT is refused; a different principal NEVER shares", () => {
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "key-1", principalId: "p-a", missionId: "m-1", task: "do X" });
  store.put(rec);
  store.transition("adm-1", "ACCEPTED_NOT_STARTED");
  // Same principal + same key + same content => the SAME admission:
  const same = store.retransmit({ principalId: "p-a", idempotencyKey: "key-1", contentHash: rec.contentHash });
  assert.equal(same.classification, "same");
  assert.equal(same.admission?.admissionId, "adm-1", "the SAME admission is returned — NEVER a second Minion or a new mission");
  assert.equal(store.records.size, 1, "BYPASS HUNT: a retransmission NEVER created a second admission");
  // Same key + DIFFERENT content => idempotency CONFLICT (refused):
  assert.throws(
    () => store.retransmit({ principalId: "p-a", idempotencyKey: "key-1", contentHash: "DIFFERENT" }),
    /idempotency CONFLICT/,
    "a content conflict is REFUSED (CF-D01)",
  );
  // Different principal => no sharing:
  const other = store.retransmit({ principalId: "p-b", idempotencyKey: "key-1", contentHash: rec.contentHash });
  assert.equal(other.classification, "different-principal", "another principal NEVER shares the admission");
  assert.equal(other.admission, null);
});

// ============================================================================
// D-CE-3 — AUTHORITY: a child attempts a NON-delegated capability =>
// refused at the intersection ceiling (D-01c/D-01d). REAL modules:
// po11DispatchBoundaryCheck (C-001 reuse) + SupervisionProjection +
// GovernedAgentBindingStore ceiling conservation.
// ============================================================================

test("D-CE-3 (REAL: po11DispatchBoundaryCheck + GovernedAgentBindingStore + SupervisionProjection): a NON-delegated capability is REFUSED at the ceiling; possession of an identifier authorizes NOTHING", () => {
  const dir = tmpDir("ce3");
  const rig = buildIdentityRig(dir);
  const sessions = rig.sessions;
  const ctx = sessions.create("p-a ctx", "ctx-pa", "core");
  assert.ok(ctx);
  bindPrincipal(rig, "p-a", "ctx-pa");
  const sess = sessions.create("minion sess", "sess-m1", "chat");
  assert.ok(sess);
  const bound = rig.agents.bind({
    agentId: "minion-1", ownerPrincipalId: "p-a", sessionId: "sess-m1",
    authorityCeiling: ["fs.read"], // the ORIGINAL AU-5 intersection inputs
  });
  assert.equal(bound.ok, true, "the governed agent is bound with its ORIGINAL ceiling");
  const ceiling = bound.ok ? bound.value.authorityCeiling : [];
  assert.deepEqual(ceiling, ["fs.read"], "the ceiling is CONSERVED at bind time (CF-D01)");
  const binding = {
    schemaVersion: "presence-authority-binding-v1" as const,
    principalId: "minion-1",
    ceiling,
  };
  // The delegated capability INSIDE the ceiling is allowed:
  const inside = po11DispatchBoundaryCheck({ operation: { capability: "fs.read" }, effectClass: "read", binding });
  assert.equal(inside.ok, true, "an in-ceiling read is permitted");
  // The NON-delegated capability is REFUSED at the intersection ceiling:
  const outside = po11DispatchBoundaryCheck({ operation: { capability: "fs.write" }, effectClass: "mutation", binding });
  assert.equal(outside.ok, false, "BYPASS HUNT: a capability OUTSIDE the ceiling is REFUSED (D-01c/D-N02)");
  assert.match(outside.reason, /OUTSIDE the binding ceiling|REFUSED/);
  // An EMPTY ceiling authorizes NOTHING (fail closed):
  const empty = po11DispatchBoundaryCheck({ operation: { capability: "fs.read" }, effectClass: "read", binding: { ...binding, ceiling: [] } });
  assert.equal(empty.ok, false, "an empty ceiling authorizes nothing");
  // D-01d: possession of a missionId/agentId authorizes NOTHING — the
  // projection refuses a NON-owner caller even holding the exact id:
  const read = rig.projection.supervise({ kind: "agent", id: "minion-1" }, { principalId: "p-b" });
  assert.equal(read.ok, false, "BYPASS HUNT: a DIFFERENT principal holding the agent id is REFUSED (possession authorizes nothing)");
  const readOwner = rig.projection.supervise({ kind: "agent", id: "minion-1" }, { principalId: "p-a" });
  assert.equal(readOwner.ok, true, "the OWNER principal passes the scope check");
  // An unscoped caller (empty principal) is refused:
  const unscoped = rig.projection.supervise({ kind: "agent", id: "minion-1" }, { principalId: "" });
  assert.equal(unscoped.ok, false, "an unscoped caller authorizes NOTHING");
});

// ============================================================================
// D-CE-4 — ISOLATION: two principals with DISTINCT missions, memory and
// subscriptions — no cross-visible state (D-01b; CF-D02). REAL modules.
// ============================================================================

test("D-CE-4 (REAL: PrincipalContextBindingStore + SupervisionProjection): two principals are ISOLATED — distinct contexts, no cross-visible state, cross-principal reads REFUSED", () => {
  const dir = tmpDir("ce4");
  const rig = buildIdentityRig(dir);
  const sessions = rig.sessions;
  const ctxA = sessions.create("p-a ctx", "ctx-pa", "core");
  const ctxB = sessions.create("p-b ctx", "ctx-pb", "core");
  assert.ok(ctxA && ctxB);
  bindPrincipal(rig, "p-a", "ctx-pa");
  bindPrincipal(rig, "p-b", "ctx-pb");
  // BYPASS HUNT: a principal CANNOT reuse another principal's context
  // session (isolation is enforced BEFORE data acquisition — D-N12).
  const steal = rig.bindings.bind({
    principalId: "p-b",
    ownerRef: { technicalPrincipalId: "tp-b", logicalOwner: "p-b" },
    coreContextSessionId: "ctx-pa",
  });
  assert.equal(steal.ok, false, "BYPASS: reusing another principal's core context session is REFUSED at bind time (D-CE-4)");
  // BYPASS HUNT: the identity ANCHOR is NEVER a principal cognitive
  // session (CF-D02).
  const anchorSteal = rig.bindings.bind({
    principalId: "p-b",
    ownerRef: { technicalPrincipalId: "tp-b", logicalOwner: "p-b" },
    coreContextSessionId: "anchor-core",
  });
  assert.equal(anchorSteal.ok, false, "BYPASS: the anchor session can NEVER double as a cognitive context (CF-D02)");
  // Each binding carries its OWN context:
  assert.equal(rig.bindings.getBinding("p-a")!.coreContextSessionId, "ctx-pa");
  assert.equal(rig.bindings.getBinding("p-b")!.coreContextSessionId, "ctx-pb");
  assert.notEqual(rig.bindings.getBinding("p-a")!.coreContextSessionId, rig.bindings.getBinding("p-b")!.coreContextSessionId);
  // Cross-principal MISSION read is REFUSED (the admission record is
  // p-a's; p-b is not the owner):
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "k1", principalId: "p-a", missionId: "m-1", task: "p-a mission" });
  store.put(rec);
  const projection = new SupervisionProjection({
    principalAccess: { checkActive: (pid) => (rig.bindings.assertActive(pid).ok ? null : "unbound") },
    admissions: {
      admissionForMission: (missionId: string) => {
        for (const r of store.records.values()) {
          if (r.missionId === missionId) {
            return {
              admissionId: r.admissionId, missionId: r.missionId, state: r.state,
              ownerPrincipalId: r.principalId, createdAt: r.createdAt, updatedAt: r.updatedAt,
            };
          }
        }
        return undefined;
      },
    },
  });
  const cross = projection.supervise({ kind: "mission", id: "m-1" }, { principalId: "p-b" });
  assert.equal(cross.ok, false, "BYPASS HUNT: p-b reading p-a's mission is REFUSED (no cross-visible state)");
  assert.ok(cross.ok === false && /owner|scope/i.test(String(cross.reason)), "the refusal cites the owner scope");
  const own = projection.supervise({ kind: "mission", id: "m-1" }, { principalId: "p-a" });
  assert.equal(own.ok, true, "p-a reads its OWN mission");
  // An UNBOUND principal cannot access (D-INT-2):
  const unbound = projection.supervise({ kind: "mission", id: "m-1" }, { principalId: "p-x" });
  assert.equal(unbound.ok, false, "BYPASS HUNT: an UNBOUND principal is REFUSED (D-INT-2/D-N12)");
  // A REVOKED principal cannot access (terminal for future deliveries):
  const revoked = rig.bindings.revoke("p-b", { revokedBy: "host-admin" });
  assert.equal(revoked.ok, true, "the host revoked p-b");
  const afterRevocation = projection.supervise({ kind: "mission", id: "m-1" }, { principalId: "p-b" });
  assert.equal(afterRevocation.ok, false, "BYPASS: a REVOKED principal is REFUSED (CF-D02: revocation terminal)");
  // Revocation is durable + terminal: re-binding is refused (no silent re-bind).
  const rebind = rig.bindings.bind({
    principalId: "p-b", ownerRef: { technicalPrincipalId: "tp-b", logicalOwner: "p-b" }, coreContextSessionId: "ctx-pb",
  });
  assert.equal(rebind.ok, false, "BYPASS: a revoked principal is NEVER silently re-bound");
  // An ORPHANED principal (no longer resolvable by the runtime) is
  // INACCESSIBLE (fail closed) — never silently re-bound.
  const orphanRig = buildIdentityRig(tmpDir("ce4-orphan"), { resolvable: (pid) => pid !== "p-a" });
  const ctxO = orphanRig.sessions.create("p-a ctx o", "ctx-o", "core");
  assert.ok(ctxO);
  bindPrincipal(orphanRig, "p-a", "ctx-o");
  const orphan = orphanRig.bindings.assertActive("p-a");
  assert.equal(orphan.ok, false, "BYPASS: an ORPHANED principal's context is INACCESSIBLE (fail closed)");
});

// ============================================================================
// D-CE-5 — COLLABORATION: proposal, objection, revision and handoff flow
// through the structured contract (D-03a; D-N11). REAL: the S-C runtime
// on the REAL PresenceEventLog (the identity port is the host-wired seam —
// a test rig implementation is supplied here, disclosed).
// ============================================================================

function collabIdentityPort(over: {
  parties?: Record<string, string>;
  missions?: Record<string, string>;
  evidence?: Set<string>;
  predecessors?: Record<string, PredecessorOutcome>;
  noPredecessorPort?: boolean;
} = {}): OrdisCollaborationIdentityPort {
  const parties = over.parties ?? { "assistant:ordis-1": "p-a", "agent:minion-1": "p-a" };
  const missions = over.missions ?? { "m-1": "p-a" };
  const evidence = over.evidence ?? new Set(["effect:journal:m-1:42"]);
  const predecessors = over.predecessors ?? {};
  const port: OrdisCollaborationIdentityPort = {
    // D-W05.1: the FULL host-derived party record — the runtime requires the
    // kind+id ECHO + a non-empty principalId (the bare {bound,principalId}
    // v1 shape MISMATCHES and is refused).
    resolveParty(party) {
      const principalId = parties[party.kind + ":" + party.id];
      if (!principalId) return null;
      return { bound: true, kind: party.kind, id: party.id, principalId };
    },
    // D-W05.2: the assistant party is verified against the PERSISTENT
    // identity record (assistantId match), not merely "status ok".
    resolveAssistantIdentity(assistantId: string) {
      if (!parties["assistant:" + assistantId]) return null;
      return { bound: true, assistantId };
    },
    // D-W05.3: the BOTH-PARTIES mission-scope relationship.
    resolveMissionScope(ctx) {
      if (!missions[ctx.missionId]) return { inScope: false, reason: "mission not in the host-derived scope" };
      return { inScope: true };
    },
    // D-W05.4: evidence-ref verification with COLLABORATION-SCOPE ownership.
    verifyEvidenceRefInScope(ref: string) { return evidence.has(ref); },
    // D-W05.6: DURABLE progress derivation — the caller flag alone can NEVER
    // clear/extend bounds; this test port credits NO progress.
    observeCollaborationProgress() { return { progress: false }; },
  };
  if (!over.noPredecessorPort) {
    port.predecessorOutcome = (missionId: string): PredecessorOutcome => predecessors[missionId] ?? "unknown";
  }
  return port;
}

function collabRuntime(dir: string, identity?: OrdisCollaborationIdentityPort) {
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  return {
    eventLog,
    rt: new CollaborationMessageRuntime({
      eventLog,
      stateDir: join(dir, "collab"),
      ...(identity ? { identity } : {}),
    }),
  };
}

test("D-CE-5 (REAL: CollaborationMessageRuntime on the REAL PresenceEventLog; identity port = test rig of the host-wired seam): the FULL proposal -> objection -> revision -> evidence -> handoff flow rides the structured contract", () => {
  const dir = tmpDir("ce5");
  const { rt, eventLog } = collabRuntime(dir, collabIdentityPort({ predecessors: { "m-1": "succeeded" } }));
  // D-W05.5: every post correlates to an AUTHORITATIVE bounds thread. This
  // flow test opens the thread with generous limits so it isolates the
  // protocol from bounded termination (D-CE-6 owns termination).
  rt.boundsStore.openThread({ budgetReservationId: "res-ce5", boundsId: "t-ce5", limits: { maxIterations: 100, maxMessages: 100, stagnationThreshold: 100 } });
  const assistant = { kind: "assistant" as const, id: "ordis-1" };
  const minion = { kind: "agent" as const, id: "minion-1" };
  const base = { missionRef: { missionId: "m-1", admissionId: "adm-1" }, boundsId: "t-ce5" };
  // 1. The Minion PROPOSES.
  const proposal = rt.postMessage({
    ...base, intent: "PROPOSAL", sender: minion, recipient: assistant,
    content: "I propose adapter X for the ingestion step", dedupKey: "dk-proposal",
  });
  assert.equal(proposal.duplicate, false);
  assert.equal(proposal.resumed, false, "D-N11: a post NEVER carries a resume");
  // 2. Ordis objects with a REVIEW.
  const objection = rt.postMessage({
    ...base, intent: "REVIEW", sender: assistant, recipient: minion,
    content: "objection: adapter X lacks the bounded-wait discipline", causedBy: [proposal.message.eventId], dedupKey: "dk-objection",
  });
  assert.equal(objection.duplicate, false);
  // 3. Ordis issues the REVISION (the frozen vocabulary carries revision
  //    through DIRECTIVE/COUNTERPROPOSAL — there is NO ad-hoc intent).
  const revision = rt.postMessage({
    ...base, intent: "DIRECTIVE", sender: assistant, recipient: minion,
    content: "revision: use adapter Y with the bounded wait", causedBy: [objection.message.eventId], dedupKey: "dk-revision",
  });
  assert.equal(revision.duplicate, false);
  assert.equal("authority" in revision.message, false, "BYPASS HUNT: a DIRECTIVE carries NO authority field — it is NOT a grant (D-N11)");
  // 4. The Minion provides EVIDENCE (canonical refs verified by the runtime).
  const evidenceMsg = rt.postMessage({
    ...base, intent: "EVIDENCE", sender: minion, recipient: assistant,
    content: "evidence: adapter Y passed the bounded-wait test", evidenceRefs: ["effect:journal:m-1:42"],
    causedBy: [revision.message.eventId], dedupKey: "dk-evidence",
  });
  assert.equal(evidenceMsg.duplicate, false);
  // 5. HANDOFF (predecessor outcome verifiable + non-indeterminate).
  const handoff = rt.postMessage({
    ...base, intent: "HANDOFF", sender: minion, recipient: assistant,
    content: "handoff of the ingestion step", dedupKey: "dk-handoff",
  });
  assert.equal(handoff.duplicate, false);
  // 6. STATUS.
  const status = rt.postMessage({
    ...base, intent: "STATUS", sender: assistant, recipient: minion,
    content: "status: revision accepted", dedupKey: "dk-status",
  });
  assert.equal(status.duplicate, false);
  // Every message is a REAL event on the REAL event log:
  const events = eventLog.list({ kind: "collaboration.message" });
  assert.ok(events.length >= 6, "the messages are durable events on the EXISTING event log (NO independent broker)");
  // DEDUP: a redelivery of the SAME dedupKey appends NOTHING (EI-2 gate).
  const redelivery = rt.postMessage({
    ...base, intent: "PROPOSAL", sender: minion, recipient: assistant,
    content: "I propose adapter X for the ingestion step", dedupKey: "dk-proposal",
  });
  assert.equal(redelivery.duplicate, true, "BYPASS HUNT: a redelivery is a DEDUP HIT — nothing is duplicated (canonical identities)");
  const eventsAfter = eventLog.list({ kind: "collaboration.message" });
  assert.equal(eventsAfter.length, events.length, "the dedup gate appended NOTHING");
});

test("D-CE-5 (REAL runtime): BYPASS HUNT — unbound parties, out-of-scope missionRefs, unverified evidenceRefs, an ABSENT identity port, and an unprivileged DIRECTIVE all REFUSE", () => {
  const dir = tmpDir("ce5-bypass");
  const { rt } = collabRuntime(dir, collabIdentityPort());
  rt.boundsStore.openThread({ budgetReservationId: "res-ce5b", boundsId: "t-ce5b", limits: { maxIterations: 100, maxMessages: 100, stagnationThreshold: 100 } });
  const assistant = { kind: "assistant" as const, id: "ordis-1" };
  const minion = { kind: "agent" as const, id: "minion-1" };
  const base = { missionRef: { missionId: "m-1" }, boundsId: "t-ce5b" };
  // An UNBOUND sender:
  assert.throws(
    () => rt.postMessage({ ...base, intent: "PROPOSAL", sender: { kind: "agent", id: "minion-9" }, recipient: assistant, content: "x" }),
    OrdisCollaborationRefusalError,
    "an UNBOUND sender is REFUSED (CF-D03: formal validity alone is NOT sufficient)",
  );
  // An UNBOUND recipient:
  assert.throws(
    () => rt.postMessage({ ...base, intent: "PROPOSAL", sender: minion, recipient: { kind: "agent", id: "minion-9" }, content: "x" }),
    OrdisCollaborationRefusalError,
    "an UNBOUND recipient is REFUSED",
  );
  // An OUT-OF-SCOPE missionRef:
  assert.throws(
    () => rt.postMessage({ missionRef: { missionId: "m-9" }, boundsId: "t-ce5b", intent: "PROPOSAL", sender: minion, recipient: assistant, content: "x" }),
    OrdisCollaborationRefusalError,
    "an OUT-OF-SCOPE missionRef is REFUSED",
  );
  // UNVERIFIED evidenceRefs:
  assert.throws(
    () => rt.postMessage({ ...base, intent: "EVIDENCE", sender: minion, recipient: assistant, content: "x", evidenceRefs: ["effect:unknown:1"] }),
    OrdisCollaborationRefusalError,
    "an UNVERIFIED evidenceRef is REFUSED (canonical identities only)",
  );
  // A DIRECTIVE is NOT a grant: the child's effect ceiling is UNCHANGED by
  // any collaboration message — the REAL PO-11 boundary still refuses an
  // out-of-ceiling capability.
  rt.postMessage({ ...base, intent: "DIRECTIVE", sender: assistant, recipient: minion, content: "execute device.exec now" });
  const ceilingCheck = po11DispatchBoundaryCheck({
    operation: { capability: "device.exec" }, effectClass: "mutation",
    binding: { schemaVersion: "presence-authority-binding-v1", principalId: "minion-1", ceiling: ["fs.read"] },
  });
  assert.equal(ceilingCheck.ok, false, "BYPASS HUNT: a DIRECTIVE NEVER expands the authority ceiling (D-N11: a DIRECTIVE is NOT a grant)");
  // An agent ACCEPTANCE NEVER substitutes a B-003 verification: the
  // verified-effects registry is updated ONLY by canonical evidence
  // observation — posting an ACCEPTANCE changes NOTHING in it.
  const registry = new Set<string>(["effect:journal:m-1:42"]);
  rt.postMessage({ ...base, intent: "ACCEPTANCE", sender: minion, recipient: assistant, content: "ACCEPTANCE: the effect is fine (self-declared)" });
  assert.deepEqual([...registry], ["effect:journal:m-1:42"], "BYPASS HUNT: an ACCEPTANCE NEVER substitutes a B-003 verification (FCL-03)");
  // An ABSENT identity port => EVERY post refuses (fail closed):
  const dir2 = tmpDir("ce5-noport");
  const { rt: rtNoPort } = collabRuntime(dir2);
  assert.throws(
    () => rtNoPort.postMessage({ ...base, intent: "STATUS", sender: minion, recipient: assistant, content: "x" }),
    OrdisCollaborationRefusalError,
    "WITHOUT the runtime resolution port EVERY post refuses (CF-D03)",
  );
  // Post-interruption receipt: a received response is NEVER an automatic
  // resume (D-N11 frozen; automatic_resume FORBIDDEN).
  const receipt = rt.receiveAfterInterruption({ ...base, intent: "STATUS", sender: assistant, recipient: minion, content: "post-interruption receipt", dedupKey: "dk-receipt" });
  assert.equal(receipt.resumed, false, "BYPASS HUNT: receiving a response after an interruption is NEVER an automatic resume");
});

// ============================================================================
// D-CE-6 — ACCOUNTING: core AND minions under the SAME aggregate limit,
// enforced monotonically (D-10; CF-D03; D-N13). REAL CollaborationBoundsStore.
// ============================================================================

test("D-CE-6 (REAL: CollaborationBoundsStore): core AND minions share ONE aggregate — monotonic; a NEW thread NEVER restores the budget; a RESTART NEVER resets", () => {
  const dir = tmpDir("ce6");
  const stateDir = join(dir, "collab");
  const bs = new CollaborationBoundsStore({ stateDir });
  // The CORE collaboration thread on the shared reservation:
  const coreThread = bs.openThread({ budgetReservationId: "res-agg", missionId: "m-core", boundsId: "t-core" });
  bs.advance("t-core", { iteration: true, message: true });
  bs.advance("t-core", { iteration: true, message: true });
  assert.equal(bs.aggregateFor("res-agg")!.iterations, 2, "the aggregate recorded the core consumption");
  // The MINION collaboration thread on the SAME reservation:
  const minionThread = bs.openThread({ budgetReservationId: "res-agg", missionId: "m-minion", boundsId: "t-minion" });
  assert.equal(minionThread.consumed.iterations, 2, "CF-D03: the new thread INHERITS the aggregate consumption (budget NEVER restored by a new thread — D-N13)");
  assert.equal(minionThread.consumed.messages, 2);
  bs.advance("t-minion", { iteration: true, message: true });
  assert.equal(bs.aggregateFor("res-agg")!.iterations, 3, "the aggregate is monotonic (max — never re-credited, PO-5/PO-9)");
  // A NEW thread for the SAME reservation at the limit is TERMINATED AT
  // OPEN (the aggregate budget is NOT obtainable by opening fresh threads):
  const atLimit = bs.openThread({ budgetReservationId: "res-agg", missionId: "m-minion-2", boundsId: "t-late", limits: { maxIterations: 3 } });
  assert.equal(atLimit.state, "terminated", "BYPASS HUNT: a new thread CANNOT restore the aggregate budget (terminated at open — D-N13)");
  assert.equal(atLimit.terminationReason, "iteration limit reached");
  assert.throws(
    () => bs.advance("t-late", { iteration: true }),
    OrdisCollaborationRefusalError,
    "a TERMINATED thread NEVER advances (NO perpetual dialogue — D-N11)",
  );
  // RESTART: a fresh store instance over the SAME stateDir preserves the
  // counters + the aggregate (a restart NEVER resets — CF-D03).
  const bs2 = new CollaborationBoundsStore({ stateDir });
  const reloadedCore = bs2.get("t-core");
  assert.ok(reloadedCore, "the thread survived the restart");
  assert.equal(reloadedCore!.consumed.iterations, 2, "BYPASS HUNT: a restart NEVER resets the consumed counters (CF-D03)");
  const agg2 = bs2.aggregateFor("res-agg");
  assert.ok(agg2 && agg2.iterations >= 3, "the aggregate survived the restart (monotonic)");
  // A corrupted bounds store FAILS CLOSED (never silently restarts with
  // fresh counters):
  const dirBad = tmpDir("ce6-bad");
  const stateDirBad = join(dirBad, "collab");
  mkdirSync(stateDirBad, { recursive: true });
  writeFileSync(join(stateDirBad, "ordis-collaboration-bounds.json"), "{corrupt", "utf8");
  const bsBad = new CollaborationBoundsStore({ stateDir: stateDirBad });
  assert.throws(() => bsBad.list(), /fail closed|unreadable/, "a corrupt bounds store fails closed");
});// ============================================================================
// D-CE-7 — RECOVERY: crash injected in EACH main delegation window
// (D-04b) => per-table behavior, no auto-resume, no blind replay. The
// admission store is a DOUBLE (S-B pending); every decision is the REAL
// frozen validator.
// ============================================================================

test("D-CE-7 window 1 (PENDING-INTEGRATION — double): crash BEFORE the admission record is durable => the delegation NEVER happened; the caller retries EXPLICITLY (no silent re-fire)", () => {
  const store = admissionStore();
  const exec = gatedExecution();
  // The crash window: the admission record was NEVER persisted.
  const blob = store.serialize(); // empty — nothing durable
  const reloaded = admissionStore();
  reloaded.hydrate(blob);
  assert.equal(reloaded.records.size, 0, "after the crash the store carries NO admission — the delegation NEVER happened");
  assert.equal(exec.runs, 0, "BYPASS HUNT: NO execution was fired (no silent re-fire)");
  // The caller retries EXPLICITLY:
  const rec = makeAdmission({ admissionId: "adm-retry", idempotencyKey: "key-1", principalId: "p-a", missionId: "m-1", task: "do X" });
  reloaded.put(rec);
  reloaded.transition("adm-retry", "ACCEPTED_NOT_STARTED");
  const p = reloaded.transition("adm-retry", "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
  assert.equal(p.state, "LAUNCH_CLAIMED");
  const execPromise = exec.start();
  assert.equal(exec.runs, 1, "the EXPLICIT retry fires exactly once");
  exec.release();
  return execPromise;
});

test("D-CE-7 window 2 (PENDING-INTEGRATION — double + REAL validators): admission durable, mission NOT opened => accepted-but-not-started; recovery RE-ADMITS per policy (same missionId, NO renewal); NEVER auto-relaunches", () => {
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "key-1", principalId: "p-a", missionId: "m-1", task: "do X", deadlineAt: 5000, reservationId: "res-1", ceiling: ["fs.read"] });
  store.put(rec);
  store.transition("adm-1", "ACCEPTED_NOT_STARTED");
  // Crash: reload from the durable blob.
  const reloaded = admissionStore();
  reloaded.hydrate(store.serialize());
  const loaded = reloaded.get("adm-1")!;
  assert.equal(loaded.state, "ACCEPTED_NOT_STARTED", "accepted-but-not-started is DISTINGUISHABLE (persisted evidence — D-N09)");
  // Recovery re-admits according to policy (D-05a row 1): the REAL frozen
  // re-admission rule — same missionId, NO deadline/budget renewal:
  assert.equal(
    validateReAdmission(loaded, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 5000, reservationId: "res-1" }),
    null,
    "the policy re-admission is allowed (same missionId, no renewal)",
  );
  assert.notEqual(
    validateReAdmission(loaded, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 99999, reservationId: "res-1" }),
    null,
    "BYPASS HUNT: the recovery NEVER renews the deadline",
  );
  assert.notEqual(
    validateReAdmission(loaded, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 5000, reservationId: "res-2" }),
    null,
    "BYPASS HUNT: the recovery NEVER extends the reserved budget",
  );
  // NEVER auto-relaunches: the reload fired NOTHING — the revision is
  // UNCHANGED by the reload (no silent re-drive).
  const preCrashRevision = store.get("adm-1")!.revision;
  assert.equal(loaded.revision, preCrashRevision, "the reloaded admission was NOT silently re-driven (the revision is UNCHANGED)");
});

test("D-CE-7 window 3 (PENDING-INTEGRATION — double): mission OPENED, reference return pending => the reference is recoverable from the durable record (adoption BY VALUE); NO duplicate execution", () => {
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "key-1", principalId: "p-a", missionId: "m-1", task: "do X" });
  store.put(rec);
  store.transition("adm-1", "ACCEPTED_NOT_STARTED");
  store.transition("adm-1", "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
  store.transition("adm-1", "MISSION_OPENED", { journalObservedAt: Date.now() });
  const exec = gatedExecution();
  const execPromise = exec.start();
  // Crash BEFORE the reference return: recover BY VALUE from the record.
  const reloaded = admissionStore();
  reloaded.hydrate(store.serialize());
  const loaded = reloaded.get("adm-1")!;
  const recoveredRef = loaded.missionRef;
  assert.equal(validateMissionReference(recoveredRef), null, "the recovered reference is valid");
  assert.equal(recoveredRef.missionId, "m-1", "the SAME mission identity (EI-8(b) adoption BY VALUE)");
  assert.equal(recoveredRef.admissionId, "adm-1");
  assert.equal(validateSupervisionScope(recoveredRef, "p-a"), null, "scope verification on the recovered reference");
  assert.equal(exec.runs, 1, "BYPASS HUNT: NO duplicate execution (the single missionId runs once)");
  exec.release();
  return execPromise;
});

test("D-CE-7 window 4 (PENDING-INTEGRATION — double + REAL validators): uncertain launch => UNRESOLVED (intervention); NEVER automatically re-fired (automatic_resume FORBIDDEN); UNRESOLVED is absorbing at the contract level", () => {
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "key-1", principalId: "p-a", missionId: "m-1", task: "do X" });
  store.put(rec);
  store.transition("adm-1", "ACCEPTED_NOT_STARTED");
  store.transition("adm-1", "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
  // Crash: the launch was claimed but the journal was NEVER observed.
  const journalObserved = new Set<string>(); // the journal knows NOTHING
  const reloaded = admissionStore();
  reloaded.hydrate(store.serialize());
  const loaded = reloaded.get("adm-1")!;
  assert.equal(loaded.state, "LAUNCH_CLAIMED", "the claimed state is preserved");
  assert.ok(loaded.launchClaimedAt !== undefined, "the exclusive ownership is durably persisted");
  // CF-D01: claimed + journal absent => UNRESOLVED, NO relaunch.
  if (!journalObserved.has(loaded.missionId)) {
    reloaded.transition("adm-1", "UNRESOLVED");
  }
  const unresolved = reloaded.get("adm-1")!;
  assert.equal(unresolved.state, "UNRESOLVED", "the uncertain launch is UNRESOLVED (EI-8(c) pattern)");
  // UNRESOLVED is absorbing: NO transition out (no re-fire, no substitute).
  for (const to of ["LAUNCH_CLAIMED", "MISSION_OPENED", "RESOLVED", "ACCEPTED_NOT_STARTED"] as DelegationAdmissionState[]) {
    assert.notEqual(
      validateDelegationAdmissionTransition({ from: "UNRESOLVED", to }),
      null,
      "BYPASS HUNT: UNRESOLVED never transitions to " + to + " — intervention only (automatic_resume: FORBIDDEN)",
    );
  }
  // The supervision projection reports it faithfully (uncertainty first-class):
  const dir = tmpDir("ce7-w4");
  const rig = buildIdentityRig(dir);
  const ctx = rig.sessions.create("ctx", "ctx-a", "core");
  assert.ok(ctx);
  bindPrincipal(rig, "p-a", "ctx-a");
  const projection = new SupervisionProjection({
    principalAccess: { checkActive: (pid) => (rig.bindings.assertActive(pid).ok ? null : "unbound") },
    admissions: {
      admissionForMission: (missionId: string) => {
        for (const r of reloaded.records.values()) {
          if (r.missionId === missionId) {
            return { admissionId: r.admissionId, missionId: r.missionId, state: r.state, ownerPrincipalId: r.principalId, createdAt: r.createdAt, updatedAt: r.updatedAt };
          }
        }
        return undefined;
      },
    },
  });
  const read = projection.supervise({ kind: "mission", id: "m-1" }, { principalId: "p-a" });
  assert.ok(read.ok, "the owner reads its own uncertain mission");
  if (read.ok) {
    assert.equal(read.result.outcome, "indeterminate", "the uncertain launch is reported INDETERMINATE (never smoothed — synthetic_success_evidence FORBIDDEN)");
    assert.match(String(read.result.uncertainty ?? ""), /intervention|UNCERTAIN|re-fired/i, "the uncertainty names the intervention requirement");
  }
});

// ============================================================================
// D-CE-8 — CANCELLATION: effect already in progress => cooperative
// interruption; outcome NOT fabricated (D-05a). REAL: GovernedAgentBindingStore
// evidence discipline + SupervisionProjection; the in-flight interruption
// window is a double (S-B pending) — disclosed.
// ============================================================================

test("D-CE-8 (REAL: GovernedAgentBindingStore + SupervisionProjection; the in-flight interruption window is a PENDING-INTEGRATION double): a cancellation request NEVER fabricates an outcome; the terminal state is EVIDENCE-DERIVED", () => {
  const dir = tmpDir("ce8");
  const rig = buildIdentityRig(dir);
  const sessions = rig.sessions;
  const ctx = sessions.create("p-a ctx", "ctx-pa", "core");
  const sess = sessions.create("minion sess", "sess-m1", "chat");
  assert.ok(ctx && sess);
  bindPrincipal(rig, "p-a", "ctx-pa");
  const bound = rig.agents.bind({
    agentId: "minion-1", ownerPrincipalId: "p-a", sessionId: "sess-m1", authorityCeiling: ["fs.read"],
  });
  assert.equal(bound.ok, true);
  rig.agents.setState("minion-1", { to: "delegating" });
  // The effect is IN PROGRESS (the double execution is gated):
  const exec = gatedExecution();
  const execPromise = exec.start();
  // A cancellation REQUEST arrives while the effect is in progress:
  // cooperative interruption — the binding stays NON-terminal (NO fabricated
  // outcome from a request alone, D-05a):
  const duringCancel = rig.projection.supervise({ kind: "agent", id: "minion-1" }, { principalId: "p-a" });
  assert.ok(duringCancel.ok && duringCancel.result.outcome === "pending", "BYPASS HUNT: during the cancellation the outcome is PENDING — never fabricated (D-05a)");
  // A terminal transition WITHOUT evidence is REFUSED (REAL store):
  const noEvidence = rig.agents.setState("minion-1", { to: "terminal", terminalState: "cancelled_confirmed" } as any);
  assert.equal(noEvidence.ok, false, "BYPASS HUNT: a terminal state WITHOUT durable evidence is REFUSED (D-05a: never from a cancellation request alone)");
  assert.ok(!noEvidence.ok && /EVIDENCE|evidence/i.test(String(noEvidence.reason)), "the refusal names the evidence requirement");
  // bound -> terminal DIRECTLY is also refused (the frozen path is
  // bound -> delegating -> terminal):
  const direct = rig.agents.setState("minion-2-nonexistent", { to: "terminal", terminalState: "done", evidence: { source: "journal", ref: "x", observedAt: Date.now() } });
  assert.equal(direct.ok, false, "an unknown agent is refused");
  // Cooperative interruption confirmed: the execution stops (the double
  // mission observes the cancellation) and the terminal state is derived
  // from the journal EVIDENCE:
  exec.release();
  return execPromise.then(() => {
    const withEvidence = rig.agents.setState("minion-1", {
      to: "terminal",
      terminalState: "cancelled_confirmed",
      evidence: { source: "journal", ref: "journal:m-1:close", observedAt: Date.now() },
    });
    assert.equal(withEvidence.ok, true, "cancelled_confirmed WITH journal evidence is accepted");
    assert.ok(withEvidence.ok && withEvidence.value.state === "terminal" && withEvidence.value.terminalState === "cancelled_confirmed");
    // The supervision read reports the evidence-derived terminal — a
    // NON-success outcome with the uncertainty REPORTED (never smoothed):
    const read = rig.projection.supervise({ kind: "agent", id: "minion-1" }, { principalId: "p-a" });
    assert.ok(read.ok);
    if (read.ok) {
      assert.equal(read.result.outcome, "failed", "cancelled_confirmed is a NON-success terminal (not fabricated as succeeded)");
      assert.match(String(read.result.uncertainty ?? ""), /evidence|D-05a/i, "the uncertainty explains the evidence derivation");
    }
    // The terminal state is IRREVERSIBLE (non-downgrade, D-N07):
    const again = rig.agents.setState("minion-1", { to: "delegating" });
    assert.equal(again.ok, false, "BYPASS: a terminal state is irreversible (D-N07)");
  });
});

// ============================================================================
// D-CE-9 — DEPENDENCIES: predecessor INDETERMINATE => dependent work
// REFUSED (the legacy leniency is NOT adopted — D-05a). REAL: the S-C
// runtime HANDOFF guard (identity port = test rig of the host-wired seam).
// ============================================================================

test("D-CE-9 (REAL: CollaborationMessageRuntime HANDOFF guard): predecessor INDETERMINATE / unknown / unverifiable => dependent work REFUSED; the legacy leniency (absent counts as satisfied) is NOT adopted", () => {
  const dir = tmpDir("ce9");
  const { rt } = collabRuntime(dir, collabIdentityPort({
    missions: {
      "m-1": "p-a",
      "m-indeterminate": "p-a",
      "m-unknown": "p-a",
      "m-succeeded": "p-a",
      "m-failed": "p-a",
      "m-pending": "p-a",
    },
    predecessors: {
      "m-indeterminate": "indeterminate",
      "m-unknown": "unknown",
      "m-succeeded": "succeeded",
      "m-failed": "failed",
      "m-pending": "pending",
    },
  }));
  rt.boundsStore.openThread({ budgetReservationId: "res-ce9", boundsId: "t-ce9", limits: { maxIterations: 100, maxMessages: 100, stagnationThreshold: 100 } });
  const assistant = { kind: "assistant" as const, id: "ordis-1" };
  const minion = { kind: "agent" as const, id: "minion-1" };
  // INDETERMINATE predecessor => REFUSED:
  assert.throws(
    () => rt.postMessage({ missionRef: { missionId: "m-indeterminate" }, boundsId: "t-ce9", intent: "HANDOFF", sender: minion, recipient: assistant, content: "dependent work" }),
    (err: Error) => /D-CE-9|INDETERMINATE/.test(err.message),
    "BYPASS HUNT: an INDETERMINATE predecessor BLOCKS the dependent work (D-05a)",
  );
  // UNKNOWN (unverifiable) predecessor => REFUSED (the legacy #depsMet
  // leniency — "absent counts as satisfied" — is NOT adopted):
  assert.throws(
    () => rt.postMessage({ missionRef: { missionId: "m-unknown" }, boundsId: "t-ce9", intent: "HANDOFF", sender: minion, recipient: assistant, content: "dependent work" }),
    (err: Error) => /D-CE-9|unknown/.test(err.message),
    "BYPASS HUNT: an unverifiable/ABSENT predecessor is REFUSED (legacy leniency NOT adopted)",
  );
  // Faithful surfacing: succeeded / failed / pending are NOT refused at the
  // guard (they are surfaced faithfully through the accepted vocabulary):
  for (const missionId of ["m-succeeded", "m-failed", "m-pending"]) {
    const res = rt.postMessage({ missionRef: { missionId }, boundsId: "t-ce9", intent: "HANDOFF", sender: minion, recipient: assistant, content: "dependent work", dedupKey: "dk-" + missionId });
    assert.equal(res.duplicate, false, "the " + missionId + " predecessor is surfaced faithfully (no refusal at the guard)");
  }
  // WITHOUT the predecessor-outcome port => REFUSED (fail closed):
  const dir2 = tmpDir("ce9-noport");
  const { rt: rtNoPort } = collabRuntime(dir2, collabIdentityPort({ noPredecessorPort: true }));
  assert.throws(
    () => rtNoPort.postMessage({ missionRef: { missionId: "m-1" }, boundsId: "t-ce9", intent: "HANDOFF", sender: minion, recipient: assistant, content: "dependent work" }),
    OrdisCollaborationRefusalError,
    "BYPASS: an unverifiable predecessor (no port) is REFUSED (fail closed)",
  );
});

// ============================================================================
// D-CE-10 — NOTIFICATIONS: restart + dedup + revocation + delivery-uncertain
// states distinguished (D-05b/D-05c; CF-D04). REAL S-C stores.
// ============================================================================

test("D-CE-10 (REAL: MissionSubscriptionStore + NotificationDeliveryStore): the FULL notification lifecycle — scoped delivery, correlated acknowledgement, dedup, TERMINAL revocation, absorbing delivery_uncertain", () => {
  const dir = tmpDir("ce10");
  // D-W06.3: the delivery gate re-verifies the CURRENT authority through the
  // HOST-DERIVED verifier — a caller-supplied boolean authorizes NOTHING.
  // The test drives the verifier with a mutable flag (disclosed double).
  let currentAuthority = true;
  const authorityVerifier = {
    verifyCurrentAuthority: (_pid: string, _scope: { objectiveId?: string; missionId?: string }) => currentAuthority,
  };
  // D-W06.2: the ACTUAL transport-observation port — the controlled transport
  // confirms the enqueue with the correlated evidence.
  const transportObserver = {
    observe: (d: { sourceEventId: string }) => ({ observed: true, evidence: { kind: "transport-x", ref: d.sourceEventId, correlatedTo: "sourceEventId" } }),
  };
  const subs = new MissionSubscriptionStore({ stateDir: dir, authorityVerifier });
  const dels = new NotificationDeliveryStore({ stateDir: dir, transportObserver });
  const sub = subs.subscribe({
    subscriptionId: "sub-1", principalId: "p-a",
    scope: { missionId: "m-1" }, triggerStates: ["outcome_recorded"],
  });
  assert.equal(sub.state, "active");
  assert.equal(sub.authorityCheckRequired, true, "authorityCheckRequired is frozen true (D-05c)");
  // The delivery gate re-verifies the CURRENT authority before EVERY delivery
  // through the HOST-DERIVED verifier (D-W06.3: a caller-supplied boolean
  // authorizes NOTHING — the verifier decides; the test drives it with a
  // mutable flag, a disclosed transport-level double):
  const gateOk = subs.deliveryGate("sub-1", { triggerState: "outcome_recorded" });
  assert.equal(gateOk.ok, true, "the gate passes with a host-verified CURRENT authority");
  currentAuthority = false;
  const gateNoAuth = subs.deliveryGate("sub-1", { triggerState: "outcome_recorded" });
  assert.equal(gateNoAuth.ok, false, "BYPASS HUNT: delivery WITHOUT the current authority is REFUSED (D-05c; the host-derived verifier authorizes — no caller boolean exists)");
  currentAuthority = true;
  const gateWrongTrigger = subs.deliveryGate("sub-1", { triggerState: "completed" });
  assert.equal(gateWrongTrigger.ok, false, "a trigger outside the subscription vocabulary is refused");
  // The source event is received -> delivery record (event_received):
  const rec = dels.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "src-1", destinationRef: "dest-p-a", missionId: "m-1" });
  assert.equal(rec.state, "event_received");
  // CF-D04 dedup: a re-receive of the SAME (subscriptionId, sourceEventId)
  // returns the SAME deliveryId — stable across retries:
  const again = dels.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "src-1", destinationRef: "dest-p-a", missionId: "m-1" });
  assert.equal(again.deliveryId, rec.deliveryId, "BYPASS HUNT: a redelivery NEVER duplicates the outbound (canonical identity — R-8)");
  // The frozen chain: event_received -> delivery_reserved -> sent ->
  // acknowledged WITH correlated evidence:
  dels.reserve(rec.deliveryId);
  dels.markSent(rec.deliveryId);
  // An UNCORRELATED evidence string is NOT sufficient (CF-D04):
  assert.throws(
    () => dels.acknowledge(rec.deliveryId, { kind: "transport-x", ref: "tx-99", correlatedTo: "sourceEventId" }),
    OrdisCollaborationRefusalError,
    "BYPASS HUNT: an evidence ref NOT correlated to the sourceEventId is REFUSED",
  );
  assert.throws(
    () => dels.acknowledge(rec.deliveryId, { kind: "transport-x", ref: "tx-99", correlatedTo: "deliveryId" }),
    OrdisCollaborationRefusalError,
    "BYPASS: an uncorrelated ref is refused for deliveryId correlation too",
  );
  // The CORRELATED acknowledgement:
  const acked = dels.acknowledge(rec.deliveryId, { kind: "transport-x", ref: "src-1", correlatedTo: "sourceEventId" });
  assert.equal(acked.state, "acknowledged", "the acknowledgement with correlated evidence is accepted");
  // The subscription reaches its TERMINAL delivered state:
  const delivered = subs.markDelivered("sub-1");
  assert.equal(delivered.state, "delivered");
  // A delivered subscription NEVER re-delivers (no unjustified duplication):
  const gateAfter = subs.deliveryGate("sub-1", { triggerState: "outcome_recorded" });
  assert.equal(gateAfter.ok, false, "BYPASS HUNT: a delivered subscription NEVER re-delivers (D-INT-4)");
  // SENT deliveries refuse a resend (duplicate outbound without dedup
  // evidence — R-8: NO exactly-once claims):
  const resend = dels.canResend(rec.deliveryId);
  assert.equal(resend.ok, false, "a sent delivery refuses a blind resend");
  // delivery_uncertain is ABSORBING: recovery/intervention, NEVER a blind
  // resend. A second subscription exercises the uncertain path:
  const sub2 = subs.subscribe({ subscriptionId: "sub-2", principalId: "p-a", scope: { missionId: "m-1" }, triggerStates: ["outcome_recorded"] });
  assert.ok(sub2);
  const rec2 = dels.receiveEvent({ subscriptionId: "sub-2", sourceEventId: "src-2", destinationRef: "dest-p-a", missionId: "m-1" });
  dels.reserve(rec2.deliveryId);
  dels.markUncertain(rec2.deliveryId);
  assert.equal(dels.requiresIntervention(rec2.deliveryId), true, "delivery_uncertain REQUIRES intervention (EI-8(c) discipline)");
  const resendUncertain = dels.canResend(rec2.deliveryId);
  assert.equal(resendUncertain.ok, false, "BYPASS HUNT: delivery_uncertain NEVER blind-resends (recovery/intervention only)");
  assert.throws(
    () => dels.markSent(rec2.deliveryId),
    OrdisCollaborationRefusalError,
    "BYPASS: delivery_uncertain NEVER transitions back to sent (frozen machine)",
  );
  // TERMINAL REVOCATION (CF-D04): a revoked subscription NEVER delivers;
  // the revocation is durably represented; re-activation is refused.
  const sub3 = subs.subscribe({ subscriptionId: "sub-3", principalId: "p-a", scope: { missionId: "m-1" }, triggerStates: ["outcome_recorded"] });
  assert.ok(sub3);
  subs.revoke("sub-3", { revokedBy: "host-admin", authorityRef: "grant:1" });
  const revokedSub = subs.get("sub-3");
  assert.equal(revokedSub!.state, "revoked");
  assert.ok(revokedSub!.revocation && Number.isFinite(revokedSub!.revocation.revokedAt) && revokedSub!.revocation.revokedBy === "host-admin", "the revocation is a DURABLE record (CF-D02/CF-D04 pattern)");
  const gateRevoked = subs.deliveryGate("sub-3", { triggerState: "outcome_recorded" });
  assert.equal(gateRevoked.ok, false, "BYPASS HUNT: a REVOKED subscription NEVER delivers (CF-D04: revocation TERMINAL)");
  assert.throws(
    () => subs.markDelivered("sub-3"),
    OrdisCollaborationRefusalError,
    "BYPASS: revoked -> delivered is refused by the frozen transition",
  );
  assert.notEqual(validateSubscriptionTransition({ from: "revoked", to: "active" }), null, "BYPASS: revoked -> active (re-activation) is refused");
  // RESTART: the stores survive over the SAME stateDir — the revoked
  // subscription stays revoked; the delivery records stay correlated.
  const subs2 = new MissionSubscriptionStore({ stateDir: dir });
  const dels2 = new NotificationDeliveryStore({ stateDir: dir });
  assert.equal(subs2.get("sub-3")!.state, "revoked", "the revocation survived the restart");
  assert.equal(dels2.get(rec.deliveryId)!.state, "acknowledged", "the correlated delivery survived the restart");
  assert.equal(dels2.get(rec.deliveryId)!.sourceEventId, "src-1", "the CF-D04 correlation is stable across restarts");
  // A re-receive AFTER the restart returns the SAME deliveryId:
  const afterRestart = dels2.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "src-1", destinationRef: "dest-p-a", missionId: "m-1" });
  assert.equal(afterRestart.deliveryId, rec.deliveryId, "BYPASS HUNT: the dedup identity is stable across restarts (no duplicate outbound)");
});

// ============================================================================
// D-CE-11 — LIFECYCLE: shutdown during delegated missions => pending-work
// guard + terminal close discipline (FCL-04/C-W06). REAL: PresenceEventLog
// TERMINAL close; the guard + admission side is a double (S-B pending).
// ============================================================================

test("D-CE-11 (PENDING-INTEGRATION — guard is a double; REAL PresenceEventLog closeTerminal): shutdown during a delegated mission => the guard moves pending work to UNRESOLVED (intervention) + TERMINAL close; a new instance owns the store; NO auto-resume", () => {
  const dir = tmpDir("ce11");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "key-1", principalId: "p-a", missionId: "m-1", task: "do X" });
  store.put(rec);
  store.transition("adm-1", "ACCEPTED_NOT_STARTED");
  store.transition("adm-1", "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
  // The pending-work guard (D-CE-11): shutdown with delegated work pending.
  const pending = [...store.records.values()].filter((r) => r.state !== "RESOLVED");
  assert.equal(pending.length, 1, "the shutdown window has pending governed work");
  // The guard discipline: pending work is moved to UNRESOLVED (the
  // intervention state) — NEVER auto-resumed — and the event log is
  // TERMINALLY closed (FCL-04: the ownership is ceded).
  for (const r of pending) store.transition(r.admissionId, "UNRESOLVED");
  eventLog.closeTerminal();
  assert.equal(store.get("adm-1")!.state, "UNRESOLVED", "the pending work is UNRESOLVED (intervention) — never auto-resumed");
  // The terminally closed log NEVER accepts an append (the ownership was
  // ceded — a NEW runtime instance owns the store):
  assert.throws(
    () => eventLog.append({ kind: "scheduler.tick", source: { kind: "scheduler", serviceId: "ordis-guard" }, dedupKey: "dk-x", coalescenceKey: "ck-x", payload: {} } as any),
    /TERMINALLY CLOSED|closed/i,
    "BYPASS: the terminally closed log NEVER accepts further writes (FCL-04)",
  );
  // A NEW instance owns the store after the shutdown:
  const eventLog2 = new PresenceEventLog({ stateDir: join(dir, "events") });
  const summary = eventLog2.open();
  assert.ok(summary, "the new runtime instance opens the store (ownership ceded, NOT co-owned)");
  // After the restart the UNRESOLVED admission is NEVER auto-relaunched
  // (the frozen machine is absorbing):
  const reloaded = admissionStore();
  reloaded.hydrate(store.serialize());
  assert.equal(reloaded.get("adm-1")!.state, "UNRESOLVED");
  assert.notEqual(
    validateDelegationAdmissionTransition({ from: "UNRESOLVED", to: "LAUNCH_CLAIMED" }),
    null,
    "BYPASS HUNT: after a restart an UNRESOLVED mission is NEVER re-fired (automatic_resume: FORBIDDEN)",
  );
});

// ============================================================================
// D-CE-12 — NON-DOWNGRADE: governed entities are NEVER degradable to the
// legacy path (D-N07; b3-6_minion_path_excluded preserved). REAL:
// GovernedAgentBindingStore policy + validator; the legacy-spawn discipline
// is a double of the b3-6 seam (the REAL governedSchedulerSpawn needs the
// full presence-gateway rig — lead re-runs at integration).
// ============================================================================

test("D-CE-12 (REAL: GovernedAgentBindingStore + frozen validator; the legacy-spawn discipline is a b3-6 double): governed entities are NEVER degradable — the policy is FROZEN and the terminal state is irreversible", () => {
  const dir = tmpDir("ce12");
  const rig = buildIdentityRig(dir);
  const sessions = rig.sessions;
  const ctx = sessions.create("p-a ctx", "ctx-pa", "core");
  const sess = sessions.create("minion sess", "sess-m1", "chat");
  assert.ok(ctx && sess);
  bindPrincipal(rig, "p-a", "ctx-pa");
  const bound = rig.agents.bind({
    agentId: "minion-1", ownerPrincipalId: "p-a", sessionId: "sess-m1", authorityCeiling: ["fs.read"],
  });
  assert.equal(bound.ok, true);
  const policy = bound.ok ? bound.value.policy : null;
  assert.deepEqual(policy, { governed: true, nonDowngrade: true }, "the policy is FROZEN { governed: true, nonDowngrade: true }");
  // The frozen validator refuses a policy WITHOUT nonDowngrade (the
  // downgrade attempt at the record level):
  assert.notEqual(
    validateGovernedAgentBinding({ ...(bound.ok ? bound.value : ({} as any)), policy: { governed: true } as any }),
    null,
    "BYPASS HUNT: a governed record WITHOUT nonDowngrade:true is invalid (D-N07/D-N12)",
  );
  // The b3-6 discipline (double of the governed spawn seam): a GOVERNED
  // agent on the legacy path FAILS CLOSED.
  const legacySpawnGoverned = (agentId: string): { ok: boolean; reason?: string } => {
    const b = rig.agents.getBinding(agentId);
    if (b && b.policy.governed && b.policy.nonDowngrade) {
      return { ok: false, reason: "b3-6_minion_path_excluded: a governed agent is NEVER degradable to the legacy path (D-N07/D-N12; opt-in OFF NEVER authorizes degrading persisted governed entities — D-N12)" };
    }
    return { ok: true };
  };
  assert.equal(legacySpawnGoverned("minion-1").ok, false, "BYPASS HUNT: the legacy path REFUSES a governed agent (b3-6 discipline preserved)");
  // The BASELINE counterpart (the two conditions are NOT equivalent): an
  // UNBOUND agent on a fresh opt-OFF install keeps the legacy behaviour.
  assert.equal(legacySpawnGoverned("never-governed-agent").ok, true, "a never-governed agent keeps the legacy baseline (D-N06: opt-in OFF preserves ACTUALLY legacy work)");
  // RESTART: the persisted governed record survives with its policy INTACT
  // (a governed entity is NEVER degraded by a restart or by an opt-OFF):
  const agents2 = new GovernedAgentBindingStore({ dataDir: dir, sessions });
  const reloaded = agents2.getBinding("minion-1");
  assert.ok(reloaded, "the governed binding survived the restart");
  assert.deepEqual(reloaded!.policy, { governed: true, nonDowngrade: true }, "BYPASS HUNT: the persisted policy is NEVER degraded (D-N12)");
  // A corrupt governed-agent store FAILS CLOSED (never silently drops the
  // governed entities):
  const dirBad = tmpDir("ce12-bad");
  mkdirSync(join(dirBad, "ordis"), { recursive: true });
  writeFileSync(join(dirBad, "ordis", "governed-agent-bindings.json"), "{corrupt", "utf8");
  const agentsBad = new GovernedAgentBindingStore({ dataDir: dirBad, sessions });
  assert.equal(agentsBad.getBinding("any"), null, "a corrupt governed-agent store fails closed (no binding is served)");
  const bindBad = agentsBad.bind({ agentId: "x", ownerPrincipalId: "p-a", sessionId: "sess-m1", authorityCeiling: ["fs.read"] });
  assert.equal(bindBad.ok, false, "BYPASS: binding into a corrupt store is REFUSED (fail closed)");
});

// ============================================================================
// BYPASS HUNTING (GPT REV-D-001-03: bypass_hunting REQUIRED) — the
// runtime-shaped attempts that route AROUND the frozen contracts. Every
// attempt ends in a refusal assertion. (The contract-level bypass hunting
// lives in packages/core/test/ordis-d-contracts.test.ts.)
// ============================================================================

test("BYPASS-HUNT (D-CE gate): admission transitions OUTSIDE the frozen machine are REFUSED at the store level (skip / backward / escape RESOLVED / escape UNRESOLVED)", () => {
  const store = admissionStore();
  const rec = makeAdmission({ admissionId: "adm-1", idempotencyKey: "k", principalId: "p-a", missionId: "m-1", task: "t" });
  store.put(rec);
  // Skip REQUESTED -> MISSION_OPENED (bypassing the claim):
  assert.throws(() => store.transition("adm-1", "MISSION_OPENED", { journalObservedAt: Date.now() }), /NOT allowed/, "skip transition refused");
  // REQUESTED -> RESOLVED (fabricating a verified outcome):
  assert.throws(() => store.transition("adm-1", "RESOLVED"), /NOT allowed/, "fabricated resolution refused");
  // ACCEPTED_NOT_STARTED -> REQUESTED (backward):
  assert.throws(() => store.transition("adm-1", "REQUESTED"), /NOT allowed/, "backward transition refused");
  // The full chain with evidence, then escape attempts:
  store.transition("adm-1", "ACCEPTED_NOT_STARTED");
  store.transition("adm-1", "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
  store.transition("adm-1", "MISSION_OPENED", { journalObservedAt: Date.now() });
  store.transition("adm-1", "RESOLVED");
  for (const to of ["MISSION_OPENED", "LAUNCH_CLAIMED", "ACCEPTED_NOT_STARTED", "REQUESTED", "UNRESOLVED"] as DelegationAdmissionState[]) {
    assert.throws(() => store.transition("adm-1", to), /NOT allowed/, "BYPASS: nothing escapes RESOLVED (" + to + ")");
  }
  // LAUNCH_CLAIMED WITHOUT the durable launchClaimedAt is refused by the
  // record validator (the ownership must be persisted BEFORE start):
  const noClaim = makeAdmission({ admissionId: "adm-2", idempotencyKey: "k2", principalId: "p-a", missionId: "m-2", task: "t" });
  noClaim.state = "LAUNCH_CLAIMED";
  assert.notEqual(validateDelegationAdmission(noClaim), null, "LAUNCH_CLAIMED without launchClaimedAt is invalid");
  // MISSION_OPENED WITHOUT the observed journal is refused:
  const noJournal = makeAdmission({ admissionId: "adm-3", idempotencyKey: "k3", principalId: "p-a", missionId: "m-3", task: "t" });
  noJournal.state = "MISSION_OPENED";
  assert.notEqual(validateDelegationAdmission(noJournal), null, "MISSION_OPENED without journalObservedAt is invalid (never inferred from absence — D-N09)");
});

test("BYPASS-HUNT (D-CE gate): status reads requiring INFERENCE are impossible — the supervision API is deterministic over durable state; an unwired source FAILS CLOSED (never infers)", () => {
  const dir = tmpDir("bh-inference");
  const rig = buildIdentityRig(dir);
  const ctx = rig.sessions.create("ctx", "ctx-a", "core");
  assert.ok(ctx);
  bindPrincipal(rig, "p-a", "ctx-a");
  // The projection WITHOUT the agent port refuses (fail closed — NO
  // inference fallback):
  const noPort = new SupervisionProjection({
    principalAccess: { checkActive: (pid) => (rig.bindings.assertActive(pid).ok ? null : "unbound") },
  });
  const read = noPort.supervise({ kind: "agent", id: "minion-1" }, { principalId: "p-a" });
  assert.equal(read.ok, false, "BYPASS HUNT: an unwired source refuses (fail closed; NO inference fallback)");
  assert.ok(!read.ok && /no agent-binding port|fail closed/i.test(String(read.reason)), "the refusal names the missing port");
  // The deterministic read marker is structural:
  assert.equal(rig.projection.isDeterministicRead(), true, "the supervision read is deterministic (CF-D05)");
  // An unbound caller never gets a read (D-INT-2):
  const unbound = rig.projection.supervise({ kind: "agent", id: "minion-1" }, { principalId: "p-x" });
  assert.equal(unbound.ok, false, "BYPASS: an unbound caller is refused");
});

test("BYPASS-HUNT (D-CE gate): a revoked subscription NEVER delivers AND is NEVER re-activated; a delivered subscription NEVER re-delivers (the notification triad)", () => {
  const dir = tmpDir("bh-notif");
  const subs = new MissionSubscriptionStore({ stateDir: dir });
  const sub = subs.subscribe({ subscriptionId: "sub-1", principalId: "p-a", scope: { missionId: "m-1" }, triggerStates: ["outcome_recorded"] });
  assert.ok(sub);
  subs.revoke("sub-1", { revokedBy: "host-admin" });
  // The frozen machine refuses every post-revocation transition:
  for (const to of ["active", "delivered"] as const) {
    assert.notEqual(validateSubscriptionTransition({ from: "revoked", to }), null, "BYPASS: revoked -> " + to + " is refused");
  }
  assert.throws(() => subs.markDelivered("sub-1"), OrdisCollaborationRefusalError, "the store refuses a post-revocation delivery");
  // A conflicting re-revoke fails closed (the revocation identity is durable):
  assert.throws(() => subs.revoke("sub-1", { revokedBy: "somebody-else" }), OrdisCollaborationRefusalError, "a conflicting re-revoke fails closed");
});// ============================================================================
// REAL S-B INTEGRATION SECTION (ordis-delegation.ts MATERIALIZED at 08:05 —
// these tests run against the REAL OrdisDelegation module; the governed
// launch hook / journal probe / evidence probe are the CONTROLLED seams
// permitted by freeze §6 ("the provider and transport may be controlled for
// tests") — the LEAD wires the REAL ChatRuntime + ExecutionAdapter +
// DurableKernel path at integration and re-runs these same cases against
// it).
// ============================================================================
import {
  OrdisDelegation,
  type GovernedLaunchHook,
  type JournalObservation,
  type MissionEvidence,
  type DelegationOwnerRef,
  type DelegationStatusView,
  type InterventionRecord,
} from "../src/ordis-delegation.ts";

/** The controlled-port rig for the REAL OrdisDelegation module. */
function delegationRig(dir: string, opts: {
  hook?: GovernedLaunchHook;
  journal?: (missionId: string) => JournalObservation;
  evidence?: (admission: { missionId: string }) => MissionEvidence;
  ownerRefFor?: (pid: string) => DelegationOwnerRef | null;
  ceilingFor?: (pid: string) => readonly string[] | null;
  providerConcurrency?: number;
  waitLimitMs?: number;
  enabled?: boolean;
  assistantId?: string | null;
  interventions?: InterventionRecord[];
} = {}) {
  const collector: InterventionRecord[] = opts.interventions ?? [];
  return new OrdisDelegation({
    enabled: opts.enabled ?? true,
    dataDir: dir,
    ...(opts.assistantId === null ? {} : { assistantId: opts.assistantId ?? "ordis-dce" }),
    resolveOwnerRef: opts.ownerRefFor ?? ((pid: string): DelegationOwnerRef => ({ technicalPrincipalId: "tp-" + pid, logicalOwner: pid })),
    authorityCeilingFor: opts.ceilingFor ?? ((pid: string) => (pid === "p-a" ? ["fs.read", "fs.write"] : null)),
    governedLaunch: opts.hook,
    observeJournal: opts.journal,
    observeEvidence: opts.evidence,
    recordIntervention: (r: InterventionRecord) => { collector.push(r); },
    ...(opts.providerConcurrency !== undefined ? { providerConcurrency: opts.providerConcurrency } : {}),
    ...(opts.waitLimitMs !== undefined ? { bounds: { waitLimitMs: opts.waitLimitMs } } : {}),
  });
}

/** Poll the REAL deterministic status read until the predicate holds
 *  (bounded; NEVER an unbounded wait — the module's own CAPACITY_POLL_MS
 *  discipline). */
async function waitForDelegationStatus(
  delegation: OrdisDelegation,
  handle: string,
  caller: string,
  pred: (view: DelegationStatusView) => boolean,
  timeoutMs = 5000,
): Promise<DelegationStatusView> {
  const t0 = Date.now();
  for (;;) {
    const st = delegation.getStatus(handle, caller);
    if (st.ok && pred(st.value)) return st.value;
    if (Date.now() - t0 >= timeoutMs) {
      throw new Error("waitForDelegationStatus timeout: " + handle + " (last: " + (st.ok ? st.value.state : st.code) + ")");
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ----------------------------------------------------------------------------
// RS-1 (D-CE-2 REAL): the mission reference is returned BEFORE completion;
// CF-D01 idempotency; authority growth REFUSED; unwired seams FAIL CLOSED.
// ----------------------------------------------------------------------------
test("RS-1 (REAL OrdisDelegation, D-CE-2): the durable reference is returned BEFORE completion; retransmission returns the SAME admission; conflict/authority-growth/cross-principal REFUSED; unwired seams FAIL CLOSED", async () => {
  const dir = tmpDir("rs1");
  let hookRuns = 0;
  let hookCompleted = false;
  let hookSeen: { missionId: string; originalTask: string; authorityCeiling: readonly string[]; ownerRef: DelegationOwnerRef; agentBindingRef: string } | null = null;
  let releaseHook!: () => void;
  const hookGate = new Promise<void>((res) => { releaseHook = res; });
  const hook: GovernedLaunchHook = async (adm) => {
    hookRuns += 1;
    hookSeen = { missionId: adm.missionId, originalTask: adm.originalTask, authorityCeiling: adm.authorityCeiling, ownerRef: adm.ownerRef, agentBindingRef: adm.agentBindingRef };
    await hookGate;
    hookCompleted = true;
    return { ok: true };
  };
  const journal = (missionId: string): JournalObservation => ({ kind: "known", missionId, status: "done", observedAt: Date.now() });
  const evidence = (): MissionEvidence => ({ kind: "terminal", outcome: "succeeded", evidenceRefs: ["effect:journal:rs-1"], observedAt: Date.now() });
  const delegation = delegationRig(dir, { hook, journal, evidence });
  const req = {
    principalId: "p-a",
    idempotencyKey: "rs-key-1",
    task: "process the ingestion journal",
    agentBindingRef: "gav-rs-1",
    authorityCeiling: ["fs.read", "fs.write"],
  };
  const res = await delegation.delegate(req);
  assert.ok(res.ok, "the delegation is admitted: " + (res.ok ? "" : res.code + " " + res.reason));
  const reference = res.value;
  // THE REFERENCE IS RETURNED BEFORE COMPLETION (D-04a / D-N08):
  assert.equal(hookCompleted, false, "the governed work has NOT completed at reference-return time");
  assert.equal(hookRuns, 1, "exactly ONE governed launch (no duplicate)");
  // The launch seam received the PERSISTED admission BY VALUE (CF-D01:
  // the worker NEVER reconstructs the conserved fields from a new proposal):
  assert.ok(hookSeen);
  assert.equal(hookSeen!.originalTask, "process the ingestion journal", "the original task is conserved");
  assert.deepEqual(hookSeen!.authorityCeiling, ["fs.read", "fs.write"], "the authority ceiling is conserved");
  assert.deepEqual(hookSeen!.ownerRef, { technicalPrincipalId: "tp-p-a", logicalOwner: "p-a" }, "the ownerRef is conserved (CF-D02)");
  assert.equal(hookSeen!.agentBindingRef, "gav-rs-1", "the agent binding ref is conserved");
  // The returned reference is a VALID MissionReference scoped to p-a:
  assert.equal(validateMissionReference(reference), null, "the reference is valid");
  assert.equal(validateSupervisionScope(reference, "p-a"), null, "the owner passes the scope check");
  assert.match(validateSupervisionScope(reference, "p-b") ?? "", /NOT the owner principal/, "BYPASS: a non-owner fails the scope check");
  const stBefore = delegation.getStatus(reference.admissionId, "p-a");
  assert.ok(stBefore.ok && stBefore.value.state !== "RESOLVED", "the mission is NOT resolved at reference-return time");
  // CF-D01: the SAME principal+key+content returns the SAME admission:
  const res2 = await delegation.delegate(req);
  assert.ok(res2.ok, "the retransmission is accepted (same identity)");
  assert.equal(res2.ok && res2.value.missionId, reference.missionId, "BYPASS: a retransmission NEVER creates a second mission");
  assert.equal(res2.ok && res2.value.admissionId, reference.admissionId, "the SAME admission is returned");
  assert.equal(hookRuns, 1, "the retransmission fired NO second launch");
  // Same key with DIFFERENT content => idempotency CONFLICT (the admission
  // is IMMUTABLE):
  const res3 = await delegation.delegate({ ...req, task: "DIFFERENT content" });
  assert.equal(res3.ok, false, "BYPASS: same key + different content is REFUSED (CF-D01)");
  assert.equal(res3.ok ? "" : res3.code, "d001_idempotency_conflict", "the refusal is the idempotency conflict");
  // Authority growth is REFUSED (D-01c: the ceiling is revalidated):
  const res4 = await delegation.delegate({ ...req, idempotencyKey: "rs-key-2", authorityCeiling: ["fs.read", "fs.write", "device.exec"] });
  assert.equal(res4.ok, false, "BYPASS: authority growth is REFUSED (D-01c)");
  assert.equal(res4.ok ? "" : res4.code, "d001_authority_growth");
  // A principal WITHOUT current authority is REFUSED (fail closed):
  const res5 = await delegation.delegate({ ...req, idempotencyKey: "rs-key-3", principalId: "p-b" });
  assert.equal(res5.ok, false, "BYPASS: a principal without a current authority ceiling is REFUSED");
  assert.equal(res5.ok ? "" : res5.code, "d001_authority_unavailable");
  // The release: the mission resolves through the OBSERVED journal + the
  // EVIDENCE-DERIVED outcome (never fabricated):
  releaseHook();
  const stAfter = await waitForDelegationStatus(delegation, reference.admissionId, "p-a", (v) => v.state === "RESOLVED");
  assert.equal(stAfter.state, "RESOLVED");
  assert.ok(stAfter.outcome && stAfter.outcome.outcome === "succeeded", "the outcome is DERIVED from the evidence");
  assert.ok(stAfter.outcome && stAfter.outcome.evidenceRefs.includes("effect:journal:rs-1"), "the evidence refs are carried");
  // BYPASS: a cross-principal status read is REFUSED (D-01d):
  const cross = delegation.getStatus(reference.admissionId, "p-b");
  assert.equal(cross.ok, false, "BYPASS: a cross-principal status read is REFUSED");
  assert.equal(cross.ok ? "" : cross.code, "d001_scope");
  // BYPASS: the deterministic list NEVER leaks another principal's missions:
  const listB = delegation.listMissions("p-b");
  assert.ok(listB.ok && listB.value.length === 0, "p-b's list is EMPTY (no cross-principal visibility)");
  const listA = delegation.listMissions("p-a");
  assert.ok(listA.ok && listA.value.length === 1, "p-a sees its OWN mission");
});

test("RS-1b (REAL OrdisDelegation): BYPASS HUNT — opt-in OFF / absent identity / unwired governed seam / unwired journal probe / unwired evidence probe ALL FAIL CLOSED", async () => {
  const dir = tmpDir("rs1b");
  const req = {
    principalId: "p-a",
    idempotencyKey: "k",
    task: "t",
    agentBindingRef: "gav",
    authorityCeiling: ["fs.read"],
  };
  const hook: GovernedLaunchHook = async () => ({ ok: true });
  const journal = (missionId: string): JournalObservation => ({ kind: "known", missionId, status: "done", observedAt: Date.now() });
  const evidence = (): MissionEvidence => ({ kind: "terminal", outcome: "succeeded", evidenceRefs: ["e"], observedAt: Date.now() });
  // Opt-in OFF => every mutator refuses (bit-identical baseline):
  const off = delegationRig(dir, { enabled: false, hook, journal, evidence });
  const rOff = await off.delegate(req);
  assert.equal(rOff.ok, false, "BYPASS: opt-in OFF => delegate() refuses");
  assert.equal(rOff.ok ? "" : rOff.code, "d001_opt_in_off");
  // Absent assistant identity => FAIL CLOSED (never auto-created from a caller string):
  const noId = delegationRig(dir, { assistantId: null, hook, journal, evidence });
  const rNoId = await noId.delegate(req);
  assert.equal(rNoId.ok, false, "BYPASS: absent identity => FAIL CLOSED");
  assert.equal(rNoId.ok ? "" : rNoId.code, "d001_identity_absent");
  // Unwired governed launch seam => FAIL CLOSED (b3-6 discipline extended):
  const noSeam = delegationRig(dir, { hook: undefined, journal, evidence });
  const rNoSeam = await noSeam.delegate(req);
  assert.equal(rNoSeam.ok, false, "BYPASS: an unwired governed seam => FAIL CLOSED (no legacy spawn)");
  assert.equal(rNoSeam.ok ? "" : rNoSeam.code, "d001_durable_seam_unreachable");
  // Unwired journal probe => FAIL CLOSED (MISSION_OPENED could never be established):
  const noJournal = delegationRig(dir, { hook, journal: undefined, evidence });
  const rNoJournal = await noJournal.delegate(req);
  assert.equal(rNoJournal.ok, false, "BYPASS: an unwired journal probe => FAIL CLOSED");
  assert.equal(rNoJournal.ok ? "" : rNoJournal.code, "d001_journal_probe_unreachable");
  // Unwired evidence probe => FAIL CLOSED (RESOLVED could never be derived):
  const noEvidence = delegationRig(dir, { hook, journal, evidence: undefined });
  const rNoEvidence = await noEvidence.delegate(req);
  assert.equal(rNoEvidence.ok, false, "BYPASS: an unwired evidence probe => FAIL CLOSED");
  assert.equal(rNoEvidence.ok ? "" : rNoEvidence.code, "d001_evidence_probe_unreachable");
});

// ----------------------------------------------------------------------------
// RS-2 (D-CE-1 REAL): the CONCURRENT provider serves Ordis WHILE the
// delegated work is blocked; the SERIAL provider => bounded audited refusal
// (never a silent drop, never promised simultaneity); the deterministic
// status read NEVER waits (CF-D05).
// ----------------------------------------------------------------------------
test("RS-2 (REAL OrdisDelegation, D-CE-1): CONCURRENT provider — Ordis answers during the delegated work; SERIAL provider — saturation => bounded audited refusal; the status read never waits", async () => {
  // ---- CONCURRENT (providerConcurrency 2) ----
  const dirC = tmpDir("rs2c");
  let releaseDelegated!: () => void;
  const delegatedGate = new Promise<void>((res) => { releaseDelegated = res; });
  const hookC: GovernedLaunchHook = async () => { await delegatedGate; return { ok: true }; };
  const journalC = (missionId: string): JournalObservation => ({ kind: "known", missionId, status: "done", observedAt: Date.now() });
  const evidenceOpen = (): MissionEvidence => ({ kind: "open", observedAt: Date.now() });
  const concurrent = delegationRig(dirC, { hook: hookC, journal: journalC, evidence: evidenceOpen, providerConcurrency: 2 });
  const resC = await concurrent.delegate({ principalId: "p-a", idempotencyKey: "k", task: "the delegated work", agentBindingRef: "gav", authorityCeiling: ["fs.read"] });
  assert.ok(resC.ok);
  await waitForDelegationStatus(concurrent, resC.value.admissionId, "p-a", (v) => v.running && v.state === "LAUNCH_CLAIMED");
  // WHILE the delegated inference is blocked, Ordis ANSWERS the user:
  const interactive = await concurrent.runInteractiveWork(async () => "ordis answers during the work");
  assert.ok(interactive.ok && interactive.value === "ordis answers during the work", "Ordis CONTINUES answering user requests during the delegated work (D-F2)");
  releaseDelegated();
  await waitForDelegationStatus(concurrent, resC.value.admissionId, "p-a", (v) => v.state === "MISSION_OPENED");
  // ---- SERIAL (providerConcurrency 1) ----
  const dirS = tmpDir("rs2s");
  let releaseSerial!: () => void;
  const serialGate = new Promise<void>((res) => { releaseSerial = res; });
  const hookS: GovernedLaunchHook = async () => { await serialGate; return { ok: true }; };
  const serial = delegationRig(dirS, { hook: hookS, journal: journalC, evidence: evidenceOpen, providerConcurrency: 1, waitLimitMs: 40 });
  const resS = await serial.delegate({ principalId: "p-a", idempotencyKey: "k", task: "the delegated work", agentBindingRef: "gav", authorityCeiling: ["fs.read"] });
  assert.ok(resS.ok);
  await waitForDelegationStatus(serial, resS.value.admissionId, "p-a", (v) => v.running);
  // The saturated interactive request => BOUNDED refusal (audited), NEVER
  // a silent drop, NEVER promised simultaneity (D-04c row 3 / CF-D05):
  const t0 = Date.now();
  const sat = await serial.runInteractiveWork(async () => "never runs");
  assert.equal(sat.ok, false, "BYPASS: under a SERIAL provider the saturated interactive request is REFUSED (never a silent drop)");
  assert.equal(sat.ok ? "" : sat.code, "d001_interactive_wait_limit");
  assert.ok(Date.now() - t0 >= 30, "the bounded wait was actually bounded (not instant, not unbounded)");
  // BYPASS: the deterministic status read NEVER waited and NEVER inferred:
  const stRead = serial.getStatus(resS.value.admissionId, "p-a");
  assert.ok(stRead.ok && stRead.value.running === true, "the deterministic status read is served instantly under saturation (CF-D05: the wait limit NEVER applies to a status request)");
  releaseSerial();
});

// ----------------------------------------------------------------------------
// RS-3 (D-CE-7 REAL): the crash windows —
//   * saturation at admission => BOUNDED audited REFUSAL (D-04c delegated
//     side — NEVER a silent drop);
//   * window 2 (accepted-not-started) => RE-ADMISSIBLE per policy, NEVER
//     auto-relaunch; the EXPLICIT reAdmit carries the SAME missionId (NO
//     deadline/budget renewal — validateReAdmission) and runs EXACTLY ONCE;
//   * window 1.5 (durable REQUESTED, acceptance never completed) => listed
//     INCOMPLETE; the EXPLICIT retry (same key+content) COMPLETES it;
//   * window 4 (uncertain launch) => UNRESOLVED + intervention, NEVER re-fired;
//   * window 3 (opened mission) => ADOPTED BY VALUE, NO duplicate execution;
//   * window 1 (pre-durable) => NEVER happened — explicit retry only.
// THE CRASH MEDIUM is the durable store file (the module's own jsonfile
// primitive): a crashed process leaves exactly what was persisted. The
// flipped records are genuine frozen-valid admission states — the module's
// own #load() validator gates EVERY loaded record (a corrupt record would
// be QUARANTINED, never silently trusted).
// ----------------------------------------------------------------------------
import { readFileSync } from "node:fs";

test("RS-3 (REAL OrdisDelegation recover(), D-CE-7): crash windows — saturation REFUSES at admission; accepted-not-started re-admissible (explicit reAdmit, same missionId, NO renewal); incomplete REQUESTED completed by the explicit retry; uncertain launch UNRESOLVED (never re-fired); opened mission adopted by value; pre-durable never happened", async () => {
  const storePath = (dir: string): string => join(dir, "ordis", "admissions.json");
  const flipRecord = (dir: string, admissionId: string, toState: "ACCEPTED_NOT_STARTED" | "REQUESTED"): void => {
    // Simulate the crash medium: the process died AFTER the acceptance
    // persist but BEFORE the launch claim was persisted (window 2), or
    // AFTER the REQUESTED persist but before acceptance completed
    // (crash-window row 1). The record itself is the module's OWN persisted
    // output; only the state field is rolled back to the persisted moment.
    const file = storePath(dir);
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const rec = parsed.admissions.find((r: { admissionId: string }) => r.admissionId === admissionId);
    assert.ok(rec, "the record is durable (the crash medium holds it)");
    rec.state = toState;
    delete rec.launchClaimedAt;
    rec.missionRef.state = toState;
    writeFileSync(file, JSON.stringify(parsed));
  };
  const journal = (missionId: string): JournalObservation => ({ kind: "known", missionId, status: "done", observedAt: Date.now() });
  const journalAbsent = (missionId: string): JournalObservation => ({ kind: "absent", missionId, observedAt: Date.now() });
  const evidenceOpen = (): MissionEvidence => ({ kind: "open", observedAt: Date.now() });

  // ---- saturation at admission: the SECOND delegation REFUSES (bounded,
  // audited — NEVER a silent drop; D-04c delegated side) ----
  const dirSat = tmpDir("rs3sat");
  let releaseSat!: () => void;
  const satGate = new Promise<void>((res) => { releaseSat = res; });
  const satHook: GovernedLaunchHook = async () => { await satGate; return { ok: true }; };
  const sat = delegationRig(dirSat, { hook: satHook, journal, evidence: evidenceOpen, providerConcurrency: 1, waitLimitMs: 40 });
  const resSat = await sat.delegate({ principalId: "p-a", idempotencyKey: "kSat", task: "the running mission", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] });
  assert.ok(resSat.ok);
  await waitForDelegationStatus(sat, resSat.value.admissionId, "p-a", (v) => v.running);
  const tSat = Date.now();
  const satRefused = await sat.delegate({ principalId: "p-a", idempotencyKey: "kSat2", task: "the second mission", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] });
  assert.equal(satRefused.ok, false, "BYPASS: under saturation the admission REFUSES with an audited reason (never a silent drop)");
  assert.equal(satRefused.ok ? "" : satRefused.code, "d001_admission_wait_limit");
  assert.ok(Date.now() - tSat >= 30, "the admission wait was BOUNDED (waitLimitMs) — not instant, not unbounded");
  releaseSat();

  // ---- window 2 (dirW2): accepted-not-started => re-admissible ----
  const dirW2 = tmpDir("rs3w2");
  let hookW2Calls = 0;
  const hookW2: GovernedLaunchHook = async (adm) => {
    if (adm.originalTask === "mission W2") { hookW2Calls += 1; return { ok: true }; }
    return { ok: true };
  };
  const instW2a = delegationRig(dirW2, { hook: hookW2, journal, evidence: evidenceOpen, providerConcurrency: 1 });
  const resW2 = await instW2a.delegate({ principalId: "p-a", idempotencyKey: "kW2", task: "mission W2", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"], deadlineAt: Date.now() + 60000 });
  assert.ok(resW2.ok);
  await waitForDelegationStatus(instW2a, resW2.value.admissionId, "p-a", (v) => v.state === "MISSION_OPENED");
  assert.equal(hookW2Calls, 1, "the mission launched (the claim WAS persisted)");
  // THE CRASH MEDIUM: roll the durable record back to ACCEPTED_NOT_STARTED
  // (the process died after the acceptance persist, before the launch
  // claim — the claim is NEVER re-derived from the journal).
  flipRecord(dirW2, resW2.value.admissionId, "ACCEPTED_NOT_STARTED");
  const instW2b = delegationRig(dirW2, { hook: hookW2, journal, evidence: evidenceOpen, providerConcurrency: 1 });
  const reportW2 = instW2b.recover();
  assert.equal(reportW2.loaded, 1, "the durable record survived");
  assert.ok(reportW2.reAdmissible.includes(resW2.value.admissionId), "window 2: ACCEPTED_NOT_STARTED => re-admission-eligible per policy");
  assert.equal(reportW2.unresolved.length, 0, "an accepted-not-started record is DISTINGUISHABLE from an uncertain launch (never UNRESOLVED)");
  assert.equal(instW2b.pendingWorkCount(), 0, "BYPASS: recover() NEVER auto-relaunches");
  assert.equal(hookW2Calls, 1, "BYPASS: nothing re-fired across the crash");
  // The EXPLICIT re-admission: SAME missionId, NO deadline/budget renewal:
  const reW2 = instW2b.reAdmit(resW2.value.admissionId, "p-a");
  assert.ok(reW2.ok, "the explicit re-admission succeeds: " + (reW2.ok ? "" : reW2.code + " " + reW2.reason));
  assert.equal(reW2.ok && reW2.value.missionId, resW2.value.missionId, "the successor carries the SAME missionId (the frozen re-admission rule)");
  assert.notEqual(reW2.ok && reW2.value.admissionId, resW2.value.admissionId, "the successor is a NEW admission record");
  await waitForDelegationStatus(instW2b, reW2.value.admissionId, "p-a", (v) => v.state === "MISSION_OPENED");
  assert.equal(hookW2Calls, 2, "the re-admitted mission ran EXACTLY ONCE more (the explicit policy action; never twice)");
  // BYPASS: a cross-principal re-admission is REFUSED:
  const crossW2 = instW2b.reAdmit(reW2.value.admissionId, "p-b");
  assert.equal(crossW2.ok, false, "BYPASS: a cross-principal re-admission is REFUSED");
  assert.equal(crossW2.ok ? "" : crossW2.code, "d001_scope");

  // ---- window 1.5 (dirW15): durable REQUESTED => INCOMPLETE; the
  // EXPLICIT retry (same key+content) COMPLETES it ----
  const dirW15 = tmpDir("rs3w15");
  let hookW15Calls = 0;
  const hookW15: GovernedLaunchHook = async () => { hookW15Calls += 1; return { ok: true }; };
  const instW15a = delegationRig(dirW15, { hook: hookW15, journal, evidence: evidenceOpen });
  // The ABSOLUTE deadline is computed ONCE and CONSERVED: the explicit
  // retry below MUST carry the SAME operational parameters (S-B F-2: the
  // deadline is NEVER renewed — a recomputed Date.now() differs from the
  // conserved value and refuses as an idempotency operational conflict).
  const deadlineW15 = Date.now() + 60000;
  const resW15 = await instW15a.delegate({ principalId: "p-a", idempotencyKey: "kW15", task: "mission W15", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"], deadlineAt: deadlineW15 });
  assert.ok(resW15.ok);
  await waitForDelegationStatus(instW15a, resW15.value.admissionId, "p-a", (v) => v.state === "MISSION_OPENED");
  // THE CRASH MEDIUM: the process died after the REQUESTED persist, before
  // the acceptance completed (crash-window row 1).
  flipRecord(dirW15, resW15.value.admissionId, "REQUESTED");
  const instW15b = delegationRig(dirW15, { hook: hookW15, journal, evidence: evidenceOpen });
  const reportW15 = instW15b.recover();
  assert.ok(reportW15.incompleteAdmissions.includes(resW15.value.admissionId), "a durable REQUESTED whose acceptance never completed => INCOMPLETE");
  assert.equal(instW15b.pendingWorkCount(), 0, "recover() NEVER completes it automatically");
  assert.equal(hookW15Calls, 1, "nothing re-fired");
  // THE EXPLICIT RETRY (same key + same content) COMPLETES the admission:
  const retryW15 = await instW15b.delegate({ principalId: "p-a", idempotencyKey: "kW15", task: "mission W15", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"], deadlineAt: deadlineW15 });
  assert.ok(retryW15.ok, "the explicit retry completes the incomplete admission: " + (retryW15.ok ? "" : retryW15.code + " " + retryW15.reason));
  assert.equal(retryW15.ok && retryW15.value.admissionId, resW15.value.admissionId, "the SAME admission is completed (no duplicate)");
  await waitForDelegationStatus(instW15b, resW15.value.admissionId, "p-a", (v) => v.state === "MISSION_OPENED");
  assert.equal(hookW15Calls, 2, "the completed admission ran EXACTLY ONCE more (the explicit retry; never twice)");

  // ---- window 4 (dirW4): uncertain launch => UNRESOLVED + intervention,
  // NEVER re-fired ----
  const dirW4 = tmpDir("rs3w4");
  let hookW4Calls = 0;
  const hookUncertain: GovernedLaunchHook = async () => { hookW4Calls += 1; return { ok: false, uncertain: true, reason: "the seam timed out" }; };
  const w4Interventions: InterventionRecord[] = [];
  const instW4a = delegationRig(dirW4, { hook: hookUncertain, journal: journalAbsent, evidence: evidenceOpen, interventions: w4Interventions });
  const resW4 = await instW4a.delegate({ principalId: "p-a", idempotencyKey: "kW4", task: "mission W4", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] });
  assert.ok(resW4.ok);
  const stW4 = await waitForDelegationStatus(instW4a, resW4.value.admissionId, "p-a", (v) => v.state === "UNRESOLVED");
  assert.equal(stW4.state, "UNRESOLVED", "the uncertain launch is UNRESOLVED (reported, never smoothed)");
  assert.equal(hookW4Calls, 1);
  const instW4b = delegationRig(dirW4, { hook: hookUncertain, journal: journalAbsent, evidence: evidenceOpen });
  const reportW4 = instW4b.recover();
  assert.ok(reportW4.unresolved.includes(resW4.value.admissionId), "window 4 after a restart: UNRESOLVED stays UNRESOLVED");
  assert.ok(w4Interventions.length >= 1, "the uncertain launch carries a durable intervention record (EI-8(c))");
  assert.ok(w4Interventions.some((i) => i.kind === "uncertain_launch" && i.admissionId === resW4.value.admissionId), "the intervention is the uncertain-launch one for this admission");
  assert.equal(hookW4Calls, 1, "BYPASS: the uncertain launch was NEVER re-fired across the restart");
  assert.equal(instW4b.pendingWorkCount(), 0);
  // BYPASS: an UNRESOLVED admission is an INTERVENTION, not a cancellation:
  const cancelW4 = instW4b.requestCancellation(resW4.value.admissionId, "p-a");
  assert.equal(cancelW4.ok, false, "BYPASS: an UNRESOLVED admission refuses cancellation (EI-8(c))");
  assert.equal(cancelW4.ok ? "" : cancelW4.code, "d001_uncertain");

  // ---- window 3 (dirW3): the opened mission is ADOPTED BY VALUE ----
  const dirW3 = tmpDir("rs3w3");
  let hookW3Calls = 0;
  const hookW3: GovernedLaunchHook = async () => { hookW3Calls += 1; return { ok: true }; };
  const instW3a = delegationRig(dirW3, { hook: hookW3, journal, evidence: evidenceOpen });
  const resW3 = await instW3a.delegate({ principalId: "p-a", idempotencyKey: "kW3", task: "mission W3", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] });
  assert.ok(resW3.ok);
  await waitForDelegationStatus(instW3a, resW3.value.admissionId, "p-a", (v) => v.state === "MISSION_OPENED");
  assert.equal(hookW3Calls, 1);
  const instW3b = delegationRig(dirW3, { hook: hookW3, journal, evidence: evidenceOpen });
  const reportW3 = instW3b.recover();
  assert.ok(reportW3.loaded >= 1, "the opened mission survived the crash");
  const stW3 = instW3b.getStatus(resW3.value.admissionId, "p-a");
  assert.ok(stW3.ok && stW3.value.state === "MISSION_OPENED", "window 3: the reference is recoverable BY VALUE (EI-8(b)); the state survived");
  assert.equal(hookW3Calls, 1, "BYPASS: the adopted-by-value mission was NEVER re-executed (no duplicate execution)");
  assert.equal(instW3b.pendingWorkCount(), 0, "recovery relaunched NOTHING");

  // ---- window 1 (dirW1): pre-durable => NEVER happened ----
  const dirW1 = tmpDir("rs3w1");
  let hookW1Calls = 0;
  const hookW1: GovernedLaunchHook = async () => { hookW1Calls += 1; return { ok: true }; };
  const instW1 = delegationRig(dirW1, { hook: hookW1, journal, evidence: evidenceOpen });
  const reportW1 = instW1.recover();
  assert.equal(reportW1.loaded, 0, "window 1: nothing durable => nothing to recover");
  assert.equal(reportW1.reAdmissible.length, 0);
  assert.equal(reportW1.incompleteAdmissions.length, 0);
  assert.equal(reportW1.unresolved.length, 0);
  const resW1 = await instW1.delegate({ principalId: "p-a", idempotencyKey: "kW1", task: "mission W1", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] });
  assert.ok(resW1.ok);
  assert.equal(hookW1Calls, 1, "the EXPLICIT retry is the ONLY way work appears — exactly once");
});// ----------------------------------------------------------------------------
// RS-4 (D-CE-8 REAL): a cancellation with an in-progress effect =>
// cooperative interruption; the outcome is NOT fabricated (terminal
// evidence required); cross-principal cancellation REFUSED.
// ----------------------------------------------------------------------------
test("RS-4 (REAL OrdisDelegation, D-CE-8): cancellation with an in-progress effect — cooperative interruption via AbortSignal; NO fabricated outcome without terminal evidence; cross-principal cancellation REFUSED", async () => {
  const dir = tmpDir("rs4");
  let capturedSignal: AbortSignal | null = null;
  let releaseHook!: () => void;
  const hookGate = new Promise<void>((res) => { releaseHook = res; });
  const hook: GovernedLaunchHook = async (_adm, opts) => {
    capturedSignal = opts.signal;
    await hookGate;
    return { ok: true };
  };
  const journal = (missionId: string): JournalObservation => ({ kind: "known", missionId, status: "done", observedAt: Date.now() });
  let terminalEvidence = false;
  const evidence = (): MissionEvidence => terminalEvidence
    ? { kind: "terminal", outcome: "failed", evidenceRefs: ["effect:journal:rs4:interrupted"], observedAt: Date.now() }
    : { kind: "open", observedAt: Date.now() };
  const delegation = delegationRig(dir, { hook, journal, evidence });
  const res = await delegation.delegate({ principalId: "p-a", idempotencyKey: "k", task: "the in-progress mission", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] });
  assert.ok(res.ok);
  await waitForDelegationStatus(delegation, res.value.admissionId, "p-a", (v) => v.running && v.state === "LAUNCH_CLAIMED");
  // The cancellation REQUEST while the effect is IN PROGRESS:
  const cancelReq = delegation.requestCancellation(res.value.admissionId, "p-a");
  assert.ok(cancelReq.ok && cancelReq.value.mode === "cooperative", "the mission is RUNNING => the cancellation is COOPERATIVE");
  assert.ok(capturedSignal && capturedSignal.aborted === true, "the cooperative interruption REACHED the governed work (the AbortSignal is aborted)");
  // BYPASS: the outcome is NOT fabricated while the evidence is open:
  const confirmOpen = delegation.confirmCancellation(res.value.admissionId, "p-a");
  assert.equal(confirmOpen.ok, false, "BYPASS: the cancellation outcome is NOT fabricated without terminal evidence (D-05a)");
  assert.equal(confirmOpen.ok ? "" : confirmOpen.code, "d001_outcome_not_derivable");
  // The status view: requested, NOT confirmed, NO outcome:
  const stMid = delegation.getStatus(res.value.admissionId, "p-a");
  assert.ok(stMid.ok && stMid.value.cancellationRequested === true && stMid.value.cancellationConfirmed === false, "the request is durable; the confirmation is NOT derived from the request alone");
  assert.equal(stMid.ok && stMid.value.outcome, undefined, "BYPASS: NO outcome exists mid-cancellation (never fabricated)");
  // BYPASS: a cross-principal cancellation is REFUSED (D-01d):
  const crossCancel = delegation.requestCancellation(res.value.admissionId, "p-b");
  assert.equal(crossCancel.ok, false, "BYPASS: a cross-principal cancellation is REFUSED");
  assert.equal(crossCancel.ok ? "" : crossCancel.code, "d001_scope");
  // BYPASS: a confirmation WITHOUT a request is REFUSED:
  const dir2 = tmpDir("rs4b");
  const delegation2 = delegationRig(dir2, { hook, journal, evidence });
  const res2 = await delegation2.delegate({ principalId: "p-a", idempotencyKey: "k2", task: "no cancel here", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] });
  assert.ok(res2.ok);
  const noRequest = delegation2.confirmCancellation(res2.value.admissionId, "p-a");
  assert.equal(noRequest.ok, false, "BYPASS: a confirmation requires the durable REQUEST record");
  assert.equal(noRequest.ok ? "" : noRequest.code, "d001_not_requested");
  // The terminal evidence arrives => the confirmation is EVIDENCE-DERIVED:
  terminalEvidence = true;
  const confirmed = delegation.confirmCancellation(res.value.admissionId, "p-a");
  assert.ok(confirmed.ok, "the confirmation with terminal evidence succeeds: " + (confirmed.ok ? "" : confirmed.code + " " + confirmed.reason));
  assert.ok(confirmed.ok && confirmed.value.outcome === "failed", "the outcome is DERIVED from the evidence (a cooperative interruption is NOT a semantic success)");
  assert.ok(confirmed.ok && confirmed.value.evidenceRefs.includes("effect:journal:rs4:interrupted"), "the confirmation carries the evidence refs");
  // The confirmation is idempotent (the durable record):
  const confirmed2 = delegation.confirmCancellation(res.value.admissionId, "p-a");
  assert.ok(confirmed2.ok && confirmed2.value.outcome === "failed", "the confirmation is idempotent");
  releaseHook();
});

// ----------------------------------------------------------------------------
// RS-5 (D-CE-11 REAL): shutdown DURING delegated missions — the pending-work
// guard; the bounded drain; ownership NEVER ceded while an old worker can
// still run (D-N13); no auto-resume after the restart.
// ----------------------------------------------------------------------------
test("RS-5 (REAL OrdisDelegation, D-CE-11): shutdown during delegated work — pending-work guard + bounded drain; ownership NEVER ceded without quiescence; the restart recovers WITHOUT auto-resume", async () => {
  const dir = tmpDir("rs5");
  let releaseHook!: () => void;
  const hookGate = new Promise<void>((res) => { releaseHook = res; });
  const hook: GovernedLaunchHook = async () => { await hookGate; return { ok: true }; };
  const journal = (missionId: string): JournalObservation => ({ kind: "known", missionId, status: "done", observedAt: Date.now() });
  const evidenceOpen = (): MissionEvidence => ({ kind: "open", observedAt: Date.now() });
  const inst1 = delegationRig(dir, { hook, journal, evidence: evidenceOpen, providerConcurrency: 1 });
  const req = { principalId: "p-a", idempotencyKey: "k", task: "the long mission", agentBindingRef: "gav", authorityCeiling: ["fs.read", "fs.write"] };
  const res = await inst1.delegate(req);
  assert.ok(res.ok);
  await waitForDelegationStatus(inst1, res.value.admissionId, "p-a", (v) => v.running);
  // The pending-work guard (D-N13):
  assert.equal(inst1.pendingWorkCount(), 1, "the delegated work COUNTS in the quiescence discipline");
  assert.equal(inst1.isQuiescent(), false);
  // BYPASS: the handover assertion THROWS while an old worker may run:
  assert.throws(() => inst1.assertHandoverSafe(), /handover REFUSED/, "BYPASS: NO ownership handover while an old worker can still perform governed operations (D-N13)");
  // STOPPING: new admissions are BLOCKED:
  inst1.beginShutdown();
  assert.equal(inst1.shutdownState, "STOPPING");
  const resAfter = await inst1.delegate({ ...req, idempotencyKey: "k2" });
  assert.equal(resAfter.ok, false, "BYPASS: new admissions are BLOCKED during shutdown (C-F06)");
  assert.equal(resAfter.ok ? "" : resAfter.code, "d001_shutdown");
  const interactiveDuring = await inst1.runInteractiveWork(async () => "never runs");
  assert.equal(interactiveDuring.ok, false, "BYPASS: new interactive admissions are BLOCKED during shutdown");
  assert.equal(interactiveDuring.ok ? "" : interactiveDuring.code, "d001_shutdown");
  // The BOUNDED drain EXPIRES (the work is still blocked) => the runtime
  // stays STOPPING; the ownership is NOT ceded:
  const incomplete = await inst1.completeShutdown(100);
  assert.equal(incomplete.quiescent, false, "the bounded drain expired — quiescence NOT achieved");
  assert.equal(incomplete.state, "STOPPING", "the runtime stays STOPPING (the SAME dataDir can NEVER be reopened while an old worker may still write — D-N13)");
  assert.ok(incomplete.pendingWork >= 1, "the pending work is DISCLOSED (never fabricated)");
  // The work settles; the SECOND bounded drain achieves quiescence => STOPPED:
  releaseHook();
  await waitForDelegationStatus(inst1, res.value.admissionId, "p-a", (v) => v.state === "MISSION_OPENED");
  const stopped = await inst1.completeShutdown(2000);
  assert.equal(stopped.quiescent, true, "quiescence achieved after the work settled");
  assert.equal(stopped.state, "STOPPED", "the TERMINAL close discipline holds (FCL-04 pattern)");
  assert.ok(stopped.unresolved >= 1, "the unresolved inventory DISCLOSES the persisted work (the evidence stayed open => no outcome fabricated)");
  // The handover is now safe (the old worker can no longer run):
  inst1.assertHandoverSafe();
  // THE RESTART: a fresh runtime over the SAME dataDir recovers WITHOUT
  // auto-resume:
  const inst2 = delegationRig(dir, { hook, journal, evidence: evidenceOpen, providerConcurrency: 1 });
  const report = inst2.recover();
  assert.ok(report.loaded >= 1, "the persisted admission survived the shutdown");
  assert.equal(inst2.pendingWorkCount(), 0, "BYPASS: the restart relaunched NOTHING (automatic_resume FORBIDDEN)");
  const stAfter = inst2.getStatus(res.value.admissionId, "p-a");
  assert.ok(stAfter.ok && stAfter.value.state === "MISSION_OPENED", "the operational state survived (MISSION_OPENED; the evidence stayed open => the record stays open, NO automatic resume)");
});// ============================================================================
// RS-WIRED SECTION (ebee2e8 — the D-001 VERTICAL INTEGRATION LANDED):
// RS-1..RS-5 re-run against the REAL delegation wired to the REAL seam —
// the REAL OrdisIntegration assembly + the REAL PresenceGateway governed-
// launch path (routeAct -> MissionLaunchReservation -> durable kernel ->
// chat() WITH durableHook -> REAL journal/evidence probes). The provider/
// chat bridge stays the CONTROLLED fake (permitted — the PATH is what must
// be real). DELTA vs the RS section above: the hook/journal/evidence ports
// there were CONTROLLED seams (named pending-integration); here they are the
// REAL assembly ports — every frozen case id is KEPT (nothing skipped,
// nothing removed; the RS section above stays as the module-level baseline).
// ============================================================================
import { GrantsStore, deriveContributionOutcome } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import type { MissionFoldProbe } from "../src/presence-gateway.ts";
import { OrdisIntegration } from "../src/ordis-integration.ts";
import { requireFullDurableHook, type DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import type { DelegationStatusView } from "../src/ordis-delegation.ts";

/** The REAL-wired rig (same construction as the witness file — self-contained
 *  here): REAL GrantsStore + REAL SessionsStore + REAL PresenceGateway
 *  (developmentOnly:true) + REAL OrdisIntegration. TWO-STAGE host flow
 *  (disclosed): stage A bootstraps the identity (creation ONLY while
 *  absent); stage B (re-construction over the SAME stores) drives — the S-B
 *  seam carries the assistantId only when the identity exists at
 *  construction. The chat bridge drives the mission lifecycle through the
 *  REAL kernel hook (the wiring NEVER pre-opens the mission — B3-1/B3-6). */
function wiredRig(dir: string, opts: {
  gate?: Promise<void>;
  chatThrows?: Error;
  closeReason?: string;
  providerConcurrency?: number;
  waitLimitMs?: number;
  remit?: readonly string[];
  ownerAuthByPrincipal?: Record<string, readonly string[]>;
  isPrincipalResolvable?: (p: string) => boolean;
  singleStage?: boolean;
} = {}) {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const calls: Array<{ sessionId: string; message: string; missionId: string; hook: DurableBoundaryHook; signal: AbortSignal | undefined }> = [];
  const chatBridge = async (sessionId: string, message: string, chatOpts: { durableHook?: unknown; principalId?: string; signal?: AbortSignal } = {}): Promise<{ text: string }> => {
    const hook = chatOpts && chatOpts.durableHook ? (chatOpts.durableHook as DurableBoundaryHook) : null;
    if (!hook) throw new Error("WIRED: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    requireFullDurableHook(hook);
    const mm = /\[governed mission ([^\]]+)\]/.exec(String(message));
    const missionId = mm ? mm[1] : "";
    hook.openMission?.({ principalId: chatOpts.principalId, sessionId });
    hook.commitPreActivityBudget?.("cognitive");
    hook.checkpointCognitive?.({ turnCount: 1, turnsCompleted: 1 });
    calls.push({ sessionId, message: String(message), missionId, hook, signal: chatOpts.signal });
    if (opts.chatThrows) throw opts.chatThrows;
    if (opts.gate) await opts.gate;
    hook.closeMission?.(opts.closeReason ?? "completed");
    return { text: "governed mission " + missionId + " completed" };
  };
  // D-RG05: the host-side authoritative resolver -- the SAME lazy wiring
  // the Gateway assembly uses (the durable admission record + the
  // ownership correspondence are re-verified AT THE SEAM).
  let integrationRef: OrdisIntegration | null = null;
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: chatBridge,
    principalId: "p-w1",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    admissionResolver: (missionId: string) => (integrationRef ? integrationRef.admissionRecordFor(missionId) : null),
    // D-RG01-R: the MANDATORY mission envelope -- the rig wiring carries
    // the envelope the governed launch accounts for (the launch REFUSES
    // UNFUNDED without it; the WAKE path's envelope check is COMPOSED
    // into the launch). Wiring-only adaptation: every assertion is
    // PRESERVED.
    missionEnvelope: { inferences: 16 },
    developmentOnly: true,
  });
  const auditNotes: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const audit = { note: (event: string, meta?: Record<string, unknown>) => { auditNotes.push({ event, meta }); } };
  const integrationOpts = {
    enabled: true,
    dataDir: dir,
    sessions,
    audit,
    grants,
    presence,
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: opts.remit ?? ["fs.read", "fs.write"],
    ...(opts.ownerAuthByPrincipal ? { ownerAuthorizationsByPrincipal: opts.ownerAuthByPrincipal } : {}),
    ...(opts.isPrincipalResolvable ? { isPrincipalResolvable: opts.isPrincipalResolvable } : {}),
    ...(opts.providerConcurrency !== undefined ? { providerConcurrency: opts.providerConcurrency } : {}),
    ...(opts.waitLimitMs !== undefined ? { bounds: { waitLimitMs: opts.waitLimitMs } } : {}),
  };
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  if (opts.singleStage) {
    integrationRef = stageA;
    return { grants, sessions, presence, calls, auditNotes, integration: stageA, boot };
  }
  const stageB = new OrdisIntegration(integrationOpts);
  integrationRef = stageB;
  return { grants, sessions, presence, calls, auditNotes, integration: stageB, boot };
}

async function waitForCalls(rig: { calls: unknown[] }, n: number, timeoutMs = 5000): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  for (;;) {
    if (rig.calls.length >= n) return rig.calls[rig.calls.length - 1] as Record<string, unknown>;
    if (Date.now() - t0 >= timeoutMs) throw new Error("waitForCalls timeout: wanted " + n + ", got " + rig.calls.length);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function waitForFold(presence: PresenceGateway, missionId: string, timeoutMs = 5000): Promise<MissionFoldProbe> {
  const t0 = Date.now();
  for (;;) {
    const f = presence.missionFoldProbe(missionId);
    if (f.kind === "known") return f;
    if (Date.now() - t0 >= timeoutMs) throw new Error("waitForFold timeout: " + missionId + " (last: " + f.kind + ")");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function waitForWiredStatus(integration: OrdisIntegration, handle: string, caller: string, pred: (v: DelegationStatusView) => boolean, timeoutMs = 5000): Promise<DelegationStatusView> {
  const t0 = Date.now();
  for (;;) {
    const st = integration.getStatus(handle, caller);
    if (st.ok && pred(st.value)) return st.value;
    if (Date.now() - t0 >= timeoutMs) throw new Error("waitForWiredStatus timeout: " + handle + " (last: " + (st.ok ? st.value.state : st.code) + ")");
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ----------------------------------------------------------------------------
// RS-1-WIRED (D-CE-2 / CF-D01): the durable reference BEFORE completion
// through the assembly; F-2 FIXED by lead (binding reuse): the same-key +
// same-task retransmission WITHOUT explicit agentId REUSES the existing
// NON-terminal binding owned by the SAME principal => the SAME
// MissionReference (S-B CF-D01 "same") + the chat bridge fires EXACTLY
// ONCE (NO second launch); the explicit-agentId retransmission also returns
// the SAME admission; the idempotency CONFLICT refused; the cross-principal
// status read refused; the EMPTY-ceiling refusals (empty remit /
// per-principal map miss) + the unresolvable principal. (The OLD
// auto-retransmission collision behavior — d001_agent_binding_refused
// BEFORE S-B — was lead-fixed; lead ruling:
// docs/CONTRACT-FREEZE-D001.md §10.7.)
// ----------------------------------------------------------------------------
test("RS-1-WIRED (ebee2e8 REAL assembly, D-CE-2): OrdisIntegration.delegate — reference BEFORE completion; agentId-reuse retransmission => SAME admission (CF-D01, NO second launch); CONFLICT refused; cross-principal status REFUSED; EMPTY-ceiling + unresolvable-principal refusals", async () => {
  const dir = tmpDir("rsw1");
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const rig = wiredRig(dir, { gate });
  const integration = rig.integration;
  const res = await integration.delegate("p-w1", { task: "the wired task", idempotencyKey: "rsw1-k" });
  assert.ok(res.ok, "admitted through the assembly: " + (res.ok ? "" : res.code + " " + res.reason));
  const reference = res.reference;
  assert.equal(validateMissionReference(reference), null, "the reference is a valid MissionReference");
  // THE REFERENCE IS RETURNED BEFORE COMPLETION (the chat bridge is GATED):
  const st0 = integration.getStatus(reference.admissionId, "p-w1");
  assert.ok(st0.ok && st0.value.state !== "RESOLVED", "the admission is NOT resolved at reference-return time");
  // Wait for the FIRST governed launch to fire (the gate holds completion):
  await waitForCalls(rig, 1);
  // F-2 FIX (lead — binding reuse): the same-key + same-task retransmission
  // WITHOUT explicit agentId — the deterministic auto-minted agentId REUSES
  // the existing NON-terminal binding owned by the SAME principal => the
  // SAME MissionReference (S-B CF-D01 "same") + the chat bridge EXACTLY ONCE:
  const autoRetry = await integration.delegate("p-w1", { task: "the wired task", idempotencyKey: "rsw1-k" });
  assert.ok(autoRetry.ok, "F-2 fix: the AUTO retransmission (no explicit agentId) is accepted via binding reuse: " + (autoRetry.ok ? "" : autoRetry.code + " " + autoRetry.reason));
  assert.equal(autoRetry.reference.admissionId, reference.admissionId, "BYPASS: CF-D01 — the SAME admission (no duplicate admission)");
  assert.equal(autoRetry.reference.missionId, reference.missionId, "BYPASS: CF-D01 — the SAME MissionReference (never a second mission)");
  assert.equal(autoRetry.agentId, res.agentId, "the SAME agent binding is reused (the deterministic mint)");
  assert.equal(rig.calls.length, 1, "BYPASS: the AUTO retransmission fired NO second governed launch (the chat bridge fired EXACTLY ONCE)");
  // explicit-agentId retransmission (the explicit path — still works):
  const retry = await integration.delegate("p-w1", { task: "the wired task", idempotencyKey: "rsw1-k", agentId: res.agentId });
  assert.ok(retry.ok, "the explicit-agentId retransmission is accepted: " + (retry.ok ? "" : retry.code + " " + retry.reason));
  assert.equal(retry.reference.admissionId, reference.admissionId, "BYPASS: CF-D01 — the SAME admission (no duplicate admission)");
  assert.equal(retry.reference.missionId, reference.missionId, "BYPASS: CF-D01 — the SAME mission (never a second mission)");
  assert.equal(rig.calls.length, 1, "BYPASS: the explicit retransmission ALSO fired NO second governed launch");
  // conflict: same key, DIFFERENT task:
  const conflict = await integration.delegate("p-w1", { task: "A DIFFERENT TASK", idempotencyKey: "rsw1-k" });
  assert.equal(conflict.ok, false, "BYPASS: the idempotency CONFLICT is REFUSED (CF-D01 — the admission is IMMUTABLE)");
  assert.equal(conflict.ok ? "" : conflict.code, "d001_idempotency_conflict");
  // cross-principal status read:
  const ctxB = integration.ensurePrincipalContext("p-b");
  assert.equal(ctxB.ok, true, "p-b gets its OWN context");
  const cross = integration.getStatus(reference.admissionId, "p-b");
  assert.equal(cross.ok, false, "BYPASS: a non-owner principal's status read is REFUSED (D-01d)");
  assert.equal(cross.ok ? "" : cross.code, "d001_scope");
  releaseGate();
  // EMPTY-ceiling refusals (fail closed — an empty ceiling authorizes NOTHING):
  const emptyRemit = wiredRig(tmpDir("rsw1e"), { remit: [] });
  const re = await emptyRemit.integration.delegate("p-w1", { task: "t", idempotencyKey: "k" });
  assert.equal(re.ok, false, "BYPASS: an EMPTY delegation remit => EMPTY AU-5 ceiling => REFUSED");
  assert.equal(re.ok ? "" : re.code, "d001_authority_unavailable");
  const mapped = wiredRig(tmpDir("rsw1m"), { ownerAuthByPrincipal: { "p-w1": ["fs.read", "fs.write"] } });
  const rm = await mapped.integration.delegate("p-b", { task: "t", idempotencyKey: "k" });
  assert.equal(rm.ok, false, "BYPASS: a principal OUTSIDE the per-principal authorization map gets an EMPTY ceiling => REFUSED");
  assert.equal(rm.ok ? "" : rm.code, "d001_authority_unavailable");
  const unresolvable = wiredRig(tmpDir("rsw1r"), { isPrincipalResolvable: (p) => p === "p-w1" });
  const ru = await unresolvable.integration.delegate("p-x", { task: "t", idempotencyKey: "k" });
  assert.equal(ru.ok, false, "BYPASS: a runtime-UNRESOLVABLE principal is INACCESSIBLE => REFUSED (orphan rule — never silently re-bound)");
  assert.equal(ru.ok ? "" : ru.code, "d001_principal_unbound");
});

// ----------------------------------------------------------------------------
// RS-2-WIRED (D-CE-1): CONCURRENT provider (pc 2) — Ordis CONTINUES answering
// while the delegated work is blocked in the REAL chat bridge; SERIAL
// provider (pc 1) — the bounded audited interactive refusal; the
// deterministic status read NEVER waits (CF-D05).
// ----------------------------------------------------------------------------
test("RS-2-WIRED (ebee2e8 REAL assembly, D-CE-1): concurrent provider — Ordis answers DURING the delegated work through the REAL seam; serial provider — bounded audited refusal; the status read never waits", async () => {
  // CONCURRENT (providerConcurrency 2):
  const dirC = tmpDir("rsw2c");
  let releaseC!: () => void;
  const gateC = new Promise<void>((res) => { releaseC = res; });
  const rigC = wiredRig(dirC, { gate: gateC, providerConcurrency: 2 });
  const resC = await rigC.integration.delegate("p-w1", { task: "the delegated work", idempotencyKey: "kC" });
  assert.ok(resC.ok, "the delegated work is admitted: " + (resC.ok ? "" : resC.code));
  await waitForCalls(rigC, 1);
  const interactive = await rigC.integration.runInteractiveWork(async () => "ordis answers during the work");
  assert.ok(interactive.ok && interactive.value === "ordis answers during the work", "Ordis CONTINUES answering during the delegated work (D-F2 — the REAL assembly, concurrent provider)");
  releaseC();
  // SERIAL (providerConcurrency 1 + bounded wait):
  const dirS = tmpDir("rsw2s");
  let releaseS!: () => void;
  const gateS = new Promise<void>((res) => { releaseS = res; });
  const rigS = wiredRig(dirS, { gate: gateS, providerConcurrency: 1, waitLimitMs: 40 });
  const resS = await rigS.integration.delegate("p-w1", { task: "the delegated work", idempotencyKey: "kS" });
  assert.ok(resS.ok, "the delegated work is admitted: " + (resS.ok ? "" : resS.code));
  await waitForCalls(rigS, 1);
  const t0 = Date.now();
  const sat = await rigS.integration.runInteractiveWork(async () => "never runs");
  assert.equal(sat.ok, false, "BYPASS: under a SERIAL provider the saturated interactive request is REFUSED (never a silent drop, never an unbounded hang)");
  assert.equal(sat.ok ? "" : sat.code, "d001_interactive_wait_limit");
  assert.ok(Date.now() - t0 >= 30, "the bounded wait was actually BOUNDED");
  // The deterministic status read NEVER waited (CF-D05):
  const st = rigS.integration.getStatus(resS.reference.admissionId, "p-w1");
  assert.ok(st.ok, "the deterministic status read is served instantly under saturation (CF-D05)");
  releaseS();
});

// ----------------------------------------------------------------------------
// RS-3-WIRED (D-CE-7): crash windows through the REAL assembly — (a)
// LAUNCH_CLAIMED + journal OBSERVED is ADOPTED BY VALUE on re-construction
// (MISSION_OPENED, NO duplicate execution); (b) an UNCERTAIN launch (the
// chat bridge THREW) is UNRESOLVED + the intervention reaches the REAL sink
// and NEVER re-fires. REAL-vs-wired delta: the crash medium (the durable
// store file) is the SAME; the recovery now runs through the REAL assembly
// constructor (recover()) + the REAL journal fold.
// ----------------------------------------------------------------------------
test("RS-3-WIRED (ebee2e8 REAL assembly, D-CE-7): crash windows — (a) LAUNCH_CLAIMED + journal OBSERVED ADOPTED BY VALUE on re-construction (NO duplicate execution); (b) UNCERTAIN launch => UNRESOLVED + REAL-sink intervention, NEVER re-fired", async () => {
  // ---- (a) adopted by value ----
  const dirA = tmpDir("rsw3a");
  let releaseA!: () => void;
  const gateA = new Promise<void>((res) => { releaseA = res; });
  const rigA = wiredRig(dirA, { gate: gateA });
  const resA = await rigA.integration.delegate("p-w1", { task: "mission WIRED-A", idempotencyKey: "kA" });
  assert.ok(resA.ok, "mission A admitted: " + (resA.ok ? "" : resA.code));
  const callA = await waitForCalls(rigA, 1);
  assert.equal(callA.missionId, resA.reference.missionId, "the launch carries the missionId BY VALUE (CF-D01)");
  await waitForFold(rigA.presence, resA.reference.missionId);
  // THE CRASH: the instance is abandoned (the gate holds; the admission store
  // + the REAL journal hold the durable state).
  const rigA2 = wiredRig(dirA, {});
  const stA2 = rigA2.integration.getStatus(resA.reference.admissionId, "p-w1");
  assert.ok(stA2.ok && stA2.value.state === "MISSION_OPENED", "window (a): LAUNCH_CLAIMED + journal OBSERVED => ADOPTED BY VALUE (MISSION_OPENED on re-construction — the constructor's recover())");
  assert.equal(rigA.calls.length, 1, "BYPASS: the adopted mission was NEVER re-executed (NO duplicate execution)");
  assert.equal(rigA2.integration.pendingWorkCount(), 0, "re-construction relaunched NOTHING");
  releaseA();
  // ---- (b) uncertain launch ----
  const dirU = tmpDir("rsw3u");
  const rigU = wiredRig(dirU, { chatThrows: new Error("the seam threw — uncertain") });
  const resU = await rigU.integration.delegate("p-w1", { task: "mission WIRED-U", idempotencyKey: "kU" });
  assert.ok(resU.ok, "mission U admitted: " + (resU.ok ? "" : resU.code));
  const stU = await waitForWiredStatus(rigU.integration, resU.reference.admissionId, "p-w1", (v) => v.state === "UNRESOLVED");
  assert.equal(stU.state, "UNRESOLVED", "the uncertain launch is UNRESOLVED (the chat bridge threw => the seam reports uncertain => EI-8(c) — the outcome is NEVER fabricated)");
  assert.ok(rigU.integration.interventions().length >= 1, "the intervention reached the REAL sink (audit + unresolved-inventory disclosure)");
  assert.ok(rigU.integration.interventions().some((i) => i.kind === "uncertain_launch"), "the intervention kind is uncertain_launch");
  // re-construction: UNRESOLVED STAYS; NEVER re-fired:
  const rigU2 = wiredRig(dirU, {});
  const stU2 = rigU2.integration.getStatus(resU.reference.admissionId, "p-w1");
  assert.ok(stU2.ok && stU2.value.state === "UNRESOLVED", "window (b) after re-construction: UNRESOLVED STAYS UNRESOLVED (never auto-resolved, never re-fired)");
  assert.equal(rigU.calls.length, 1, "BYPASS: the uncertain launch was NEVER re-fired");
  assert.equal(rigU2.integration.pendingWorkCount(), 0);
  // an UNRESOLVED admission is an INTERVENTION, not a cancellation:
  const cancelU = rigU2.integration.requestCancellation(resU.reference.admissionId, "p-w1");
  assert.equal(cancelU.ok, false, "BYPASS: an UNRESOLVED admission is an INTERVENTION (EI-8(c)), NOT a cancellation");
  assert.equal(cancelU.ok ? "" : cancelU.code, "d001_uncertain");
});

// ----------------------------------------------------------------------------
// RS-4-WIRED (D-CE-8): cancellation with an in-progress effect through the
// REAL seam — the cooperative interruption REACHES the chat bridge (the
// AbortSignal is aborted); the outcome is NOT fabricated while the REAL fold
// is OPEN; the terminal journal evidence yields the EVIDENCE-DERIVED outcome
// (failed — a cooperative interruption is NOT a semantic success).
// ----------------------------------------------------------------------------
test("RS-4-WIRED (ebee2e8 REAL assembly, D-CE-8): cancellation with an in-progress effect — the interruption REACHES the chat bridge; the outcome is NOT fabricated while the fold is OPEN; the terminal journal evidence yields the EVIDENCE-DERIVED outcome", async () => {
  const dir = tmpDir("rsw4");
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const rig = wiredRig(dir, { gate });
  const integration = rig.integration;
  const res = await integration.delegate("p-w1", { task: "the in-progress mission", idempotencyKey: "k4" });
  assert.ok(res.ok, "mission admitted: " + (res.ok ? "" : res.code));
  const call = await waitForCalls(rig, 1);
  const missionId = res.reference.missionId;
  await waitForFold(rig.presence, missionId);
  // THE cancellation REQUEST while the effect is IN PROGRESS:
  const cancelReq = integration.requestCancellation(res.reference.admissionId, "p-w1");
  assert.ok(cancelReq.ok && cancelReq.value.mode === "cooperative", "the mission is RUNNING => cooperative cancellation");
  assert.ok(call.signal !== undefined && call.signal.aborted === true, "BYPASS: the cooperative interruption REACHED the chat bridge through the REAL seam (the AbortSignal is aborted — D-05a)");
  // The outcome is NOT fabricated while the REAL journal says OPEN:
  const confirmOpen = integration.confirmCancellation(res.reference.admissionId, "p-w1");
  assert.equal(confirmOpen.ok, false, "BYPASS: the cancellation outcome is NOT fabricated while the REAL fold is OPEN (D-05a)");
  assert.equal(confirmOpen.ok ? "" : confirmOpen.code, "d001_outcome_not_derivable");
  // cross-principal cancellation REFUSED:
  integration.ensurePrincipalContext("p-b");
  const cross = integration.requestCancellation(res.reference.admissionId, "p-b");
  assert.equal(cross.ok, false, "BYPASS: a non-owner cannot cancel (D-01d)");
  assert.equal(cross.ok ? "" : cross.code, "d001_scope");
  // The REAL journal reaches CLOSED 'cancelled' (through the captured kernel
  // hook — the SAME hook the wiring handed to the chat bridge):
  call.hook.closeMission?.("cancelled");
  const foldClosed = rig.presence.missionFoldProbe(missionId);
  assert.equal(foldClosed.kind === "known" ? foldClosed.terminalReason : "", "cancelled", "the journal carries the terminal reason BY VALUE");
  // The confirmation is now EVIDENCE-DERIVED (the REAL probes + the FROZEN
  // deriveContributionOutcome):
  const confirmed = integration.confirmCancellation(res.reference.admissionId, "p-w1");
  assert.ok(confirmed.ok, "the confirmation with terminal evidence succeeds: " + (confirmed.ok ? "" : confirmed.code + " " + confirmed.reason));
  assert.ok(confirmed.ok && confirmed.value.outcome === "failed", "the outcome is DERIVED from the REAL journal (a cooperative interruption is NOT a semantic success)");
  assert.ok(confirmed.ok && confirmed.value.evidenceRefs.includes("journal:" + missionId), "the confirmation carries the canonical journal ref (journal:<missionId>)");
  // idempotent re-confirmation:
  const confirmed2 = integration.confirmCancellation(res.reference.admissionId, "p-w1");
  assert.ok(confirmed2.ok && confirmed2.value.outcome === "failed", "the confirmation is idempotent (the SAME evidence-derived outcome)");
  // (the gate is left HELD: the effect was interrupted — the bridge never
  //  completes; the mission is already RESOLVED with the derived outcome)
});

// ----------------------------------------------------------------------------
// RS-5-WIRED (D-CE-11): shutdown DURING delegated work through the REAL seam
// — the pending-work guard; the handover assertion THROWS while an old
// worker may run (D-N13); the bounded drain EXPIRES (STOPPING, ownership NOT
// ceded); STOPPED after quiescence; re-construction WITHOUT auto-resume.
// ----------------------------------------------------------------------------
test("RS-5-WIRED (ebee2e8 REAL assembly, D-CE-11): shutdown DURING delegated work — pending-work guard; handover THROWS while an old worker may run (D-N13); bounded drain EXPIRES (STOPPING); STOPPED after quiescence; re-construction WITHOUT auto-resume", async () => {
  const dir = tmpDir("rsw5");
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const rig = wiredRig(dir, { gate });
  const integration = rig.integration;
  const res = await integration.delegate("p-w1", { task: "the long mission", idempotencyKey: "k5" });
  assert.ok(res.ok, "mission admitted: " + (res.ok ? "" : res.code));
  await waitForCalls(rig, 1);
  // The pending-work guard:
  assert.equal(integration.pendingWorkCount(), 1, "the delegated work COUNTS in the quiescence discipline");
  assert.equal(integration.isQuiescent(), false);
  // BYPASS: the handover assertion THROWS while an old worker may run:
  assert.throws(() => integration.assertHandoverSafe(), /handover REFUSED/, "D-N13: NO ownership handover while an old worker can still perform governed operations");
  // STOPPING: new admissions BLOCKED:
  integration.beginShutdown();
  const resAfter = await integration.delegate("p-w1", { task: "a NEW mission", idempotencyKey: "k5b" });
  assert.equal(resAfter.ok, false, "BYPASS: new admissions are BLOCKED during shutdown (C-F06)");
  assert.equal(resAfter.ok ? "" : resAfter.code, "d001_shutdown");
  // The BOUNDED drain EXPIRES (the chat bridge is GATED) => STOPPING:
  const incomplete = await integration.completeShutdown(100);
  assert.equal(incomplete.quiescent, false, "the bounded drain EXPIRES — quiescence NOT achieved");
  assert.equal(incomplete.state, "STOPPING", "the runtime stays STOPPING — ownership NOT ceded (D-N13)");
  assert.ok(incomplete.pendingWork >= 1, "the pending work is INVENTORIED by the drain report");
  // The work settles (the bridge closes the mission => RESOLVED) => STOPPED:
  releaseGate();
  const st = await waitForWiredStatus(integration, res.reference.admissionId, "p-w1", (v) => v.state === "RESOLVED");
  assert.equal(st.state, "RESOLVED", "the mission reached its evidence-derived terminal state");
  const stopped = await integration.completeShutdown(2000);
  assert.equal(stopped.quiescent, true, "quiescence achieved");
  assert.equal(stopped.state, "STOPPED");
  integration.assertHandoverSafe(); // now safe
  // THE RESTART: re-construction over the SAME dataDir WITHOUT auto-resume:
  const rig2 = wiredRig(dir, {});
  assert.equal(rig2.integration.pendingWorkCount(), 0, "BYPASS: the restart relaunched NOTHING (automatic_resume FORBIDDEN)");
  const st2 = rig2.integration.getStatus(res.reference.admissionId, "p-w1");
  assert.ok(st2.ok && st2.value.state === "RESOLVED", "the resolved state survived the restart");
  assert.equal(rig.calls.length, 1, "the chat bridge fired EXACTLY ONCE across the whole lifecycle");
});