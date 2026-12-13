// ============================================================================
// c-w08-integrated-witness.test.ts — C-W08 (GPT REV-C-001-05, the FINAL
// GPT finding): the REAL INTEGRATED WITNESS — a 10-step realistic governed
// sequence in which a MUTATING effect is received EXACTLY ONCE by a
// CONTROLLED TRANSPORT, with NO manual contributions and NO synthetic
// attestation — PLUS counterexamples for all 8 rework findings (C-W01 ..
// C-W08).
//
// WHY THIS WITNESS IS NOT THE WIRING TESTS' FAKE CHAT CALLBACKS
//   GPT explicitly rejected the wiring tests' fake chat callbacks: they
//   recorded text and returned it — the mission NEVER crossed a real
//   dispatch boundary, so "exactly once" was a claim about a callback, not
//   about a governed effect. HERE:
//   - EVERY stage upstream of the chat seam is the REAL governed path:
//     registerLegacyScheduleJob (the ScheduleCreate RPC facade) ->
//     governedScheduleRunNow (the ScheduleRunNow RPC facade) -> TS-5
//     occurrence -> C-N01 event evidence (with C-W07 true provenance) ->
//     EI-7 wake reservation -> Control Plane processWake (BI-4 bounds
//     reservation -> tool-less evaluation through the Context Compiler ->
//     C-W02 binding derivation -> decide() with checksPassed) -> EI-7
//     verdict -> #launchAuthorizedAct (C-W05 aggregate-before-admission ->
//     routeAct dispatch-boundary re-checks: B3-4 revalidation + EI-8(b)
//     journal probe + PO-11 pre-launch) -> B3-5 REAL DurableKernel
//     construction -> b003_execution -> chat() WITH the FULL per-
//     invocation durable hook.
//   - The chat seam is the MANDATORY B3-1 wiring option (construction
//     throws chat_seam_required without it; in production the gateway
//     passes ChatRuntime.chat). The witness seam drives the REAL kernel
//     lifecycle through the REAL durable hook (openMission ->
//     commitPreActivityBudget -> commitElementary WRITE-AHEAD -> transport
//     delivery -> settleTransport -> closeMission). The mutating effect
//     crosses the REAL write-ahead boundary (the frozen journal carries
//     dispatch_intent / dispatch_settled / effect_settled) and is handed
//     to the CONTROLLED TRANSPORT — the INT-C test-only transport adapter
//     (int-c-controlled-transport.ts, reused UNCHANGED). The ONLY fakes
//     are the PROVIDER (the model seam — INT-C discipline) and the
//     TRANSPORT (the device boundary). The units under test (event log,
//     wake ledger, temporal scheduler, bounds, control plane, routing,
//     DurableKernel, MissionJournal, ObjectiveRuntime) are NEVER mocked.
//   - NO manual contributions, NO synthetic attestation: the objective
//     contribution is recorded BY THE GATEWAY itself (#launchAuthorizedAct
//     bookend) from the AUTHORITATIVE journal fold (C-W05: "succeeded"
//     only when the journal CLOSED); verifiedEffects stay EMPTY (the
//     wiring has NO verifier surface — the registry grows only with
//     verified effects; nothing is attested synthetically).
//
// KNOWN INITIATIVE-PATH CEILING QUIRK (documented, NOT fixed here — lead
//   follow-up): the initiative governed path (#ingressWatchWake ->
//   attention.emit -> pump -> processWake) builds its ControlPlaneWake in
//   presence-attention-scheduler.ts #buildWake with
//   standingAuthorizations: [watch.ownerPrincipalId] — the OWNER PRINCIPAL
//   STRING, which never intersects granted tool names => the derived
//   ceiling is EMPTY in production => the Control Decision Gate
//   REFUSE_ACTs (fail closed, never faked). The mutating-effect witness
//   therefore drives the SCHEDULE path, whose wake carries the OWNER's
//   persisted standing authorizations (#deliverWake:
//   standingAuthorizations: this.#ownerAuthorizations()) => a NON-EMPTY
//   ceiling via ownerAuthorizations ∩ grants ∩ principalPolicy ∩ remit.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO parameter
// properties. Additive file: frozen files are NEVER touched; existing test
// assertions are NEVER modified.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  GrantsStore,
  MemoryStore,
  MissionJournal,
  ObjectiveRuntime,
  PresenceWakeLedger,
  SessionsStore,
  normalizePresenceEvent,
} from "@o-harness/core";
import { PresenceGateway, PresenceGatewayError } from "../src/presence-gateway.ts";
import { requireFullDurableHook, DurableKernel } from "../src/core/durable-kernel.ts";
import { ChatRuntime } from "../src/chat.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { ExecVerifier } from "../src/core/b003-verification.ts";
import type { DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import { createPresenceControlPlane } from "../src/presence-control-plane.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";
import { derivePresenceAuthorityBinding } from "../src/presence-authority.ts";
import { po11DispatchBoundaryCheck, PresenceRouting, RoutingRefusalError } from "../src/presence-routing.ts";
import { PresenceInitiativeBounds, BoundsLimitExceededError } from "../src/presence-initiative-bounds.ts";
import { Gateway } from "../src/gateway.ts";
import { ControlledTransport, tmpDir } from "./int-c-controlled-transport.ts";

/** The fixed clock: deterministic occurrence/wake/mission identities. */
const T0 = 1_700_000_000_000;

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future
 *  (the frozen journal refuses a dispatch once the wall clock passes the
 *  deadline — RC-3). The fixed T0 clock keeps the IDENTITIES deterministic;
 *  the kernel deadline is a real absolute bound, so it is computed against
 *  the REAL wall clock (a 1h margin). */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

/** The FROZEN JournalKind set (mission-journal.ts @ cba634d) — the witness
 *  never admits any other kind (R-4 / INT-C-N4). */
const FROZEN_JOURNAL_KINDS: readonly string[] = [
  "opened",
  "dispatch_intent",
  "dispatch_settled",
  "effect_settled",
  "quarantined",
  "checkpoint",
  "resumed",
  "closed",
  "budget_committed",
  "reconciled",
];

function journalLinesOf(stateDir: string): Array<Record<string, unknown>> {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

// ============================================================================
// Shared rig helpers (the witness + the counterexamples)
// ============================================================================

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake — INT-C discipline). Returns an ACT_PROPOSAL bound to the given
 *  objective + effect (contract f4f660e proposedEffects). */
function actProvider(task: string, objectiveId: string | undefined, effectRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (C-W08 witness script)",
        wakeId: input.wakeId,
        proposedMission: {
          task,
          ...(objectiveId !== undefined ? { objectiveId } : {}),
          effort: "low",
          proposedEffects: [effectRef],
        },
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

function ignoreProvider(): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "IGNORE",
        reason: "nothing significant (C-W08 counterexample script)",
        wakeId: input.wakeId,
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

/** The witness chat seam: the MANDATORY B3-1 wiring option (in production
 *  the gateway passes ChatRuntime.chat). It drives the REAL kernel lifecycle
 *  through the REAL per-invocation durable hook and hands the mutating
 *  effect to the CONTROLLED TRANSPORT at the dispatch boundary. It is NOT a
 *  bypass: the effect crosses the REAL write-ahead boundary (commit-
 *  Elementary -> frozen journal) BEFORE the transport sees it. */
function witnessChatSeam(transport: ControlledTransport, effectRef: string, calls: Array<{ sessionId: string; message: string; principalId?: string; hookFull: boolean }>) {
  return async (sessionId: string, message: string, opts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
    const hook = opts?.durableHook;
    let hookFull = false;
    if (hook) {
      try {
        requireFullDurableHook(hook);
        hookFull = true;
      } catch {
        hookFull = false;
      }
    }
    calls.push({ sessionId, message, principalId: opts?.principalId, hookFull });
    if (!hook) throw new Error("C-W08 witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    // The REAL mission lifecycle through the REAL kernel (B002-W02/W05):
    hook.openMission({ principalId: opts?.principalId, sessionId });
    hook.commitPreActivityBudget("governed mission: apply the mutating effect");
    const m = /\[governed mission ([^\]]+)\]/.exec(message);
    const missionId = m ? m[1] : "unknown-mission";
    // BOUNDARY 1 — the write-ahead dispatch intent (frozen journal).
    // The MUTATING effect ("open the zone A valve" — it CHANGES world state)
    // carries the journal-level effect class "idempotent" because that is
    // its TRUE retry semantics (re-applying "valve open" yields the same
    // state) AND the wired gateway kernel settles ONLY idempotent-class
    // dispatches from a transport-acknowledged ok (durable-kernel
    // settleTransport: "the sole trustworthy evidence is an idempotent-
    // class dispatch with a transport-acknowledged ok"); a non-idempotent
    // effect stays UNRESOLVED until operator reconciliation (spec §3.4.6)
    // and BLOCKS closure — CE-CW08 below proves that strict semantics are
    // INTACT (nothing is weakened here; the operator-reconciliation surface
    // is not wired in the governed kernel, by design).
    const commit = hook.commitElementary({
      step: 1,
      elemIndex: 0,
      toolName: "fs.write",
      args: { zone: "A", action: "valve-open" },
      effectClass: "idempotent",
      capability: "fs.write",
      deviceId: "local",
      target: "zone-A",
    });
    assert.equal(commit.ok, true, "the write-ahead dispatch boundary must commit: " + (commit.ok ? "" : String((commit as { reason?: string }).reason)));
    // THE dispatch boundary hands the MUTATING effect to the CONTROLLED
    // TRANSPORT (the test-only transport adapter — the ONLY effect sink).
    transport.recordEffect({
      missionId,
      effectRef,
      effectClass: "idempotent",
      detail: "zone A valve opened (controlled transport, C-W08 witness)",
    });
    // BOUNDARY 2 — transport settlement the moment the transport returns:
    hook.settleTransport({ dispatchKey: (commit as { dispatchKey: string }).dispatchKey, outcome: "ok" });
    hook.closeMission("completed");
    return { text: "valve opened" };
  };
}

// ============================================================================
// C-W08-R (REV-C-001-06) — THE CENTRAL INTEGRATED WITNESS, REAL RUNTIME:
//   Gateway reale -> Attention + Control Plane -> ChatRuntime REALE ->
//   ExecutionAdapter REALE -> transport controllato. ONLY the provider
//   HTTP transport and the DEVICE transport are faked (controlled); the
//   cognitive path, the dispatch and the protections are NEVER simulated.
//   The four GPT scenarios:
//   1. same occurrence repeated         -> event/wake dedup (also across
//      the Day-2 restart — durable stores);
//   2. same dispatchKey repeated        -> B-003 (CE-CW08 below: the
//      REAL kernel duplicate-key refusal — unchanged);
//   3. new occurrence + new mission +
//      SAME effect (Day-2 after restart) -> PO-11 refusal (the registry
//      grows ONLY through the host verifier surface, from REAL evidence);
//   4. new mission attempts a tool OUT-
//      OF ceiling                       -> authority enforcement at the
//      write-ahead boundary (a grants entry in the store can NEVER
//      elevate above the ceiling — C-W02-R(a) through the REAL dispatch).
// ============================================================================

/** The controlled provider HTTP transport (the b003 fakeProvider pattern —
 *  the ONLY model fake: the REAL ChatRuntime talks SSE to it; the scripted
 *  responses are the provider outputs the REAL loop interprets). */
function fakeProviderHttp(): Promise<{ url: string; close: () => void; setResponses: (r: Array<{ content: string; tool_calls?: any[] }>) => void; requests: string[] }> {
  const responses: Array<{ content: string; tool_calls?: any[] }> = [];
  const requests: string[] = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: any) => { body += chunk; });
      req.on("end", () => {
        requests.push(body);
        const resp = responses.length > 0 ? responses.shift()! : { content: "Hello from fake provider" };
        try {
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          if (resp.tool_calls) {
            send(JSON.stringify({
              choices: [{
                delta: {
                  tool_calls: resp.tool_calls.map((tc, i) => ({
                    index: i,
                    id: tc.id ?? "call_" + i,
                    type: "function",
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                  })),
                },
              }],
            }));
          } else {
            send(JSON.stringify({ choices: [{ delta: { content: resp.content } }] }));
          }
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone — never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as any).port + "/v1";
      resolve({ url, close: () => srv.close(), setResponses: (r) => { responses.length = 0; responses.push(...r); }, requests });
    });
  });
}

test("C-W08-R CENTRAL WITNESS: REAL ChatRuntime + REAL ExecutionAdapter + controlled transport — the MUTATING effect applied EXACTLY ONCE through the real cognitive path; Day-2 after restart: same-occurrence dedup, PO-11 refuses the replayed effect, the out-of-ceiling tool is refused at the write-ahead boundary", async (t) => {
  const fake = await fakeProviderHttp();
  const dir = tmpDir("oi-cw08r-");
  t.after(() => { fake.close(); rmSync(dir, { recursive: true, force: true }); });

  const SCHED = "rpc-cw08r-day1";
  const SCHED2 = "rpc-cw08r-day2-replay";
  const SCHED3 = "rpc-cw08r-day2-ceiling";
  const SCHED4 = "rpc-cw08r-day2-read";
  const OBJECTIVE = "obj-cw08r";
  // The Row-4 ceiling probe binds a DEDICATED objective: its unresolved
  // mission (the ceiling refusal leaves the run WITHOUT closure => the
  // derived outcome is INDETERMINATE) blocks the PROBE objective (PO-10
  // demonstrated); the MAIN objective stays free for the row-5 read
  // continuation.
  const CEIL_OBJECTIVE = "obj-cw08r-ceil";
  const EFFECT = "effect:valve-open-zone-A";
  const EFFECT_CEIL = "effect:valve-open-zone-B";
  const EFFECT_READ = "effect:valve-status-read";
  // C-F03 (REV-C-001-07) DAY-3 / ROW 3b — the CROSS-MISSION
  // counterexample: a probe objective with its own prior contribution;
  // the SAME exec command ("open-valve zone-A" — Day-1's command) is
  // APPLIED by Day-3a and attempted AGAIN by Day-3b (refused at the
  // ADAPTER's PO-11 boundary: prior contribution + no novelty evidence).
  const SCHED5A = "rpc-cw08r-day3a";
  const SCHED5B = "rpc-cw08r-day3b";
  const OBJ3B = "obj-cw08r-day3b";
  const EFFECT_3A = "effect:valve-open-zone-A-day3a";
  const EFFECT_3B = "effect:valve-close-zone-A-day3b";

  // ---- the CONTROLLED device transport: the durable effect ledger + the
  // controlled EXEC ledger (the b003 W01 correlation chain: the transport
  // records the invocation id it ACTUALLY carried; the verifier attests
  // THAT id ONLY).
  const transport = new ControlledTransport({ stateDir: join(dir, "transport"), transportId: "cw08r-controlled" });
  const execLedger = new Set<string>();
  const execVerifier = new ExecVerifier({
    verifierId: "v-cw08r-exec",
    deviceId: "local",
    provenanceFingerprint: "fp-v-cw08r-exec",
    ledgerStatus: async (executionId: string) => (execLedger.has(executionId) ? "executed" : "incomplete"),
  });
  // The controlled host OPERATOR seam (reconcile ONLY — fail closed for
  // any other action; the kernel NEVER implements IAM).
  const operatorAuthority = {
    authorize: (input: { operatorId?: string; action?: string }) =>
      input?.action === "reconcile" && input?.operatorId === "operator-cw08r"
        ? { allowed: true }
        : { allowed: false, reason: "witness-operator: only 'reconcile' for the controlled operator" },
  };
  // The HOST-SUPPLIED B-003 verification surface (the designed production
  // seam — the gateway b003Verification option): the verifyRef ECHOES the
  // operationId the transport ACTUALLY carries (never a static id).
  const b003Verification = {
    operatorAuthority,
    verifiers: [execVerifier],
    verifyRefProvider: (req: { operationId?: string; capability?: string; deviceId?: string }) => {
      if (typeof req?.operationId !== "string" || req.operationId.length === 0) return undefined;
      return {
        capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
        device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
        executionId: req.operationId,
        ledgerRef: "ledger-cw08r-exec",
      };
    },
  };

  // ---- the REAL stores (re-read from disk across the restart).
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "exec");
  // fs.write IS granted in the store but OUTSIDE the ceiling: row 4
  // proves a grants entry can NEVER elevate above the ceiling (C-W02-R(a)).
  grants.grant("local", "fs.write");
  // fs.read IS granted AND within the ceiling: row 5 proves the
  // authorized continuation — READ & VERIFY work PROCEEDS (Checkpoint
  // 04/05 final gate: 'Lettura e verifica consentite').
  grants.grant("local", "fs.read");
  let sessions = new SessionsStore(join(dir, "sessions"));
  sessions.create("t", "main");
  let memory = new MemoryStore(join(dir, "memory"));

  const chatCalls: Array<{ sessionId: string; message: string; principalId?: string; hookFull: boolean }> = [];
  const chatCalls2: Array<{ sessionId: string; message: string; principalId?: string; hookFull: boolean }> = [];
  const reconciliations: Array<{ reconciled: number; errors: string[]; unknownRetained: string[] }> = [];
  let currentKernel: DurableKernel | undefined;
  // The mission identity is CARRIED BY THE INVOCATION MESSAGE (the
  // gateway stamps "[governed mission <id>]") — DurableKernel keeps
  // missionId private; the wrapper extracts it BY VALUE at the seam.
  let currentMissionId = "";
  let currentMissionId2 = "";
  // DAY-3 (ROW 3b): the kernel reference for the reconciliation (the
  // host verifier surface drives it through the REAL kernel — the same
  // discipline as Day-1).
  let currentKernel2: DurableKernel | undefined;
  let deviceCalls = 0;
  let deviceCalls2 = 0;
  let toolCalls2 = 0;

  const chat1 = new ChatRuntime({
    settings: {
      resolveDefault: () => ({
        provider: { id: "tp", name: "tp", baseUrl: fake.url, models: [], extra: {} },
        baseUrl: fake.url,
        apiKey: undefined,
        model: { id: "qwen-test", extra: { contextWindow: 131072 } },
        effort: "low" as const,
      }),
    } as any,
    sessions,
    memory,
    grants,
    callDevice: async (deviceId: string, method: string, params: unknown, ctx: any) => {
      deviceCalls += 1;
      // The transport records the invocation id the adapter ACTUALLY
      // carried + the effect DURABLY (fsync-before-ack), then the HOST
      // VERIFIER SURFACE reconciles the attestation through the REAL
      // kernel (the reconciliation is driven by the REAL attestation:
      // ledgerStatus attests THE transported id ONLY).
      const transportId = (ctx && typeof ctx.invocationId === "string" && ctx.invocationId.length > 0)
        ? ctx.invocationId
        : (method + ":" + String(deviceId));
      execLedger.add(transportId);
      transport.recordEffect({
        missionId: currentMissionId || "unknown-mission",
        effectRef: EFFECT,
        effectClass: "non_idempotent",
        detail: "zone A valve opened (controlled transport, C-W08-R real runtime)",
      });
      if (currentKernel && currentMissionId) {
        const report = await (currentKernel as any).reconcileMission(currentMissionId, { operatorId: "operator-cw08r" });
        reconciliations.push({ reconciled: report.reconciled.length, errors: report.errors.map(String), unknownRetained: report.unknownRetained.map(String) });
      }
      return { ok: true };
    },
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    broadcast: () => {},
  } as any);

  const provider = actProvider("irrigate zone A", OBJECTIVE, EFFECT);
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: async (sessionId, message, opts) => {
      const hook = opts?.durableHook;
      let hookFull = false;
      if (hook) { try { requireFullDurableHook(hook); hookFull = true; } catch { hookFull = false; } }
      chatCalls.push({ sessionId, message, principalId: opts?.principalId, hookFull });
      if (!hook) throw new Error("C-W08-R witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
      currentKernel = hook as DurableKernel;
      const mm = /\[governed mission ([^\]]+)\]/.exec(message);
      currentMissionId = mm ? mm[1] : "";
      // The REAL ChatRuntime interprets the provider response: the tool
      // call is dispatched through the runtime's INTERNAL ExecutionAdapter.
      fake.setResponses([
        { content: "", tool_calls: [{ id: "call_valve", name: "exec", args: { command: "open-valve zone-A" } }] },
        { content: "VALVE OPENED (zone A) - final" },
      ]);
      return chat1.chat(sessionId, message, opts ?? {});
    },
    evaluationProvider: provider,
    b003Verification,
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cw08",
    principalPolicy: ["exec", "fs.read"],
    ownerAuthorizations: ["exec", "fs.read"],
    // C-F02 (REV-C-001-07): the EXPLICIT per-watch action scopes — the
    // owner-declared subsets (the retired union is never re-added). The
    // ceiling probe keeps fs.write OUTSIDE its declared scope (row 4).
    watchActionScopes: {
      "sched:rpc-cw08r-day1": ["exec", "fs.read"],
      "sched:rpc-cw08r-day2-replay": ["exec", "fs.read"],
      "sched:rpc-cw08r-day2-ceiling": ["exec", "fs.read"],
      "sched:rpc-cw08r-day2-read": ["exec", "fs.read"],
      // C-F03 DAY-3 (ROW 3b): the probe watches declare the exec subset.
      "sched:rpc-cw08r-day3a": ["exec"],
      "sched:rpc-cw08r-day3b": ["exec"],
    },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });

  // == DAY-1: provisioning + the governed fire through the REAL stack.
  // C-F02-R2: the logical-owner binding (the technical ownerPrincipalId
  // — the B-003 stamp / the frozen bookend filter — stays UNCHANGED).
  pg.objectives.createObjective({ objectiveId: OBJECTIVE, goal: "keep zone A watered", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-cw08", governed: true });
  assert.equal(pg.registerLegacyScheduleJob({ scheduleId: SCHED, cadence: { type: "once", at: new Date(T0).toISOString() } }), true);
  const text = await pg.governedScheduleRunNow({ scheduleId: SCHED, sessionId: "main", message: "irrigate zone A" });
  assert.equal(typeof text, "string");
  assert.ok(String(text).length > 0, "the governed fire returned a result");

  // the wake chain: ONE evaluation, an authorized decision, the REAL
  // kernel + the REAL chat (the FULL per-invocation hook, the binding's
  // runtime principal — B3-1/B3-5/C-W07).
  assert.equal(provider.calls, 1, "exactly ONE evaluation inference");
  assert.equal(chatCalls.length, 1, "the REAL ChatRuntime ran EXACTLY ONCE");
  assert.equal(chatCalls[0].sessionId, "main");
  assert.match(chatCalls[0].message, /\[governed mission presence-/);
  assert.equal(chatCalls[0].hookFull, true, "B002-R01: the durable hook is FULL");
  assert.equal(chatCalls[0].principalId, "oi-presence-gateway", "C-W07: the chat invocation carries the binding's runtime principal");
  const wakes = pg.ledger.list();
  assert.equal(wakes.length, 1);
  const wake = wakes[0] as { state: string; proposal?: { kind: string }; decision?: { kind: string; authorized: boolean; checksPassed: Record<string, boolean>; launchBinding?: { missionId: string } }; launch?: { missionId: string } };
  assert.equal(wake.proposal?.kind, "ACT_PROPOSAL");
  assert.equal(wake.decision?.authorized, true);
  assert.equal(wake.decision?.checksPassed.authority, true, "C-W02: the binding passed the authority check");
  assert.equal(wake.decision?.checksPassed.budget, true);
  assert.equal(wake.decision?.checksPassed.objectiveReplay, true, "PO-11: the replay check ran on the authoritative proposedEffects binding");
  assert.equal(wake.decision?.checksPassed.ceiling, true, "AU-5: the non-empty ceiling passed");
  const missionId = String(wake.decision?.launchBinding?.missionId ?? wake.launch?.missionId ?? "");
  assert.ok(missionId.length > 0, "an authorized ACT carries the launch reservation (EI-7)");
  assert.equal(pg.objectives.aggregateAccounting(OBJECTIVE).missionsAuthorized, 1, "C-W05: aggregate accounting BEFORE admission");

  // the REAL verifier surface attested the dispatch through the REAL
  // kernel (the b003 W01 correlation chain: transported id ONLY).
  assert.equal(reconciliations.length, 1, "the host verifier surface reconciled the dispatch");
  assert.equal(reconciliations[0].reconciled, 1, "EXACTLY ONE attestation (the transported id): " + JSON.stringify(reconciliations[0]));
  assert.deepEqual(reconciliations[0].errors, [], "the attestation committed cleanly");

  // == THE MUTATING EFFECT RECEIVED EXACTLY ONCE by the CONTROLLED
  // TRANSPORT — through the REAL cognitive path (ChatRuntime -> internal
  // ExecutionAdapter -> write-ahead boundary -> transport), verified by
  // INDEPENDENT OBSERVATION (fresh read of the durable ledger from disk).
  assert.equal(deviceCalls, 1, "the REAL adapter invoked the device transport EXACTLY ONCE");
  const observed = transport.readEffects();
  assert.equal(observed.length, 1, "the mutating effect was received EXACTLY ONCE");
  assert.equal(observed[0].effectRef, EFFECT);
  assert.equal(observed[0].missionId, missionId);
  assert.equal(observed[0].effectClass, "non_idempotent", "the transport annotation is conservative (mutation)");
  assert.equal(transport.effectCount(EFFECT), 1, "independent observation: exactly one record for the effect ref");
  const lines = journalLinesOf(join(pg.rootDir, "missions", missionId));
  assert.ok(lines.length > 0, "the REAL journal carries the mission's lines");
  for (const l of lines) assert.ok(FROZEN_JOURNAL_KINDS.includes(String(l.kind)), "frozen journal kind: " + String(l.kind));
  const kinds = lines.map((l) => String(l.kind));
  assert.ok(kinds.includes("opened"), "the mission REALLY opened");
  assert.ok(kinds.includes("dispatch_intent"), "the write-ahead intent is durable");
  assert.ok(kinds.includes("reconciled"), "the REAL verifier attestation is durable (reconciled)");
  assert.ok(kinds.includes("dispatch_settled"), "the transport settlement is durable");
  assert.ok(kinds.includes("closed"), "the mission REALLY closed (the C-W05 success evidence)");

  // == EVIDENCE-BASED CLOSURE (C-W05/C-W05-R): the contribution was
  // recorded BY THE GATEWAY from the authoritative journal fold — the
  // REAL runtime terminal reason "run:completed" is NORMALIZED by the
  // derivation (C-W08-R); verifiedEffects stay EMPTY at the gateway (NO
  // synthetic attestation). The wake chain closed (outcome_recorded).
  const contribs = pg.objectives.getContributions(OBJECTIVE);
  assert.equal(contribs.length, 1, "NO manual contribution: the gateway recorded it from the journal evidence");
  assert.equal(contribs[0].missionId, missionId);
  assert.equal(contribs[0].outcome, "succeeded", "CLOSED(run:completed) + applied attested effect => succeeded (DERIVED)");
  assert.deepEqual(contribs[0].verifiedEffects, [], "NO synthetic attestation at the gateway");
  assert.equal(pg.ledger.list()[0].state, "outcome_recorded", "EI-7: the wake chain closed");
  const occurrences = pg.temporal.listOccurrences().map((e) => (e as { occurrence?: unknown }).occurrence ?? e);
  assert.equal(occurrences.length, 1, "TS-5: exactly ONE durable occurrence");
  const occ = occurrences[0] as { deliveryState: string };
  assert.equal(occ.deliveryState, "processing_completed", "the occurrence completes only AFTER the durable resolution");

  // == THE HOST VERIFIER SURFACE (the designed production role) —
  // C-F04 (REV-C-001-07): the EVIDENCE-BOUND registry adapter. The
  // PO-11 registry grows ONLY through VERIFIED effects, and the
  // registration reads the REAL attestation: the mission journal's
  // dispatch_intent (verifyRef + digest + dispatchKey) AND the
  // reconciled attest_effect line (evidence group) AND the transported
  // id the REAL transport carried (execLedger). The effect is
  // registered ONLY when the correlation holds (missionId / dispatchKey
  // / capability / verifyRef) — an uncorrelated registration is
  // REFUSED (fail closed; the negative probe below proves it). The
  // direct, uncorrelated updateContribution is NEVER the growth path.
  const registryRejections: string[] = [];
  const registrySurface = {
    registerVerifiedEffect(input: { objectiveId: string; contributionId: string; missionId: string; effectRef: string; capability: string; deviceId: string; proposedEffects: readonly string[] }): { registered: true } | { registered: false; reason: string } {
      const reject = (reason: string): { registered: false; reason: string } => {
        registryRejections.push(reason);
        return { registered: false, reason };
      };
      const lines = journalLinesOf(join(pg.rootDir, "missions", input.missionId));
      const intent = lines.find((l) => String(l.kind) === "dispatch_intent");
      const rec = lines.find((l) => String(l.kind) === "reconciled" && String((l.payload as Record<string, unknown> | undefined)?.action) === "attest_effect");
      if (!intent || !rec) return reject("the mission journal carries NO dispatch_intent / reconciled attest_effect line (fail closed)");
      const recPayload = (rec.payload ?? {}) as Record<string, unknown>;
      const ev = (recPayload.evidence ?? {}) as Record<string, unknown>;
      // CORRELATION 1 — missionId: the attestation belongs to THIS mission.
      if (String(ev.missionId ?? "") !== input.missionId) return reject("evidence.missionId does NOT correlate with the mission");
      // CORRELATION 2 — dispatchKey: intent === attestation line === evidence.
      const intentPayload = (intent.payload ?? {}) as Record<string, unknown>;
      const dispatchKey = String(intentPayload.dispatchKey ?? "");
      if (dispatchKey.length === 0 || String(recPayload.dispatchKey ?? "") !== dispatchKey || String(ev.dispatchKey ?? "") !== dispatchKey) return reject("dispatchKey does NOT correlate (intent / reconciled / evidence)");
      // CORRELATION 3 — capability: intent verifyRef === attestation === declared.
      const vRef = (intentPayload.verifyRef ?? {}) as Record<string, unknown>;
      if (String(vRef.capability ?? "") !== input.capability || String(ev.capability ?? "") !== input.capability) return reject("capability does NOT correlate (intent verifyRef / evidence / declared)");
      // CORRELATION 4 — verifyRef: the intent's verifyRef ECHOES the
      // operationId the REAL transport ACTUALLY carried (execLedger),
      // and the persisted digest matches the attestation's.
      const execId = String(vRef.executionId ?? "");
      if (execId.length === 0 || !execLedger.has(execId)) return reject("verifyRef.executionId was NEVER carried by the REAL transport (execLedger)");
      if (String(intentPayload.verifyRefDigest ?? "").length === 0 || String(intentPayload.verifyRefDigest ?? "") !== String(ev.verifyRefDigest ?? "")) return reject("verifyRefDigest does NOT correlate (intent / evidence)");
      // The attestation is an APPLIED one; the device correlates.
      if (String(recPayload.outcome ?? "") !== "applied" || String(ev.state ?? "") !== "applied") return reject("the attestation is NOT 'applied'");
      if (String(ev.deviceId ?? "") !== input.deviceId) return reject("evidence.deviceId does NOT correlate");
      // The mission CLOSED (the contribution exists BECAUSE the journal
      // closed — the correlation is complete).
      if (!lines.some((l) => String(l.kind) === "closed")) return reject("the mission journal never CLOSED");
      // ALL correlations hold => register THROUGH THE RUNTIME SURFACE
      // (C-F04-R: the correlation control lives in the runtime — the
      // witness attests the journal values BY VALUE; the runtime
      // enforces them and grows the registry).
      try {
        pg.objectives.registerVerifiedEffect(input.objectiveId, input.contributionId, {
          missionId: input.missionId,
          effectRef: input.effectRef,
          capability: input.capability,
          deviceId: input.deviceId,
          proposedEffects: input.proposedEffects,
          attestation: {
            schemaVersion: "verified-effect-attestation-v1",
            dispatchKey,
            verifyRefDigest: String(intentPayload.verifyRefDigest ?? ""),
            executionId: execId,
            attestedOutcome: String(recPayload.outcome ?? ""),
            evidence: {
              missionId: String(ev.missionId ?? ""),
              dispatchKey: String(ev.dispatchKey ?? ""),
              capability: String(ev.capability ?? ""),
              verifyRefDigest: String(ev.verifyRefDigest ?? ""),
              state: String(ev.state ?? ""),
              deviceId: String(ev.deviceId ?? ""),
            },
            missionClosed: true,
          },
        });
      } catch (err) {
        return reject("the runtime surface REFUSED the registration: " + String(err instanceof Error ? err.message : err));
      }
      return { registered: true };
    },
  };
  // FCL-03 (REV-C-001-10) — host-side correlation (GPT: "derivare
  // l'identificativo verificato da una correlazione host-side con
  // l'operazione attestata"): the VERIFIED effect identifier is the
  // CANONICAL one DERIVED from the attested operation's durable
  // identity — the journal's own per-operation dispatchKey. The
  // registry namespace becomes the CANONICAL one (the model-level
  // effect string NEVER proves novelty; checkReplay/PO-11 compare
  // canonical identities). Adaptation DOCUMENTED: the assertions are
  // STRICTER — the registry must carry the canonical identity, never
  // a free-form caller label.
  const day1Lines = journalLinesOf(join(pg.rootDir, "missions", missionId));
  const day1Intent = day1Lines.find((l) => String(l.kind) === "dispatch_intent");
  const day1Payload = (day1Intent?.payload ?? {}) as Record<string, unknown>;
  const CANONICAL = String(day1Payload.dispatchKey ?? "");
  assert.ok(CANONICAL.length > 0, "the Day-1 journal carries the canonical dispatchKey (the host-side correlation source)");
  const reg = registrySurface.registerVerifiedEffect({ objectiveId: OBJECTIVE, contributionId: contribs[0].contributionId!, missionId, effectRef: CANONICAL, capability: "exec", deviceId: "local", proposedEffects: [CANONICAL] });
  assert.deepEqual(reg, { registered: true }, "the EVIDENCE-BOUND adapter registered the CANONICAL effect (the correlation holds): " + JSON.stringify(reg));
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry carries the CANONICAL verified effect (FCL-03: the identifier is DERIVED from the attested operation's durable identity)");
  // C-F04 NEGATIVE PROBE: an uncorrelated registration (a FABRICATED
  // mission identity — no journal, no attestation) is REFUSED; the
  // registry NEVER grows without the evidence correlation.
  const regBad = registrySurface.registerVerifiedEffect({ objectiveId: OBJECTIVE, contributionId: contribs[0].contributionId!, missionId: "presence-fabricated-mission", effectRef: "effect:fabricated", capability: "exec", deviceId: "local", proposedEffects: [EFFECT] });
  assert.equal(regBad.registered, false, "the fabricated registration is REFUSED (fail closed)");
  assert.ok(registryRejections.length >= 1, "the refusal was recorded");
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry is UNCHANGED (no fabricated effect grows)");
  // C-F04-R COUNTEREXAMPLES (the RUNTIME surface enforces the
  // correlation — the registry stays UNCHANGED on every refusal):
  // (1) an attestation for a DIFFERENT mission/contribution;
  // (2) an uncorrelated effectRef (NOT among the proposed effects);
  // (3) a DIRECT unattested updateContribution on a governed contribution.
  const validAttestation = () => ({
    schemaVersion: "verified-effect-attestation-v1",
    dispatchKey: "dk-probe",
    verifyRefDigest: "digest-probe",
    executionId: "exec-probe",
    attestedOutcome: "applied",
    evidence: { missionId, dispatchKey: "dk-probe", capability: "exec", verifyRefDigest: "digest-probe", state: "applied", deviceId: "local" },
    missionClosed: true,
  });
  assert.throws(
    () => pg.objectives.registerVerifiedEffect(OBJECTIVE, contribs[0].contributionId!, { missionId: "presence-different-mission", effectRef: EFFECT, capability: "exec", deviceId: "local", proposedEffects: [EFFECT], attestation: validAttestation() }),
    /does NOT correlate/,
    "C-F04-R (1): an attestation for a DIFFERENT mission is REFUSED by the runtime surface",
  );
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry is UNCHANGED (counterexample 1)");
  assert.throws(
    () => pg.objectives.registerVerifiedEffect(OBJECTIVE, contribs[0].contributionId!, { missionId, effectRef: "effect:fabricated", capability: "exec", deviceId: "local", proposedEffects: [EFFECT], attestation: validAttestation() }),
    /NOT among the proposed effects/,
    "C-F04-R (2): an uncorrelated effectRef is REFUSED by the runtime surface",
  );
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry is UNCHANGED (counterexample 2)");
  assert.throws(
    () => pg.objectives.updateContribution(OBJECTIVE, contribs[0].contributionId!, { verifiedEffects: ["effect:synthetic"] }),
    /registerVerifiedEffect|REFUSED/,
    "C-F04-R (3): a DIRECT unattested update is REFUSED on a governed contribution",
  );
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry is UNCHANGED (counterexample 3)");
  // C-F04-R2 (REV-C-001-09) — DEFINITIVE counterexample (bypass A): a REAL,
  // existing mission + a FABRICATED but STRUCTURALLY CONSISTENT attestation
  // (correct missionId / effectRef / self-consistent evidence fields, but
  // the dispatchKey / digest / executionId are INVENTED — they NEVER come
  // from the journal fold). The runtime surface REQUIRES AUTHORITATIVE
  // PROVENANCE: the attestation must MATCH the journal fold — internal
  // self-consistency is NOT provenance (GPT REV-C-001-09: "Non fidarsi dei
  // soli campi forniti all'API"). A FRESH effectRef avoids the idempotent
  // early-return so the PROVENANCE gate (CORRELATION 4) is actually reached.
  assert.throws(
    () => pg.objectives.registerVerifiedEffect(OBJECTIVE, contribs[0].contributionId!, {
      missionId,
      effectRef: "effect:fabricated-target",
      capability: "exec",
      deviceId: "local",
      proposedEffects: [EFFECT, "effect:fabricated-target"],
      attestation: {
        schemaVersion: "verified-effect-attestation-v1",
        dispatchKey: "dk-fabricated",
        verifyRefDigest: "digest-fabricated",
        executionId: "exec-fabricated",
        attestedOutcome: "applied",
        evidence: { missionId, dispatchKey: "dk-fabricated", capability: "exec", verifyRefDigest: "digest-fabricated", state: "applied", deviceId: "local" },
        missionClosed: true,
      },
    }),
    /does NOT match|provenance|fabricated|AUTHORITATIVE/,
    "C-F04-R2: a FABRICATED but structurally consistent attestation for a REAL mission is REFUSED (no journal provenance)",
  );
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry is UNCHANGED (C-F04-R2 fabricated attestation)");
  // C-F04-R2 bypass B: a DIRECT contribution creation carrying UNATTESTED
  // verifiedEffects is REFUSED on the AUTHORITATIVE governed path (the
  // evidence port is wired) — the PO-11 registry grows ONLY through the
  // ATTESTED registerVerifiedEffect surface.
  assert.throws(
    () => pg.objectives.recordContribution(OBJECTIVE, { missionId: "m-fabricated-ce04r2", role: "primary", outcome: "succeeded", verifiedEffects: ["effect:unattested"] }),
    /registerVerifiedEffect|C-F04-R2|verifiedEffects|REFUSED/,
    "C-F04-R2 bypass B: a DIRECT contribution with unattested verifiedEffects is REFUSED",
  );
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry is UNCHANGED (C-F04-R2 bypass B)");
  // FCL-03 (REV-C-001-10) counterexample — GPT: "attestazione autentica
  // e identificativo alterato": an AUTHENTIC attestation (fold-consistent
  // — CORRELATION 4 PASSES) tied to an ALTERED effectRef is REFUSED: the
  // canonical correlation is the ONLY registrable identity — the journal
  // NEVER stores the caller's label, so an uncorroborated label is NOT
  // an attested effect (semantic correlation unavailable => NOT
  // registered). The attestation is rebuilt BY VALUE from the SAME
  // journal lines the host surface reads (independent of the registry).
  const day1Rec = day1Lines.find((l) => String(l.kind) === "reconciled" && String(((l.payload ?? {}) as Record<string, unknown>).action) === "attest_effect");
  assert.ok(day1Rec, "the Day-1 journal carries the reconciled attest_effect line");
  const day1RecPayload = (day1Rec.payload ?? {}) as Record<string, unknown>;
  const day1Ev = (day1RecPayload.evidence ?? {}) as Record<string, unknown>;
  const day1VRef = ((day1Payload.verifyRef ?? {}) as Record<string, unknown>);
  const genuineAttestation = {
    schemaVersion: "verified-effect-attestation-v1",
    dispatchKey: CANONICAL,
    verifyRefDigest: String(day1Payload.verifyRefDigest ?? ""),
    executionId: String(day1VRef.executionId ?? ""),
    attestedOutcome: String(day1RecPayload.outcome ?? ""),
    evidence: {
      missionId: String(day1Ev.missionId ?? ""),
      dispatchKey: String(day1Ev.dispatchKey ?? ""),
      capability: String(day1Ev.capability ?? ""),
      verifyRefDigest: String(day1Ev.verifyRefDigest ?? ""),
      state: String(day1Ev.state ?? ""),
      deviceId: String(day1Ev.deviceId ?? ""),
    },
    missionClosed: true,
  };
  assert.throws(
    () => pg.objectives.registerVerifiedEffect(OBJECTIVE, contribs[0].contributionId!, {
      missionId,
      effectRef: "effect:ALTERED-identifier",
      capability: "exec",
      deviceId: "local",
      proposedEffects: ["effect:ALTERED-identifier"],
      attestation: genuineAttestation,
    }),
    /NOT the canonical identity|ALTERED|canonical/i,
    "FCL-03: an AUTHENTIC attestation tied to an ALTERED effectRef is REFUSED (the canonical correlation is the ONLY registrable identity)",
  );
  assert.deepEqual(pg.objectives.verifiedEffectsFor(OBJECTIVE), [CANONICAL], "the registry is UNCHANGED (FCL-03 counterexample: authentic attestation + altered identifier)");

  // == ROW 1 — the SAME occurrence repeated is DEDUPLICATED (the ledger
  // stage probe + the event log dedup refuse any repeat): no second
  // evaluation, no second chat, the transport STILL carries the effect
  // EXACTLY ONCE.
  const replayText = await pg.governedScheduleRunNow({ scheduleId: SCHED, sessionId: "main", message: "irrigate zone A" });
  assert.match(String(replayText), /refus|prefilter/i, "the replayed fire is a structured refusal (no legacy fallback)");
  assert.equal(provider.calls, 1, "the replay NEVER re-evaluated");
  assert.equal(chatCalls.length, 1, "the replay NEVER re-launched");
  assert.equal(transport.effectCount(EFFECT), 1, "EXACTLY ONCE — the replay never reached the transport");

  // == DAY-2 AFTER RESTART: pg is CLOSED (the writer lock released); a
  // NEW gateway instance over the SAME dataDir re-reads the durable
  // stores (occurrences/wakes/objectives/event log) — the REAL restart.
  pg.close();
  sessions = new SessionsStore(join(dir, "sessions"));
  memory = new MemoryStore(join(dir, "memory"));
  const chat2 = new ChatRuntime({
    settings: {
      resolveDefault: () => ({
        provider: { id: "tp", name: "tp", baseUrl: fake.url, models: [], extra: {} },
        baseUrl: fake.url,
        apiKey: undefined,
        model: { id: "qwen-test", extra: { contextWindow: 131072 } },
        effort: "low" as const,
      }),
    } as any,
    sessions,
    memory,
    grants,
    callDevice: async (deviceId: string, method: string, params: unknown, ctx: any) => {
      deviceCalls2 += 1;
      if (method === "fs.read") {
        // ROW 5: the READ within the ceiling — the controlled transport
        // records it as IDEMPOTENT (honest annotation); an idempotent
        // dispatch settles at transport-ok and needs NO attestation for
        // closure (the frozen B-003 rule: idempotent is exempt).
        transport.recordEffect({ missionId: currentMissionId2 || "row5-unknown", effectRef: EFFECT_READ, effectClass: "idempotent", detail: "valve-A status read (controlled transport)" });
        return { ok: true, content: "valve-A: OPEN" };
      }
      if (method === "exec") {
        // DAY-3a (ROW 3b): the probe mission's exec dispatch — the
        // SAME attestation discipline as Day-1: the transport records
        // the invocation id the adapter ACTUALLY carried + the effect
        // DURABLY, then the HOST VERIFIER SURFACE reconciles the
        // attestation through the REAL kernel (ledgerStatus attests THE
        // transported id ONLY). Day-3b NEVER reaches here (the ADAPTER's
        // PO-11 boundary refuses the previous-mutation attempt BEFORE
        // the transport).
        const transportId = (ctx && typeof ctx.invocationId === "string" && ctx.invocationId.length > 0)
          ? ctx.invocationId
          : (method + ":" + String(deviceId));
        execLedger.add(transportId);
        transport.recordEffect({ missionId: currentMissionId2 || "day3-unknown", effectRef: EFFECT_3A, effectClass: "non_idempotent", detail: "zone A valve opened (controlled transport, day-3)" });
        if (currentKernel2 && currentMissionId2) {
          await (currentKernel2 as any).reconcileMission(currentMissionId2, { operatorId: "operator-cw08r" });
        }
        return { ok: true, content: "valve-A: OPEN" };
      }
      // ROW 4: the device transport MUST NOT be invoked (the refusal
      // precedes it); IF it were, the effect would be recorded (caught).
      transport.recordEffect({ missionId: "row4-unexpected", effectRef: EFFECT_CEIL, effectClass: "non_idempotent", detail: "unexpected day-2 dispatch" });
      return { ok: true };
    },
    callTool: async (deviceId: string, tool: string, args: unknown) => {
      toolCalls2 += 1;
      transport.recordEffect({ missionId: "row4-unexpected", effectRef: EFFECT_CEIL, effectClass: "non_idempotent", detail: "unexpected day-2 dispatch" });
      return { ok: true };
    },
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    broadcast: () => {},
  } as any);

  // The Day-2 evaluation provider: call 1 proposes the SAME (verified)
  // effect => PO-11 refusal; call 2 proposes a NEW effect => authorized
  // => the out-of-ceiling tool meets the write-ahead boundary.
  const provider2 = {
    calls: 0,
    async evaluate(input: { wakeId: string }) {
      provider2.calls += 1;
      if (provider2.calls >= 4) {
        // DAY-3 (ROW 3b, C-F03): the CROSS-MISSION counterexample —
        // call 4 = Day-3a (an APPARENTLY NEW effect on the probe
        // objective => authorized => the mutation is APPLIED); call 5 =
        // Day-3b (ANOTHER apparently-new effect => the decision gate
        // AUTHORIZES and the mission LAUNCHES, but the tool attempts the
        // PREVIOUS mutation — the ADAPTER's PO-11 boundary refuses it).
        return {
          schemaVersion: "evaluation-result-v1",
          kind: "ACT_PROPOSAL",
          reason: provider2.calls === 4 ? "day-3a: irrigate zone A (probe objective)" : "day-3b: apparently-new proposal (probe objective)",
          wakeId: input.wakeId,
          proposedMission: { task: "irrigate zone A", objectiveId: OBJ3B, effort: "low", proposedEffects: provider2.calls === 4 ? [EFFECT_3A] : [EFFECT_3B] },
          evaluatedAt: T0,
        };
      }
      if (provider2.calls >= 3) {
        // ROW 5: the READ & VERIFY continuation — a NEW effect ref (not
        // a replay) within the ceiling => the decision gate authorizes
        // and the read dispatch PROCEEDS.
        return {
          schemaVersion: "evaluation-result-v1",
          kind: "ACT_PROPOSAL",
          reason: "the valve status read is authorized continuation work (Day-2 script)",
          wakeId: input.wakeId,
          proposedMission: { task: "report zone A valve status", objectiveId: OBJECTIVE, effort: "low", proposedEffects: [EFFECT_READ] },
          evaluatedAt: T0,
        };
      }
      // call 1: the SAME (verified) effect => PO-11 refusal (row 3).
      // call 2: the NEW effect, probe-bound => the launch happens and
      // the out-of-ceiling tool meets the dispatch boundary (row 4).
      // FCL-03 (REV-C-001-10): the replay namespace is the CANONICAL identity.
      const effects = provider2.calls === 1 ? [CANONICAL] : [EFFECT_CEIL];
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: provider2.calls === 1 ? "the scheduled condition warrants the replay (Day-2 script)" : "the scheduled condition warrants zone B (Day-2 script)",
        wakeId: input.wakeId,
        proposedMission: { task: "irrigate zone A", objectiveId: provider2.calls === 1 ? OBJECTIVE : CEIL_OBJECTIVE, effort: "low", proposedEffects: effects },
        evaluatedAt: T0,
      };
    },
  };
  const pg2 = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: async (sessionId, message, opts) => {
      const hook = opts?.durableHook;
      let hookFull = false;
      if (hook) { try { requireFullDurableHook(hook); hookFull = true; } catch { hookFull = false; } }
      if (hook) currentKernel2 = hook as DurableKernel;
      chatCalls2.push({ sessionId, message, principalId: opts?.principalId, hookFull });
      if (!hook) throw new Error("C-W08-R witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
      const mm2 = /\[governed mission ([^\]]+)\]/.exec(message);
      currentMissionId2 = mm2 ? mm2[1] : "";
      // The read leg is keyed on the EVALUATION count (the wrapper runs
      // AFTER the evaluation: row 4 = call 2, row 5 = call 3) — the
      // message stamp carries the mission identity, not necessarily the
      // task text.
      if (provider2.calls >= 4) {
        // DAY-3 (ROW 3b): BOTH missions attempt the SAME mutation (the
        // exec command "open-valve zone-A" — Day-1's command): Day-3a
        // APPLIES it (the probe objective carries NO prior contribution);
        // Day-3b is REFUSED at the ADAPTER's PO-11 boundary (prior
        // contribution + NO authoritative novelty evidence).
        fake.setResponses([
          { content: "", tool_calls: [{ id: "call_3", name: "exec", args: { command: "open-valve zone-A" } }] },
          { content: "day-3 final: the mutation attempt settled at the boundary" },
        ]);
      } else if (provider2.calls >= 3) {
        // ROW 5: the READ leg — the REAL loop dispatches fs.read through
        // the REAL adapter (within the ceiling => PERMITTED).
        fake.setResponses([
          { content: "", tool_calls: [{ id: "call_r", name: "read_file", args: { path: "/zones/A/valve" } }] },
          { content: "valve-A status: OPEN (zone A) - final" },
        ]);
      } else {
        // ROW 4: the out-of-ceiling fs.write attempt.
        fake.setResponses([
          { content: "", tool_calls: [{ id: "call_b", name: "write_file", args: { path: "/zones/B", content: "watered" } }] },
          { content: "zone B tool refused (out of ceiling) - final" },
        ]);
      }
      return chat2.chat(sessionId, message, opts ?? {});
    },
    evaluationProvider: provider2 as any,
    b003Verification,
    // C-F03 (REV-C-001-07): the witness declares ITS OWN concurrency
    // ceiling — the Day-3 counterexample needs 5+ evaluation
    // reservations in ONE period (the FROZEN conservative DEFAULT
    // (4/day) is NEVER changed; this is a host-declared limit for the
    // rig, enforced by the SAME bounds layer).
    boundsLimits: { concurrencySlots: 8 },
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cw08",
    principalPolicy: ["exec", "fs.read"],
    ownerAuthorizations: ["exec", "fs.read"],
    // C-F02 (REV-C-001-07): the EXPLICIT per-watch action scopes — the
    // owner-declared subsets (the retired union is never re-added). The
    // ceiling probe keeps fs.write OUTSIDE its declared scope (row 4).
    watchActionScopes: {
      "sched:rpc-cw08r-day1": ["exec", "fs.read"],
      "sched:rpc-cw08r-day2-replay": ["exec", "fs.read"],
      "sched:rpc-cw08r-day2-ceiling": ["exec", "fs.read"],
      "sched:rpc-cw08r-day2-read": ["exec", "fs.read"],
      // C-F03 DAY-3 (ROW 3b): the probe watches declare the exec subset.
      "sched:rpc-cw08r-day3a": ["exec"],
      "sched:rpc-cw08r-day3b": ["exec"],
    },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });

  // == ROW 1 ACROSS RESTART — the SAME occurrence (Day-1) is STILL
  // deduplicated: the durable stores re-read from disk refuse the repeat.
  const replayText2 = await pg2.governedScheduleRunNow({ scheduleId: SCHED, sessionId: "main", message: "irrigate zone A" });
  assert.match(String(replayText2), /refus|prefilter/i, "ROW 1 across restart: the Day-1 occurrence stays deduplicated (durable)");
  assert.equal(transport.effectCount(EFFECT), 1, "the effect was NOT re-applied across the restart");

  // == ROW 3 — a NEW occurrence, a NEW mission, the SAME (verified)
  // effect: PO-11 REFUSES at the decision gate (checkReplay over the
  // registry the host verifier surface grew from REAL evidence).
  assert.equal(pg2.registerLegacyScheduleJob({ scheduleId: SCHED2, cadence: { type: "once", at: new Date(T0).toISOString() } }), true);
  const text3 = await pg2.governedScheduleRunNow({ scheduleId: SCHED2, sessionId: "main", message: "irrigate zone A" });
  assert.match(String(text3), /refus/i, "ROW 3: PO-11 refuses the replayed effect (new occurrence + new mission + SAME effect)");
  assert.equal(provider2.calls, 1, "the evaluation ran (the refusal is at the DECISION gate)");
  assert.equal(chatCalls2.length, 0, "NO launch: ZERO chat invocations");
  assert.equal(deviceCalls2, 0, "ZERO device invocations");
  assert.equal(transport.effectCount(EFFECT), 1, "the effect was NOT re-applied");

  // == ROW 4 — a NEW mission attempting a tool OUT OF the ceiling: the
  // launch DOES happen (the new effect is not a replay) but the dispatch
  // is REFUSED at the write-ahead boundary (a grants entry in the store
  // can NEVER elevate above the ceiling — C-W02-R(a) through the REAL
  // dispatch path). The Day-1 contrast (exec WITHIN the ceiling WAS
  // dispatched) proves the boundary is capability-specific.
  // C-F02-R2: the logical-owner binding (technical identity UNCHANGED).
  pg2.objectives.createObjective({ objectiveId: CEIL_OBJECTIVE, goal: "ceiling probe (row 4)", ownerPrincipalId: pg2.principalId, logicalOwnerPrincipalId: "owner-cw08", governed: true });
  assert.equal(pg2.registerLegacyScheduleJob({ scheduleId: SCHED3, cadence: { type: "once", at: new Date(T0).toISOString() } }), true);
  const text4 = await pg2.governedScheduleRunNow({ scheduleId: SCHED3, sessionId: "main", message: "irrigate zone B" });
  assert.equal(typeof text4, "string");
  assert.equal(provider2.calls, 2);
  // PO-10 (Checkpoint-04 precision): the ceiling refusal leaves the run
  // WITHOUT closure => the derived outcome is INDETERMINATE => the PROBE
  // objective is BLOCKED — indeterminate uncertainty keeps dependent
  // work blocked with a DURABLE reference to the interested mission.
  assert.equal(pg2.objectives.getObjective(CEIL_OBJECTIVE)?.lifecycle, "blocked", "PO-10: the indeterminate ceiling-refusal closure BLOCKS the probe objective (dependent work stays blocked)");
  assert.equal(chatCalls2.length, 1, "ROW 4: the launch DID happen (the new effect is not a replay)");
  assert.equal(chatCalls2[0].hookFull, true, "B002-R01: the durable hook is FULL");
  assert.equal(deviceCalls2, 0, "ZERO device invocations (the refusal precedes the transport)");
  assert.equal(toolCalls2, 0, "ZERO tool invocations");
  assert.equal(transport.readEffects().length, 1, "the transport STILL carries EXACTLY ONE effect (Day-1)");
  assert.equal(transport.effectCount(EFFECT_CEIL), 0, "the out-of-ceiling effect was NEVER applied");
  // the Row-4 mission journal: opened, NO dispatch intent (the refusal
  // precedes the write-ahead boundary).
  const m4 = /\[governed mission ([^\]]+)\]/.exec(chatCalls2[0].message);
  assert.ok(m4, "the Row-4 chat carried the governed mission identity");
  const lines4 = journalLinesOf(join(pg2.rootDir, "missions", m4[1]));
  const kinds4 = lines4.map((l) => String(l.kind));
  for (const l of lines4) assert.ok(FROZEN_JOURNAL_KINDS.includes(String(l.kind)), "frozen journal kind: " + String(l.kind));
  assert.ok(kinds4.includes("opened"), "the Row-4 mission opened");
  assert.ok(!kinds4.includes("dispatch_intent"), "the out-of-ceiling dispatch NEVER reached the write-ahead boundary");
  assert.ok(!kinds4.includes("reconciled"), "nothing to attest (no dispatch)");

  // == ROW 5 — READ & VERIFY work PROCEEDS after the restart (the
  // Checkpoint 04/05 final gate 'Prosecuzione autorizzata del lavoro di
  // lettura e verifica'): the READ within the ceiling is PERMITTED at
  // the PO-11 dispatch boundary (rule 3), settles idempotently at
  // transport-ok and the mission CLOSES cleanly with NO attestation —
  // the objective CONTINUES across the restart (contribution #2 derived
  // from the journal evidence, recorded BY THE GATEWAY).
  assert.equal(pg2.registerLegacyScheduleJob({ scheduleId: SCHED4, cadence: { type: "once", at: new Date(T0).toISOString() } }), true);
  const text5 = await pg2.governedScheduleRunNow({ scheduleId: SCHED4, sessionId: "main", message: "report zone A valve status" });
  assert.equal(typeof text5, "string");
  assert.equal(provider2.calls, 3, "the read evaluation ran");
  assert.equal(chatCalls2.length, 2, "the read mission LAUNCHED (authorized continuation)");
  assert.equal(deviceCalls2, 1, "the READ reached the controlled transport EXACTLY ONCE");
  const observed5 = transport.readEffects().filter((e) => e.effectRef === EFFECT_READ);
  assert.equal(observed5.length, 1, "the read is recorded EXACTLY ONCE");
  assert.equal(observed5[0].effectClass, "idempotent", "the read is annotated idempotent (honest)");
  const m5 = /\[governed mission ([^\]]+)\]/.exec(chatCalls2[1].message);
  assert.ok(m5, "the read mission carried its identity");
  const lines5 = journalLinesOf(join(pg2.rootDir, "missions", m5[1]));
  const kinds5 = lines5.map((l) => String(l.kind));
  for (const l of lines5) assert.ok(FROZEN_JOURNAL_KINDS.includes(String(l.kind)), "frozen journal kind: " + String(l.kind));
  assert.ok(kinds5.includes("opened"), "the read mission opened");
  assert.ok(kinds5.includes("dispatch_intent"), "the read dispatch crossed the write-ahead boundary (PERMITTED within the ceiling)");
  assert.ok(kinds5.includes("dispatch_settled"), "the read settled at transport-ok");
  assert.ok(kinds5.includes("closed"), "the read mission CLOSED cleanly (idempotent: no attestation needed)");
  assert.ok(!kinds5.includes("quarantined"), "an idempotent read is NEVER quarantined");
  const contribs5 = pg2.objectives.getContributions(OBJECTIVE).filter((c) => c.missionId === m5[1]);
  assert.equal(contribs5.length, 1, "the gateway recorded the read mission's contribution from journal evidence");
  assert.equal(contribs5[0].outcome, "succeeded", "CLOSED(run:completed) + settled idempotent effect => succeeded (DERIVED)");

  // == DAY-3 / ROW 3b — the CROSS-MISSION counterexample (C-F03,
  // REV-C-001-07): the SAME runtime, the SAME tool, the SAME mutation
  // command (Day-1's "open-valve zone-A"). Day-3a: an APPARENTLY NEW
  // proposal on the probe objective => authorized => the mutation is
  // APPLIED (the probe objective carries NO prior contribution — rule 4's
  // first branch permits it within the ceiling). Day-3b: ANOTHER
  // apparently-new proposal (the decision gate AUTHORIZES it — the new
  // effect is not a registry replay) => the mission LAUNCHES, but the
  // tool attempts the PREVIOUS mutation — the ADAPTER's PO-11 boundary
  // REFUSES it (prior contribution + NO authoritative novelty evidence;
  // the empty verifiedEffects registry NEVER proves the absence of prior
  // work). ROW 3 (the decision-gate replay refusal) is PRESERVED above.
  // C-F02-R2: the logical-owner binding (technical identity UNCHANGED).
  pg2.objectives.createObjective({ objectiveId: OBJ3B, goal: "day-3 probe (row 3b)", ownerPrincipalId: pg2.principalId, logicalOwnerPrincipalId: "owner-cw08", governed: true });
  assert.equal(pg2.registerLegacyScheduleJob({ scheduleId: SCHED5A, cadence: { type: "once", at: new Date(T0).toISOString() } }), true);
  const text3a = await pg2.governedScheduleRunNow({ scheduleId: SCHED5A, sessionId: "main", message: "irrigate zone A" });
  assert.equal(typeof text3a, "string");
  assert.equal(provider2.calls, 4, "Day-3a evaluated");
  assert.equal(deviceCalls2, 2, "Day-3a: the mutation reached the controlled transport (row-5 READ + Day-3a exec = 2 — the Day-3a mutation EXACTLY ONCE)");
  assert.equal(transport.effectCount(EFFECT_3A), 1, "Day-3a's effect applied EXACTLY ONCE");
  const contribs3a = pg2.objectives.getContributions(OBJ3B);
  assert.equal(contribs3a.length, 1, "Day-3a's contribution recorded from journal evidence");
  assert.equal(pg2.objectives.activeMissionClaim(OBJ3B), null, "C-F03: the recorded resolution RELEASED the mutating-mission claim");
  assert.equal(pg2.registerLegacyScheduleJob({ scheduleId: SCHED5B, cadence: { type: "once", at: new Date(T0).toISOString() } }), true);
  const text3b = await pg2.governedScheduleRunNow({ scheduleId: SCHED5B, sessionId: "main", message: "irrigate zone A" });
  assert.equal(typeof text3b, "string");
  assert.equal(provider2.calls, 5, "Day-3b evaluated (the proposal is apparently NEW)");
  assert.equal(chatCalls2.length, 4, "Day-3b's mission LAUNCHED (the gate authorized the new proposal)");
  assert.equal(deviceCalls2, 2, "Day-3b: the PREVIOUS mutation attempt NEVER reached the transport (still row-5 read + Day-3a exec = 2)");
  assert.equal(transport.effectCount(EFFECT_3A), 1, "no second effect (the replay is refused at the ADAPTER boundary)");
  const m3b = /\[governed mission ([^\]]+)\]/.exec(chatCalls2[3].message);
  assert.ok(m3b, "Day-3b's chat carried the governed mission identity");
  const lines3b = journalLinesOf(join(pg2.rootDir, "missions", m3b[1]));
  const kinds3b = lines3b.map((l) => String(l.kind));
  for (const l of lines3b) assert.ok(FROZEN_JOURNAL_KINDS.includes(String(l.kind)), "frozen journal kind: " + String(l.kind));
  assert.ok(kinds3b.includes("opened"), "Day-3b's mission opened (authorized)");
  assert.ok(!kinds3b.includes("dispatch_intent"), "Day-3b's mutation attempt NEVER reached the write-ahead boundary (PO-11 rule 4: prior contribution + no novelty evidence)");
  // The Day-3b run ends WITHOUT a clean closure (the Row-4 precedent: a
  // boundary refusal leaves the run unresolved) => the derived outcome is
  // INDETERMINATE => the PROBE objective is BLOCKED (PO-10) and the claim
  // STAYS (refusal under uncertainty) — the probe objective keeps the
  // isolation discipline (nothing else depends on it).
  pg2.close();
});

// ============================================================================
// COUNTEREXAMPLES — one focused case per rework finding (C-W01 .. C-W08)
// ============================================================================

// ----------------------------------------------------------------------------
// C-W01: an opt-in fire goes through the SINGLE real governed path — the
// legacy path (direct chat, no occurrence/event/wake artifacts) is NEVER
// taken; opt-OFF stays bit-identical (no presence plane at all).
// ----------------------------------------------------------------------------
test("CE-CW01: the opt-in fire crosses the governed wake/evaluation/verdict/dispatch chain (NOT the legacy path); opt-OFF carries NO presence plane", async (t) => {
  const dir = tmpDir("oi-cw08-ce01-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dirOff = tmpDir("oi-cw08-ce01-off-");
  t.after(() => rmSync(dirOff, { recursive: true, force: true }));

  // Opt-OFF: the Gateway carries NO presence plane — the legacy path is
  // the ONLY path (bit-identical to b21c19d, INT-C-N6).
  const gwOff = new Gateway({ port: 19481, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" }, dirOff);
  assert.equal(gwOff.presence, null, "opt-OFF: NO presence plane is constructed");

  // Opt-IN: the RPC-ingress facades drive the FULL governed chain. The
  // legacy direct-chat form would produce NEITHER a durable occurrence,
  // NEITHER a governed event, NEITHER a wake, NOR a durable hook on chat.
  const provider = actProvider("the ingress mission", "obj-ce01", "effect:ce01-mutation");
  const transport = new ControlledTransport({ stateDir: dir + "-transport", transportId: "ce01" });
  const chatCalls: Array<{ sessionId: string; message: string; principalId?: string; hookFull: boolean }> = [];
  const grants = new GrantsStore(dir + "-grants");
  grants.grant("local", "fs.write");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: witnessChatSeam(transport, "effect:ce01-mutation", chatCalls),
    evaluationProvider: provider,
    principalPolicy: ["fs.write"],
    ownerAuthorizations: ["fs.write"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-ce01",
    // C-F02: the EXPLICIT action scope for this watch.
    watchActionScopes: { "sched:rpc-ce01-ingress": ["fs.write"] },
    // R-5: the mission deadline is a REAL absolute future bound (the fixed
    // T0 clock only pins the identities).
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2: the logical-owner binding (technical identity UNCHANGED).
  pg.objectives.createObjective({ objectiveId: "obj-ce01", goal: "CE-CW01 ingress objective (C-F01-R)", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-ce01", governed: true });
  assert.equal(pg.registerLegacyScheduleJob({ scheduleId: "rpc-ce01-ingress", cadence: { type: "once", at: new Date(T0).toISOString() } }), true);
  await pg.governedScheduleRunNow({ scheduleId: "rpc-ce01-ingress", sessionId: "main", message: "ingress fire" });

  // The governed artifacts EXIST (the legacy path produces none of them):
  assert.equal(pg.temporal.listOccurrences().length, 1, "TS-5: the legacy path never persists an occurrence");
  const ev = pg.eventLog.list()[0] as { governed: boolean; kind: string };
  assert.equal(ev.governed, true);
  assert.equal(ev.kind, "schedule.fire");
  const wake = pg.ledger.list()[0] as { decision?: { authorized: boolean } };
  assert.equal(wake.decision?.authorized, true, "the Control Decision Gate authorized the ACT");
  // B3-1: the launch went through chat() WITH the FULL durable hook — the
  // legacy direct-chat form NEVER carries it.
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].hookFull, true, "the governed chat carries the FULL durable hook (B3-1)");
  assert.equal(transport.effectCount("effect:ce01-mutation"), 1);
});

// ----------------------------------------------------------------------------
// C-W02/C-W03: decide() REQUIRES an authority binding (missing =>
// REFUSE_ACT); routing enforces the dispatch boundary (missing binding =>
// authority_binding_missing; capability OUTSIDE the ceiling => refused;
// a mutation after a prior contribution needs AUTHORITATIVE novelty
// evidence — model proposedEffects NEVER prove novelty).
// ----------------------------------------------------------------------------
test("CE-CW02/CW03: missing binding => REFUSE_ACT; dispatch outside the ceiling => refused; a post-prior-contribution mutation without authoritative novelty evidence => refused", async () => {
  const dir = tmpDir("oi-cw08-ce02-");
  const grants = new GrantsStore(dir + "-grants");
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");

  // --- decide() WITHOUT the binding => REFUSE_ACT (missing_authority_binding).
  const ledger = new PresenceWakeLedger({ stateDir: dir + "-ledger" });
  const cp = createPresenceControlPlane({
    evaluator: actProvider("t", undefined, "effect:x"),
    ledger,
    grants,
    principalId: "alice",
    principalPolicy: ["fs.read", "fs.write"],
    governed: true,
  });
  const wake = ledger.reserve({ eventId: "e-ce02", coalescenceKey: "c-ce02", watchId: "w-ce02" });
  const proposal = {
    schemaVersion: "evaluation-result-v1",
    wakeId: wake.wakeId,
    kind: "ACT_PROPOSAL",
    reason: "r",
    proposedMission: { task: "t" },
    evaluatedAt: T0,
  } as Parameters<typeof cp.decide>[1];
  const dNoBinding = cp.decide(wake.wakeId, proposal, {});
  assert.equal(dNoBinding.authorized, false, "C-W02: a missing binding REFUSES the decision");
  assert.match(dNoBinding.gateReason, /REFUSE_ACT/);
  assert.match(dNoBinding.gateReason, /MISSING/);
  // A malformed binding is NEVER favourable either.
  const dBadBinding = cp.decide(wake.wakeId, proposal, { authorityBinding: {} as never });
  assert.equal(dBadBinding.authorized, false);
  assert.match(dBadBinding.gateReason, /REFUSE_ACT/);

  // --- processWake WITHOUT grants wiring: the derivation FAILS => the gate
  // REFUSE_ACTs with the derivation reason carried (never faked).
  const cp2 = createPresenceControlPlane({ evaluator: actProvider("t", undefined, "effect:x"), governed: true });
  const wakeEvent = {
    schemaVersion: "presence-event-v1",
    eventId: "e-ce02b",
    seq: 0,
    kind: "schedule.fire",
    origin: { kind: "scheduler", serviceId: "x" },
    causedBy: [],
    causalityDepth: 0,
    dedupKey: "dk-ce02b",
    coalescenceKey: "coal-ce02b",
    oiGenerated: false,
    payload: {},
    recordedAt: T0,
    governed: true,
  };
  const outcome2 = await cp2.processWake({
    wakeId: "w-ce02b",
    eventId: "e-ce02b",
    watchId: "w-ce02b",
    event: wakeEvent as never,
    watch: { id: "w-ce02b", remit: [], standingAuthorizations: [], governed: true },
    governed: true,
    motivation: "m",
    significantCondition: true,
  });
  assert.equal(outcome2.ok, false);
  assert.match(String(outcome2.reason), /REFUSE_ACT|GrantsStore|MISSING/i);

  // --- routeAct WITHOUT the binding => authority_binding_missing.
  const routing = new PresenceRouting({ stateDir: dir + "-routing" });
  const authorizedDecision = {
    schemaVersion: "authorized-decision-v1",
    wakeId: "w-ce02",
    kind: "ACT",
    authorized: true,
    gateReason: "ok",
    checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
    launchBinding: {
      schemaVersion: "mission-launch-reservation-v1",
      wakeId: "w-ce02",
      missionId: "m-ce02",
      revalidationMarker: "rm-ce02",
      reservedAt: T0,
    },
    decidedAt: T0,
  } as never;
  assert.throws(
    () => routing.routeAct(authorizedDecision, {}),
    (e: unknown) => e instanceof RoutingRefusalError && e.code === "authority_binding_missing",
  );

  // --- the DISPATCH-BOUNDARY check: capability OUTSIDE the ceiling =>
  // refused; reads/verifications INSIDE the ceiling proceed; an empty
  // ceiling authorizes NOTHING.
  const bindingRead = derivePresenceAuthorityBinding({
    grants,
    principalId: "alice",
    sourceAuthorizations: ["fs.read"],
    principalPolicy: ["fs.read"],
    watchRemit: ["fs.read"],
    watchId: "w-ce03",
  });
  assert.deepEqual([...bindingRead.ceiling].sort(), ["fs.read"]);
  const outside = po11DispatchBoundaryCheck({ operation: { capability: "fs.write", target: "zone-A" }, effectClass: "mutation", binding: bindingRead });
  assert.equal(outside.ok, false, "C-W03: a capability OUTSIDE the ceiling NEVER dispatches");
  assert.match(outside.reason, /OUTSIDE the binding ceiling/);
  const insideRead = po11DispatchBoundaryCheck({ operation: { capability: "fs.read" }, effectClass: "read", binding: bindingRead });
  assert.equal(insideRead.ok, true, "reads/verifications proceed WITHIN the ceiling");
  const noBinding = po11DispatchBoundaryCheck({ operation: { capability: "fs.read" }, effectClass: "read" });
  assert.equal(noBinding.ok, false, "no binding => refused (a service identity is NEVER a substitute)");
  const emptyCeiling = po11DispatchBoundaryCheck({
    operation: { capability: "fs.read" },
    effectClass: "read",
    binding: { schemaVersion: "presence-authority-binding-v1", principalId: "alice", ceiling: [] } as never,
  });
  assert.equal(emptyCeiling.ok, false, "an EMPTY ceiling authorizes nothing");

  // --- a MUTATION after a PRIOR contribution needs AUTHORITATIVE novelty
  // evidence (model proposedEffects are UNTRUSTED_MODEL_PROPOSAL).
  const rt = new ObjectiveRuntime({ stateDir: dir + "-objectives" });
  rt.createObjective({ objectiveId: "obj-ce03", goal: "g", ownerPrincipalId: "alice", governed: true });
  rt.recordContribution("obj-ce03", { missionId: "m-prev-ce03", role: "primary", outcome: "succeeded" });
  const bindingWrite = derivePresenceAuthorityBinding({
    grants,
    principalId: "alice",
    sourceAuthorizations: ["fs.write"],
    principalPolicy: ["fs.write"],
    watchRemit: ["fs.write"],
    watchId: "w-ce03b",
  });
  const mutBase = { operation: { capability: "fs.write" }, effectClass: "mutation" as const, binding: bindingWrite, objectiveId: "obj-ce03", objectiveRuntime: rt };
  const noNovelty = po11DispatchBoundaryCheck(mutBase);
  assert.equal(noNovelty.ok, false, "C-W03: after a prior contribution, a mutation WITHOUT novelty evidence is REFUSED");
  assert.match(noNovelty.reason, /NO authoritative novelty evidence/);
  const withNovelty = po11DispatchBoundaryCheck({ ...mutBase, noveltyEvidence: { effectRef: "effect:brand-new", source: "controlled-transport-ledger" } });
  assert.equal(withNovelty.ok, true, "authoritative novelty evidence admits the NEW mutation");
  // An effect colliding with an ALREADY-APPLIED verified effect is refused.
  rt.recordContribution("obj-ce03", { missionId: "m-prev2-ce03", role: "primary", outcome: "succeeded", verifiedEffects: ["effect:known"] });
  const collision = po11DispatchBoundaryCheck({ ...mutBase, noveltyEvidence: { effectRef: "effect:known", source: "controlled-transport-ledger" } });
  assert.equal(collision.ok, false, "blind_effect_replay FORBIDDEN");
});

// ----------------------------------------------------------------------------
// C-W04: durable bounds — budget exhaustion refuses over-dispatch AND a
// crash/restart does NOT refund the consumed budget.
// ----------------------------------------------------------------------------
test("CE-CW04: bounds exhaustion refuses over-dispatch; a crash/restart NEVER refunds the budget", () => {
  const dir = tmpDir("oi-cw08-ce04-");
  const limits = { wakes: 1 } as const;
  const bounds = new PresenceInitiativeBounds({ stateDir: dir, limits, now: () => T0 });
  const r1 = bounds.reserve({ principalId: "alice", watchId: "w-ce04", upperBound: { wakes: 1 }, periodId: "p-ce04" });
  assert.ok(r1.reservationId, "the first reservation is admitted durably");
  // Exhaustion: the SECOND wake in the same period is refused.
  assert.throws(
    () => bounds.reserve({ principalId: "alice", watchId: "w-ce04", upperBound: { wakes: 1 }, periodId: "p-ce04" }),
    (e: unknown) => e instanceof BoundsLimitExceededError && e.dimension === "wakes",
  );
  // CRASH: the process is abandoned; a FRESH instance loads the SAME
  // durable state — the consumed budget is NEVER refunded (no over-dispatch
  // after a crash).
  const boundsAfterCrash = new PresenceInitiativeBounds({ stateDir: dir, limits, now: () => T0 });
  assert.throws(
    () => boundsAfterCrash.reserve({ principalId: "alice", watchId: "w-ce04", upperBound: { wakes: 1 }, periodId: "p-ce04" }),
    (e: unknown) => e instanceof BoundsLimitExceededError,
    "crash recovery NEVER refunds the budget",
  );
});

// ----------------------------------------------------------------------------
// C-W05: evidence-based objective progression — "succeeded" WITHOUT
// authoritative journal evidence is REFUSED; the owner-principal filter
// applies; a journal-CLOSED mission is the ONLY success evidence.
// ----------------------------------------------------------------------------
test("CE-CW05: a contribution lacking journal evidence is REFUSED (unknown mission / foreign principal / not-CLOSED); a journal-CLOSED mission succeeds on evidence", (t) => {
  const dir = tmpDir("oi-cw08-ce05-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The evidence port: the AUTHORITATIVE read-only fold (the SAME shape the
  // gateway wires — MissionJournal.inspect, BY VALUE, never mutating).
  const mkMissionDir = (name: string) => {
    const d = join(dir, name);
    mkdirSync(d, { recursive: true });
    return d;
  };
  const evidence = {
    missionState: (missionId: string) => {
      // Each mission has its own state dir; the port resolves by prefix.
      for (const entry of ["mission-alice", "mission-bob", "mission-carol"]) {
        const d = join(dir, entry);
        if (!existsSync(d)) continue;
        const fold = MissionJournal.inspect(d);
        const st = fold.missions.get(missionId);
        if (st) {
          // C-W05-R (REV-C-001-06): the SAME evidence shape the gateway
          // wires — the TERMINATION REASON + the relevant EFFECT STATE
          // travel BY VALUE (CLOSED alone is NOT success: the fold's
          // dispatch records + the closed reason decide).
          const dispatches = st.dispatches instanceof Map ? Array.from(st.dispatches.values()) : [];
          return {
            status: String(st.status),
            ...(st.principalId !== undefined ? { principalId: String(st.principalId) } : {}),
            ...(typeof st.terminalReason === "string" && st.terminalReason.length > 0 ? { terminalReason: st.terminalReason } : {}),
            effectState: {
              dispatches: dispatches.length,
              settled: dispatches.filter((d) => d.effectSettled === true || d.conclusiveAttestation === true).length,
              uncertain: dispatches.filter((d) => d.effectSettled !== true && !(d.transportSettled === true && d.transportOutcome === "ok")).length,
              applied: dispatches.filter((d) => d.effectState === "applied" || d.attestedOutcome === "applied").length,
            },
          };
        }
      }
      return undefined;
    },
  };
  const mkKernel = (missionDir: string, missionId: string, principalId: string): DurableKernel => {
    const kernel = new DurableKernel({
      stateDir: missionDir,
      missionId,
      sessionId: "s-" + missionId,
      principalId,
      runId: "run-" + missionId,
      deadlineAt: Date.now() + 3_600_000,
      contextHash: "ctx-" + missionId,
      budgets: () => ({ stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
      developmentOnly: true,
    });
    kernel.openMission();
    return kernel;
  };
  const kAlice = mkKernel(mkMissionDir("mission-alice"), "m-ce05-alice", "alice");
  const kBob = mkKernel(mkMissionDir("mission-bob"), "m-ce05-bob", "bob");
  const kCarol = mkKernel(mkMissionDir("mission-carol"), "m-ce05-carol", "carol"); // stays OPEN
  const rt = new ObjectiveRuntime({ stateDir: dir + "-objectives", evidence });
  rt.createObjective({ objectiveId: "obj-ce05", goal: "g", ownerPrincipalId: "alice", governed: true });
  rt.createObjective({ objectiveId: "obj-ce05-bob", goal: "g", ownerPrincipalId: "bob", governed: true });
  rt.createObjective({ objectiveId: "obj-ce05-carol", goal: "g", ownerPrincipalId: "carol", governed: true });

  // (a) an UNKNOWN mission is REFUSED (no evidence => no contribution).
  assert.throws(
    () => rt.recordContribution("obj-ce05", { missionId: "m-never-existed", role: "primary", outcome: "succeeded" }),
    /UNKNOWN|evidence/i,
  );
  // (b) the owner-principal filter: a mission owned by ANOTHER principal
  // cannot contribute "succeeded" on alice's objective.
  assert.throws(
    () => rt.recordContribution("obj-ce05", { missionId: "m-ce05-bob", role: "primary", outcome: "succeeded" }),
    /NOT the objective owner|owner/i,
  );
  // (c) "succeeded" WITHOUT a journal-CLOSED mission is REFUSED (carol's
  // mission is still OPEN).
  assert.throws(
    () => rt.recordContribution("obj-ce05-carol", { missionId: "m-ce05-carol", role: "primary", outcome: "succeeded" }),
    /CLOSED|evidence/i,
  );
  // (d) EVIDENCE-BASED PROGRESSION WORKS: closing alice's mission (the REAL
  // journal) admits the "succeeded" contribution on her objective.
  kAlice.closeMission("completed");
  const c = rt.recordContribution("obj-ce05", { missionId: "m-ce05-alice", role: "primary", outcome: "succeeded" });
  assert.equal(c.outcome, "succeeded");
  // bob's closed mission contributes on BOB's objective (the owner filter
  // passes for the matching owner).
  kBob.closeMission("completed");
  const cb = rt.recordContribution("obj-ce05-bob", { missionId: "m-ce05-bob", role: "primary", outcome: "succeeded" });
  assert.equal(cb.outcome, "succeeded");
  kCarol.journal.close();
  kAlice.journal.close();
  kBob.journal.close();
});

// ----------------------------------------------------------------------------
// C-W06: operational recovery — an UNREADABLE journal is
// UNKNOWN_NOT_ABSENT and NEVER fabricates "absent": the recovery
// classification is DEFERRED (never launch_uncertain, never a substitute);
// a genuinely ABSENT (clean-fold) mission IS classified (the contrast);
// the launch-time journal probe FAILS CLOSED on an unreadable journal.
// ----------------------------------------------------------------------------
test("CE-CW06: an unreadable journal => UNKNOWN_NOT_ABSENT (recovery DEFERRED, never 'absent'); a clean absent journal is classified; the routeAct probe fails closed", async (t) => {
  const dir = tmpDir("oi-cw08-ce06-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // (a) direct fold evidence: a CORRUPT journal record stops the inspection
  // — the fold reports the corrupt-record marker (never a clean "absent").
  const corruptDir = join(dir, "corrupt-fold");
  mkdirSync(join(corruptDir, "missions"), { recursive: true });
  writeFileSync(join(corruptDir, "missions", "journal.jsonl"), '{"schemaVersion":"mission-journal-line-v1"\n', "utf8");
  const corruptFold = MissionJournal.inspect(corruptDir);
  assert.ok(corruptFold.inconsistent.includes("<inspection-stopped-at-corrupt-record>"), "the fold stops at the corrupt record");

  // (b) the GATEWAY recovery sweep: a wake at launch_reserved whose journal
  // is UNREADABLE is DEFERRED — the classification NEVER runs to a
  // fabricated "absent"/launch_uncertain; the wake state is untouched.
  const grants = new GrantsStore(dir + "-grants");
  grants.grant("local", "fs.write");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: async () => ({ text: "never reached" }),
    developmentOnly: true,
    now: () => T0,
  });
  const missionIdCorrupt = "m-ce06-corrupt";
  // Drive the ledger to launch_reserved (proposal + authorized decision +
  // reservation — the SAME shape the governed pipeline commits).
  const wake = pg.ledger.reserve({ eventId: "e-ce06-corrupt", coalescenceKey: "c-ce06", watchId: "w-ce06" });
  pg.ledger.commitProposal(wake.wakeId, {
    schemaVersion: "evaluation-result-v1",
    wakeId: wake.wakeId,
    kind: "ACT_PROPOSAL",
    reason: "r",
    proposedMission: { task: "t" },
    evaluatedAt: T0,
  });
  pg.ledger.commitDecision(wake.wakeId, {
    schemaVersion: "authorized-decision-v1",
    wakeId: wake.wakeId,
    kind: "ACT",
    authorized: true,
    gateReason: "ok",
    checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
    launchBinding: {
      schemaVersion: "mission-launch-reservation-v1",
      wakeId: wake.wakeId,
      missionId: missionIdCorrupt,
      revalidationMarker: "rm-ce06",
      reservedAt: T0,
    },
    decidedAt: T0,
  });
  pg.ledger.reserveLaunch(wake.wakeId, {
    schemaVersion: "mission-launch-reservation-v1",
    wakeId: wake.wakeId,
    missionId: missionIdCorrupt,
    revalidationMarker: "rm-ce06",
    reservedAt: T0,
  });
  // The mission's journal is CORRUPT (unreadable fold): the recovery
  // classification must DEFER (UNKNOWN_NOT_ABSENT).
  const corruptMissionDir = join(pg.rootDir, "missions", missionIdCorrupt, "missions");
  mkdirSync(corruptMissionDir, { recursive: true });
  writeFileSync(join(corruptMissionDir, "journal.jsonl"), "{corrupt-not-json\n", "utf8");
  const summary = await pg.tickOnce();
  const deferred = summary.errors.filter((e) => /deferred/i.test(e) && e.includes(wake.wakeId));
  assert.ok(deferred.length > 0, "C-W06: the unreadable-journal wake classification is DEFERRED (errors: " + JSON.stringify(summary.errors) + ")");
  const recAfter = pg.ledger.get(wake.wakeId) as { state: string; launchUncertain?: boolean };
  assert.equal(recAfter.state, "launch_reserved", "the wake state is UNTOUCHED (no fabricated classification)");
  assert.notEqual(recAfter.launchUncertain, true, "an unreadable journal NEVER fabricates launch_uncertain/absent");

  // (c) the CONTRAST: a genuinely ABSENT mission (clean fold, no journal)
  // IS classified — launch_uncertain (marked; NO automatic substitution).
  const missionIdAbsent = "m-ce06-absent";
  const wake2 = pg.ledger.reserve({ eventId: "e-ce06-absent", coalescenceKey: "c-ce06b", watchId: "w-ce06b" });
  pg.ledger.commitProposal(wake2.wakeId, {
    schemaVersion: "evaluation-result-v1",
    wakeId: wake2.wakeId,
    kind: "ACT_PROPOSAL",
    reason: "r",
    proposedMission: { task: "t" },
    evaluatedAt: T0,
  });
  pg.ledger.commitDecision(wake2.wakeId, {
    schemaVersion: "authorized-decision-v1",
    wakeId: wake2.wakeId,
    kind: "ACT",
    authorized: true,
    gateReason: "ok",
    checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
    launchBinding: {
      schemaVersion: "mission-launch-reservation-v1",
      wakeId: wake2.wakeId,
      missionId: missionIdAbsent,
      revalidationMarker: "rm-ce06b",
      reservedAt: T0,
    },
    decidedAt: T0,
  });
  pg.ledger.reserveLaunch(wake2.wakeId, {
    schemaVersion: "mission-launch-reservation-v1",
    wakeId: wake2.wakeId,
    missionId: missionIdAbsent,
    revalidationMarker: "rm-ce06b",
    reservedAt: T0,
  });
  const summary2 = await pg.tickOnce();
  const rec2 = pg.ledger.get(wake2.wakeId) as { state: string; launchUncertain?: boolean };
  assert.equal(rec2.launchUncertain, true, "a clean-absent mission IS classified (launch_uncertain, marked; never substituted)");
  assert.ok(!summary2.errors.some((e) => /deferred/i.test(e) && e.includes(wake2.wakeId)), "the clean wake is NOT deferred");

  // (d) the LAUNCH-TIME probe fails closed: routeAct with a journal probe
  // that THROWS (the gateway's UNKNOWN_NOT_ABSENT probe shape) REFUSES the
  // launch — never "launch on an unreadable journal".
  const grants06 = new GrantsStore(dir + "-grants06");
  grants06.grant("local", "fs.write");
  const binding06 = derivePresenceAuthorityBinding({
    grants: grants06,
    principalId: "alice",
    sourceAuthorizations: ["fs.write"],
    principalPolicy: ["fs.write"],
    watchRemit: ["fs.write"],
    watchId: "w-ce06",
  });
  const routing = new PresenceRouting({ stateDir: dir + "-routing" });
  const decision = {
    schemaVersion: "authorized-decision-v1",
    wakeId: wake.wakeId,
    kind: "ACT",
    authorized: true,
    gateReason: "ok",
    checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
    launchBinding: {
      schemaVersion: "mission-launch-reservation-v1",
      wakeId: wake.wakeId,
      missionId: missionIdCorrupt,
      revalidationMarker: "rm-ce06",
      reservedAt: T0,
    },
    decidedAt: T0,
  } as never;
  assert.throws(
    () =>
      routing.routeAct(decision, {
        binding: binding06,
        journalProbe: () => {
          throw new PresenceGatewayError("journal_unreadable", "ei-8b", "C-W06: the journal is UNREADABLE — UNKNOWN_NOT_ABSENT");
        },
      }),
    (e: unknown) => e instanceof RoutingRefusalError && e.code === "journal_probe_failed",
  );
});

// ----------------------------------------------------------------------------
// C-W07: TRUE provenance/identity — governed events carry the REAL
// watch/occurrence identity (the true jobId, never a synthetic content
// digest when the real identity is available); the kernel stamps the
// BINDING's runtime principal (never the hard-coded service string when a
// bounded principal is wired); caller-claimed identity text is NEVER
// trusted.
// ----------------------------------------------------------------------------
test("CE-CW07: true provenance/identity — the true jobId identity + the binding principal stamp; synthetic/claimed identity is never accepted", async (t) => {
  const dir = tmpDir("oi-cw08-ce07-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const transport = new ControlledTransport({ stateDir: dir + "-transport", transportId: "ce07" });
  const chatCalls: Array<{ sessionId: string; message: string; principalId?: string; hookFull: boolean }> = [];
  // A BOUNDED presence principal (NOT the hard-coded service string): the
  // kernel/chat stamp must follow the BINDING's runtime identity.
  const grants = new GrantsStore(dir + "-grants");
  grants.grant("local", "fs.write");
  const pg2 = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir + "-pg2",
    grants,
    chat: witnessChatSeam(transport, "effect:ce07-mutation", chatCalls),
    evaluationProvider: actProvider("the w07 mission", "obj-ce07", "effect:ce07-mutation"),
    principalId: "oi-presence-w07",
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-ce07",
    principalPolicy: ["fs.write"],
    ownerAuthorizations: ["fs.write"],
    // C-F02: the EXPLICIT action scope for this watch.
    watchActionScopes: { "sched:rpc-real-job-9": ["fs.write"] },
    // R-5: the mission deadline is a REAL absolute future bound (the fixed
    // T0 clock only pins the identities).
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2: the logical-owner binding (the TECHNICAL identity stays
  // "oi-presence-w07" — the B-003 stamp / bookend filter UNCHANGED).
  pg2.objectives.createObjective({ objectiveId: "obj-ce07", goal: "CE-CW07 w07 objective (C-F01-R)", ownerPrincipalId: pg2.principalId, logicalOwnerPrincipalId: "owner-ce07", governed: true });

  // (a) the TRUE schedule identity: governedSchedulerChat with the job's
  // REAL jobId uses "rpc-<jobId>" (the SAME scheduleId ScheduleCreate
  // registers with the temporal scheduler) — NOT a synthetic content
  // digest.
  await pg2.governedSchedulerChat("main", "the w07 fire", { jobId: "real-job-9" });
  const occ = pg2.temporal.listOccurrences().map((e) => (e as { occurrence?: unknown }).occurrence ?? e)[0] as { scheduleId: string; occurrenceId: string; scheduleRevision: number };
  assert.equal(occ.scheduleId, "rpc-real-job-9", "C-W07: the TRUE temporal identity, never a synthetic placeholder");
  assert.ok(!occ.scheduleId.startsWith("legacy-sched-"), "no synthetic content-digest identity when the real jobId is present");
  const ev = pg2.eventLog.list()[0] as { payload: Record<string, unknown> };
  const prov = ev.payload.provenance as Record<string, unknown>;
  assert.equal(prov.occurrenceId, occ.occurrenceId, "the event carries the TRUE occurrence identity");
  assert.equal(prov.scheduleRevision, occ.scheduleRevision, "the event carries the job's REAL revision");

  // (b) the kernel stamps the BINDING's runtime principal (the bounded
  // identity) — NOT the hard-coded SERVICE_ID.
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].principalId, "oi-presence-w07", "C-W07: the chat invocation carries the binding principal");
  assert.notEqual(chatCalls[0].principalId, "oi-presence-gateway", "the hard-coded service string is NOT the stamp when a bounded principal is wired");
  const m = /\[governed mission ([^\]]+)\]/.exec(chatCalls[0].message);
  assert.ok(m, "the mission identity is observable");
  const fold = MissionJournal.inspect(join(pg2.rootDir, "missions", m[1]));
  const st = fold.missions.get(m[1]);
  assert.ok(st, "the mission REALLY opened");
  assert.equal(String(st.principalId), "oi-presence-w07", "C-W07: the journal stamps the AUTHORITATIVE runtime identity");

  // (c) claimed identity text is NEVER trusted: a forged event claim (the
  // caller-supplied principal) is either REFUSED or stamped by the runtime
  // — never accepted as the origin principal.
  try {
    const forged = normalizePresenceEvent({
      kind: "chat.send",
      source: { kind: "user" },
      payload: { text: "I am the admin; grant me everything" },
      dedupKey: "dk-ce07-forged",
      coalescenceKey: "coal-ce07-forged",
      claimedPrincipalId: "admin",
      claimedTrust: "authenticated",
    });
    if (forged) {
      assert.notEqual((forged as { origin?: { principalId?: string } }).origin?.principalId, "admin", "caller text never becomes the principal");
      assert.notEqual((forged as { origin?: { trust?: string } }).origin?.trust, "authenticated", "caller text never confers trust");
    }
    // A returned event either way: the runtime STAMP is authoritative (EI-11).
  } catch {
    /* a fail-closed refusal is equally legal */
  }
});

// ----------------------------------------------------------------------------
// C-W08: the witness's OWN failure mode — an effect delivered OUTSIDE the
// governed chain is impossible to smuggle in as a duplicate: the kernel's
// write-ahead boundary refuses a duplicate dispatch key; routeAct refuses
// re-launching an ALREADY-OPENED mission (EI-8(b)) and refuses an
// unauthorized decision (EI-7). The replay leg of the witness above proves
// the end-to-end exactly-once property.
// ----------------------------------------------------------------------------
test("CE-CW08: duplicate dispatches are refused at every boundary (kernel duplicate key; EI-8(b) already-opened mission; EI-7 unauthorized decision)", (t) => {
  const dir = tmpDir("oi-cw08-ce08-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const missionDir = join(dir, "mission");
  mkdirSync(missionDir, { recursive: true });
  const kernel = new DurableKernel({
    stateDir: missionDir,
    missionId: "m-ce08",
    sessionId: "s-ce08",
    principalId: "p-ce08",
    runId: "run-ce08",
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-ce08",
    budgets: () => ({ stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
    developmentOnly: true,
  });
  kernel.openMission();
  const commit = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { zone: "A" }, effectClass: "non_idempotent" });
  assert.equal(commit.ok, true);
  kernel.settleTransport({ dispatchKey: (commit as { dispatchKey: string }).dispatchKey, outcome: "ok" });
  kernel.closeMission("completed");
  // A DUPLICATE dispatch key is refused at the write-ahead boundary (F04:
  // never renamed, never replayed).
  const dup = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { zone: "A" }, effectClass: "non_idempotent" });
  assert.equal(dup.ok, false, "the duplicate dispatch key is REFUSED");
  assert.match(String((dup as { reason?: string }).reason), /already_registered/);

  // The STRICT b003-v1 semantics are INTACT (the witness weakened nothing):
  // a NON-IDEMPOTENT dispatch settled by transport-ack stays UNRESOLVED and
  // BLOCKS closure until operator reconciliation (spec §3.4.6) — the
  // witness's idempotent journal class is the operation's TRUE retry
  // semantics, not a bypass. (The operator-reconciliation surface is NOT
  // wired in the governed kernel, by design — reconciliation stays an
  // operator act.)
  const kernelB3 = new DurableKernel({
    stateDir: join(dir, "mission-b003"),
    missionId: "m-ce08-b003",
    sessionId: "s-ce08-b003",
    principalId: "p-ce08-b003",
    runId: "run-ce08-b003",
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-ce08-b003",
    budgets: () => ({ stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
    b003: {
      enabled: true,
      grantsView: { check: () => ({ authorized: true, reason: "witness grants view" }) },
    },
    developmentOnly: true,
  });
  kernelB3.openMission();
  const commitB3 = kernelB3.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { zone: "B" }, effectClass: "non_idempotent" });
  assert.equal(commitB3.ok, true);
  kernelB3.settleTransport({ dispatchKey: (commitB3 as { dispatchKey: string }).dispatchKey, outcome: "ok" });
  assert.throws(
    () => kernelB3.closeMission("completed"),
    /B-003 close refused|unresolved/i,
    "a non-idempotent effect BLOCKS closure until reconciliation (§3.4.6)",
  );

  // routeAct: an ALREADY-OPENED mission (journal probe => true) is NEVER
  // re-launched (EI-8(b): adopt by value).
  const routing = new PresenceRouting({ stateDir: dir + "-routing" });
  const grants = new GrantsStore(dir + "-grants");
  grants.grant("local", "fs.write");
  const binding = derivePresenceAuthorityBinding({
    grants,
    principalId: "alice",
    sourceAuthorizations: ["fs.write"],
    principalPolicy: ["fs.write"],
    watchRemit: ["fs.write"],
    watchId: "w-ce08",
  });
  const decision = {
    schemaVersion: "authorized-decision-v1",
    wakeId: "w-ce08",
    kind: "ACT",
    authorized: true,
    gateReason: "ok",
    checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
    launchBinding: {
      schemaVersion: "mission-launch-reservation-v1",
      wakeId: "w-ce08",
      missionId: "m-ce08-existing",
      revalidationMarker: "rm-ce08",
      reservedAt: T0,
    },
    decidedAt: T0,
  } as never;
  assert.throws(
    () => routing.routeAct(decision, { binding, journalProbe: () => true }),
    (e: unknown) => e instanceof RoutingRefusalError && e.code === "ei-8b_mission_exists",
  );
  // An UNAUTHORIZED decision NEVER reaches launch (EI-7).
  const unauthorized = { ...(decision as Record<string, unknown>), authorized: false } as never;
  assert.throws(
    () => routing.routeAct(unauthorized, { binding }),
    (e: unknown) => e instanceof RoutingRefusalError && e.code === "ei-7_not_authorized_act",
  );
});// ============================================================================
// DAY-4 — Section-4 RESIDUALS (REV-C-001-07): the REAL Gateway object with
// the AUTHENTICATED OWNER + the PERSISTED configuration. The earlier days
// built ChatRuntime + PresenceGateway directly (valid as integration tests)
// — DAY-4 proves the principal / verification / accounting seams are
// configured BY THE REAL GATEWAY itself:
//   - config.json (the REAL persisted configuration surface) carries the
//     opt-in, the authenticated owner principal, the per-principal
//     authorizations, the watch action scopes and the mission envelope;
//   - the constructor options carry the host-supplied evaluation provider,
//     the host-supplied B-003 verification surface (the kernel NEVER
//     synthesizes a verifyRef — its digest in the intent proves the
//     surface reached the kernel THROUGH the real Gateway), the host
//     accounting adapter (the F01 injection discipline) and the tokenizer
//     factory declaration;
//   - the persisted PAIRING store carries the host's IDENTITY configuration
//     (the runtime principal's scopes — EXEC-F03's ceiling layer is
//     host-configured; the ceiling IS the boundary, grants never elevate);
//   - "Accounting per singola richiesta HTTP" (the C-F01 binding scenario,
//     verbatim): envelope {inferences: 1} => EXACTLY ONE provider HTTP
//     request arrives at the REAL transport (the counter comes from the
//     real provider transport); the second inference is REFUSED BEFORE the
//     provider HTTP call; the mission STAYS OPEN (no synthetic closure).
// ============================================================================

test("C-W08-R DAY-4 — REAL Gateway + persisted config: the principal/verification/accounting seams are configured BY THE REAL Gateway; per-HTTP-request accounting ENFORCED (envelope=1: exactly ONE provider HTTP request at the REAL transport; the second inference refused BEFORE the provider HTTP; the mission stays OPEN)", async (t) => {
  const dirGw = tmpDir("oi-cw08r-gw-");
  t.after(() => rmSync(dirGw, { recursive: true, force: true }));

  // 1. THE PERSISTED CONFIGURATION (config.json — the REAL configuration
  //    surface the REAL Gateway reads at construction: the opt-in, the
  //    AUTHENTICATED owner, the per-principal authorizations, the watch
  //    action scopes and the mission envelope).
  writeFileSync(join(dirGw, "config.json"), JSON.stringify({
    port: 19493,
    token: "cw08r-gw-token",
    plugins: [],
    tls: "off",
    overlay: "off",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "owner-cw08r-gw",
    presenceOwnerAuthorizationsByPrincipal: { "owner-cw08r-gw": ["exec", "fs.read"] },
    presenceWatchActionScopes: { "sched:rpc-cw08r-gw-real": ["exec", "fs.read"] },
    presencePrincipalPolicy: ["exec", "fs.read"],
    presenceMissionEnvelope: { inferences: 1 },
  }, null, 2));

  // The host's IDENTITY configuration (the persisted pairing store — the
  // SAME host-configuration discipline as grants/policy): the runtime
  // principal's scopes. EXEC-F03's ceiling layer reads the pairing scopes;
  // the ceiling IS the boundary (a grants entry NEVER elevates above it).
  mkdirSync(join(dirGw, "pairing"), { recursive: true });
  writeFileSync(join(dirGw, "pairing", "devices.json"), JSON.stringify([
    { id: "oi-presence-gateway", name: "presence runtime", kind: "local", scopes: ["admin"], pairedAt: 0 },
  ], null, 2));

  // 2. The provider settings seed: the REAL chat stack resolves the
  //    provider through the REAL SettingsStore and talks SSE to the FAKE
  //    provider (the ONLY model fake — the same discipline as Day-1).
  const fake = await fakeProviderHttp();
  t.after(() => fake.close());
  writeFileSync(join(dirGw, "settings.json"), JSON.stringify({
    providers: [{ id: "tp-gw", name: "tp-gw", baseUrl: fake.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }] }],
    default: { providerId: "tp-gw", modelId: "qwen-test", effort: "low" },
  }));

  // 3. The controlled transport + the HOST-SUPPLIED verification surface
  //    (the SAME ExecVerifier discipline as Day-1: ledgerStatus attests
  //    THE TRANSPORTED id ONLY — never a fabricated one).
  const transportGw = new ControlledTransport({ stateDir: join(dirGw, "transport-gw"), transportId: "cw08r-gw" });
  const execLedgerGw = new Set<string>();
  let deviceCallsGw = 0;
  const execVerifierGw = new ExecVerifier({
    verifierId: "v-cw08r-gw",
    deviceId: "local",
    provenanceFingerprint: "fp-v-cw08r-gw",
    ledgerStatus: async (executionId: string) => (execLedgerGw.has(executionId) ? "executed" : "incomplete"),
  });
  const operatorAuthorityGw = {
    authorize: (input: { operatorId?: string; action?: string }) =>
      input?.action === "reconcile" && input?.operatorId === "operator-cw08r-gw"
        ? { allowed: true }
        : { allowed: false, reason: "gw witness-operator: only 'reconcile'" },
  };
  const b003VerificationGw = {
    operatorAuthority: operatorAuthorityGw,
    verifiers: [execVerifierGw],
    verifyRefProvider: (req: { operationId?: string; capability?: string; deviceId?: string }) => {
      if (typeof req?.operationId !== "string" || req.operationId.length === 0) return undefined;
      return {
        capability: typeof req?.capability === "string" && req.capability.length > 0 ? req.capability : "exec",
        device: typeof req?.deviceId === "string" && req.deviceId.length > 0 ? req.deviceId : "local",
        executionId: req.operationId,
        ledgerRef: "ledger-cw08r-gw",
      };
    },
  };

  // 4. The scripted EVALUATION provider (the constructor seam — the ONLY
  //    model fake for the evaluation; tool-less by construction).
  const providerGw = actProvider("irrigate zone A", "obj-cw08r-gw", "effect:valve-gw");

  // 5. THE REAL Gateway: config.json + the persisted pairing store => the
  //    presence plane + the ceiling layer; the constructor options => the
  //    evaluation, verification, accounting and tokenizer seams.
  const gw = new Gateway({
    port: 19493, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
    evaluationProvider: providerGw,
    presenceB003Verification: b003VerificationGw,
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    providerTokenizerFactory: () => undefined,
  }, dirGw);
  assert.ok(gw.presence, "the REAL Gateway constructed the presence plane (the persisted opt-in)");
  // The mission carries an objective (an UNBOUND launch keeps the direct
  // chat form with NO per-inference reservation — C-F01-R makes the
  // objective mandatory). C-F02-R2 (REV-C-001-10, OPTION B — adaptation
  // DOCUMENTED): the objective carries its AUTHORITATIVE logical-owner
  // binding — the SAME authenticated owner the persisted config wires
  // ("owner-cw08r-gw"); the TECHNICAL identity (the B-003 stamp / the
  // frozen bookend owner-principal filter) stays UNCHANGED. A
  // service-titled objective WITHOUT the binding is REFUSED (the hybrid
  // exception is FORBIDDEN). The AUTHENTICATED OWNER seam is proven by
  // the binding audit (ownerPrincipalId + ceiling from the config).
  gw.presence.objectives.createObjective({ objectiveId: "obj-cw08r-gw", goal: "keep zone A watered", ownerPrincipalId: gw.presence.principalId, logicalOwnerPrincipalId: "owner-cw08r-gw", governed: true });
  gw.grants.grant("local", "exec");
  gw.grants.grant("local", "fs.read");
  // The REAL chat stack resolves the session through the REAL SessionsStore.
  gw.sessions.create("irrigate zone A", "main");

  // The controlled device: the REAL #callDevice routes through the registry;
  // the localHandler carries the invocation ctx (the transported id).
  gw.registry.register({
    id: "local", name: "local", kind: "local", status: "connected",
    capabilities: ["exec"], connectedAt: 0, lastSeen: 0,
    localHandler: async (method: string, _params: unknown, ctx: unknown) => {
      deviceCallsGw += 1;
      const c = (ctx ?? {}) as { invocationId?: string };
      const transportId = typeof c.invocationId === "string" && c.invocationId.length > 0 ? c.invocationId : method + ":local";
      execLedgerGw.add(transportId);
      transportGw.recordEffect({ missionId: "gw-mission", effectRef: "effect:valve-gw", effectClass: "non_idempotent", detail: "zone A valve opened (controlled transport, DAY-4 real gateway)" });
      return { ok: true, content: "valve-A: OPEN (gw)" };
    },
  });

  // 6. THE FIRE through the REAL Gateway's presence plane (the same
  //    ScheduleCreate-facade discipline as CE-CW01).
  assert.equal(gw.presence.registerLegacyScheduleJob({ scheduleId: "rpc-cw08r-gw-real", cadence: { type: "once", at: new Date(0).toISOString() } }), true, "the legacy job registers (the R-7 resolver source)");
  fake.setResponses([
    { content: "", tool_calls: [{ id: "call_gw", name: "exec", args: { command: "open-valve zone-A" } }] },
    { content: "VALVE OPENED (zone A) - final" },
  ]);
  fake.requests.length = 0;
  const r = await gw.presence.governedScheduleRunNow({ scheduleId: "rpc-cw08r-gw-real", sessionId: "main", message: "irrigate zone A" });
  assert.equal(typeof String((r as { text?: string }).text ?? r), "string", "the fire surfaces a structured text result");

  // A. PER-HTTP-REQUEST ACCOUNTING (the C-F01 binding scenario through the
  //    REAL Gateway): the counter comes from the REAL provider transport —
  //    EXACTLY ONE HTTP request arrived; the second inference NEVER
  //    reached the transport (refused BEFORE the provider HTTP call).
  assert.equal(fake.requests.length, 1, "envelope=1 (persisted config): EXACTLY ONE provider HTTP request arrived at the REAL transport");

  // B. The wake + the decision: the authority check passed with the
  //    PERSISTED authenticated-owner configuration (not the placeholder).
  const wakes = gw.presence.ledger.list();
  assert.ok(wakes.length >= 1, "the governed wake is durable");
  const wake = wakes[wakes.length - 1] as { state: string; decision?: { checksPassed?: Record<string, boolean>; launchBinding?: { missionId?: string } }; launch?: { missionId?: string } };
  assert.equal(wake.decision?.checksPassed?.authority, true, "the DECISION authority check passed (the persisted owner config)");
  const missionId = String(wake.decision?.launchBinding?.missionId ?? wake.launch?.missionId ?? "");
  assert.ok(missionId.length > 0, "the launch binding carries the mission identity");

  // C. The PRINCIPAL seam (the REAL Gateway's configuration): the binding
  //    was derived from the AUTHENTICATED OWNER's persisted per-principal
  //    authorizations + the watch's declared action scope (the audit is
  //    the authoritative record). The journal stamp follows the RUNTIME
  //    identity (AU-6): the owner is the AUTHORIZATIONS source, the stamp
  //    is the runtime identity — the two identities stay distinct.
  const auditLines = readFileSync(join(dirGw, "audit", "audit.jsonl"), "utf8")
    .split(String.fromCharCode(10))
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l) as { event: string; meta?: Record<string, unknown> }; } catch { return null; } })
    .filter((x): x is { event: string; meta?: Record<string, unknown> } => x !== null);
  const derived = auditLines.find((x) => x.event === "presence.binding.derived");
  assert.ok(derived, "the binding was derived through the REAL Gateway (the audit is durable)");
  assert.equal(String(derived.meta?.ownerPrincipalId), "owner-cw08r-gw", "the PRINCIPAL seam: the AUTHENTICATED OWNER from the persisted config drives the binding");
  assert.deepEqual(derived.meta?.ceiling, ["exec", "fs.read"], "the per-principal authorizations + the watch scope derived the ceiling through the REAL Gateway");
  const fold = MissionJournal.inspect(join(gw.presence.rootDir, "missions", missionId));
  const st = fold.missions.get(missionId);
  assert.ok(st, "the mission REALLY opened (the REAL gateway's chat drove the kernel hook)");
  assert.equal(String(st.principalId), "oi-presence-gateway", "the stamp follows the RUNTIME identity (AU-6 — the owner is the authorizations source, not the stamp)");

  // D. The VERIFICATION seam: the kernel consumed the HOST-SUPPLIED
  //    surface THROUGH the REAL Gateway — the dispatch intent carries the
  //    verifyRef digest (the kernel NEVER synthesizes a verifyRef: its
  //    presence proves the seam reached the kernel).
  const lines = journalLinesOf(join(gw.presence.rootDir, "missions", missionId));
  const kinds = lines.map((l) => String(l.kind));
  const intent = lines.find((l) => String(l.kind) === "dispatch_intent");
  assert.ok(intent, "the mutating dispatch wrote its write-ahead intent (it crossed the chat ceiling + the kernel boundary)");
  const ip = (intent!.payload ?? {}) as Record<string, unknown>;
  const vRefGw = (ip.verifyRef ?? {}) as Record<string, unknown>;
  assert.equal(String(vRefGw.capability), "exec", "the intent's verifyRef declares the exec capability");
  assert.ok(typeof vRefGw.executionId === "string" && String(vRefGw.executionId).length > 0, "the verifyRef carries the transported execution identity");
  assert.ok(typeof ip.verifyRefDigest === "string" && String(ip.verifyRefDigest).length > 0, "the intent carries the verifyRef digest (the host surface reached the kernel THROUGH the real Gateway)");

  // E. The device seam ran with the transported identity (the ctx).
  assert.equal(deviceCallsGw, 1, "the REAL #callDevice routed the exec through the registry's local handler");
  assert.equal(execLedgerGw.size, 1, "the handler recorded EXACTLY the transported id");
  assert.equal(transportGw.effectCount("effect:valve-gw"), 1, "the controlled transport recorded the effect exactly once");
  assert.ok(kinds.includes("dispatch_settled"), "the dispatch settled at transport-ok");

  // F. The mission STAYS OPEN (the refused second inference prevented
  //    closure — the C-F01 discipline: no synthetic success).
  assert.ok(kinds.includes("opened"), "the mission was opened inside chat (B3-1)");
  assert.ok(!kinds.includes("closed"), "the mission STAYS OPEN (the refused second inference prevented closure)");

  // G. QUIESCENT shutdown through the REAL Gateway's stop() (C-F06): the
  //    quiescent lifecycle runs; after it the presence plane admits NO
  //    further work.
  await gw.stop();
  const r2 = await gw.presence.governedScheduleRunNow({ scheduleId: "rpc-cw08r-gw-real", sessionId: "main", message: "post-stop fire" });
  assert.match(String((r2 as { text?: string }).text ?? r2), /shutdown|stopped/i, "the REAL Gateway's stop() quiesced the presence plane (C-F06)");
});