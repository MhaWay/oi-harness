// ============================================================================
// ORDIS-B SATURATION / RESPONSIVENESS / CANCELLATION / LIFECYCLE TESTS
// (S-B — Tranche D / D-S2 governed delegation).
//
// Targeted acceptance evidence for S-B:
//   - D-CE-1 (responsiveness): an interactive request is served while a
//     delegated mission is BLOCKED on the provider (CONCURRENT provider),
//     AND status/cancellation work with a SERIAL-provider fake WITHOUT
//     inference (simultaneous cognitive responses NEVER promised).
//   - D-CE-6 (accounting): core + delegated work under the SAME aggregate
//     limit, enforced monotonically (a restart NEVER re-credits).
//   - D-CE-8 (cancellation): effect already in progress => cooperative
//     interruption; outcome NOT fabricated (terminal state derived from
//     EVIDENCE only).
//   - D-CE-11 (lifecycle): shutdown during delegated missions => pending-
//     work guard + terminal close discipline (FCL-04/C-F06 pattern).
//   - D-INT-1: the core answers a SECOND authorized request while a
//     delegated mission runs.
//
// Rig discipline (mirrors the c-* tests): CONTROLLED fakes at the seams
// (launch hook = the controlled provider; journal/evidence probes; audit;
// aggregate accounting port). NO conditional skips; NO synthetic success
// evidence. Node --experimental-strip-types: NO enums / NO namespaces /
// NO parameter properties. Additive file: frozen files are NEVER touched.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DelegationAdmission, OrdisBoundsConfig } from "@o-harness/core";
import { OrdisDelegation } from "../src/ordis-delegation.ts";
import type { GovernedLaunchResult, MissionEvidence, OrdisDelegationOptions } from "../src/ordis-delegation.ts";

// ---------------------------------------------------------------------------
// Rig helpers (the launch hook IS the controlled provider: a gate promise
// stands in for the provider call — "blocked on the provider").
// ---------------------------------------------------------------------------

interface Rig {
  dir: string;
  audits: Array<{ kind: string; data: Record<string, unknown> }>;
  launchCalls: Array<{ admission: DelegationAdmission; signal: AbortSignal }>;
  evidence: MissionEvidence;
  hookBehavior: "gate" | "ok";
  gateOutcome: GovernedLaunchResult;
  releaseGate: () => void;
  gatePending: () => boolean;
  bounds: Partial<OrdisBoundsConfig>;
  providerConcurrency?: number;
  aggregateCheck?: OrdisDelegationOptions["aggregateCheck"];
  makeDeleg: (over?: Partial<OrdisDelegationOptions>) => OrdisDelegation;
}

function makeRig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "ordis-b-sat-"));
  const audits: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const launchCalls: Array<{ admission: DelegationAdmission; signal: AbortSignal }> = [];
  let releaseGateFn: () => void = () => {};
  const gate = new Promise<void>((res) => { releaseGateFn = res; });
  let gateResolved = false;
  const rig: Rig = {
    dir,
    audits,
    launchCalls,
    evidence: { kind: "terminal", outcome: "succeeded", evidenceRefs: ["journal:mission:closed"], observedAt: Date.now() },
    hookBehavior: "gate",
    gateOutcome: { ok: true },
    releaseGate: () => { if (!gateResolved) { gateResolved = true; releaseGateFn(); } },
    gatePending: () => !gateResolved,
    bounds: {},
    makeDeleg: (o) => new OrdisDelegation({
      enabled: true,
      dataDir: dir,
      assistantId: "asst-1",
      audit: (kind, data) => audits.push({ kind, data }),
      resolveOwnerRef: (p) => ({ technicalPrincipalId: "tech-" + p, logicalOwner: "owner-" + p }),
      authorityCeilingFor: () => ["tool:read", "tool:write"],
      governedLaunch: async (admission, opts) => {
        launchCalls.push({ admission, signal: opts.signal });
        if (rig.hookBehavior === "gate") {
          await gate;
          return rig.gateOutcome;
        }
        return { ok: true };
      },
      observeJournal: (missionId) => ({ kind: "known", missionId, status: "OPEN", observedAt: Date.now() }),
      observeEvidence: () => rig.evidence,
      ...o,
    }),
  };
  return rig;
}

function seedStore(dir: string, records: DelegationAdmission[]): void {
  mkdirSync(join(dir, "ordis"), { recursive: true });
  writeFileSync(
    join(dir, "ordis", "admissions.json"),
    JSON.stringify({
      schemaVersion: "ordis-delegation-store-v1",
      savedAt: Date.now(),
      admissions: records,
      cancellations: [],
      interventions: [],
      outcomes: [],
      supersessions: [],
    }),
  );
}

function seedAcceptedNotStarted(admissionId: string, missionId: string): DelegationAdmission {
  const now = Date.now();
  return {
    schemaVersion: "delegation-admission-v1",
    admissionId,
    idempotencyKey: "key-" + admissionId,
    principalId: "p1",
    assistantId: "asst-1",
    contentHash: "hash-" + admissionId,
    missionId,
    state: "ACCEPTED_NOT_STARTED",
    originalTask: "never started work",
    ownerRef: { technicalPrincipalId: "tech-p1", logicalOwner: "owner-p1" },
    agentBindingRef: "gab-seed",
    authorityCeiling: ["tool:read"],
    deadlineAt: now + 3_600_000,
    reservedBudget: { reservationId: "res-" + admissionId },
    missionRef: {
      schemaVersion: "mission-reference-v1",
      missionId,
      admissionId,
      ownerPrincipalId: "p1",
      state: "ACCEPTED_NOT_STARTED",
      createdAt: now,
      updatedAt: now,
    },
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return pred();
}

function baseReq(over: Record<string, unknown> = {}) {
  return {
    principalId: "p1",
    idempotencyKey: "k1",
    task: "summarize the quarterly report",
    agentBindingRef: "gab-1",
    authorityCeiling: ["tool:read", "tool:write"],
    ...over,
  };
}

/** The aggregate accounting port fake — stands in for the EXISTING
 *  envelope/aggregate machinery the lead wires (PO-5/PO-9). It is shared
 *  by the CORE path and the DELEGATED path (the SAME limit) and is
 *  backed by a file so a "restart" NEVER re-credits. */
function accountingFake(dir: string, cap: number) {
  const file = join(dir, "ordis", "aggregate.json");
  const loadUsed = (): number => {
    try {
      return (JSON.parse(readFileSync(file, "utf8")) as { used: number }).used;
    } catch {
      return 0;
    }
  };
  return {
    used: loadUsed,
    consume(units: number): number {
      const u = loadUsed() + units;
      mkdirSync(join(dir, "ordis"), { recursive: true });
      writeFileSync(file, JSON.stringify({ used: u }));
      return u;
    },
    check: (principalId: string): { ok: true } | { ok: false; reason: string } => {
      const u = loadUsed();
      if (u + 1 > cap) {
        return { ok: false, reason: "the aggregate ceiling is exceeded (used " + u + " + 1 > " + cap + ") — refuse (monotonic; D-N13: budget is NEVER obtainable by creating a Minion, switching sessions or restarting)" };
      }
      void principalId;
      return { ok: true };
    },
  };
}

// ---------------------------------------------------------------------------
// D-CE-1 — responsiveness under saturation (CONCURRENT provider)
// ---------------------------------------------------------------------------

test("D-CE-1 (concurrent provider): an interactive request is served while a delegated mission is BLOCKED on the provider", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg({
    bounds: { concurrencyLimit: 4, interactiveSlotReserve: 1 },
    providerConcurrency: 4,
  });
  const m1 = await deleg.delegate(baseReq());
  assert.equal(m1.ok, true);
  assert.equal(rig.launchCalls.length, 1, "the delegated mission is executing (blocked on the controlled provider)");
  let missionBlockedDuringInteractive = false;
  const interactive = await deleg.runInteractiveWork(async () => {
    // The delegated mission is STILL blocked on the provider WHILE the
    // interactive request runs — the interactive slot reserve is actually
    // exercisable (CF-D05).
    missionBlockedDuringInteractive = rig.gatePending();
    return "second-answer";
  });
  assert.equal(interactive.ok, true);
  if (interactive.ok) assert.equal(interactive.value, "second-answer");
  assert.equal(missionBlockedDuringInteractive, true, "the delegated mission must still be in flight during the interactive response");
  // The delegated mission is untouched — still running, gate pending.
  const st = deleg.getStatus(m1.ok ? m1.value.missionId : "", "p1");
  assert.equal(st.ok && st.value.running, true);
  assert.equal(rig.gatePending(), true);
});

test("D-CE-1 (concurrent provider): delegated work NEVER consumes the interactive reserve; saturation => bounded wait => refusal (audited, never a silent drop)", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg({
    bounds: { concurrencyLimit: 4, interactiveSlotReserve: 1, waitLimitMs: 60 },
    providerConcurrency: 4,
  });
  // Delegated cap = 4 - 1 = 3: three gated missions fill it.
  const m1 = await deleg.delegate(baseReq({ idempotencyKey: "k-1" }));
  const m2 = await deleg.delegate(baseReq({ idempotencyKey: "k-2" }));
  const m3 = await deleg.delegate(baseReq({ idempotencyKey: "k-3" }));
  assert.equal(m1.ok && m2.ok && m3.ok, true);
  assert.equal(rig.launchCalls.length, 3);
  // The FOURTH delegated admission saturates: bounded wait => REFUSAL.
  const t0 = Date.now();
  const m4 = await deleg.delegate(baseReq({ idempotencyKey: "k-4" }));
  const elapsed = Date.now() - t0;
  assert.equal(m4.ok, false);
  if (!m4.ok) assert.equal(m4.code, "d001_admission_wait_limit");
  assert.ok(elapsed >= 50, "the bounded wait actually waited (waitLimitMs 60)");
  assert.ok(elapsed < 5000, "the bounded wait is BOUNDED");
  assert.ok(rig.audits.some((a) => a.kind === "ordis.delegation.admission_refused" && a.data.code === "d001_admission_wait_limit"), "the refusal is AUDITED (fail closed, never a silent drop)");
  // The interactive reserve is STILL served under full delegated load.
  const interactive = await deleg.runInteractiveWork(async () => "interactive-ok");
  assert.equal(interactive.ok, true);
  if (interactive.ok) assert.equal(interactive.value, "interactive-ok");
});

// ---------------------------------------------------------------------------
// D-CE-1 — responsiveness under saturation (SERIAL provider)
// ---------------------------------------------------------------------------

test("D-CE-1 (SERIAL provider): status/cancellation work WITHOUT inference; simultaneous cognitive responses are NEVER promised", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg({
    bounds: { concurrencyLimit: 4, interactiveSlotReserve: 1, waitLimitMs: 80 },
    providerConcurrency: 1, // SERIAL
  });
  const m1 = await deleg.delegate(baseReq());
  assert.equal(m1.ok, true);
  const missionId = m1.ok ? m1.value.missionId : "";
  assert.equal(rig.launchCalls.length, 1);
  // (a) A DETERMINISTIC STATUS read is served instantly — no inference,
  //     no capacity wait (the wait limit NEVER applies to it; CF-D05).
  const t0 = Date.now();
  const st = deleg.getStatus(missionId, "p1");
  const elapsed = Date.now() - t0;
  assert.equal(st.ok, true);
  assert.ok(elapsed < 50, "the deterministic status read bypasses inference entirely (<50ms while the provider is occupied)");
  // (b) An interactive COGNITIVE request under a SERIAL provider is NEVER
  //     promised simultaneously: bounded wait => refusal (audited).
  const interactive = await deleg.runInteractiveWork(async () => "never-simultaneous");
  assert.equal(interactive.ok, false);
  if (!interactive.ok) assert.equal(interactive.code, "d001_interactive_wait_limit");
  assert.ok(rig.audits.some((a) => a.kind === "ordis.delegation.interactive_refused"), "the serial-provider refusal is audited");
  // (c) CANCELLATION is deterministic + durable — served WITHOUT inference.
  const t1 = Date.now();
  const cancel = deleg.requestCancellation(missionId, "p1");
  const cancelElapsed = Date.now() - t1;
  assert.equal(cancel.ok, true);
  if (cancel.ok) assert.equal(cancel.value.mode, "cooperative");
  assert.ok(cancelElapsed < 50, "cancellation never waits for inference");
  assert.equal(rig.launchCalls[0].signal.aborted, true, "the cooperative interruption reached the running governed work");
  // (d) After the interrupted mission settles, the capacity frees.
  rig.gateOutcome = { ok: false, reason: "interrupted by cancellation" };
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = deleg.getStatus(missionId, "p1");
    return s.ok && (s.value.state === "MISSION_OPENED" || s.value.state === "UNRESOLVED");
  })), true);
  const interactive2 = await deleg.runInteractiveWork(async () => "after-settle");
  assert.equal(interactive2.ok, true);
});

// ---------------------------------------------------------------------------
// D-CE-6 — accounting: core + delegated under the SAME aggregate limit
// ---------------------------------------------------------------------------

test("D-CE-6: core AND delegated work under the SAME aggregate limit — enforced monotonically; a restart NEVER re-credits", async () => {
  const rig = makeRig();
  const cap = 2;
  const fake = accountingFake(rig.dir, cap);
  const deleg = rig.makeDeleg({
    aggregateCheck: (principalId) => fake.check(principalId),
  });
  // The CORE path consumes through the SAME machinery (the wired
  // envelope/per-inference reservation — represented here by the port).
  assert.equal(fake.consume(1), 1, "the core work consumed 1 aggregate unit");
  // The delegated admission is checked against the SAME aggregate limit.
  const m1 = await deleg.delegate(baseReq());
  assert.equal(m1.ok, true, "the delegated admission fits the residual aggregate budget");
  assert.equal(fake.consume(1), 2, "the delegated admission consumed its reserved unit");
  // A SECOND delegated admission EXCEEDS the aggregate limit => refusal
  // with an audited reason (fail closed).
  const m2 = await deleg.delegate(baseReq({ idempotencyKey: "k-2" }));
  assert.equal(m2.ok, false);
  if (!m2.ok) assert.equal(m2.code, "d001_aggregate_ceiling");
  assert.ok(rig.audits.some((a) => a.kind === "ordis.delegation.admission_refused" && a.data.code === "d001_aggregate_ceiling"));
  // A RESTART (a fresh runtime over the SAME durable stores): the
  // aggregate accounting is monotonic — NEVER re-credited (D-N13/PO-9).
  const restarted = rig.makeDeleg({ aggregateCheck: (principalId) => fake.check(principalId) });
  restarted.recover();
  assert.equal(fake.used(), 2, "the aggregate usage survived the restart (never reset, never re-credited)");
  const m3 = await restarted.delegate(baseReq({ idempotencyKey: "k-3" }));
  assert.equal(m3.ok, false, "the restarted runtime CANNOT obtain budget by restarting");
  if (!m3.ok) assert.equal(m3.code, "d001_aggregate_ceiling");
  // Monotonicity: the usage sequence never decreased.
  assert.ok(fake.used() >= 2);
});

// ---------------------------------------------------------------------------
// D-CE-8 — cancellation: cooperative interruption; outcome NOT fabricated
// ---------------------------------------------------------------------------

test("D-CE-8: effect already in progress => cooperative interruption; the outcome is NOT fabricated (evidence-derived only)", async () => {
  const rig = makeRig();
  rig.evidence = { kind: "open", observedAt: Date.now() };
  const deleg = rig.makeDeleg();
  const m1 = await deleg.delegate(baseReq());
  assert.equal(m1.ok, true);
  const missionId = m1.ok ? m1.value.missionId : "";
  assert.equal(rig.launchCalls.length, 1, "the work is already in progress");
  // (a) The REQUEST durably records + COOPERATIVELY interrupts.
  const cancel = deleg.requestCancellation(missionId, "p1");
  assert.equal(cancel.ok, true);
  if (cancel.ok) assert.equal(cancel.value.mode, "cooperative");
  assert.equal(rig.launchCalls[0].signal.aborted, true, "the running governed work observes the cancellation");
  // (b) The interrupted mission settles: the journal is AUTHORITATIVE —
  //     the mission HAD opened, so the state is MISSION_OPENED (NO
  //     fabricated resolution, NO fabricated refusal).
  rig.gateOutcome = { ok: false, reason: "interrupted by cancellation" };
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = deleg.getStatus(missionId, "p1");
    return s.ok && s.value.state === "MISSION_OPENED";
  })), true);
  let st = deleg.getStatus(missionId, "p1");
  assert.equal(st.ok && st.value.outcome, undefined, "NO outcome is fabricated while the evidence is open");
  // (c) The CONFIRMATION refuses while the evidence is NOT terminal.
  const refused = deleg.confirmCancellation(missionId, "p1");
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.code, "d001_outcome_not_derivable");
  // (d) Terminal evidence => the terminal state is DERIVED FROM THE
  //     EVIDENCE (journal/contributions), NEVER from the request alone.
  rig.evidence = {
    kind: "terminal",
    outcome: "failed",
    evidenceRefs: ["journal:" + missionId + ":closed", "contributions:" + missionId],
    observedAt: Date.now(),
  };
  const confirmed = deleg.confirmCancellation(missionId, "p1");
  assert.equal(confirmed.ok, true);
  if (confirmed.ok) {
    assert.equal(confirmed.value.outcome, "failed");
    assert.deepEqual(confirmed.value.evidenceRefs, ["journal:" + missionId + ":closed", "contributions:" + missionId]);
  }
  st = deleg.getStatus(missionId, "p1");
  assert.equal(st.ok && st.value.state, "RESOLVED");
  assert.equal(st.ok && st.value.cancellationConfirmed, true);
  assert.equal(st.ok && st.value.outcome?.outcome, "failed");
  assert.deepEqual(st.ok && st.value.outcome?.evidenceRefs, ["journal:" + missionId + ":closed", "contributions:" + missionId]);
});

test("D-CE-8 (never started): cancellation of never-launched work confirms from the DURABLE record (the claim was never persisted)", async () => {
  const rig = makeRig();
  seedStore(rig.dir, [seedAcceptedNotStarted("adm-ns", "msn-ns")]);
  const deleg = rig.makeDeleg();
  deleg.recover();
  const cancel = deleg.requestCancellation("adm-ns", "p1");
  assert.equal(cancel.ok, true);
  if (cancel.ok) assert.equal(cancel.value.mode, "not_started");
  assert.equal(rig.launchCalls.length, 0, "the cancelled work NEVER runs");
  const confirmed = deleg.confirmCancellation("adm-ns", "p1");
  assert.equal(confirmed.ok, true);
  if (confirmed.ok) {
    assert.deepEqual(confirmed.value.evidenceRefs, ["admission:adm-ns:never-launched"]);
    assert.equal(confirmed.value.outcome, undefined, "NO outcome is invented for work that never ran");
  }
  const st = deleg.getStatus("msn-ns", "p1");
  assert.equal(st.ok && st.value.cancellationRequested, true);
  assert.equal(st.ok && st.value.cancellationConfirmed, true);
});

// ---------------------------------------------------------------------------
// D-CE-11 — lifecycle: shutdown during delegated missions
// ---------------------------------------------------------------------------

test("D-CE-11: shutdown during delegated missions => pending-work guard + TERMINAL close discipline (FCL-04/C-F06 pattern)", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg();
  const m1 = await deleg.delegate(baseReq());
  assert.equal(m1.ok, true);
  const missionId = m1.ok ? m1.value.missionId : "";
  // (a) The delegated work COUNTS in the quiescence discipline.
  assert.ok(deleg.pendingWorkCount() >= 1, "the delegated mission is pending work");
  assert.equal(deleg.isQuiescent(), false);
  // (b) STOPPING blocks new admissions; the in-flight work DRAINS.
  deleg.beginShutdown();
  assert.equal(deleg.shutdownState, "STOPPING");
  const m2 = await deleg.delegate(baseReq({ idempotencyKey: "k-2" }));
  assert.equal(m2.ok, false);
  if (!m2.ok) assert.equal(m2.code, "d001_shutdown");
  // (c) The bounded drain does NOT cede the ownership without quiescence.
  const early = await deleg.completeShutdown(80);
  assert.equal(early.quiescent, false);
  assert.equal(early.state, "STOPPING");
  assert.throws(() => deleg.assertHandoverSafe(), /handover REFUSED/, "NO ownership handover while an old worker can still perform governed operations (D-N13)");
  // (d) The in-flight mission settles (drain); THEN the STOP is declared.
  rig.releaseGate();
  const late = await deleg.completeShutdown(5000);
  assert.equal(late.quiescent, true);
  assert.equal(late.state, "STOPPED");
  assert.doesNotThrow(() => deleg.assertHandoverSafe());
  // (e) After STOPPED: no new admissions; the unresolved inventory is
  //     disclosed (the mission RESOLVED here => empty inventory).
  const m3 = await deleg.delegate(baseReq({ idempotencyKey: "k-3" }));
  assert.equal(m3.ok, false);
  if (!m3.ok) assert.equal(m3.code, "d001_shutdown");
  assert.deepEqual(deleg.unresolvedInventory(), []);
  const st = deleg.getStatus(missionId, "p1");
  assert.equal(st.ok && st.value.state, "RESOLVED");
});

// ---------------------------------------------------------------------------
// D-INT-1 — the core answers a SECOND authorized request while a delegated
// mission runs
// ---------------------------------------------------------------------------

test("D-INT-1: the core answers a SECOND authorized request while a delegated mission runs", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg({
    bounds: { concurrencyLimit: 4, interactiveSlotReserve: 1 },
    providerConcurrency: 4,
  });
  // The delegated mission is running (blocked on the controlled provider).
  const m1 = await deleg.delegate(baseReq({ idempotencyKey: "k-delegated" }));
  assert.equal(m1.ok, true);
  const missionId = m1.ok ? m1.value.missionId : "";
  // A SECOND authorized request (the core conversation) is answered.
  const second = await deleg.runInteractiveWork(async () => "core-second-answer");
  assert.equal(second.ok, true);
  if (second.ok) assert.equal(second.value, "core-second-answer");
  // The delegated mission is UNAFFECTED and still running.
  const st = deleg.getStatus(missionId, "p1");
  assert.equal(st.ok && st.value.running, true);
  assert.equal(st.ok && st.value.state !== "RESOLVED", true);
  // A further delegated admission is also served (within the cap).
  const m2 = await deleg.delegate(baseReq({ idempotencyKey: "k-second-delegated" }));
  assert.equal(m2.ok, true);
  assert.equal(rig.launchCalls.length, 2);
  // Both missions settle through the governed path — evidence-derived.
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s1 = deleg.getStatus(missionId, "p1");
    const s2 = deleg.getStatus(m2.ok ? m2.value.missionId : "", "p1");
    return s1.ok && s1.value.state === "RESOLVED" && s2.ok && s2.value.state === "RESOLVED";
  })), true);
});