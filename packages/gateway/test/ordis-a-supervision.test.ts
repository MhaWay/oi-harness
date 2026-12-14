// ============================================================================
// ordis-a-supervision.test.ts — S-A, Tranche D D-001.
// Targeted tests for the SupervisionProjection (packages/gateway/src/
// ordis-supervision.ts), per frozen contract 12 + SPEC D-02/OQ-2/D-01d +
// CF-D05 + the GPT-mapped acceptance items:
//   - D-CE-3 (authority): a caller/principal outside the owner scope is
//     REFUSED at the scope check (possession authorizes NOTHING);
//   - D-CE-4 (isolation): two principals with DISTINCT bindings — no
//     cross-visible state (missions, agents, objectives);
//   - D-INT-2 (contract level): unlinked/unauthorized (unbound, revoked,
//     orphaned, unscoped) callers CANNOT access or control;
//   - CF-D05/D-04c: deterministic status reads are synchronous, never
//     require inference, never subject to the admission wait limit.
//
// UNITS UNDER TEST (the projection + the S-A stores) are NEVER mocked.
// The journal / admission ports are IN-MEMORY ADAPTER SIMULATIONS of the
// LEAD-wired real adapters (the B-003 journal inspect view; the S-B
// admission store) — they stand in for durable state the sibling areas own;
// the projection logic itself is exercised in full. The OBJECTIVES port is
// the REAL ObjectiveRuntime (Tranche C, REUSE_AS_IS — structural).
// ============================================================================

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ObjectiveRuntime, SessionsStore } from "@o-harness/core";
import {
  AssistantIdentityStore,
  GovernedAgentBindingStore,
  PrincipalContextBindingStore,
} from "../src/ordis-identity.ts";
import { SupervisionProjection } from "../src/ordis-supervision.ts";
import type {
  SupervisionAdmissionRecord,
  SupervisionJournalEvidence,
} from "../src/ordis-supervision.ts";

const tmps: string[] = [];
after(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

interface AuditEvent {
  event: string;
  meta?: Record<string, unknown>;
}

interface Harness {
  dir: string;
  sessions: SessionsStore;
  identity: AssistantIdentityStore;
  bindings: PrincipalContextBindingStore;
  agents: GovernedAgentBindingStore;
  objectives: ObjectiveRuntime;
  journalEvidence: Map<string, SupervisionJournalEvidence>;
  admissions: Map<string, SupervisionAdmissionRecord>;
  events: AuditEvent[];
  proj: SupervisionProjection;
  /** Bind a Minion session + a governed agent for the owner principal. */
  bindAgent(agentId: string, ownerPrincipalId: string, ceiling: readonly string[]): string;
  /** Record an admission (S-B adapter simulation). */
  addAdmission(rec: SupervisionAdmissionRecord): void;
}

function harness(dir: string): Harness {
  const sessions = new SessionsStore(dir);
  const anchor = sessions.create("Ordis core anchor", undefined, "core");
  const identity = new AssistantIdentityStore({ dataDir: dir, sessions });
  assert.equal(identity.createIdentity({ assistantId: "ordis-main", coreSessionId: anchor.id }).ok, true);
  const bindings = new PrincipalContextBindingStore({ dataDir: dir, sessions, identity });
  // TWO principals with DISTINCT isolated core contexts (D-CE-4 setup).
  const ctxA = sessions.create("principal A core context", undefined, "core").id;
  const ctxB = sessions.create("principal B core context", undefined, "core").id;
  for (const [pid, ctx] of [["pA", ctxA], ["pB", ctxB]] as const) {
    const r = bindings.bind({
      principalId: pid,
      ownerRef: { technicalPrincipalId: "svc-technical", logicalOwner: "manu-logical" },
      coreContextSessionId: ctx,
    });
    assert.equal(r.ok, true);
  }
  const agents = new GovernedAgentBindingStore({
    dataDir: dir,
    sessions,
    ownerBindingCheck: (principalId) => {
      const active = bindings.assertActive(principalId);
      return active.ok ? null : active.reason;
    },
  });
  const objectives = new ObjectiveRuntime({ stateDir: join(dir, "objectives") });
  const journalEvidence = new Map<string, SupervisionJournalEvidence>();
  const admissions = new Map<string, SupervisionAdmissionRecord>();
  const events: AuditEvent[] = [];
  const proj = new SupervisionProjection({
    principalAccess: {
      checkActive: (principalId) => {
        const active = bindings.assertActive(principalId);
        return active.ok ? null : active.reason;
      },
    },
    agents: { getAgentBinding: (agentId) => agents.getBinding(agentId) },
    journal: { missionState: (missionId) => journalEvidence.get(missionId) },
    admissions: { admissionForMission: (missionId) => admissions.get(missionId) },
    objectives,
    audit: { note: (event, meta) => events.push({ event, meta }) },
  });
  return {
    dir,
    sessions,
    identity,
    bindings,
    agents,
    objectives,
    journalEvidence,
    admissions,
    events,
    proj,
    bindAgent: (agentId, ownerPrincipalId, ceiling) => {
      const minion = sessions.create(agentId + " worker session");
      const bound = agents.bind({
        agentId,
        ownerPrincipalId,
        sessionId: minion.id,
        authorityCeiling: ceiling,
      });
      assert.equal(bound.ok, true);
      return minion.id;
    },
    addAdmission: (rec) => {
      admissions.set(rec.missionId, rec);
    },
  };
}

function admission(rec: Partial<SupervisionAdmissionRecord> & { missionId: string }): SupervisionAdmissionRecord {
  return {
    admissionId: rec.admissionId ?? "adm-" + rec.missionId,
    missionId: rec.missionId,
    state: rec.state ?? "REQUESTED",
    ownerPrincipalId: rec.ownerPrincipalId ?? "pA",
    ...(rec.objectiveId ? { objectiveId: rec.objectiveId } : {}),
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...rec,
  };
}

// ============================================================================
// D-INT-2 — unlinked/unauthorized users CANNOT access or control
// ============================================================================

test("D-INT-2: unbound / revoked / unscoped callers are REFUSED every supervision read", () => {
  const dir = tmpDir("oh-ordis-sup-int2-");
  const h = harness(dir);
  h.bindAgent("minion-1", "pA", ["chat.send"]);
  // An UNBOUND principal (no context binding) cannot access ANY subject.
  const unbound = h.proj.supervise({ kind: "agent", id: "minion-1" }, { principalId: "pUnbound" });
  assert.equal(unbound.ok, false);
  if (unbound.ok) return;
  assert.match(unbound.reason, /NO context binding|refused/i);
  // An UNPRINCIPLED (empty) caller authorizes NOTHING.
  const unscoped = h.proj.supervise({ kind: "agent", id: "minion-1" }, { principalId: "" });
  assert.equal(unscoped.ok, false);
  if (unscoped.ok) return;
  assert.match(unscoped.reason, /caller principal is required/i);
  // A REVOKED principal is refused too (revocation TERMINAL — CF-D02).
  assert.equal(h.bindings.revoke("pA", { revokedBy: "host-admin" }).ok, true);
  const revoked = h.proj.supervise({ kind: "agent", id: "minion-1" }, { principalId: "pA" });
  assert.equal(revoked.ok, false);
  if (revoked.ok) return;
  assert.match(revoked.reason, /revoked/i);
  // The refusals are audited (D-09).
  assert.ok(h.events.some((e) => e.event === "ordis.supervision.refused"));
});

test("the caller context gate itself failing => fail closed", () => {
  const dir = tmpDir("oh-ordis-sup-gate-");
  const h = harness(dir);
  h.bindAgent("minion-1", "pA", ["chat.send"]);
  const broken = new SupervisionProjection({
    principalAccess: {
      checkActive: () => {
        throw new Error("AuthCtx resolution unavailable");
      },
    },
    agents: { getAgentBinding: (agentId) => h.agents.getBinding(agentId) },
  });
  const res = broken.supervise({ kind: "agent", id: "minion-1" }, { principalId: "pA" });
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.match(res.reason, /fail closed/i);
});

// ============================================================================
// D-CE-4 — two principals with DISTINCT bindings: no cross-visible state
// ============================================================================

test("D-CE-4: cross-principal supervision reads are REFUSED (missions/agents/objectives)", () => {
  const dir = tmpDir("oh-ordis-sup-ce4-");
  const h = harness(dir);
  // pA's mission (owner pA).
  h.addAdmission(admission({ missionId: "mission-a", state: "MISSION_OPENED" }));
  h.journalEvidence.set("mission-a", { status: "RUNNING", principalId: "pA" });
  // pA's agent + objective.
  h.bindAgent("minion-a", "pA", ["chat.send"]);
  h.objectives.createObjective({ objectiveId: "obj-a", goal: "goal A", ownerPrincipalId: "pA" });
  // pB has its OWN distinct binding but sees NOTHING of pA's.
  const missionByB = h.proj.supervise({ kind: "mission", id: "mission-a" }, { principalId: "pB" });
  assert.equal(missionByB.ok, false);
  if (missionByB.ok) return;
  assert.match(missionByB.reason, /NOT the owner principal|authorizes nothing/i);
  const agentByB = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pB" });
  assert.equal(agentByB.ok, false);
  const objectiveByB = h.proj.supervise({ kind: "objective", id: "obj-a" }, { principalId: "pB" });
  assert.equal(objectiveByB.ok, false);
  // The OWNER sees its own subjects (scope verified).
  const missionByA = h.proj.supervise({ kind: "mission", id: "mission-a" }, { principalId: "pA" });
  assert.equal(missionByA.ok, true);
  if (missionByA.ok) assert.equal(missionByA.result.scopeVerified, true);
  const agentByA = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pA" });
  assert.equal(agentByA.ok, true);
  const objectiveByA = h.proj.supervise({ kind: "objective", id: "obj-a" }, { principalId: "pA" });
  assert.equal(objectiveByA.ok, true);
  // Possession of an identifier authorizes NOTHING: an unbound third
  // principal holding pA's missionId is still refused.
  const possessor = h.proj.supervise({ kind: "mission", id: "mission-a" }, { principalId: "pStranger" });
  assert.equal(possessor.ok, false);
});

// ============================================================================
// Mission subject — the accepted outcome vocabulary; uncertainty first-class
// ============================================================================

test("mission outcomes: pending / succeeded / failed / indeterminate — never smoothed", () => {
  const dir = tmpDir("oh-ordis-sup-mission-");
  const h = harness(dir);
  // REQUESTED => pending (accepted-but-not-started; D-04a).
  h.addAdmission(admission({ missionId: "m-req", state: "REQUESTED" }));
  const req = h.proj.supervise({ kind: "mission", id: "m-req" }, { principalId: "pA" });
  assert.equal(req.ok, true);
  if (!req.ok) return;
  assert.equal(req.result.outcome, "pending");
  assert.equal(req.result.source, "admission");
  assert.equal(req.result.state, "REQUESTED");
  assert.equal(req.result.schemaVersion, "supervision-result-v1");
  assert.equal(req.result.scopeVerified, true);
  // Journal CLOSED + demonstrable completion => succeeded (the FROZEN
  // deriveContributionOutcome is REUSED — CLOSED is NOT automatically success).
  h.addAdmission(admission({ missionId: "m-done", state: "MISSION_OPENED" }));
  h.journalEvidence.set("m-done", { status: "CLOSED", terminalReason: "run:completed", principalId: "pA" });
  const done = h.proj.supervise({ kind: "mission", id: "m-done" }, { principalId: "pA" });
  assert.equal(done.ok, true);
  if (done.ok) {
    assert.equal(done.result.outcome, "succeeded");
    assert.equal(done.result.source, "journal");
    assert.equal(done.result.state, "CLOSED");
  }
  // Journal CLOSED + failure reason => failed.
  h.addAdmission(admission({ missionId: "m-fail", state: "MISSION_OPENED" }));
  h.journalEvidence.set("m-fail", { status: "CLOSED", terminalReason: "deadline_elapsed", principalId: "pA" });
  const fail = h.proj.supervise({ kind: "mission", id: "m-fail" }, { principalId: "pA" });
  assert.equal(fail.ok, true);
  if (fail.ok) {
    assert.equal(fail.result.outcome, "failed");
    assert.equal(fail.result.source, "journal");
  }
  // Journal CLOSED WITHOUT a recognizable reason => indeterminate (an
  // unrecognizable termination is NEVER compensated by attributing success).
  h.addAdmission(admission({ missionId: "m-unk", state: "MISSION_OPENED" }));
  h.journalEvidence.set("m-unk", { status: "CLOSED", principalId: "pA" });
  const unk = h.proj.supervise({ kind: "mission", id: "m-unk" }, { principalId: "pA" });
  assert.equal(unk.ok, true);
  if (unk.ok) assert.equal(unk.result.outcome, "indeterminate");
  // UNRESOLVED admission => indeterminate + the EI-8(c) uncertainty.
  h.addAdmission(admission({ missionId: "m-unc", state: "UNRESOLVED" }));
  const unc = h.proj.supervise({ kind: "mission", id: "m-unc" }, { principalId: "pA" });
  assert.equal(unc.ok, true);
  if (unc.ok) {
    assert.equal(unc.result.outcome, "indeterminate");
    assert.ok(unc.result.uncertainty, "uncertainty must be REPORTED");
    assert.match(unc.result.uncertainty, /EI-8\(c\)|UNCERTAIN/i);
  }
  // RESOLVED admission WITHOUT observable journal evidence => indeterminate
  // (an unverified outcome is NEVER reported as success).
  h.addAdmission(admission({ missionId: "m-res", state: "RESOLVED" }));
  const res = h.proj.supervise({ kind: "mission", id: "m-res" }, { principalId: "pA" });
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.result.outcome, "indeterminate");
  // An UNKNOWN mission (no durable source) => REFUSED (possession of a
  // missionId authorizes NOTHING; fail closed — no inference).
  const ghost = h.proj.supervise({ kind: "mission", id: "m-ghost" }, { principalId: "pA" });
  assert.equal(ghost.ok, false);
  if (ghost.ok) return;
  assert.match(ghost.reason, /NO durable source|authorizes nothing/i);
});

test("journal-only missions (no admission): owner from the journal; NOT CLOSED => indeterminate", () => {
  const dir = tmpDir("oh-ordis-sup-journalonly-");
  const h = harness(dir);
  h.journalEvidence.set("m-j", { status: "RUNNING", principalId: "pA" });
  const own = h.proj.supervise({ kind: "mission", id: "m-j" }, { principalId: "pA" });
  assert.equal(own.ok, true);
  if (!own.ok) return;
  assert.equal(own.result.outcome, "indeterminate");
  assert.equal(own.result.source, "journal");
  assert.match(own.result.uncertainty ?? "", /NOT CLOSED|no outcome yet/i);
  // A journal WITHOUT a principalId and WITHOUT an admission => the owner
  // fails CLOSED (an unverifiable principal is NEVER counted as the owner's).
  h.journalEvidence.set("m-noowner", { status: "RUNNING" });
  const noOwner = h.proj.supervise({ kind: "mission", id: "m-noowner" }, { principalId: "pA" });
  assert.equal(noOwner.ok, false);
});

test("unreadable sources fail closed (never smoothed into success)", () => {
  const dir = tmpDir("oh-ordis-sup-unreadable-");
  const h = harness(dir);
  h.addAdmission(admission({ missionId: "m-x", state: "MISSION_OPENED" }));
  const throwing = new SupervisionProjection({
    principalAccess: {
      checkActive: (p) => (h.bindings.assertActive(p).ok ? null : "unbound"),
    },
    admissions: { admissionForMission: (id) => h.admissions.get(id) },
    journal: {
      missionState: () => {
        throw new Error("journal fold corrupted");
      },
    },
  });
  const res = throwing.supervise({ kind: "mission", id: "m-x" }, { principalId: "pA" });
  assert.equal(res.ok, true, "the admission state is still authoritative");
  if (!res.ok) return;
  assert.equal(res.result.outcome, "pending");
  assert.match(res.result.uncertainty ?? "", /UNREADABLE/i);
});

// ============================================================================
// Objective subject — lifecycle projection over the REAL ObjectiveRuntime
// ============================================================================

test("objective lifecycle => the accepted vocabulary (blocked => indeterminate, PO-10)", () => {
  const dir = tmpDir("oh-ordis-sup-objective-");
  const h = harness(dir);
  h.objectives.createObjective({ objectiveId: "obj-1", goal: "goal 1", ownerPrincipalId: "pA" });
  // active => pending.
  const active = h.proj.supervise({ kind: "objective", id: "obj-1" }, { principalId: "pA" });
  assert.equal(active.ok, true);
  if (!active.ok) return;
  assert.equal(active.result.outcome, "pending");
  assert.equal(active.result.state, "active");
  assert.equal(active.result.source, "objectives");
  // blocked => indeterminate (an indeterminate predecessor BLOCKS dependent
  // work — the legacy leniency is NOT adopted, D-05a/PO-10).
  h.objectives.setLifecycle("obj-1", "blocked", "predecessor indeterminate");
  const blocked = h.proj.supervise({ kind: "objective", id: "obj-1" }, { principalId: "pA" });
  assert.equal(blocked.ok, true);
  if (blocked.ok) {
    assert.equal(blocked.result.outcome, "indeterminate");
    assert.match(blocked.result.uncertainty ?? "", /PO-10|blocked/i);
  }
  // A FRESH objective: completed => succeeded; cancelled => failed (host
  // action — NO success evidence attributed).
  h.objectives.createObjective({ objectiveId: "obj-2", goal: "goal 2", ownerPrincipalId: "pA" });
  h.objectives.setLifecycle("obj-2", "completed", "done");
  const completed = h.proj.supervise({ kind: "objective", id: "obj-2" }, { principalId: "pA" });
  assert.equal(completed.ok, true);
  if (completed.ok) {
    assert.equal(completed.result.outcome, "succeeded");
    // Honest projection: the lifecycle record rests on NO contributions.
    assert.match(completed.result.uncertainty ?? "", /lifecycle record alone|NO recorded contributions/i);
  }
  h.objectives.createObjective({ objectiveId: "obj-3", goal: "goal 3", ownerPrincipalId: "pA" });
  h.objectives.setLifecycle("obj-3", "cancelled", "owner cancelled");
  const cancelled = h.proj.supervise({ kind: "objective", id: "obj-3" }, { principalId: "pA" });
  assert.equal(cancelled.ok, true);
  if (cancelled.ok) {
    assert.equal(cancelled.result.outcome, "failed");
    assert.match(cancelled.result.uncertainty ?? "", /cancelled|NO success evidence/i);
  }
  // An UNKNOWN objective refuses (fail closed; no inference).
  const ghost = h.proj.supervise({ kind: "objective", id: "obj-ghost" }, { principalId: "pA" });
  assert.equal(ghost.ok, false);
});

test("verifiedEffects = the canonical identities from the verified-effects registry (FCL-03)", () => {
  const dir = tmpDir("oh-ordis-sup-effects-");
  const h = harness(dir);
  // The registry content is SIMULATED at the adapter level (the ATTESTED
  // registerVerifiedEffect path is Tranche-C tested; here the projection
  // fidelity over the registry is what is under test). The REAL
  // ObjectiveRuntime stores + aggregates the registry.
  h.objectives.createObjective({ objectiveId: "obj-e", goal: "goal e", ownerPrincipalId: "pA" });
  h.objectives.recordContribution("obj-e", {
    missionId: "m-e1",
    role: "primary",
    outcome: "succeeded",
    verifiedEffects: ["effect-canonical-1", "effect-canonical-2"],
  });
  const objRead = h.proj.supervise({ kind: "objective", id: "obj-e" }, { principalId: "pA" });
  assert.equal(objRead.ok, true);
  if (!objRead.ok) return;
  assert.deepEqual(objRead.result.verifiedEffects, ["effect-canonical-1", "effect-canonical-2"]);
  // Mission-scoped projection: the contribution of mission m-e1 surfaces
  // ITS effects ONLY (never another mission's effects).
  h.addAdmission(
    admission({ missionId: "m-e1", state: "MISSION_OPENED", ownerPrincipalId: "pA", objectiveId: "obj-e" }),
  );
  h.journalEvidence.set("m-e1", { status: "CLOSED", terminalReason: "completed", principalId: "pA" });
  const missionRead = h.proj.supervise({ kind: "mission", id: "m-e1" }, { principalId: "pA" });
  assert.equal(missionRead.ok, true);
  if (!missionRead.ok) return;
  assert.equal(missionRead.result.outcome, "succeeded");
  assert.deepEqual(missionRead.result.verifiedEffects, ["effect-canonical-1", "effect-canonical-2"]);
});

// ============================================================================
// Agent subject — governed binding projection (ledger source)
// ============================================================================

test("agent subject: bound/delegating pending; terminal evidence-derived outcomes", () => {
  const dir = tmpDir("oh-ordis-sup-agent-");
  const h = harness(dir);
  h.bindAgent("minion-a", "pA", ["chat.send", "device.read"]);
  const bound = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pA" });
  assert.equal(bound.ok, true);
  if (!bound.ok) return;
  assert.equal(bound.result.outcome, "pending");
  assert.equal(bound.result.state, "bound");
  assert.equal(bound.result.source, "ledger");
  // delegating => pending.
  assert.equal(h.agents.setState("minion-a", { to: "delegating" }).ok, true);
  const delegating = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pA" });
  assert.equal(delegating.ok, true);
  if (delegating.ok) assert.equal(delegating.result.outcome, "pending");
  // terminal (evidence-derived by the STORE, D-05a) => succeeded.
  assert.equal(
    h.agents
      .setState("minion-a", {
        to: "terminal",
        terminalState: "done",
        evidence: { source: "journal", ref: "journal-line-42", observedAt: 1_700_000_003_000 },
      })
      .ok,
    true,
  );
  const done = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pA" });
  assert.equal(done.ok, true);
  if (done.ok) {
    assert.equal(done.result.outcome, "succeeded");
    assert.equal(done.result.state, "terminal");
  }
  // killed / cancelled_confirmed => failed WITH the honest uncertainty
  // (a non-success terminal — never a semantic judgment, never smoothed).
  h.bindAgent("minion-b", "pA", ["chat.send"]);
  assert.equal(h.agents.setState("minion-b", { to: "delegating" }).ok, true);
  assert.equal(
    h.agents
      .setState("minion-b", {
        to: "terminal",
        terminalState: "killed",
        evidence: { source: "contributions", ref: "contribution-7", observedAt: 1_700_000_004_000 },
      })
      .ok,
    true,
  );
  const killed = h.proj.supervise({ kind: "agent", id: "minion-b" }, { principalId: "pA" });
  assert.equal(killed.ok, true);
  if (killed.ok) {
    assert.equal(killed.result.outcome, "failed");
    assert.match(killed.result.uncertainty ?? "", /KILLED/i);
  }
  // An UNKNOWN agent refuses (fail closed).
  const ghost = h.proj.supervise({ kind: "agent", id: "minion-ghost" }, { principalId: "pA" });
  assert.equal(ghost.ok, false);
  if (ghost.ok) return;
  assert.match(ghost.reason, /NO durable governed binding/i);
});

// ============================================================================
// CF-D05/D-04c — deterministic reads: synchronous, no inference, no wait limit
// ============================================================================

test("CF-D05: deterministic reads are SYNCHRONOUS and never subject to the admission wait limit", () => {
  const dir = tmpDir("oh-ordis-sup-cfd05-");
  const h = harness(dir);
  h.bindAgent("minion-a", "pA", ["chat.send"]);
  h.addAdmission(admission({ missionId: "m-s", state: "MISSION_OPENED" }));
  // The marker: the supervision reads ARE the deterministic reads.
  assert.equal(h.proj.isDeterministicRead(), true);
  // supervise() returns a PLAIN result — never a Promise (no async wait
  // path exists; waitLimitMs concerns the ADMISSION only, never a status read).
  const agentRead = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pA" });
  assert.equal(agentRead.ok, true);
  const missionRead = h.proj.supervise({ kind: "mission", id: "m-s" }, { principalId: "pA" });
  assert.equal(missionRead.ok, true);
  for (const read of [agentRead, missionRead]) {
    assert.equal(typeof (read as unknown as { then?: unknown }).then, "undefined");
    if (read.ok) {
      assert.ok(Number.isFinite(read.result.observedAt));
      assert.equal(read.result.scopeVerified, true);
    }
  }
  // The reads work WITHOUT the journal/admissions/objectives ports at all
  // (the agent subject rests on the durable binding record alone — no
  // inference is required to serve a deterministic status read).
  const minimal = new SupervisionProjection({
    principalAccess: {
      checkActive: (p) => (h.bindings.assertActive(p).ok ? null : "unbound"),
    },
    agents: { getAgentBinding: (agentId) => h.agents.getBinding(agentId) },
  });
  const minimalRead = minimal.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pA" });
  assert.equal(minimalRead.ok, true);
});

// ============================================================================
// D-09 — every supervision action is structured-audited
// ============================================================================

test("every supervision read AND refusal is audited (D-09)", () => {
  const dir = tmpDir("oh-ordis-sup-audit-");
  const h = harness(dir);
  h.bindAgent("minion-a", "pA", ["chat.send"]);
  const read = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pA" });
  assert.equal(read.ok, true);
  const refuse = h.proj.supervise({ kind: "agent", id: "minion-a" }, { principalId: "pB" });
  assert.equal(refuse.ok, false);
  const readEvents = h.events.filter((e) => e.event === "ordis.supervision.read");
  const refuseEvents = h.events.filter((e) => e.event === "ordis.supervision.refused");
  assert.equal(readEvents.length, 1);
  assert.equal(refuseEvents.length, 1);
  assert.equal(readEvents[0]?.meta?.subjectId, "minion-a");
  assert.equal(refuseEvents[0]?.meta?.callerPrincipalId, "pB");
});

// ============================================================================
// Subject-shape validation (fail closed)
// ============================================================================

test("bad subject shapes refuse (fail closed)", () => {
  const dir = tmpDir("oh-ordis-sup-shape-");
  const h = harness(dir);
  const badKind = h.proj.supervise(
    // @ts-expect-error — deliberately outside the frozen subject vocabulary.
    { kind: "daemon", id: "x" },
    { principalId: "pA" },
  );
  assert.equal(badKind.ok, false);
  const emptyId = h.proj.supervise({ kind: "agent", id: "" }, { principalId: "pA" });
  assert.equal(emptyId.ok, false);
  // A missing principalAccess constructor => the projection itself refuses
  // to exist (an unscoped caller authorizes NOTHING).
  assert.throws(() => new SupervisionProjection({} as never), /principalAccess is REQUIRED/);
});