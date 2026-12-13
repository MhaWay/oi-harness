// ============================================================================
// c-w02r-isolation.test.ts — C-W02-R(b)/(c) (GPT REV-C-001-06 residuals):
//   - (b) il principal del servizio NON rappresenta l'identità operativa:
//     autorizzazioni PER-PRINCIPAL (ownerAuthorizationsByPrincipal:
//     isolamento STRICT — principal sconosciuto => [] => ceiling VUOTO =>
//     REFUSE_ACT); seam owner autenticato (ownerPrincipalId).
//   - (c) il remit RESTRINGE: #watchRemit è base-only; le capability
//     entrano nel remit SOLO via la registrazione owner-driven
//     (#registeredRemit — config persistita); la derivazione legge il
//     remit PERSISTITO e non lo riamplica MAI (la revalidazione può solo
//     RESTRINGERE: grant revocati => ceiling vuoto => rifiuto).
//   TEST GPT: due principal distinti + due watch con autorizzazioni
//   differenti (isolamento del ceiling dimostrato per watch).
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO parameter
// properties. Additive file: frozen files are NEVER touched. The ONLY
// fakes: the PROVIDER (model seam) and the chat seam — the units under
// test are NEVER mocked.
// C-F02-R2 (REV-C-001-10 arbitration, OPTION B) — adaptation AUTHORIZED
// by GPT and DOCUMENTED here: the previous single SERVICE-TITLED
// objective encoded the WRONG architectural assumption (the launch
// ownership check compared the objective against the TECHNICAL runtime
// identity). The technical ownerPrincipalId is UNCHANGED (the frozen
// bookend owner-principal filter + the B-003 stamp); each objective
// NOW carries its AUTHORITATIVE logicalOwnerPrincipalId binding, and
// test 3 is REWRITTEN per the GPT scenario table (per-owner objectives
// + cross-owner counterexamples; the new assertions are STRICTER —
// refusalCode + the logical-owner axis + ZERO chat per refusal; the
// differentiated-ceiling assertions are PRESERVED row-for-row).
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { requireFullDurableHook } from "../src/core/durable-kernel.ts";
import type { DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";
import { tmpDir } from "./int-c-controlled-transport.ts";

/** The fixed clock: deterministic occurrence/wake identities. */
const T0 = 1_700_000_000_000;

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future. */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake — INT-C discipline): ACT_PROPOSAL with the authoritative
 *  proposedEffects binding (PO-11). */
function actProvider(task: string, objectiveId: string, effectsRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (isolation script)",
        wakeId: input.wakeId,
        // The effect reference is UNIQUE per fire (the PO-11 binding is
        // authoritative NEW work per invocation — no replay ambiguity).
        proposedMission: { task, objectiveId, effort: "low", proposedEffects: [effectsRef + "-" + provider.calls] },
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

/** The witness chat seam (c-w08 shape): the REAL per-invocation durable
 *  hook lifecycle; the mission closes with "completed" (no dispatches —
 *  the close invariants hold trivially). */
function seam(calls: string[]) {
  return async (sessionId: string, message: string, hookOpts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
    const hook = hookOpts?.durableHook;
    calls.push(String(sessionId) + ":" + String(message));
    if (!hook) throw new Error("isolation witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    requireFullDurableHook(hook);
    hook.openMission({ principalId: hookOpts?.principalId, sessionId });
    hook.commitPreActivityBudget("governed mission: irrigate zone A");
    hook.closeMission("completed");
    return { text: "valve opened" };
  };
}

interface RigOpts {
  ownerAuthorizations?: readonly string[];
  ownerAuthorizationsByPrincipal?: Record<string, readonly string[]>;
  ownerPrincipalId?: string;
  /** C-F02 (REV-C-001-07): the EXPLICIT per-watch action scope (the
   *  owner-declared subset — the retired union is never re-added). */
  watchActionScopes?: Record<string, readonly string[]>;
  grants: Array<[string, string]>;
  principalPolicy: readonly string[];
  /** Pre-registered watches (owner-driven configuration). C-F02-R:
   *  the pre-registered watch MAY declare its explicit ACTION scope
   *  (the persisted remit is OBSERVATIONAL — it NEVER confers authority). */
  preWatch?: { watchId: string; ownerPrincipalId: string; remit: readonly string[]; actions?: readonly string[] };
}

function makeRig(t: { after(fn: () => void): void }, name: string, objectiveId: string, opts: RigOpts) {
  const dir = tmpDir("oi-cw02r-" + name + "-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const chatCalls: string[] = [];
  const grants = new GrantsStore(join(dir, "grants"));
  for (const [device, tool] of opts.grants) grants.grant(device, tool);
  const provider = actProvider("irrigate zone A", objectiveId, "effect:" + name + "-valve");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: seam(chatCalls),
    evaluationProvider: provider,
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    ...(opts.ownerAuthorizations !== undefined ? { ownerAuthorizations: opts.ownerAuthorizations } : {}),
    ...(opts.ownerAuthorizationsByPrincipal !== undefined ? { ownerAuthorizationsByPrincipal: opts.ownerAuthorizationsByPrincipal } : {}),
    ...(opts.ownerPrincipalId !== undefined ? { ownerPrincipalId: opts.ownerPrincipalId } : {}),
    ...(opts.watchActionScopes !== undefined ? { watchActionScopes: opts.watchActionScopes } : {}),
    principalPolicy: opts.principalPolicy,
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
  // TECHNICAL ownerPrincipalId stays the RUNTIME identity (the frozen
  // bookend owner-principal filter compares it against the mission
  // stamp — UNCHANGED). The AUTHORITATIVE logical-owner binding is
  // added: the owner the firing watch resolves to (the authenticated
  // owner seam, else the pre-registered watch's persisted owner). The
  // hybrid service-owner exception is FORBIDDEN — a service-titled
  // objective WITHOUT this binding is REFUSED at the launch gate.
  const logicalOwner = opts.ownerPrincipalId ?? opts.preWatch?.ownerPrincipalId;
  pg.objectives.createObjective({ objectiveId, goal: "keep zone A watered", ownerPrincipalId: pg.principalId, ...(logicalOwner !== undefined ? { logicalOwnerPrincipalId: logicalOwner } : {}), governed: true });
  if (opts.preWatch) {
    pg.attention.configureWatch({
      watchId: opts.preWatch.watchId,
      ownerPrincipalId: opts.preWatch.ownerPrincipalId,
      remit: opts.preWatch.remit,
      // C-F02-R: the pre-registered watch's explicit ACTION scope (the
      // ceiling source — the remit stays observational).
      ...(opts.preWatch.actions !== undefined ? { actions: opts.preWatch.actions } : {}),
      governed: true,
      bounds: { wakesPerDay: 50, cooldownMs: 0 },
    });
  }
  return { dir, audits, chatCalls, grants, provider, pg };
}

// ============================================================================
// 1. Per-principal STRICT isolation (the map wired) + unknown => refuse
// ============================================================================

test("C-W02-R(b): per-principal STRICT isolation — the owner-a watch derives the owner-a ceiling (fs.write, NOT read); an UNKNOWN principal derives an EMPTY ceiling => REFUSE_ACT (no implicit owner, no cross-principal leakage)", async (t) => {
  // (a) The AUTHENTICATED owner-a: the ceiling is the owner-a resolution.
  const a = makeRig(t, "iso-a", "obj-iso-a", {
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"], "owner-b": ["read"] },
    ownerPrincipalId: "owner-a",
    // C-F02: the EXPLICIT action scope declared for this watch.
    watchActionScopes: { "sched:rpc-iso-a": ["fs.write"] },
    grants: [["local", "fs.write"], ["local", "read"]],
    principalPolicy: ["fs.write", "read"],
  });
  const r = await a.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-a" });
  assert.equal(r.text, "valve opened", "the owner-a fire is authorized within the owner-a ceiling");
  const derived = a.audits.find((x) => x.event === "presence.binding.derived");
  assert.ok(derived, "the derivation is audited (observability of the authoritative binding)");
  assert.equal(derived.meta.ownerPrincipalId, "owner-a");
  assert.deepEqual(derived.meta.ceiling, ["fs.write"], "the ceiling is the owner-a resolution — the owner-b authorizations NEVER leak");
  const contribs = a.pg.objectives.getContributions("obj-iso-a");
  assert.equal(contribs[0].outcome, "succeeded");

  // (b) An UNKNOWN principal: the per-principal resolution => [] => EMPTY
  // ceiling => REFUSE_ACT (fail closed — the map NEVER falls back to
  // another principal's authorizations).
  const b = makeRig(t, "iso-unknown", "obj-iso-unknown", {
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"], "owner-b": ["read"] },
    ownerPrincipalId: "owner-unknown",
    // C-F02: the scope IS declared — the refusal must come from the
    // UNKNOWN principal resolution ([] => EMPTY ceiling), never from a
    // missing scope.
    watchActionScopes: { "sched:rpc-iso-unknown": ["fs.write"] },
    grants: [["local", "fs.write"], ["local", "read"]],
    principalPolicy: ["fs.write", "read"],
  });
  const r2 = await b.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-unknown" });
  assert.match(String(r2.text), /refus/i, "an unknown principal REFUSES (empty ceiling — no implicit owner)");
  assert.equal(b.chatCalls.length, 0, "ZERO chat invocations");
  assert.equal(b.pg.objectives.getContributions("obj-iso-unknown").length, 0, "NO contribution without an authorized launch");
});

// ============================================================================
// 2. The persisted remit RESTRICTS — the derivation NEVER re-expands
// ============================================================================

test("C-W02-R(c): the persisted remit RESTRICTS — a narrow owner-registered watch REFUSES (the derivation never re-expands it with the global owner list); the auto-registered watch (base + owner capabilities) succeeds — SAME owner, SAME grants, SAME policy", async (t) => {
  // (a) The narrow PRE-REGISTERED watch: the owner declared the scope
  // ["scheduled"] (NO capability) — the persisted remit restricts the
  // intersection to EMPTY => REFUSE_ACT. The old UNION would have
  // re-expanded it (the defect C-W02-R(c) retracts).
  const narrow = makeRig(t, "iso-narrow", "obj-iso-narrow", {
    ownerAuthorizations: ["fs.write"],
    grants: [["local", "fs.write"]],
    principalPolicy: ["fs.write"],
    preWatch: { watchId: "sched:rpc-iso-narrow", ownerPrincipalId: "owner-a", remit: ["scheduled"] },
  });
  const r = await narrow.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-narrow" });
  assert.match(String(r.text), /refus/i, "the narrow persisted remit RESTRICTS (the derivation never re-expands it)");
  assert.equal(narrow.chatCalls.length, 0, "ZERO chat invocations");
  assert.equal(narrow.provider.calls, 1, "the evaluation ran (the refusal is at the decision gate)");

  // (b) The AUTO-REGISTERED watch: the registration carries base + the
  // owner's capabilities (the ONLY legitimate entry) => the ceiling is
  // non-empty => the fire succeeds. SAME owner/grants/policy as (a).
  const auto = makeRig(t, "iso-auto", "obj-iso-auto", {
    ownerAuthorizations: ["fs.write"],
    // C-F02-R2 (DOCUMENTED): the SAME authenticated owner as (a) — the
    // auto-registered watch binds THAT owner, and the objective carries
    // the matching logicalOwnerPrincipalId binding (a service-titled
    // objective WITHOUT the binding is REFUSED — the hybrid exception
    // is FORBIDDEN). SAME owner/grants/policy as (a): only the watch
    // registration path differs (auto vs pre-registered).
    ownerPrincipalId: "owner-a",
    // C-F02: the EXPLICIT action scope declared for this watch.
    watchActionScopes: { "sched:rpc-iso-auto": ["fs.write"] },
    grants: [["local", "fs.write"]],
    principalPolicy: ["fs.write"],
  });
  const r2 = await auto.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-auto" });
  assert.equal(r2.text, "valve opened");
  const derived = auto.audits.find((x) => x.event === "presence.binding.derived");
  assert.ok(derived);
  assert.deepEqual(derived.meta.ceiling, ["fs.write"]);
  assert.equal(derived.meta.persistedActions, true, "the derivation reads the PERSISTED ACTION scope (C-F02-R: the observation remit NEVER confers authority)");
  assert.equal(auto.pg.objectives.getContributions("obj-iso-auto")[0].outcome, "succeeded");
});

// ============================================================================
// 3. PER-OWNER objectives + CROSS-OWNER counterexamples — the GPT
//    REV-C-001-10 arbitration table (adaptation AUTHORIZED + DOCUMENTED:
//    the previous single SERVICE-TITLED objective encoded the WRONG
//    architectural assumption — the hybrid service-owner exception is
//    FORBIDDEN. The differentiated-ceiling assertions are PRESERVED
//    row-for-row; the new assertions are STRICTER: every refusal names
//    the refusalCode + the logical-owner axis and proves ZERO chat
//    invocations; the binding derivation runs EXACTLY for the two
//    authorized rows)
// ============================================================================

test("C-W02-R(b)/(c) R2: WatchA->ObjA + WatchB->ObjB SUCCEED with their OWN ceilings (fs.write / read); WatchA->ObjB + WatchB->ObjA are REFUSED (CROSS_OWNER_OR_UNKNOWN, ZERO chat); an owner with authorizations but NO objective binding is REFUSED; a SERVICE-TITLED objective WITHOUT a logical binding is REFUSED", async (t) => {
  const dir = tmpDir("oi-cw02r-iso-cross-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const chatCalls: string[] = [];
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.write");
  grants.grant("local", "read");
  // The mutable proposal: each fire proposes the objective UNDER TEST
  // (the provider stays the ONLY model fake; the objective identity is
  // the SUBJECT of the isolation matrix — the units are NEVER mocked).
  let proposedObjectiveId = "obj-cx-a";
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (cross-owner script)",
        wakeId: input.wakeId,
        // The effect reference is UNIQUE per fire (PO-11: authoritative
        // NEW work per invocation — no replay ambiguity).
        proposedMission: { task: "irrigate zone A", objectiveId: proposedObjectiveId, effort: "low", proposedEffects: ["effect:cx-valve-" + provider.calls] },
        evaluatedAt: T0,
      };
    },
  };
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: seam(chatCalls),
    evaluationProvider: provider,
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"], "owner-b": ["read"], "owner-ghost": ["read"] },
    ownerPrincipalId: "owner-a",
    // The HOST-DECLARED concurrency headroom for the 6-fire matrix: the
    // refused wakes KEEP their eval reservations (completion delegated —
    // recoverable, never fabricated), so the default cap (4 open slots)
    // would bound the MATRIX INFRA, not the ownership axis under test.
    boundsLimits: { concurrencySlots: 16 },
    principalPolicy: ["fs.write", "read"],
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // PER-OWNER objectives: the TECHNICAL ownerPrincipalId stays the
  // RUNTIME identity (the frozen bookend filter compares it against
  // the mission stamp — UNCHANGED); the AUTHORITATIVE logical binding
  // is per owner. obj-cx-svc is the SERVICE-TITLED probe (NO binding —
  // the hybrid exception is FORBIDDEN => REFUSED).
  pg.objectives.createObjective({ objectiveId: "obj-cx-a", goal: "keep zone A watered", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-a", governed: true });
  pg.objectives.createObjective({ objectiveId: "obj-cx-b", goal: "keep zone B watered", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-b", governed: true });
  pg.objectives.createObjective({ objectiveId: "obj-cx-svc", goal: "service-titled probe (NO logical binding)", ownerPrincipalId: pg.principalId, governed: true });
  // The owner-driven watches: A1/A2/A3 (owner-a, fs.write), B1/B2
  // (owner-b, read), U1 (owner-ghost — authorizations exist, but NO
  // objective is bound to it: the ownership axis must still REFUSE).
  for (const w of [
    { watchId: "sched:rpc-cx-a1", ownerPrincipalId: "owner-a", actions: ["fs.write"] },
    { watchId: "sched:rpc-cx-a2", ownerPrincipalId: "owner-a", actions: ["fs.write"] },
    { watchId: "sched:rpc-cx-a3", ownerPrincipalId: "owner-a", actions: ["fs.write"] },
    { watchId: "sched:rpc-cx-b1", ownerPrincipalId: "owner-b", actions: ["read"] },
    { watchId: "sched:rpc-cx-b2", ownerPrincipalId: "owner-b", actions: ["read"] },
    { watchId: "sched:rpc-cx-u1", ownerPrincipalId: "owner-ghost", actions: ["read"] },
  ]) {
    pg.attention.configureWatch({ watchId: w.watchId, ownerPrincipalId: w.ownerPrincipalId, remit: ["scheduled"], actions: w.actions, governed: true, bounds: { wakesPerDay: 50, cooldownMs: 0 } });
  }
  const ownershipRefusals = () => audits.filter((x) => x.event === "presence.launch.refused_objective_owner");

  // ROW 1: WatchA -> ObjA: SUCCESS (the owner-a ceiling, PRESERVED).
  proposedObjectiveId = "obj-cx-a";
  const r1 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cx-a1" });
  assert.equal(r1.text, "valve opened", "the owner-a watch is authorized within the owner-a ceiling");
  const d1 = audits.filter((x) => x.event === "presence.binding.derived").at(-1);
  assert.ok(d1);
  assert.equal(d1.meta.ownerPrincipalId, "owner-a");
  assert.deepEqual(d1.meta.ceiling, ["fs.write"], "the owner-a ceiling NEVER carries owner-b's read");

  // ROW 2: WatchB -> ObjB: SUCCESS (the owner-b ceiling, PRESERVED).
  proposedObjectiveId = "obj-cx-b";
  const r2 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cx-b1" });
  assert.equal(r2.text, "valve opened", "the owner-b watch is authorized within the owner-b ceiling");
  const d2 = audits.filter((x) => x.event === "presence.binding.derived").at(-1);
  assert.ok(d2);
  assert.equal(d2.meta.ownerPrincipalId, "owner-b", "the watch's PERSISTED owner drives the resolution");
  assert.deepEqual(d2.meta.ceiling, ["read"], "the owner-b ceiling NEVER carries owner-a's fs.write");

  // ROW 3: WatchA -> ObjB: REFUSED (cross-owner; ZERO chat).
  proposedObjectiveId = "obj-cx-b";
  // FCL-02 (REV-C-001-10): the FOREIGN objective's state is snapshotted
  // BEFORE the refused fire — accounting, contributions and the claim
  // must be INVARIANT (the ownership check precedes ANY mutation).
  const acctB3Before = pg.objectives.aggregateAccounting("obj-cx-b");
  const contribB3Before = pg.objectives.getContributions("obj-cx-b").length;
  const claimB3Before = pg.objectives.activeMissionClaim("obj-cx-b");
  const chatBefore3 = chatCalls.length;
  const r3 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cx-a2" });
  assert.match(String(r3.text), /refus/i, "the cross-owner fire is a structured refusal");
  assert.equal(chatCalls.length, chatBefore3, "the cross-owner fire made ZERO chat invocations");
  const own3 = ownershipRefusals().at(-1);
  assert.ok(own3, "the cross-owner refusal is audited");
  assert.equal(own3.meta.refusalCode, "CROSS_OWNER_OR_UNKNOWN");
  assert.equal(own3.meta.logicalOwnerFiring, "owner-a");
  assert.equal(own3.meta.objectiveLogicalOwner, "owner-b");
  assert.equal(own3.meta.objectiveOwner, pg.principalId, "the technical owner stays the runtime identity");
  // FCL-02: the cross-owner refusal mutated NOTHING on the FOREIGN
  // objective (obj-cx-b) — accounting / contributions / claim INVARIANT
  // (the ownership check runs BEFORE the aggregate accounting).
  assert.deepEqual(pg.objectives.aggregateAccounting("obj-cx-b"), acctB3Before, "the FOREIGN objective's accounting is INVARIANT under the cross-owner refusal (FCL-02: no mutation before the ownership check)");
  assert.equal(pg.objectives.getContributions("obj-cx-b").length, contribB3Before, "the FOREIGN objective carries NO fabricated contribution (FCL-02)");
  assert.deepEqual(pg.objectives.activeMissionClaim("obj-cx-b"), claimB3Before, "the FOREIGN objective's claim is INVARIANT (FCL-02)");

  // ROW 4: WatchB -> ObjA: REFUSED (cross-owner; ZERO chat).
  proposedObjectiveId = "obj-cx-a";
  // FCL-02: the FOREIGN objective's state is snapshotted BEFORE the
  // refused fire (the same invariance discipline as ROW 3).
  const acctA4Before = pg.objectives.aggregateAccounting("obj-cx-a");
  const contribA4Before = pg.objectives.getContributions("obj-cx-a").length;
  const claimA4Before = pg.objectives.activeMissionClaim("obj-cx-a");
  const chatBefore4 = chatCalls.length;
  const r4 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cx-b2" });
  assert.match(String(r4.text), /refus/i, "the reverse cross-owner fire is a structured refusal");
  assert.equal(chatCalls.length, chatBefore4, "the reverse cross-owner fire made ZERO chat invocations");
  const own4 = ownershipRefusals().at(-1);
  assert.ok(own4);
  assert.equal(own4.meta.refusalCode, "CROSS_OWNER_OR_UNKNOWN");
  assert.equal(own4.meta.logicalOwnerFiring, "owner-b");
  assert.equal(own4.meta.objectiveLogicalOwner, "owner-a");
  // FCL-02: the reverse cross-owner refusal mutated NOTHING on the
  // FOREIGN objective (obj-cx-a).
  assert.deepEqual(pg.objectives.aggregateAccounting("obj-cx-a"), acctA4Before, "the FOREIGN objective's accounting is INVARIANT under the reverse cross-owner refusal (FCL-02)");
  assert.equal(pg.objectives.getContributions("obj-cx-a").length, contribA4Before, "the FOREIGN objective carries NO fabricated contribution (FCL-02, reverse row)");
  assert.deepEqual(pg.objectives.activeMissionClaim("obj-cx-a"), claimA4Before, "the FOREIGN objective's claim is INVARIANT (FCL-02, reverse row)");

  // ROW 5: an owner with authorizations but NO objective binding
  // (owner-ghost): the ownership axis REFUSES — authorizations NEVER
  // confer authority over SOMEONE ELSE'S objective (ZERO chat).
  proposedObjectiveId = "obj-cx-a";
  const chatBefore5 = chatCalls.length;
  const r5 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cx-u1" });
  assert.match(String(r5.text), /refus/i, "the unbound owner is refused");
  assert.equal(chatCalls.length, chatBefore5, "the unbound-owner fire made ZERO chat invocations");
  const own5 = ownershipRefusals().at(-1);
  assert.ok(own5);
  assert.equal(own5.meta.refusalCode, "CROSS_OWNER_OR_UNKNOWN");
  assert.equal(own5.meta.logicalOwnerFiring, "owner-ghost");

  // ROW 6: the SERVICE-TITLED objective WITHOUT a logical binding:
  // REFUSED (the hybrid service-owner exception is FORBIDDEN; ZERO
  // chat — even for the authenticated owner's OWN watch).
  proposedObjectiveId = "obj-cx-svc";
  const chatBefore6 = chatCalls.length;
  const r6 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cx-a3" });
  assert.match(String(r6.text), /refus/i, "the service-titled objective is refused");
  assert.equal(chatCalls.length, chatBefore6, "the service-titled fire made ZERO chat invocations");
  const own6 = ownershipRefusals().at(-1);
  assert.ok(own6);
  assert.equal(own6.meta.refusalCode, "SERVICE_TITLED_NO_LOGICAL_BINDING");
  assert.equal(own6.meta.objectiveLogicalOwner, null);

  // The per-owner outcomes: EXACTLY one contribution per SUCCESSFUL
  // row; the refusals fabricated NOTHING; the chat seam ran EXACTLY
  // twice; the binding derivation ran EXACTLY for the two authorized
  // rows (the refusals never reached the derivation).
  assert.equal(chatCalls.length, 2, "the chat seam ran EXACTLY for the two authorized rows");
  const contribsA = pg.objectives.getContributions("obj-cx-a");
  assert.equal(contribsA.length, 1, "obj-cx-a recorded EXACTLY one contribution");
  assert.equal(contribsA[0].outcome, "succeeded");
  const contribsB = pg.objectives.getContributions("obj-cx-b");
  assert.equal(contribsB.length, 1, "obj-cx-b recorded EXACTLY one contribution");
  assert.equal(contribsB[0].outcome, "succeeded");
  assert.equal(pg.objectives.getContributions("obj-cx-svc").length, 0, "the refused service-titled fire fabricated NO contribution");
  assert.equal(ownershipRefusals().length, 4, "EXACTLY four ownership refusals (rows 3-6)");
  assert.equal(audits.filter((x) => x.event === "presence.binding.derived").length, 2, "the binding was derived EXACTLY for the two authorized rows");
});

// ============================================================================
// 4. Revalidation can only RESTRICT — a revoked grant empties the ceiling
// ============================================================================

test("C-W02-R(c): the CURRENT grants intersect the ceiling — revoking the grant REFUSES the next fire (revalidation NEVER expands; the intersection is over the LIVE grants)", async (t) => {
  const rig = makeRig(t, "iso-revoke", "obj-iso-revoke", {
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"] },
    ownerPrincipalId: "owner-a",
    // C-F02: both fires declare the explicit action scope.
    watchActionScopes: { "sched:rpc-iso-revoke-1": ["fs.write"], "sched:rpc-iso-revoke-2": ["fs.write"] },
    grants: [["local", "fs.write"]],
    principalPolicy: ["fs.write"],
  });
  const r1 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-revoke-1" });
  assert.equal(r1.text, "valve opened", "the fire succeeds WITH the grant");
  // The owner REVOKES the grant (the live grants shrink — the
  // revalidation can only RESTRICT).
  assert.equal(rig.grants.revoke("local", "fs.write"), true);
  const r2 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-revoke-2" });
  assert.match(String(r2.text), /refus/i, "the revoked grant empties the ceiling => REFUSE_ACT");
  assert.equal(rig.chatCalls.length, 1, "the second fire made ZERO chat invocations");
  assert.equal(
    rig.audits.filter((x) => x.event === "presence.binding.derived").length,
    1,
    "the revoked fire NEVER reached the launch derivation (refused at the decision gate over the LIVE grants)",
  );
});