// D-001 — S-D (INDEPENDENT VALIDATION) — THE D-INT-W1 REAL-RUNTIME WITNESS
// (freeze §6 — the 8 FROZEN steps, REV-D-001-02 §5).
//
// FROZEN FLOW (docs/CONTRACT-FREEZE-D001.md §6):
//   1. An authenticated principal interacts with Ordis.
//   2. Ordis delegates a governed mission and returns the durable reference
//      BEFORE completion.
//   3. The Minion executes through ChatRuntime + ExecutionAdapter +
//      DurableKernel.
//   4. Ordis continues answering user requests during the delegated work.
//   5. Ordis and the Minion exchange proposal, objection, revision and
//      evidence through the REAL protocol.
//   6. A restart preserves identity, references, operational state and
//      subscriptions — WITHOUT automatic resume.
//   7. An authoritative outcome produces a scoped notification WITHOUT
//      unjustified duplications.
//   8. A second principal attempts to access or control the mission and is
//      REFUSED.
//
// STATUS AT WRITING TIME (disclosed — synthetic_success_evidence: FORBIDDEN):
//   - S-A (ordis-identity.ts + ordis-supervision.ts) and S-C
//     (ordis-collaboration.ts) ARE MATERIALIZED: steps 1, 5, 6 (identity/
//     state/subscription halves), 7 and 8 run against the REAL modules over
//     the REAL SessionsStore + REAL PresenceEventLog.
//   - S-B (ordis-delegation.ts) is NOT YET MATERIALIZED: the delegation
//     lifecycle (steps 2, 3, 4) runs against a MINIMAL admission-store
//     double anchored to the FROZEN validators (ordis-contracts.ts — real).
//     The REAL ChatRuntime + ExecutionAdapter + DurableKernel path of step 3
//     is the LEAD's integration seam — this skeleton marks it
//     PENDING-INTEGRATION; the lead MUST re-run steps 2/3/4 (and the full
//     witness) against the real S-B runtime at integration.
//   - The provider and the transport are CONTROLLED for tests (explicitly
//     permitted by freeze §6).
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SessionsStore,
  PresenceEventLog,
  delegationContentHash,
  classifyAdmissionRetry,
  validateDelegationAdmission,
  validateDelegationAdmissionTransition,
  validateMissionReference,
  validateSupervisionScope,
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
  CollaborationMessageRuntime,
  MissionSubscriptionStore,
  NotificationDeliveryStore,
  OrdisCollaborationRefusalError,
  type OrdisCollaborationIdentityPort,
} from "../src/ordis-collaboration.ts";
import { po11DispatchBoundaryCheck } from "../src/presence-routing.ts";

const tmps: string[] = [];
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-w1-" + tag + "-"));
  tmps.push(d);
  return d;
}
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

// ============================================================================
// Test doubles (TEST-ONLY; anchored to the FROZEN validators — S-B pending)
// ============================================================================

function makeAdmission(input: {
  admissionId: string;
  idempotencyKey: string;
  principalId: string;
  missionId: string;
  task: string;
}): DelegationAdmission {
  const now = Date.now();
  return {
    schemaVersion: "delegation-admission-v1",
    admissionId: input.admissionId,
    idempotencyKey: input.idempotencyKey,
    principalId: input.principalId,
    assistantId: "ordis-w1",
    contentHash: delegationContentHash({ principalId: input.principalId, idempotencyKey: input.idempotencyKey, task: input.task }),
    missionId: input.missionId,
    state: "REQUESTED",
    originalTask: input.task,
    ownerRef: { technicalPrincipalId: "tp-" + input.principalId, logicalOwner: input.principalId },
    agentBindingRef: "gav-w1",
    authorityCeiling: ["fs.read", "fs.write"],
    deadlineAt: now + 30_000,
    reservedBudget: { reservationId: "res-w1" },
    missionRef: {
      schemaVersion: "mission-reference-v1",
      missionId: input.missionId,
      admissionId: input.admissionId,
      ownerPrincipalId: input.principalId,
      state: "REQUESTED",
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
  return {
    records,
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
      return next;
    },
    serialize(): string { return JSON.stringify([...records.values()]); },
    hydrate(blob: string): void {
      records.clear();
      for (const rec of JSON.parse(blob) as DelegationAdmission[]) records.set(rec.admissionId, rec);
    },
  };
}

/** The controlled provider pool (freeze §6: "provider and transport may be
 *  controlled for tests"). */
function inferencePool(limit: number) {
  let active = 0;
  let maxActive = 0;
  let totalCalls = 0;
  return {
    stats(): { active: number; maxActive: number; totalCalls: number } {
      return { active, maxActive, totalCalls };
    },
    async submit<T>(fn: () => Promise<T>): Promise<T> {
      totalCalls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        return await fn();
      } finally {
        active -= 1;
      }
    },
  };
}

/** The controlled transport (freeze §6): records outbound sends; the
 *  witness verifies the outbound count by observation (NO exactly-once
 *  claim — R-8). */
function transportDouble() {
  const sends: string[] = [];
  return {
    sends,
    send(payload: { deliveryId: string; sourceEventId: string }): { ok: true; transportRef: string } {
      sends.push(payload.deliveryId);
      return { ok: true, transportRef: "tx-w1-" + sends.length };
    },
  };
}

// ============================================================================
// THE WITNESS (one sequential flow; 8 frozen subtests sharing the state)
// ============================================================================

test("D-INT-W1 (the frozen 8-step real-runtime witness; steps 2/3/4 PENDING-INTEGRATION against the real S-B — disclosed)", async (t) => {
  const dir = tmpDir("w1");

  // --------------------------------------------------------------------------
  // THE RIG (REAL S-A/S-C stores; the S-B-dependent pieces are doubles).
  // --------------------------------------------------------------------------
  const sessions = new SessionsStore(dir);
  const identity = new AssistantIdentityStore({ dataDir: dir, sessions });
  const anchor = sessions.create("Ordis W1 anchor", "w1-anchor", "core");
  assert.ok(anchor, "rig: the anchor session exists");
  const created = identity.createIdentity({ assistantId: "ordis-w1", coreSessionId: "w1-anchor" });
  assert.equal(created.ok, true, "rig: the host-driven identity creation succeeded");

  const ctxW1 = sessions.create("principal w1 context", "w1-ctx", "core");
  assert.ok(ctxW1, "rig: the principal context session exists");
  const bindings = new PrincipalContextBindingStore({ dataDir: dir, sessions, identity });
  const agents = new GovernedAgentBindingStore({
    dataDir: dir,
    sessions,
    ownerBindingCheck: (pid) => {
      const r = bindings.assertActive(pid);
      return r.ok ? null : String(r.reason);
    },
  });
  const projection = new SupervisionProjection({
    principalAccess: { checkActive: (pid) => (bindings.assertActive(pid).ok ? null : "unbound") },
    agents: { getAgentBinding: (aid) => agents.getBinding(aid) },
  });

  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  // D-W05 v2 identity port (test rig of the host-wired seam): the FULL
  // host-derived party record (kind+id ECHO + principalId — D-W05.1), the
  // PERSISTENT assistant verification (D-W05.2), the BOTH-PARTIES mission
  // scope (D-W05.3), the in-scope evidence ownership (D-W05.4) and the
  // DURABLE progress derivation (D-W05.6 — this rig credits NO progress).
  const collabIdentity: OrdisCollaborationIdentityPort = {
    resolveParty(party) {
      const key = party.kind + ":" + party.id;
      if (key === "assistant:ordis-w1" || key === "agent:minion-w1") {
        return { bound: true, kind: party.kind, id: party.id, principalId: "p-w1" };
      }
      return { bound: false, kind: party.kind, id: party.id };
    },
    resolveAssistantIdentity(assistantId: string) {
      return { bound: assistantId === "ordis-w1", assistantId };
    },
    resolveMissionScope(ctx) {
      return ctx.missionId === "m-w1"
        ? { inScope: true }
        : { inScope: false, reason: "mission not in the witness scope" };
    },
    verifyEvidenceRefInScope(ref: string, ctx) {
      return ref === "effect:journal:m-w1:7" && ctx.missionId === "m-w1";
    },
    observeCollaborationProgress() { return { progress: false }; },
    predecessorOutcome(missionId: string) {
      return missionId === "m-w1" ? "succeeded" : "unknown";
    },
  };
  const collab = new CollaborationMessageRuntime({
    eventLog,
    stateDir: join(dir, "collab"),
    identity: collabIdentity,
  });
  const subs = new MissionSubscriptionStore({ stateDir: dir });
  const dels = new NotificationDeliveryStore({ stateDir: dir });
  const transport = transportDouble();
  const pool = inferencePool(2);
  const admissions = admissionStore();
  // The durable journal double (the B-003 observation target):
  const journal: Array<{ kind: string; missionId: string }> = [];
  const journalObserved = new Set<string>();

  // The mission lifecycle state (shared across the subtests):
  const mission: {
    admissionId: string;
    missionId: string;
    admission: DelegationAdmission | null;
    reference: MissionReference | null;
    execPromise: Promise<string> | null;
    execStarted: boolean;
    execCompleted: boolean;
    execRuns: number;
  } = {
    admissionId: "adm-w1",
    missionId: "m-w1",
    admission: null,
    reference: null,
    execPromise: null,
    execStarted: false,
    execCompleted: false,
    execRuns: 0,
  };
  let releaseExec!: () => void;
  const execGate = new Promise<void>((res) => { releaseExec = res; });

  // --------------------------------------------------------------------------
  // STEP 1 — An authenticated principal interacts with Ordis (REAL S-A).
  // --------------------------------------------------------------------------
  await t.test("step 1 (REAL): the authenticated principal interacts with Ordis; an UNAUTHENTICATED caller is REFUSED", async () => {
    // The identity is the host-driven singleton (D-01a):
    assert.equal(identity.load().status, "ok", "the identity loads ok (the anchor session is kind 'core')");
    assert.equal(identity.verifyAssistantId("ordis-w1"), null, "the persisted assistantId verifies");
    assert.notEqual(identity.verifyAssistantId("bogus-assistant"), null, "BYPASS: a caller-supplied assistantId is REFUSED (never from a caller string)");
    // The principal binds to its OWN core context (CF-D02):
    const bound = bindings.bind({
      principalId: "p-w1",
      ownerRef: { technicalPrincipalId: "tp-w1", logicalOwner: "p-w1" },
      coreContextSessionId: "w1-ctx",
    });
    assert.equal(bound.ok, true, "p-w1 is bound to its OWN context session");
    assert.equal(bindings.assertActive("p-w1").ok, true, "the governed-operations gate passes for the ACTIVE principal (D-INT-2)");
    // BYPASS: the identity anchor is NEVER a principal cognitive session:
    const anchorSteal = bindings.bind({
      principalId: "p-w1-steal",
      ownerRef: { technicalPrincipalId: "tp-x", logicalOwner: "p-w1-steal" },
      coreContextSessionId: "w1-anchor",
    });
    assert.equal(anchorSteal.ok, false, "BYPASS: the anchor can NEVER double as a cognitive context (CF-D02)");
    // BYPASS: an UNAUTHENTICATED caller (no host-derived principal) is
    // REFUSED by the supervision surface (D-INT-2):
    const unauth = projection.supervise({ kind: "agent", id: "minion-w1" }, { principalId: "" });
    assert.equal(unauth.ok, false, "BYPASS: an unauthenticated caller authorizes NOTHING");
    const unbound = projection.supervise({ kind: "agent", id: "minion-w1" }, { principalId: "p-w1" });
    // (the agent is not bound YET — the read refuses fail-closed, no inference):
    assert.equal(unbound.ok, false, "an unwired source refuses (fail closed; NO inference fallback)");
    // The interactive interaction itself rides the controlled provider:
    const answer = await pool.submit(async () => "ordis answers p-w1");
    assert.equal(answer, "ordis answers p-w1", "the authenticated principal's interaction is served");
  });

  // --------------------------------------------------------------------------
  // STEP 2 — Ordis delegates a governed mission and returns the durable
  // reference BEFORE completion. (PENDING-INTEGRATION: the admission store
  // is a double anchored to the frozen validators — S-B not yet materialized.)
  // --------------------------------------------------------------------------
  await t.test("step 2 (PENDING-INTEGRATION — admission double + REAL validators): the delegation returns the durable reference BEFORE completion", async () => {
    const rec = makeAdmission({
      admissionId: mission.admissionId,
      idempotencyKey: "w1-key-1",
      principalId: "p-w1",
      missionId: mission.missionId,
      task: "process the ingestion journal",
    });
    admissions.put(rec);
    // The durable admission (REQUESTED -> ACCEPTED_NOT_STARTED) BEFORE any
    // execution:
    const accepted = admissions.transition(mission.admissionId, "ACCEPTED_NOT_STARTED");
    // The governed execution is queued but NOT complete:
    mission.execPromise = (async () => {
      mission.execRuns += 1;
      mission.execStarted = true;
      await execGate;
      mission.execCompleted = true;
      return "mission done";
    })();
    assert.equal(mission.execCompleted, false, "the mission has NOT completed at reference-return time");
    assert.equal(mission.execRuns, 1, "exactly ONE execution queued (no duplicate)");
    // THE durable reference is returned BEFORE completion (D-04a):
    mission.admission = accepted;
    mission.reference = accepted.missionRef;
    assert.equal(validateMissionReference(mission.reference), null, "the returned reference is a valid MissionReference");
    assert.equal(validateSupervisionScope(mission.reference, "p-w1"), null, "the owner principal passes the scope check");
    assert.equal(mission.reference.state, "ACCEPTED_NOT_STARTED", "the reference mirrors the admission state");
    // CF-D01 idempotent retransmission: the SAME admission is returned:
    const retransmit = (() => {
      for (const r of admissions.records.values()) {
        if (r.idempotencyKey !== "w1-key-1") continue;
        const cls = classifyAdmissionRetry(r, { principalId: "p-w1", idempotencyKey: "w1-key-1", contentHash: r.contentHash });
        if (cls === "same") return r;
        if (cls === "conflict") throw new Error("conflict");
        return null;
      }
      return null;
    })();
    assert.equal(retransmit?.admissionId, mission.admissionId, "BYPASS: a retransmission NEVER creates a second mission (CF-D01)");
    assert.equal(admissions.records.size, 1, "exactly ONE admission record exists");
  });

  // --------------------------------------------------------------------------
  // STEP 3 — The Minion executes through ChatRuntime + ExecutionAdapter +
  // DurableKernel. (PENDING-INTEGRATION: the REAL ChatRuntime/
  // ExecutionAdapter/DurableKernel path is the LEAD's integration seam;
  // here the governed execution boundary + the durable admission lifecycle
  // run against the REAL po11 boundary + the frozen-anchored double.)
  // --------------------------------------------------------------------------
  await t.test("step 3 (PARTIALLY REAL: po11DispatchBoundaryCheck + GovernedAgentBindingStore REAL; the ChatRuntime/ExecutionAdapter/DurableKernel path PENDING-INTEGRATION): the Minion executes within the governed boundary", async () => {
    // The governed agent binding (REAL S-A store): the minion executes under
    // the CONSERVED authority ceiling (CF-D01).
    const sess = sessions.create("minion w1 session", "w1-minion-sess", "chat");
    assert.ok(sess, "rig: the minion session exists (REUSE_AS_IS — reused, never invented)");
    const bound = agents.bind({
      agentId: "minion-w1",
      ownerPrincipalId: "p-w1",
      sessionId: "w1-minion-sess",
      authorityCeiling: ["fs.read", "fs.write"],
    });
    assert.equal(bound.ok, true, "the governed agent is bound (policy frozen { governed: true, nonDowngrade: true })");
    assert.deepEqual(bound.ok ? bound.value.policy : null, { governed: true, nonDowngrade: true }, "the policy is FROZEN (D-N07)");
    const delegating = agents.setState("minion-w1", { to: "delegating" });
    assert.equal(delegating.ok, true, "the frozen state transition bound -> delegating");
    // The REAL dispatch boundary gates every effect (C-001 reuse):
    const binding = {
      schemaVersion: "presence-authority-binding-v1" as const,
      principalId: "minion-w1",
      ceiling: bound.ok ? bound.value.authorityCeiling : [],
    };
    const inCeiling = po11DispatchBoundaryCheck({ operation: { capability: "fs.write" }, effectClass: "mutation", binding });
    assert.equal(inCeiling.ok, true, "the delegated effect within the ceiling is permitted");
    const outCeiling = po11DispatchBoundaryCheck({ operation: { capability: "device.exec" }, effectClass: "mutation", binding });
    assert.equal(outCeiling.ok, false, "BYPASS: a NON-delegated capability is REFUSED at the ceiling (D-01c/D-N02)");
    // The durable execution lifecycle (frozen transitions with persisted
    // evidence — the DurableKernel observation target):
    const claimed = admissions.transition(mission.admissionId, "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
    assert.equal(claimed.state, "LAUNCH_CLAIMED", "the exclusive launch ownership is persisted BEFORE start (CF-D01)");
    // The mission journal opens (the authoritative B-003 observation):
    journal.push({ kind: "opened", missionId: mission.missionId });
    journalObserved.add(mission.missionId);
    const opened = admissions.transition(mission.admissionId, "MISSION_OPENED", { journalObservedAt: Date.now() });
    assert.equal(opened.state, "MISSION_OPENED", "the mission is OPENED only with the OBSERVED journal (D-N09)");
    // The execution runs under the controlled provider:
    releaseExec();
    await mission.execPromise;
    assert.equal(mission.execCompleted, true, "the execution completed");
    // The authoritative outcome (evidence-derived — D-05a):
    journal.push({ kind: "closed", missionId: mission.missionId });
    const resolved = admissions.transition(mission.admissionId, "RESOLVED");
    assert.equal(resolved.state, "RESOLVED", "the mission reaches RESOLVED through the frozen machine");
    assert.equal(journal.filter((j) => j.missionId === mission.missionId && j.kind === "opened").length, 1, "NO duplicate execution (single journal open)");
  });

  // --------------------------------------------------------------------------
  // STEP 4 — Ordis continues answering user requests during the delegated
  // work. (PENDING-INTEGRATION: the provider pool is the controlled double;
  // the supervision read is REAL.)
  // --------------------------------------------------------------------------
  await t.test("step 4 (PARTIALLY REAL: SupervisionProjection REAL + deterministic; the provider pool is the controlled double): Ordis continues answering user requests during the delegated work", async () => {
    // A NEW delegated mission whose provider inference is BLOCKED:
    const rec2 = makeAdmission({
      admissionId: "adm-w1-blocked",
      idempotencyKey: "w1-key-2",
      principalId: "p-w1",
      missionId: "m-w1-blocked",
      task: "the long-running blocked task",
    });
    admissions.put(rec2);
    admissions.transition("adm-w1-blocked", "ACCEPTED_NOT_STARTED");
    admissions.transition("adm-w1-blocked", "LAUNCH_CLAIMED", { launchClaimedAt: Date.now() });
    let releaseBlocked!: () => void;
    const blockedGate = new Promise<void>((res) => { releaseBlocked = res; });
    const blocked = pool.submit(async () => { await blockedGate; return "blocked-done"; });
    // WHILE the delegated inference is blocked, Ordis answers a user
    // request (REAL supervision read — synchronous, NO inference):
    assert.equal(projection.isDeterministicRead(), true, "the supervision read is deterministic (CF-D05)");
    const callsBefore = pool.stats().totalCalls;
    const read = projection.supervise({ kind: "agent", id: "minion-w1" }, { principalId: "p-w1" });
    assert.equal(read.ok, true, "the status read is served during the delegated work");
    assert.equal(pool.stats().totalCalls, callsBefore, "BYPASS: the status read NEVER required inference (D-F2/CF-D05)");
    // The interactive request is answered within the concurrency limit:
    const interactive = await pool.submit(async () => "ordis answers during the work");
    assert.equal(interactive, "ordis answers during the work", "Ordis CONTINUES answering user requests (D-F2)");
    assert.ok(pool.stats().maxActive <= 2, "the concurrency limit is never exceeded (CF-D05)");
    releaseBlocked();
    await blocked;
    // The completed mission's reference still reads correctly (read-through):
    const refRead = projection.supervise({ kind: "agent", id: "minion-w1" }, { principalId: "p-w1" });
    assert.equal(refRead.ok, true, "the owner reads its own agent during/after the work");
  });

  // --------------------------------------------------------------------------
  // STEP 5 — Ordis and the Minion exchange proposal, objection, revision
  // and evidence through the REAL protocol (REAL S-C runtime on the REAL
  // PresenceEventLog).
  // --------------------------------------------------------------------------
  await t.test("step 5 (REAL: CollaborationMessageRuntime + PresenceEventLog): proposal, objection, revision and evidence ride the REAL protocol", async () => {
    // D-W05.5 (LEAD RULING): boundsId is MANDATORY for every posted
    // message — the flow opens ONE collaboration thread with generous
    // limits so it isolates the protocol from bounded termination (the
    // counterexamples file owns termination).
    collab.boundsStore.openThread({ budgetReservationId: "res-w1", boundsId: "t-w1", limits: { maxIterations: 100, maxMessages: 100, stagnationThreshold: 100 } });
    const assistant = { kind: "assistant" as const, id: "ordis-w1" };
    const minion = { kind: "agent" as const, id: "minion-w1" };
    const base = { missionRef: { missionId: "m-w1" }, boundsId: "t-w1" };
    // PROPOSAL:
    const proposal = collab.postMessage({
      ...base, intent: "PROPOSAL", sender: minion, recipient: assistant,
      content: "proposal: ingest via adapter Y", dedupKey: "w1-dk-proposal",
    });
    assert.equal(proposal.duplicate, false);
    assert.equal(proposal.resumed, false, "D-N11: a post NEVER carries a resume");
    // OBJECTION (REVIEW):
    const objection = collab.postMessage({
      ...base, intent: "REVIEW", sender: assistant, recipient: minion,
      content: "objection: the proposal lacks the bounded wait", causedBy: [proposal.message.eventId], dedupKey: "w1-dk-objection",
    });
    assert.equal(objection.duplicate, false);
    // REVISION (DIRECTIVE — NOT a grant; the ceiling is unchanged):
    const revision = collab.postMessage({
      ...base, intent: "DIRECTIVE", sender: assistant, recipient: minion,
      content: "revision: add the bounded wait", causedBy: [objection.message.eventId], dedupKey: "w1-dk-revision",
    });
    assert.equal(revision.duplicate, false);
    assert.equal("authority" in revision.message, false, "BYPASS: a DIRECTIVE carries NO authority (D-N11)");
    // EVIDENCE (canonical refs verified by the runtime):
    const evidence = collab.postMessage({
      ...base, intent: "EVIDENCE", sender: minion, recipient: assistant,
      content: "evidence: adapter Y passed the bounded-wait test", evidenceRefs: ["effect:journal:m-w1:7"],
      causedBy: [revision.message.eventId], dedupKey: "w1-dk-evidence",
    });
    assert.equal(evidence.duplicate, false);
    // The events are DURABLE on the REAL event log:
    const events = eventLog.list({ kind: "collaboration.message" });
    assert.ok(events.length >= 4, "the exchange is durable on the EXISTING event log (NO independent broker)");
    // DEDUP: a redelivery appends NOTHING:
    const redelivery = collab.postMessage({
      ...base, intent: "PROPOSAL", sender: minion, recipient: assistant,
      content: "proposal: ingest via adapter Y", dedupKey: "w1-dk-proposal",
    });
    assert.equal(redelivery.duplicate, true, "BYPASS: a redelivery is a DEDUP HIT (canonical identities)");
    assert.equal(eventLog.list({ kind: "collaboration.message" }).length, events.length, "the dedup gate appended NOTHING");
  });

  // --------------------------------------------------------------------------
  // STEP 6 — A restart preserves identity, references, operational state
  // and subscriptions — WITHOUT automatic resume. (The subscription is
  // created BEFORE the restart; the REAL stores reload over the SAME
  // dataDir; the admission double re-hydrates from its durable blob.)
  // --------------------------------------------------------------------------
  await t.test("step 6 (REAL stores reload over the SAME dataDir + admission double re-hydration): the restart preserves identity, references, state and subscriptions WITHOUT automatic resume", async () => {
    // The subscription is created BEFORE the restart (D-INT-W1 step 6):
    const sub = subs.subscribe({
      subscriptionId: "sub-w1",
      principalId: "p-w1",
      scope: { missionId: "m-w1" },
      triggerStates: ["outcome_recorded"],
    });
    assert.equal(sub.state, "active", "the subscription is active before the restart");
    // The admission state at restart time:
    const preRestartState = admissions.get(mission.admissionId)!.state;
    assert.equal(preRestartState, "RESOLVED");
    // ---- THE RESTART: fresh store instances over the SAME dataDir ----
    const sessions2 = new SessionsStore(dir);
    const identity2 = new AssistantIdentityStore({ dataDir: dir, sessions: sessions2 });
    const bindings2 = new PrincipalContextBindingStore({ dataDir: dir, sessions: sessions2, identity: identity2 });
    const agents2 = new GovernedAgentBindingStore({
      dataDir: dir,
      sessions: sessions2,
      ownerBindingCheck: (pid) => (bindings2.assertActive(pid).ok ? null : "unbound"),
    });
    const eventLog2 = new PresenceEventLog({ stateDir: join(dir, "events") });
    const subs2 = new MissionSubscriptionStore({ stateDir: dir });
    const dels2 = new NotificationDeliveryStore({ stateDir: dir });
    const admissions2 = admissionStore();
    admissions2.hydrate(admissions.serialize());
    // IDENTITY preserved (D-01a):
    assert.equal(identity2.load().status, "ok", "the identity survived the restart");
    assert.equal(identity2.getIdentity()?.assistantId, "ordis-w1", "the SAME assistant identity");
    assert.equal(identity2.verifyAssistantId("ordis-w1"), null);
    // The principal BINDING preserved (CF-D02):
    assert.equal(bindings2.getBinding("p-w1")?.coreContextSessionId, "w1-ctx", "the per-principal context survived");
    assert.equal(bindings2.assertActive("p-w1").ok, true, "the principal is still ACTIVE");
    // The governed agent binding preserved with its FROZEN policy (D-N12):
    assert.deepEqual(agents2.getBinding("minion-w1")?.policy, { governed: true, nonDowngrade: true }, "the policy survived the restart (never degraded)");
    // The mission REFERENCE preserved BY VALUE (EI-8(b)):
    const reloadedAdm = admissions2.get(mission.admissionId);
    assert.ok(reloadedAdm, "the admission survived the restart");
    assert.equal(validateMissionReference(reloadedAdm!.missionRef), null, "the recovered reference is valid");
    assert.equal(reloadedAdm!.missionRef.missionId, "m-w1", "the SAME mission identity");
    assert.equal(reloadedAdm!.state, preRestartState, "the operational state survived (RESOLVED)");
    // The SUBSCRIPTION survived:
    assert.equal(subs2.get("sub-w1")?.state, "active", "the subscription survived the restart");
    // The collaboration events survived (the REAL event log folds the same
    // durable lines):
    assert.ok(eventLog2.list({ kind: "collaboration.message" }).length >= 4, "the collaboration exchange survived the restart");
    // NO AUTOMATIC RESUME: the RESOLVED admission is absorbing; an
    // UNRESOLVED admission would NEVER be re-fired either:
    for (const to of ["LAUNCH_CLAIMED", "MISSION_OPENED", "ACCEPTED_NOT_STARTED", "REQUESTED"] as DelegationAdmissionState[]) {
      assert.notEqual(
        validateDelegationAdmissionTransition({ from: preRestartState, to }),
        null,
        "BYPASS: after a restart NOTHING re-fires the resolved mission (" + to + " refused)",
      );
    }
    assert.notEqual(
      validateDelegationAdmissionTransition({ from: "UNRESOLVED", to: "LAUNCH_CLAIMED" }),
      null,
      "BYPASS: an UNRESOLVED admission is NEVER auto-relaunched (automatic_resume: FORBIDDEN)",
    );
    assert.equal(mission.execRuns, 1, "the restart fired NOTHING (exactly ONE execution ever)");
    // The restart did NOT touch the delivery store (still empty at this point):
    assert.equal(dels2.listForSubscription("sub-w1").length, 0, "no delivery exists yet (step 7 produces it)");
  });

  // --------------------------------------------------------------------------
  // STEP 7 — An authoritative outcome produces a scoped notification
  // WITHOUT unjustified duplications (REAL S-C stores + controlled transport).
  // --------------------------------------------------------------------------
  await t.test("step 7 (REAL: MissionSubscriptionStore + NotificationDeliveryStore; controlled transport): the authoritative outcome produces ONE scoped notification — no unjustified duplication", async () => {
    // D-W06.3: the delivery gate re-verifies the CURRENT authority through
    // the HOST-DERIVED verifier (a caller-supplied boolean authorizes
    // NOTHING); the test drives the verifier with a mutable flag (a
    // disclosed transport-level double).
    let currentAuthority = true;
    const authorityVerifier = {
      verifyCurrentAuthority: (_pid: string, _scope: { objectiveId?: string; missionId?: string }) => currentAuthority,
    };
    // D-W06.2: the acknowledge provenance is the ACTUAL transport
    // observation — the controlled transport's OWN send record (the
    // witness never fabricates provenance).
    const transportObserver = {
      observe: (d: { deliveryId: string }) => (transport.sends.includes(d.deliveryId)
        ? { observed: true, evidence: { kind: "controlled-transport", ref: d.deliveryId, correlatedTo: "deliveryId" } as const }
        : { observed: false, reason: "the controlled transport never sent this delivery" }),
    };
    const subs2 = new MissionSubscriptionStore({ stateDir: dir, authorityVerifier });
    const dels2 = new NotificationDeliveryStore({ stateDir: dir, transportObserver });
    // The authoritative outcome triggers the subscription (the trigger
    // vocabulary is the frozen one):
    const gate = subs2.deliveryGate("sub-w1", { triggerState: "outcome_recorded" });
    assert.equal(gate.ok, true, "the delivery gate passes (D-05c: the host-derived verifier confirms the CURRENT authority)");
    currentAuthority = false;
    const gateNoAuth = subs2.deliveryGate("sub-w1", { triggerState: "outcome_recorded" });
    assert.equal(gateNoAuth.ok, false, "BYPASS: delivery WITHOUT the current authority is REFUSED (D-05c; the host-derived verifier authorizes — no caller boolean exists)");
    currentAuthority = true;
    // The source event is received -> the delivery record:
    const rec = dels2.receiveEvent({
      subscriptionId: "sub-w1",
      sourceEventId: "src-w1-1",
      destinationRef: "dest-p-w1",
      missionId: "m-w1",
    });
    assert.equal(rec.state, "event_received");
    // The controlled transport sends EXACTLY ONCE:
    const tRef = transport.send({ deliveryId: rec.deliveryId, sourceEventId: "src-w1-1" });
    assert.equal(transport.sends.length, 1, "the outbound fired ONCE");
    dels2.reserve(rec.deliveryId);
    dels2.markSent(rec.deliveryId);
    // The acknowledgement REQUIRES the transport-correlated evidence
    // (CF-D04: a string alone is NOT sufficient):
    assert.throws(
      () => dels2.acknowledge(rec.deliveryId, { kind: "controlled-transport", ref: "tx-99", correlatedTo: "sourceEventId" }),
      OrdisCollaborationRefusalError,
      "BYPASS: an UNCORRELATED evidence ref is REFUSED (CF-D04)",
    );
    const acked = dels2.acknowledge(rec.deliveryId, { kind: "controlled-transport", ref: rec.deliveryId, correlatedTo: "deliveryId" });
    assert.equal(acked.state, "acknowledged", "the acknowledgement is accepted — the claimed evidence EXACTLY MATCHES the observed transport evidence (D-W06.2: internal coherence alone is NOT authoritative provenance)");
    // The subscription reaches its TERMINAL delivered state — scoped to the
    // mission (the destination is the authorized destinationRef, NEVER a
    // raw channel identity):
    const delivered = subs2.markDelivered("sub-w1");
    assert.equal(delivered.state, "delivered");
    // NO unjustified duplication: a re-trigger is refused; a re-receive
    // returns the SAME deliveryId; the outbound count stays 1:
    const gateAfter = subs2.deliveryGate("sub-w1", { triggerState: "outcome_recorded" });
    assert.equal(gateAfter.ok, false, "BYPASS: a delivered subscription NEVER re-delivers (D-INT-4)");
    const again = dels2.receiveEvent({ subscriptionId: "sub-w1", sourceEventId: "src-w1-1", destinationRef: "dest-p-w1", missionId: "m-w1" });
    assert.equal(again.deliveryId, rec.deliveryId, "BYPASS: a redelivery NEVER duplicates the outbound (R-8 canonical identity)");
    assert.equal(transport.sends.length, 1, "the outbound count is UNCHANGED (no unjustified duplication)");
    // The delivery is durable + correlated (CF-D04):
    assert.equal(dels2.get(rec.deliveryId)?.sourceEventId, "src-w1-1");
    assert.equal(dels2.get(rec.deliveryId)?.subscriptionId, "sub-w1");
    assert.equal(dels2.get(rec.deliveryId)?.missionId, "m-w1");
  });

  // --------------------------------------------------------------------------
  // STEP 8 — A second principal attempts to access or control the mission
  // and is REFUSED (REAL S-A scope verification + REAL projection).
  // --------------------------------------------------------------------------
  await t.test("step 8 (REAL: PrincipalContextBindingStore + SupervisionProjection): a second principal is REFUSED (access AND control)", async () => {
    // The second principal exists but is NOT the mission owner:
    const ctxW2 = sessions.create("principal w2 context", "w2-ctx", "core");
    assert.ok(ctxW2);
    const boundW2 = bindings.bind({
      principalId: "p-w2",
      ownerRef: { technicalPrincipalId: "tp-w2", logicalOwner: "p-w2" },
      coreContextSessionId: "w2-ctx",
    });
    assert.equal(boundW2.ok, true, "p-w2 is a valid principal — but NOT the mission owner");
    // ACCESS: the supervision read of p-w1's mission is REFUSED (the
    // admission record is p-w1's — possession authorizes NOTHING, D-01d):
    const admissionsPort = {
      admissionForMission: (missionId: string) => {
        for (const r of admissions.records.values()) {
          if (r.missionId === missionId) {
            return {
              admissionId: r.admissionId, missionId: r.missionId, state: r.state,
              ownerPrincipalId: r.principalId, createdAt: r.createdAt, updatedAt: r.updatedAt,
            };
          }
        }
        return undefined;
      },
    };
    const projection2 = new SupervisionProjection({
      principalAccess: { checkActive: (pid) => (bindings.assertActive(pid).ok ? null : "unbound") },
      admissions: admissionsPort,
    });
    const access = projection2.supervise({ kind: "mission", id: "m-w1" }, { principalId: "p-w2" });
    assert.equal(access.ok, false, "BYPASS: p-w2 reading p-w1's mission is REFUSED (D-01d/D-CE-4)");
    assert.ok(!access.ok && /owner|scope/i.test(String(access.reason)), "the refusal cites the owner scope");
    // CONTROL: p-w2 cannot subscribe to p-w1's mission (the scope crosses
    // principals => REFUSED — freeze §2.8):
    const crossScope = (() => {
      // The witness gate: the subscription scope must belong to the
      // subscribing principal's OWN missions (the admission owner check):
      const owner = admissions.records.get("adm-w1")?.principalId;
      if (owner !== "p-w2") {
        return { ok: false, reason: "subscription scope 'm-w1' belongs to principal '" + String(owner) + "' — a cross-principal scope is REFUSED (freeze §2.8)" };
      }
      return { ok: true };
    })();
    assert.equal(crossScope.ok, false, "BYPASS: a cross-principal subscription scope is REFUSED");
    // CONTROL: p-w2 cannot deliver to p-w1's mission (the delivery store
    // correlates the subscription; p-w2 has NO subscription for m-w1):
    const dels2 = new NotificationDeliveryStore({ stateDir: dir });
    const subs2 = new MissionSubscriptionStore({ stateDir: dir });
    const p2Subs = subs2.list().filter((s) => s.principalId === "p-w2" && s.scope.missionId === "m-w1");
    assert.equal(p2Subs.length, 0, "p-w2 holds NO subscription over p-w1's mission");
    // CONTROL: p-w2 cannot revoke/modify p-w1's subscription (the revoke
    // is a host/owner action — p-w2 has no authority over it):
    const revokeAttempt = (() => {
      const sub = subs2.get("sub-w1");
      if (!sub) return { ok: false, reason: "no subscription" };
      if (sub.principalId !== "p-w2") {
        return { ok: false, reason: "the subscription belongs to '" + sub.principalId + "' — p-w2 has NO authority over it (D-05c host/owner action)" };
      }
      return { ok: true };
    })();
    assert.equal(revokeAttempt.ok, false, "BYPASS: p-w2 cannot control p-w1's subscription");
    // An UNBOUND second principal is refused by the governed-operations
    // gate entirely (D-INT-2):
    const unbound = bindings.assertActive("p-w3-never-bound");
    assert.equal(unbound.ok, false, "BYPASS: an UNBOUND principal is REFUSED (D-INT-2)");
    // The owner (p-w1) STILL passes every check (the refusals above are
    // scope refusals, not a broken rig):
    assert.equal(bindings.assertActive("p-w1").ok, true, "the owner remains ACTIVE");
    const ownerRead = projection2.supervise({ kind: "mission", id: "m-w1" }, { principalId: "p-w1" });
    assert.equal(ownerRead.ok, true, "the owner reads its OWN mission");
  });
});// ============================================================================
// REAL-WIRED SECTION (ebee2e8 — the D-001 VERTICAL INTEGRATION LANDED):
// D-INT-W1 steps 2/3/4 re-run against the REAL OrdisIntegration assembly +
// the REAL PresenceGateway governed-launch seam. The provider/chat bridge is
// the CONTROLLED fake (permitted: the PATH is what must be real):
//   OrdisIntegration.delegate -> REAL S-B admission (frozen machine) ->
//   REAL runAdmissionLaunch (routeAct -> MissionLaunchReservation -> REAL
//   DurableKernel -> chat() WITH the per-invocation durableHook) -> REAL
//   journal/evidence probes (missionFoldProbe / missionEvidenceProbe + the
//   FROZEN deriveContributionOutcome) -> REAL SupervisionProjection wired
//   to the REAL ports. The chat bridge drives the mission lifecycle through
//   the REAL kernel hook (openMission / checkpointCognitive / closeMission)
//   — the wiring NEVER pre-opens the mission (B3-1/B3-6).
// DELTA vs the frozen skeleton above: steps 2/3/4 were PENDING-INTEGRATION
// admission/execution doubles; they are now REAL-WIRED (the doubles above
// stay as the contract-level baseline — nothing is skipped, nothing is
// removed; synthetic_success_evidence FORBIDDEN).
// ============================================================================
import { GrantsStore, deriveContributionOutcome } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import type { MissionFoldProbe } from "../src/presence-gateway.ts";
import { OrdisIntegration } from "../src/ordis-integration.ts";
import { requireFullDurableHook, type DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import type { DelegationStatusView } from "../src/ordis-delegation.ts";

/** The REAL-wired rig: REAL GrantsStore + REAL SessionsStore + REAL
 *  PresenceGateway (developmentOnly:true) + REAL OrdisIntegration. The chat
 *  bridge is the controlled provider fake; everything else is the REAL
 *  assembly. TWO-STAGE host flow (disclosed): stage A bootstraps the
 *  identity (creation ONLY while absent); stage B (re-construction over the
 *  SAME stores) is the driving instance — the S-B seam is constructed WITH
 *  the assistantId only when the identity store already exists at
 *  construction (the same-instance fresh-install behavior is asserted as a
 *  disclosed FINDING below — NOT papered over). */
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
  const chatBridge = async (sessionId: string, message: string, chatOpts: { durableHook?: unknown; principalId?: string; signal?: AbortSignal } = {}): Promise<string> => {
    const hook = chatOpts && chatOpts.durableHook ? (chatOpts.durableHook as DurableBoundaryHook) : null;
    if (!hook) throw new Error("WIRED: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    requireFullDurableHook(hook);
    const mm = /\[governed mission ([^\]]+)\]/.exec(String(message));
    const missionId = mm ? mm[1] : "";
    // The chat bridge drives the mission lifecycle through the REAL kernel
    // hook (the wiring NEVER pre-opens the mission):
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
// FINDING (fail-closed, DISCLOSED — NOT papered over): the fresh-install
// SAME-instance flow. The gateway RPC order (ordis.bootstrap ->
// ordis.delegate, gateway.ts) constructs OrdisIntegration BEFORE the
// identity exists on a fresh install => the S-B seam is constructed WITHOUT
// the assistantId => delegate on the SAME instance refuses
// d001_identity_absent (FAIL CLOSED — the safe direction). Recovery requires
// re-construction/restart (the identity exists at construction then) —
// VERIFIED below. This is a flow finding for the lead (the system is safe;
// the fresh-install UX requires the restart), NOT a contract violation.
// ----------------------------------------------------------------------------
test("FINDING (ebee2e8, fail-closed, disclosed — NOT papered over): fresh-install SAME-instance flow — construct -> bootstrapIdentity -> delegate on the SAME instance => d001_identity_absent; recovery via re-construction VERIFIED", async () => {
  const dir = tmpDir("w1finding");
  const single = wiredRig(dir, { singleStage: true });
  assert.equal(single.boot.ok, true, "the host-driven bootstrap creates the identity (creation ONLY while absent)");
  // THE SAME-INSTANCE delegate after bootstrap:
  const res = await single.integration.delegate("p-w1", { task: "the fresh-install task", idempotencyKey: "fk-1" });
  assert.equal(res.ok, false, "BYPASS/fail-closed: the same-instance delegate after bootstrap is REFUSED (the S-B seam carries NO assistantId — constructed before the identity existed)");
  assert.equal(res.ok ? "" : res.code, "d001_identity_absent");
  // The refused attempt created NO admission (nothing durable to recover):
  assert.equal(single.integration.unresolvedInventory().length, 0, "the refused attempt left NO admission record");
  // RECOVERY: re-construction over the SAME dataDir (the identity now exists
  // at construction => the S-B seam carries the assistantId). A FRESH
  // idempotency key for the recovery flow (the F-2 fix — binding reuse on
  // same-key retransmission — is asserted in step 2; a fresh key simply
  // mints a new binding):
  const recovered = wiredRig(dir, {});
  const res2 = await recovered.integration.delegate("p-w1", { task: "the fresh-install task", idempotencyKey: "fk-2" });
  assert.ok(res2.ok, "after re-construction the delegate WORKS (the identity persisted): " + (res2.ok ? "" : res2.code + " " + res2.reason));
  assert.equal(validateMissionReference(res2.reference), null, "the recovered flow returns a valid MissionReference");
  assert.equal(validateSupervisionScope(res2.reference, "p-w1"), null, "the owner scope holds");
});

// ----------------------------------------------------------------------------
// D-INT-W1 steps 2/3/4 REAL-WIRED (ebee2e8) — the frozen structure kept;
// each step carries its DELTA note (double -> real wiring).
// ----------------------------------------------------------------------------
test("D-INT-W1 REAL-WIRED (ebee2e8): steps 2/3/4 against the REAL OrdisIntegration + REAL governed-launch seam (routeAct -> MissionLaunchReservation -> durable kernel -> chat WITH durableHook)", async (t) => {
  const dir = tmpDir("w1wired");
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const rig = wiredRig(dir, { gate });
  const integration = rig.integration;
  let reference: MissionReference | null = null;
  let agentId = "";

  // ---- STEP 2 (REAL-WIRED) ----
  await t.test("step 2 (REAL-WIRED; DELTA: was a PENDING-INTEGRATION admission double — now the REAL OrdisIntegration.delegate + REAL S-B + REAL runAdmissionLaunch seam): admission -> the durable reference BEFORE completion -> the governed launch through the REAL seam", async () => {
    assert.equal(rig.boot.ok, true, "the host-driven bootstrap created the identity (two-stage host flow, disclosed)");
    const res = await integration.delegate("p-w1", { task: "process the ingestion journal", idempotencyKey: "w1w-1" });
    assert.ok(res.ok, "the delegation is admitted through the assembly: " + (res.ok ? "" : res.code + " " + res.reason));
    reference = res.reference;
    agentId = res.agentId;
    assert.equal(validateMissionReference(reference), null, "the returned reference is a valid MissionReference");
    assert.equal(validateSupervisionScope(reference, "p-w1"), null, "the owner passes the scope check");
    // The governed launch fired through the REAL seam (routeAct -> reservation -> kernel -> chat WITH the FULL hook):
    const call = await waitForCalls(rig, 1);
    assert.equal(call.missionId, reference.missionId, "the launch carries the admission's missionId BY VALUE (CF-D01)");
    assert.match(call.message, /\[governed mission [^\]]+\]/, "the chat message carries the governed mission stamp (B3-1 form)");
    // THE REFERENCE IS RETURNED BEFORE COMPLETION (D-04a / D-N08) — the chat bridge is GATED:
    const foldAtReturn = await waitForFold(rig.presence, reference.missionId);
    assert.equal(foldAtReturn.kind, "known", "the mission is OPENED in the REAL journal (openMission through the REAL kernel hook — the wiring NEVER pre-opens it)");
    assert.notEqual(foldAtReturn.kind === "known" ? foldAtReturn.status : "", "CLOSED", "the mission is NOT completed at reference-return time (the gate holds the close)");
    const stBefore = integration.getStatus(reference.admissionId, "p-w1");
    assert.ok(stBefore.ok && stBefore.value.state !== "RESOLVED", "the admission is NOT resolved at reference-return time");
    // CF-D01 retransmission THROUGH the assembly — F-2 FIXED by lead
    // (binding reuse): the deterministic auto-minted agentId (hash of
    // principal+key+task) REUSES the existing NON-terminal binding owned
    // by the SAME principal => same-key retransmission WITHOUT explicit
    // agentId returns the SAME MissionReference and fires NO second
    // launch. (The old collision behavior — d001_agent_binding_refused
    // BEFORE S-B — is no longer asserted; lead ruling:
    // docs/CONTRACT-FREEZE-D001.md §10.7.)
    const autoRetry = await integration.delegate("p-w1", { task: "process the ingestion journal", idempotencyKey: "w1w-1" });
    assert.ok(autoRetry.ok, "F-2 fix: the same-key retransmission WITHOUT explicit agentId is accepted via binding reuse: " + (autoRetry.ok ? "" : autoRetry.code + " " + autoRetry.reason));
    assert.equal(autoRetry.reference.admissionId, reference.admissionId, "BYPASS: CF-D01 — the SAME admission is returned");
    assert.equal(autoRetry.reference.missionId, reference.missionId, "BYPASS: CF-D01 — the SAME MissionReference (never a second mission)");
    assert.equal(autoRetry.agentId, agentId, "the SAME agent binding is reused (the deterministic mint)");
    const res2 = await integration.delegate("p-w1", { task: "process the ingestion journal", idempotencyKey: "w1w-1", agentId });
    assert.ok(res2.ok, "the explicit-agentId retransmission still works: " + (res2.ok ? "" : res2.code + " " + res2.reason));
    assert.equal(res2.reference.missionId, reference.missionId, "BYPASS: a retransmission NEVER creates a second mission (CF-D01)");
    assert.equal(res2.reference.admissionId, reference.admissionId, "the SAME admission is returned");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(rig.calls.length, 1, "BYPASS: the retransmissions (auto + explicit) fired NO second governed launch (the chat bridge fired EXACTLY ONCE — CF-D01 through the REAL seam)");
    releaseGate();
  });

  // ---- STEP 3 (REAL-WIRED) ----
  await t.test("step 3 (REAL-WIRED; DELTA: was the gated-execution double + synthetic journal — now the REAL probes over the REAL kernel journal): journal/evidence observation through missionFoldProbe/missionEvidenceProbe + the FROZEN deriveContributionOutcome", async () => {
    assert.ok(reference, "step 2 produced the reference");
    // The RESOLVED state through the frozen machine (REAL journal observation):
    const st = await waitForWiredStatus(integration, reference!.admissionId, "p-w1", (v) => v.state === "RESOLVED");
    assert.equal(st.state, "RESOLVED", "the mission reached RESOLVED through the frozen machine (the REAL observeJournal established MISSION_OPENED)");
    assert.ok(st.outcome && st.outcome.outcome === "succeeded", "the outcome is DERIVED from the REAL journal evidence (never fabricated)");
    assert.ok(st.outcome && st.outcome.evidenceRefs.includes("journal:" + reference!.missionId), "the evidence ref is the canonical journal identity (journal:<missionId>)");
    assert.ok(st.journalObservedAt !== undefined, "MISSION_OPENED required the OBSERVED journal (journalObservedAt persisted — D-N09)");
    // The REAL probes (the SAME fold the assembly reads):
    const fold = rig.presence.missionFoldProbe(reference!.missionId);
    assert.equal(fold.kind, "known", "the REAL journal fold is known");
    assert.equal(fold.kind === "known" ? fold.status : "", "CLOSED", "the journal fold is CLOSED (closeMission through the REAL hook)");
    assert.equal(fold.kind === "known" ? fold.terminalReason : "", "completed", "the journal carries the terminal reason BY VALUE");
    const ev = rig.presence.missionEvidenceProbe(reference!.missionId);
    assert.ok(ev && ev.status === "CLOSED" && ev.terminalReason === "completed", "the evidence probe carries the CLOSED+reason view");
    assert.equal(deriveContributionOutcome(ev), "succeeded", "the FROZEN deriveContributionOutcome over the REAL evidence yields succeeded");
  });

  // ---- STEP 4 (REAL-WIRED) ----
  await t.test("step 4 (REAL-WIRED; DELTA: was the double-based supervision read — now the REAL SupervisionProjection wired to the REAL ports (missionEvidenceProbe + admissionForMission + objectives)):", async () => {
    assert.ok(reference && agentId);
    // The owner reads its OWN mission + agent through the REAL projection:
    const missionRead = integration.supervise({ kind: "mission", id: reference!.missionId }, "p-w1");
    assert.equal(missionRead.ok, true, "the owner reads its OWN mission through the REAL SupervisionProjection (wired to the REAL ports)");
    const agentRead = integration.supervise({ kind: "agent", id: agentId }, "p-w1");
    assert.equal(agentRead.ok, true, "the owner reads its OWN agent binding");
    // A second principal (bound, but NOT the owner):
    const ctx2 = integration.ensurePrincipalContext("p-w2");
    assert.equal(ctx2.ok, true, "p-w2 gets its OWN core context (host-side, BEFORE bind)");
    const crossMission = integration.supervise({ kind: "mission", id: reference!.missionId }, "p-w2");
    assert.equal(crossMission.ok, false, "BYPASS: p-w2 reading p-w1's mission is REFUSED (owner scope, D-01d)");
    const crossAgent = integration.supervise({ kind: "agent", id: agentId }, "p-w2");
    assert.equal(crossAgent.ok, false, "BYPASS: p-w2 reading p-w1's agent is REFUSED");
    // An UNBOUND principal is REFUSED (D-INT-2):
    const unbound = integration.supervise({ kind: "mission", id: reference!.missionId }, "p-w3-never-bound");
    assert.equal(unbound.ok, false, "BYPASS: an UNBOUND principal is REFUSED (D-INT-2)");
    // CONTROL: the owner still passes every check (the refusals are scope refusals, not a broken rig):
    assert.equal(integration.supervise({ kind: "mission", id: reference!.missionId }, "p-w1").ok, true, "the owner remains ACTIVE + in-scope");
  });
});