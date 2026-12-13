// ============================================================================
// presence-gateway-wiring.test.ts — C-001 Tranche LEAD validation of the
// GATEWAY WIRING (B3-5/B3-6), per freeze doc §8 deployment rule 4 and the
// §7 gates. What this file proves (complementing INT-C, which validates the
// COMPONENTS with the controlled transport):
//
//  - A-3/INT-C-N6: the opt-in is OFF by default — loadConfig stays clean
//    and a Gateway without the flag carries NO presence plane (the legacy
//    path is bit-identical to b21c19d); the flag flows to config + the
//    governed pipeline is constructed ONLY when explicitly opted in.
//  - B3-5: the REAL DurableKernel construction is fail-closed (authority
//    snapshot via the EXISTING stack — A-5; objective BY VALUE — R-4/PO-7/
//    TS-9; absolute deadline — R-5; deterministic context hash; FULL hook
//    validated before any activity — B002-R01).
//  - B3-1/B3-6: a governed scheduled fire persists the ScheduledOccurrence
//    BEFORE execution (TS-5), persists the event as evidence (C-N01),
//    reserves the wake (EI-7), evaluates tool-less, decides, and launches
//    ONLY through chat() WITH the per-invocation durable hook — the fake
//    chat seam captures the hook and asserts it is FULL.
//  - B3-6: the unmanaged minion spawn path is EXCLUDED (fails closed).
//  - Fail-closed provider: an ABSENT evaluation provider refuses the fire
//    (no legacy fallback, no mutating chat call).
//  - EI-12: a replayed fire at the SAME identity is idempotent (one
//    occurrence, one wake, one evaluation, one chat).
//  - EI-7/EI-8: the wake ledger chain closes (outcome_recorded) on success;
//    a chat failure leaves b003_execution for the recovery sweep
//    (observe_and_complete — never a substitute mission).
//
// Node --experimental-strip-types: NO enums / NO parameter properties.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { PresenceGateway, PresenceGatewayError, digestText } from "../src/presence-gateway.ts";
import type { PresenceGatewayOptions, PresenceGatewayChatOptions } from "../src/presence-gateway.ts";
import { requireFullDurableHook } from "../src/core/durable-kernel.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";
import { Gateway, loadConfig } from "../src/gateway.ts";

/** The fixed clock: deterministic occurrence/wake identities. */
const T0 = 1_700_000_000_000;

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function scriptedProvider(script: ReadonlyArray<EvaluationProviderOutput | Error>): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      const i = provider.calls;
      provider.calls += 1;
      const item = script[Math.min(i, script.length - 1)];
      if (item instanceof Error) throw item;
      return { ...item, wakeId: item.wakeId ?? input.wakeId, evaluatedAt: T0 };
    },
  };
  return provider;
}

function actOutput(task: string): EvaluationProviderOutput {
  return {
    schemaVersion: "evaluation-result-v1",
    kind: "ACT_PROPOSAL",
    reason: "the scheduled condition warrants the mission (wiring test script)",
    // C-F01-R: the proposal is BOUND — the persistent objective is the
    // accounting scope the verifiable envelope reserves against (an
    // unbound launch is REFUSED at the launch gate). The AUTHORITATIVE
    // proposedEffects binding satisfies the decision gate's PO-11
    // novelty check (an objective-bound ACT WITHOUT the binding is
    // REFUSED conservatively — different arguments never prove novelty).
    proposedMission: { task, effort: "low", objectiveId: "obj-wiring", proposedEffects: ["effect:wiring-action"] },
  };
}

function ignoreOutput(): EvaluationProviderOutput {
  return {
    schemaVersion: "evaluation-result-v1",
    kind: "IGNORE",
    reason: "nothing significant (wiring test script)",
  };
}

function baseReservation(missionId: string, extra: Record<string, unknown> = {}): any {
  return {
    schemaVersion: "mission-launch-reservation-v1",
    wakeId: "wake-" + missionId,
    missionId,
    revalidationMarker: "rm-" + missionId,
    reservedAt: T0,
    ...extra,
  };
}

// ============================================================================
// T1 — the opt-in contract (A-3/A-8): construction requires the explicit
// development-only flag + the EXISTING authority stack + the chat seam.
// ============================================================================

test("T1: PresenceGateway construction is development-only and fail-closed (A-3/A-8/B3-5)", (t) => {
  const dir = tmpDir("pgw-t1-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const grants = new GrantsStore(dir);
  const chat = async (): Promise<{ text: string }> => ({ text: "ok" });

  // developmentOnly !== true => REFUSED (the REAL kernel construction is
  // a development-only seam; production_cutover is BLOCKED).
  assert.throws(
    () => new PresenceGateway({ dataDir: dir, grants, chat, developmentOnly: false } as unknown as PresenceGatewayOptions),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "development_only_required",
  );
  // the EXISTING GrantsStore is mandatory (A-5: no new grant source).
  assert.throws(
    () => new PresenceGateway({ dataDir: dir, grants: undefined as unknown as GrantsStore, chat, developmentOnly: true }),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "grants_required",
  );
  // the chat() seam is mandatory (B3-1: the ONLY legal chat form).
  assert.throws(
    () => new PresenceGateway({ dataDir: dir, grants, chat: undefined as unknown as PresenceGatewayOptions["chat"], developmentOnly: true }),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "chat_seam_required",
  );

  // A valid construction: the sibling stores exist; the service identity is
  // the bounded principal (EI-11: runtime service identity, never caller text).
  const pg = new PresenceGateway({ dataDir: dir, grants, chat, developmentOnly: true, now: () => T0 });
  for (const sub of ["events", "wake", "objectives", "attention", "temporal", "bounds", "routing", "missions"]) {
    assert.ok(existsSync(join(pg.rootDir, sub)), "presence store missing: " + sub);
  }
  const snap = pg.snapshot();
  assert.equal(snap.serviceId, "oi-presence-gateway");
  assert.equal(snap.principalId, "oi-presence-gateway");
  assert.equal(snap.developmentOnly, true);
  // An explicit principal is honoured (the bounded identity, never forged).
  const pg2 = new PresenceGateway({ dataDir: tmpDir("pgw-t1b-"), grants: new GrantsStore(dir), chat, principalId: "oi-presence-test", developmentOnly: true });
  assert.equal(pg2.snapshot().principalId, "oi-presence-test");
});

// ============================================================================
// T2 — B3-5: the REAL DurableKernel construction is fail-closed.
// ============================================================================

test("T2: B3-5 kernel construction — authority (A-5), objective BY VALUE (R-4/PO-7/TS-9), absolute deadline (R-5), FULL hook (B002-R01)", (t) => {
  const dir = tmpDir("pgw-t2-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const grants = new GrantsStore(dir);
  grants.grant("local", "read");
  const pg = new PresenceGateway({ dataDir: dir, grants, chat: async () => ({ text: "ok" }), developmentOnly: true, now: () => T0 });

  // A valid reservation constructs the REAL kernel: authority snapshot via
  // the EXISTING stack, FULL hook validated before any activity.
  const built = pg.constructKernelForReservation(baseReservation("presence-t2-ok"), { sessionId: "s-t2", deadlineAt: T0 + 3_600_000 });
  assert.equal(built.missionId, "presence-t2-ok");
  assert.equal(built.sessionId, "s-t2");
  assert.equal(built.deadlineAt, T0 + 3_600_000);
  assert.match(built.contextHash, /^[0-9a-f]{40}$/);
  assert.equal(built.authority.status, "available");
  assert.equal(built.authority.identity.role, "principal");
  assert.doesNotThrow(() => requireFullDurableHook(built.kernel));
  assert.ok(existsSync(join(pg.rootDir, "missions", "presence-t2-ok")));

  // The objective binds BY VALUE (R-4): an absent objective REFUSES.
  assert.throws(
    () => pg.constructKernelForReservation(baseReservation("presence-t2-obj-missing", { objectiveId: "obj-nope" }), { deadlineAt: T0 + 3_600_000 }),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "objective_missing",
  );
  // An ACTIVE + GOVERNED objective constructs (PO-7/TS-9).
  pg.objectives.createObjective({ objectiveId: "obj-t2", goal: "keep the zone watered", ownerPrincipalId: pg.principalId, governed: true });
  const builtObj = pg.constructKernelForReservation(baseReservation("presence-t2-obj", { objectiveId: "obj-t2" }), { deadlineAt: T0 + 3_600_000 });
  assert.equal(builtObj.objective?.objectiveId, "obj-t2");
  // A NON-ACTIVE objective authorizes no new work (PO-7).
  pg.objectives.setLifecycle("obj-t2", "suspended", "wiring test");
  assert.throws(
    () => pg.constructKernelForReservation(baseReservation("presence-t2-obj-susp", { objectiveId: "obj-t2" }), { deadlineAt: T0 + 3_600_000 }),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "objective_not_active",
  );
  // A NON-GOVERNED objective can never take a governed path (TS-9).
  pg.objectives.createObjective({ objectiveId: "obj-t2-legacy", goal: "legacy goal", ownerPrincipalId: pg.principalId, governed: false });
  assert.throws(
    () => pg.constructKernelForReservation(baseReservation("presence-t2-obj-ng", { objectiveId: "obj-t2-legacy" }), { deadlineAt: T0 + 3_600_000 }),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "objective_not_governed",
  );

  // The deadline is ABSOLUTE and in the future (R-5).
  assert.throws(
    () => pg.constructKernelForReservation(baseReservation("presence-t2-deadline"), { deadlineAt: T0 - 1000 }),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "deadline_invalid",
  );
  // A reservation without a stable missionId REFUSES.
  assert.throws(
    () => pg.constructKernelForReservation({ wakeId: "wake-x" }, {}),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "reservation_shape",
  );
});

// ============================================================================
// T3 — B3-1/B3-6 + TS-5 + EI-7/EI-12: the governed scheduled fire runs the
// FULL chain and launches ONLY through chat() WITH the durable hook.
// ============================================================================

test("T3: governed scheduler fire — TS-5 occurrence, C-N01 evidence, EI-7 chain, B3-1 chat-with-hook, EI-12 idempotence", async (t) => {
  const dir = tmpDir("pgw-t3-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const grants = new GrantsStore(dir);
  grants.grant("local", "read");
  const provider = scriptedProvider([actOutput("water the zone")]);
  const chatCalls: Array<{ sessionId: string; message: string; opts?: PresenceGatewayChatOptions }> = [];
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: (sessionId, message, opts) => {
      chatCalls.push({ sessionId, message, opts });
      // C-F01-R: the REAL per-invocation durable hook lifecycle (the
      // mission journal OPENS + CLOSES through the hook — the bookend's
      // contribution reads the AUTHORITATIVE journal evidence).
      const hook = opts?.durableHook;
      if (hook) {
        requireFullDurableHook(hook);
        hook.openMission({ principalId: opts?.principalId, sessionId });
        hook.commitPreActivityBudget("governed mission: water the zone");
        hook.closeMission("completed");
      }
      return Promise.resolve({ text: "watered" });
    },
    evaluationProvider: provider,
    // AU-4/AU-5 provisioning: the granted tool ("read") is ALSO the
    // owner's persisted standing authorization (AU-4 source) and the
    // principal policy ceiling (AU-5) — a COHERENT non-empty intersection
    // (source ∩ currentGrants ∩ policy ∩ remit). Fail-closed: dropping
    // any of the three collapses the ceiling to EMPTY => REFUSE_ACT.
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-pgw",
    // C-F02 (REV-C-001-07): the EXPLICIT action scope for this watch —
    // the fire carries NO jobId, so the resolved identity is the
    // deterministic content digest (the SAME derivation the registration
    // uses; digestText is exported for exactly this keying).
    watchActionScopes: { ["sched:legacy-sched-" + digestText("main\ndaily zone check")]: ["read"] },
    developmentOnly: true,
    now: () => T0,
  });

  // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
  // objective carries its AUTHORITATIVE logical-owner binding (the
  // technical ownerPrincipalId — the B-003 stamp / the frozen bookend
  // filter — stays UNCHANGED); the service-titled objective WITHOUT
  // the binding is REFUSED (the hybrid exception is FORBIDDEN).
  pg.objectives.createObjective({ objectiveId: "obj-wiring", goal: "wiring test objective (C-F01-R)", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-pgw", governed: true });

  const result = await pg.governedSchedulerChat("main", "daily zone check");
  assert.equal(result.text, "watered");

  // B3-1: the launch went through chat() WITH the per-invocation durable
  // hook — and the hook is FULL (B002-R01).
  assert.equal(chatCalls.length, 1);
  const call = chatCalls[0];
  assert.equal(call.sessionId, "main");
  assert.match(call.message, /\[governed mission presence-/);
  assert.match(call.message, /water the zone/);
  assert.ok(call.opts?.durableHook, "the chat invocation must carry the durable hook (B3-1)");
  assert.doesNotThrow(() => requireFullDurableHook(call.opts!.durableHook!));
  assert.equal(call.opts?.principalId, "oi-presence-gateway");

  // TS-5: the occurrence is durable and completed; the event is evidence.
  const occurrences = pg.temporal.listOccurrences();
  assert.equal(occurrences.length, 1);
  const occ = (occurrences[0] as { occurrence?: any }).occurrence ?? occurrences[0];
  assert.equal(occ.deliveryState, "processing_completed");
  assert.equal(occ.governed, true);
  assert.match(String(occ.scheduleId), /^legacy-sched-/);
  const events = pg.eventLog.list();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "schedule.fire");
  assert.equal(events[0].governed, true);
  assert.match(events[0].dedupKey, /^dedup-/);
  assert.equal(events[0].origin.kind, "scheduler");

  // EI-7: the wake chain closed — evaluation_result -> decision_committed
  // -> launch_reserved -> b003_execution -> outcome_recorded.
  const wakes = pg.ledger.list();
  assert.equal(wakes.length, 1);
  assert.equal(wakes[0].state, "outcome_recorded");
  assert.equal(wakes[0].proposal?.kind, "ACT_PROPOSAL");
  assert.equal(wakes[0].decision?.kind, "ACT");
  assert.equal(wakes[0].decision?.authorized, true);
  assert.ok(wakes[0].launch?.missionId);
  assert.ok(existsSync(join(pg.rootDir, "missions", String(wakes[0].launch?.missionId))));

  // EI-12: a replayed fire at the SAME identity is idempotent — one
  // occurrence, one wake, one evaluation, one chat (no duplicate mission).
  const replay = await pg.governedSchedulerChat("main", "daily zone check");
  assert.notEqual(replay.text, "watered");
  assert.equal(provider.calls, 1);
  assert.equal(chatCalls.length, 1);
  assert.equal(pg.ledger.list().length, 1);
  assert.equal(pg.temporal.listOccurrences().length, 1);
});

// ============================================================================
// T4 — B3-6: the unmanaged minion spawn path is EXCLUDED (fails closed).
// ============================================================================

test("T4: B3-6 — the minion spawn path is EXCLUDED from governed mode", (t) => {
  const dir = tmpDir("pgw-t4-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pg = new PresenceGateway({ dataDir: dir, grants: new GrantsStore(dir), chat: async () => ({ text: "ok" }), developmentOnly: true });
  assert.throws(
    () => pg.governedSchedulerSpawn("mow the lawn", { title: "lawn" }),
    (e: unknown) => e instanceof PresenceGatewayError && e.code === "b3-6_minion_path_excluded" && /B3-6/.test(e.message),
  );
});

// ============================================================================
// T5 — fail-closed provider: ABSENT evaluation provider => structured
// refusal, ZERO chat calls, NO legacy fallback (automatic_legacy_fallback
// is FORBIDDEN; the governed path never degrades to a mutating chat()).
// ============================================================================

test("T5: an ABSENT evaluation provider FAILS CLOSED (no chat, no fallback)", async (t) => {
  const dir = tmpDir("pgw-t5-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const chatCalls: string[] = [];
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants: new GrantsStore(dir),
    chat: async (sessionId, message) => {
      chatCalls.push(sessionId + ":" + message);
      return { text: "legacy-style answer" };
    },
    developmentOnly: true,
    now: () => T0,
  });
  const result = await pg.governedSchedulerChat("main", "daily zone check");
  assert.match(result.text, /refus/i);
  assert.equal(chatCalls.length, 0);
  // The occurrence is durable (TS-5) and the refusal is the durable result.
  const occurrences = pg.temporal.listOccurrences();
  assert.equal(occurrences.length, 1);
  const occ = (occurrences[0] as { occurrence?: any }).occurrence ?? occurrences[0];
  // C-W06-R problem A (REV-C-001-06): the wake proves the RESERVATION,
  // NOT the durable resolution — the occurrence is NOT represented as
  // concluded: it stays event_delivered (RECOVERABLE: the tick sweep
  // retries the SAME identity) and the responsibility transfer to the
  // wake ledger is explicit + audited (presence.occurrence.
  // completion_delegated). The old bookend completed on mere
  // reservation — exactly the defect C-W06-R retracts.
  assert.equal(occ.deliveryState, "event_delivered");
  const wakes = pg.ledger.list();
  assert.equal(wakes.length, 1);
  assert.notEqual(wakes[0].state, "outcome_recorded", "the evaluation failure leaves the wake UNRESOLVED (fail closed, recoverable)");
});

// ============================================================================
// T6 — the governed initiative fire: typed wake + evidence with the
// best-effort legacy watch resolution (init:<id>); an IGNORE verdict never
// launches (chat ZERO calls) and the wake stays durable.
// ============================================================================

test("T6: governed initiative fire — watch resolution, evidence, no launch on IGNORE", async (t) => {
  const dir = tmpDir("pgw-t6-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const provider = scriptedProvider([ignoreOutput()]);
  const chatCalls: string[] = [];
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants: new GrantsStore(dir),
    chat: async (sessionId, message) => {
      chatCalls.push(sessionId + ":" + message);
      return { text: "should never happen" };
    },
    evaluationProvider: provider,
    initiativeBridge: () => ({
      list: () => [{ id: "w1", enabled: true, dotSessionId: "dot-1", remit: ["zone"] }],
      emit: () => {},
    }),
    developmentOnly: true,
    now: () => T0,
  });
  const result = await pg.governedInitiativeChat("dot-1", "zone report");
  // The verdict is durable either way (committed IGNORE closes the wake;
  // an unauthorized verdict stays at evaluation_result for the recovery).
  assert.match(result.text, /IGNORE|refus/i);
  assert.equal(chatCalls.length, 0);
  assert.equal(provider.calls, 1);
  const wakes = pg.ledger.list();
  assert.equal(wakes.length, 1);
  assert.ok(["outcome_recorded", "evaluation_result"].includes(wakes[0].state), "unexpected wake state: " + wakes[0].state);
  // The evidence carries the resolved governed watch identity.
  const events = pg.eventLog.list();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "initiative.signal");
  assert.equal((events[0].payload as Record<string, unknown>).watchId, "init:w1");
  assert.equal(events[0].governed, true);
});

// ============================================================================
// T7 — EI-8: a chat failure leaves the wake at b003_execution; the recovery
// sweep observes (never substitutes) and the tick stays error-free.
// ============================================================================

test("T7: EI-8 recovery — a failed governed chat leaves b003_execution for the sweep (observe, never substitute)", async (t) => {
  const dir = tmpDir("pgw-t7-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const grants = new GrantsStore(dir);
  grants.grant("local", "read");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: async () => {
      throw new Error("mission infrastructure down");
    },
    evaluationProvider: scriptedProvider([actOutput("water the zone")]),
    // AU-4/AU-5 provisioning: the granted tool ("read") is ALSO the
    // owner's persisted standing authorization (AU-4 source) and the
    // principal policy ceiling (AU-5) — a COHERENT non-empty intersection
    // (the wake must reach b003_execution before the chat failure).
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-pgw",
    // C-F02: the EXPLICIT action scope for this watch (same deterministic
    // digest identity as T3 — the fire carries NO jobId).
    watchActionScopes: { ["sched:legacy-sched-" + digestText("main\ndaily zone check")]: ["read"] },
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
  // objective carries its AUTHORITATIVE logical-owner binding (the
  // technical ownerPrincipalId — the B-003 stamp / the frozen bookend
  // filter — stays UNCHANGED); the service-titled objective WITHOUT
  // the binding is REFUSED (the hybrid exception is FORBIDDEN).
  pg.objectives.createObjective({ objectiveId: "obj-wiring", goal: "wiring test objective (C-F01-R)", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-pgw", governed: true });
  const result = await pg.governedSchedulerChat("main", "daily zone check");
  assert.match(result.text, /refus/i);
  const wakes = pg.ledger.list();
  assert.equal(wakes.length, 1);
  assert.equal(wakes[0].state, "b003_execution");
  // The sweep: the mission journal shows nothing => observe_and_complete
  // (NO substitute mission is ever created automatically).
  const summary = await pg.tickOnce();
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.wakesRecovered, 1);
  assert.equal(pg.ledger.list()[0].state, "b003_execution");
});

// ============================================================================
// T8 — A-3/INT-C-N6 at the GATEWAY level: loadConfig stays clean by
// default; the explicit flag flows to the config; a Gateway WITHOUT the
// flag carries NO presence plane; WITH the flag the governed pipeline is
// constructed (the legacy skeletons stay wired verbatim).
// ============================================================================

test("T8: gateway wiring — opt-in OFF is bit-identical (A-3), ON constructs the presence plane", (t) => {
  const dirOff = tmpDir("pgw-t8-off-");
  const dirOn = tmpDir("pgw-t8-on-");
  t.after(() => {
    rmSync(dirOff, { recursive: true, force: true });
    rmSync(dirOn, { recursive: true, force: true });
  });

  // loadConfig: the flag is ABSENT by default (the legacy config surface
  // is unchanged) and READ when explicitly present in config.json.
  const cfgOff = loadConfig(dirOff);
  assert.equal((cfgOff as { presenceGoverned?: boolean }).presenceGoverned, undefined);
  mkdirSync(dirOn, { recursive: true });
  writeFileSync(join(dirOn, "config.json"), JSON.stringify({ port: 19377, token: "t", plugins: [], presenceGoverned: true }), "utf8");
  const cfgOn = loadConfig(dirOn);
  assert.equal((cfgOn as { presenceGoverned?: boolean }).presenceGoverned, true);

  // Gateway opt-OFF: NO presence plane is constructed (null) — the legacy
  // skeletons keep their verbatim options (bit-identical to b21c19d).
  const gwOff = new Gateway({ port: 19377, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" }, dirOff);
  assert.equal(gwOff.presence, null);
  assert.equal(gwOff.config.presenceGoverned, undefined);
  // Gateway opt-ON: the governed presence plane IS constructed (the REAL
  // kernel construction lives inside it — B3-5).
  const gwOn = new Gateway({ port: 19378, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", presenceGoverned: true }, dirOn);
  assert.ok(gwOn.presence instanceof PresenceGateway);
  assert.equal(gwOn.config.presenceGoverned, true);
  assert.equal(gwOn.presence!.snapshot().serviceId, "oi-presence-gateway");
  // The presence stores live under the gateway data dir (sibling stores;
  // the frozen mission journal is NEVER written outside the mission dirs).
  assert.ok(existsSync(join(dirOn, "presence", "events")));
  assert.ok(existsSync(join(dirOn, "presence", "missions")));
});

// ============================================================================
// T9 — the tick-driven occurrence sweep: a governed temporal job (the
// reschedule-recovery registration path) fires through the SAME chain —
// occurrence -> event -> wake -> Control Decision Gate -> chat WITH the
// durable hook -> outcome_recorded, all driven by tickOnce alone.
// ============================================================================

test("T9: tickOnce occurrence sweep — a governed temporal job fires through the SAME chain", async (t) => {
  const dir = tmpDir("pgw-t9-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const grants = new GrantsStore(dir);
  grants.grant("local", "read");
  const provider = scriptedProvider([actOutput("reconcile the deadline")]);
  const chatCalls: Array<{ sessionId: string; message: string; opts?: PresenceGatewayChatOptions }> = [];
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: (sessionId, message, opts) => {
      chatCalls.push({ sessionId, message, opts });
      // C-F01-R: the REAL per-invocation durable hook lifecycle (the
      // mission journal OPENS + CLOSES through the hook — the bookend's
      // contribution reads the AUTHORITATIVE journal evidence).
      const hook = opts?.durableHook;
      if (hook) {
        requireFullDurableHook(hook);
        hook.openMission({ principalId: opts?.principalId, sessionId });
        hook.commitPreActivityBudget("governed mission: reconcile the deadline");
        hook.closeMission("completed");
      }
      return Promise.resolve({ text: "reconciled" });
    },
    evaluationProvider: provider,
    // AU-4/AU-5 provisioning: the granted tool ("read") is ALSO the
    // owner's persisted standing authorization (AU-4 source) and the
    // principal policy ceiling (AU-5) — a COHERENT non-empty intersection.
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-pgw",
    // C-F02: the EXPLICIT action scope for this watch (the temporal job's
    // scheduleId is STATIC: "resched-test-1").
    watchActionScopes: { "sched:resched-test-1": ["read"] },
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
  // objective carries its AUTHORITATIVE logical-owner binding (the
  // technical ownerPrincipalId — the B-003 stamp / the frozen bookend
  // filter — stays UNCHANGED); the service-titled objective WITHOUT
  // the binding is REFUSED (the hybrid exception is FORBIDDEN).
  pg.objectives.createObjective({ objectiveId: "obj-wiring", goal: "wiring test objective (C-F01-R)", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-pgw", governed: true });

  // The governed temporal job (the reschedule-recovery registration uses
  // this exact surface; TS-9: governed, never downgraded).
  pg.temporal.registerJob({ scheduleId: "resched-test-1", cadence: { type: "once", at: T0 }, governed: true });

  const summary = await pg.tickOnce();
  assert.deepEqual(summary.errors, []);
  assert.ok(summary.tick.fired >= 1, "the governed job must fire through the tick");
  assert.ok(summary.occurrencesProcessed >= 1, "the occurrence sweep must process the fired occurrence");

  // B3-1: the launch went through chat() WITH the FULL durable hook.
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].sessionId, "main");
  assert.match(chatCalls[0].message, /\[governed mission presence-/);
  assert.doesNotThrow(() => requireFullDurableHook(chatCalls[0].opts!.durableHook!));

  // EI-7: the wake chain closed.
  const wakes = pg.ledger.list();
  assert.equal(wakes.length, 1);
  assert.equal(wakes[0].state, "outcome_recorded");

  // TS-5/TS-8: the occurrence is durable and completed.
  const occ = pg.temporal
    .listOccurrences()
    .map((e) => (e as { occurrence?: any }).occurrence ?? e)
    .find((o: any) => o.scheduleId === "resched-test-1");
  assert.ok(occ, "the occurrence must be durable");
  assert.equal(occ.deliveryState, "processing_completed");

  // Idempotence: a second tick does NOT re-fire (the job is retired; the
  // occurrence is completed — the ledger/state probe dedups any repeat).
  const summary2 = await pg.tickOnce();
  assert.deepEqual(summary2.errors, []);
  assert.equal(chatCalls.length, 1);
  assert.equal(provider.calls, 1);
});
