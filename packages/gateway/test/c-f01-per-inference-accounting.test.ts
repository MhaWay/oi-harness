// ============================================================================
// C-F01 (REV-C-001-07) BINDING TEST: PER-INFERENCE ACCOUNTING.
//
// The SAME runMissionInference/missionEnvelope machinery APPLIED AT THE
// CORRECT GRANULARITY: the cognitive loop's REAL provider inference
// (chatOnceStream) runs behind its OWN verified Presence reservation — the
// seam the gateway wires through the EXISTING chat-opts channel (NO second
// accounting system; the chat-level aggregate wrapper is REPLACED).
//
// BINDING scenario (GPT REV-C-001-07, verbatim): "envelope pari a una
// richiesta, prima inferenza consentita, seconda richiesta rifiutata prima
// del provider HTTP. Il contatore deve provenire dal transport reale del
// provider."
//   => envelope {inferences: 1}: the loop scripts TWO provider responses
//      (a read tool_call turn + a content turn); ONLY ONE HTTP request
//      arrives at the REAL provider transport. The first inference IS
//      allowed: its read dispatch crosses the REAL ExecutionAdapter /
//      PO-11 boundary (idempotent read, within the ceiling). The second
//      inference is REFUSED BEFORE the provider HTTP call.
// CONTROL scenario: envelope {inferences: 2} => both inferences are
//   reserved, the run COMPLETES (the idempotent read settles at
//   transport-ok, the mission closes WITHOUT attestation — frozen idempotent
//   exemption — and the gateway DERIVES the contribution as succeeded).
//   The per-inference accounting never blocks legitimate work.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO parameter
// properties. Additive file: frozen files are NEVER touched; existing test
// assertions are NEVER modified.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { GrantsStore, MemoryStore, SessionsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { requireFullDurableHook } from "../src/core/durable-kernel.ts";
import { ChatRuntime } from "../src/chat.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";
import { tmpDir } from "./int-c-controlled-transport.ts";

/** The fixed clock: deterministic occurrence/wake/mission identities. */
const T0 = 1_700_000_000_000;

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future. */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

function journalLinesOf(stateDir: string): Array<Record<string, unknown>> {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake for the EVALUATION leg — INT-C discipline). Returns an ACT_PROPOSAL
 *  bound to the objective + a NEW read effect (contract f4f660e
 *  proposedEffects: non-empty => the Decision Gate authorizes new work). */
function actProvider(task: string, objectiveId: string | undefined, effectRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the read-back (C-F01 script)",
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

/** The controlled provider HTTP transport (the b003 fakeProvider pattern —
 *  the ONLY model fake: the REAL ChatRuntime talks SSE to it; `requests`
 *  is the REAL transport counter GPT's binding test demands). */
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

interface Rig {
  fake: { url: string; close: () => void; setResponses: (r: Array<{ content: string; tool_calls?: any[] }>) => void; requests: string[] };
  pg: PresenceGateway;
  deviceCalls: () => number;
  missionId: () => string;
  readMethods: () => string[];
}

/** The REAL-stack rig: REAL ChatRuntime (b003 W01 construction) + REAL
 *  ExecutionAdapter + a counting callDevice (the read leg records the
 *  method). The loop scripts TWO responses per run: turn 1 = a read_file
 *  tool call (PUBLIC tool name => method fs.read => PO-11 rule 3 read
 *  within ceiling), turn 2 = the final content. */
async function buildRig(opts: { dir: string; cap: { inferences?: number; tokensReserved?: number } | undefined; schedId: string; objectiveId: string | undefined; effectRef: string; providerTokenizer?: unknown; captureCaps?: Array<number | undefined> }): Promise<Rig> {
  const fake = await fakeProviderHttp();
  const grants = new GrantsStore(join(opts.dir, "grants"));
  grants.grant("local", "fs.read");
  const sessions = new SessionsStore(join(opts.dir, "sessions"));
  sessions.create("t", "main");
  const memory = new MemoryStore(join(opts.dir, "memory"));
  let deviceCalls = 0;
  const readMethods: string[] = [];
  let missionId = "";

  const chat = new ChatRuntime({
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
    callDevice: async (_deviceId: string, method: string, _params: unknown, _ctx: any) => {
      deviceCalls += 1;
      readMethods.push(method);
      return { ok: true, content: "valve-A: OPEN" };
    },
    // FCL-01 (REV-C-001-10): the OPTIONAL authoritative provider tokenizer
    // (new-test wiring only — the existing tests stay UNTOUCHED). The
    // ChatRuntime seam is the providerTokenizerFactory (deployment-scoped).
    ...(opts.providerTokenizer !== undefined ? { providerTokenizerFactory: () => opts.providerTokenizer } : {}),
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    broadcast: () => {},
  } as any);

  const provider = actProvider("report zone A valve status", opts.objectiveId, opts.effectRef);
  const pg = new PresenceGateway({
    dataDir: opts.dir,
    grants,
    chat: async (sessionId, message, o) => {
      const hook = o?.durableHook;
      if (hook) { try { requireFullDurableHook(hook); } catch { throw new Error("C-F01 rig: the governed hook is NOT full (B3-1 violated)"); } }
      // The mission identity is CARRIED BY THE INVOCATION MESSAGE (the
      // gateway stamps "[governed mission <id>]") — extracted BY VALUE.
      const mm = /\[governed mission ([^\]]+)\]/.exec(message);
      missionId = mm ? mm[1] : "";
      fake.setResponses([
        { content: "", tool_calls: [{ id: "call_read", name: "read_file", args: { path: "/zones/A/valve" } }] },
        { content: "VALVE-A STATUS REPORTED" },
      ]);
      const chatOpts = (o ?? {}) as { inferenceReservation?: (info: { turn: number; label: string; tokensCap?: number }, run: () => Promise<unknown>) => Promise<unknown> };
      // FCL-01 (REV-C-001-10): the CAPTURED reservation bound — the
      // tokensCap the seam receives per inference (the new test asserts
      // it binds the AUTHORITATIVE provider count).
      if (opts.captureCaps !== undefined && typeof chatOpts.inferenceReservation === "function") {
        const baseRes = chatOpts.inferenceReservation;
        chatOpts.inferenceReservation = (info, run) => {
          opts.captureCaps!.push(info.tokensCap);
          return baseRes(info, run);
        };
      }
      return chat.chat(sessionId, message, chatOpts);
    },
    evaluationProvider: provider,
    missionEnvelope: opts.cap,
    principalPolicy: ["fs.read"],
    ownerAuthorizations: ["fs.read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cf01",
    // C-F02: the EXPLICIT action scope for this watch.
    watchActionScopes: { ["sched:" + opts.schedId]: ["fs.read"] },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });

  if (opts.objectiveId !== undefined) {
    // C-F02-R2: the objective carries its AUTHORITATIVE logical-owner
    // binding (the technical ownerPrincipalId — the B-003 stamp / the
    // frozen bookend filter — stays UNCHANGED).
    pg.objectives.createObjective({ objectiveId: opts.objectiveId, goal: "report zone A valve status", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-cf01", governed: true });
  }
  assert.equal(pg.registerLegacyScheduleJob({ scheduleId: opts.schedId, cadence: { type: "once", at: new Date(T0).toISOString() } }), true);

  return {
    fake,
    pg,
    deviceCalls: () => deviceCalls,
    missionId: () => missionId,
    readMethods: () => readMethods,
  };
}

test("C-F01 BINDING: envelope = 1 request => the FIRST inference is allowed (the read dispatch crosses the REAL boundary), the SECOND is REFUSED BEFORE the provider HTTP — the counter comes from the REAL provider transport", async (t) => {
  const dir = tmpDir("oi-cf01-cap1-");
  const rig = await buildRig({ dir, cap: { inferences: 1 }, schedId: "rpc-cf01-cap1", objectiveId: "obj-cf01", effectRef: "effect:valve-status-read-cf01" });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });

  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-cap1", sessionId: "main", message: "report zone A valve status" });
  assert.equal(typeof text, "string");

  // THE BINDING COUNTER (from the REAL provider transport): the loop
  // scripted TWO responses (a tool_call turn + a content turn) but ONLY
  // ONE HTTP request arrived — the second inference was refused BEFORE
  // the provider HTTP call (the reservation check precedes chatOnceStream).
  assert.equal(rig.fake.requests.length, 1, "envelope=1: EXACTLY ONE provider HTTP request arrived (the second inference never reached the transport)");

  // the first inference WAS allowed: its PUBLIC read_file tool call was
  // dispatched through the REAL ExecutionAdapter (method fs.read — PO-11
  // rule 3: read within ceiling => PERMITTED).
  assert.equal(rig.deviceCalls(), 1, "the FIRST inference was allowed and dispatched its read through the REAL adapter");
  assert.deepEqual(rig.readMethods(), ["fs.read"]);

  // accounting: EXACTLY ONE inference reserved (monotonic — the refused
  // second inference NEVER credits, and the first NEVER double-charges).
  assert.equal(rig.pg.objectives.aggregateAccounting("obj-cf01").inferencesUsed, 1, "the aggregate charged EXACTLY ONE inference");
  assert.ok(rig.missionId().length > 0, "the mission identity was carried by the stamped message");
  assert.equal(rig.pg.objectives.missionEnvelopeUsage("obj-cf01", rig.missionId()).reserved.inferences, 1, "the envelope reserved EXACTLY ONE inference for the mission");

  // the dispatch crossed the durable boundary (opened + intent + settled);
  // the mission stays OPEN (the refused second inference prevented closure).
  const kinds = journalLinesOf(join(dir, "presence", "missions", rig.missionId())).map((l) => String(l.kind));
  assert.ok(kinds.includes("opened"), "the mission was opened inside chat (B3-1)");
  assert.ok(kinds.includes("dispatch_intent"), "the read dispatch crossed the write-ahead boundary");
  assert.ok(kinds.includes("dispatch_settled"), "the idempotent read settled at transport-ok");
});

test("C-F01 CONTROL: envelope = 2 => BOTH inferences are reserved, the run COMPLETES (idempotent read settles, mission closes WITHOUT attestation, the gateway DERIVES the contribution as succeeded)", async (t) => {
  const dir = tmpDir("oi-cf01-cap2-");
  const rig = await buildRig({ dir, cap: { inferences: 2 }, schedId: "rpc-cf01-cap2", objectiveId: "obj-cf01", effectRef: "effect:valve-status-read-cf01" });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });

  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-cap2", sessionId: "main", message: "report zone A valve status" });

  // BOTH inferences reserved => BOTH reached the REAL transport => the
  // run completed with the scripted final content.
  assert.equal(rig.fake.requests.length, 2, "envelope=2: BOTH provider HTTP requests arrived (per-inference accounting never blocks legitimate work)");
  assert.equal(rig.pg.objectives.aggregateAccounting("obj-cf01").inferencesUsed, 2, "the aggregate charged BOTH inferences");
  assert.match(String(text), /VALVE-A STATUS REPORTED/, "the run COMPLETED with the scripted final content");
  assert.equal(rig.deviceCalls(), 1);
  assert.equal(rig.pg.objectives.missionEnvelopeUsage("obj-cf01", rig.missionId()).reserved.inferences, 2);

  // the idempotent read settled at transport-ok => the mission closed
  // WITHOUT attestation (frozen exemption) => the gateway DERIVED the
  // contribution outcome from the journal fold (succeeded).
  const kinds = journalLinesOf(join(dir, "presence", "missions", rig.missionId())).map((l) => String(l.kind));
  assert.ok(kinds.includes("closed"), "the mission closed through the REAL bookend");
  const contribs = rig.pg.objectives.getContributions("obj-cf01");
  assert.equal(contribs.length, 1, "EXACTLY ONE contribution, DERIVED by the gateway from the journal evidence");
  assert.equal(contribs[0].outcome, "succeeded", "the fold derived succeeded (idempotent read settled)");
});
// ============================================================================
// C-F01-R (REV-C-001-08) COUNTEREXAMPLES — the launch gate + the REAL
// per-inference token reservation. GPT: "Rifiutare missioni senza envelope
// verificabile" — an UNBOUND launch (no persistent objective) or a
// deployment WITHOUT the envelope config is REFUSED at the launch gate
// BEFORE any provider request. The objective is the ADDITIONAL accounting
// scope — NOT the prerequisite of the authority (the ceiling derives from
// the watch/owner axis).
// ============================================================================

test("C-F01-R (1): an UNBOUND launch (no persistent objective) is REFUSED at the launch gate — ZERO provider HTTP requests, ZERO device calls", async (t) => {
  const dir = tmpDir("oi-cf01-r-unbound-");
  const rig = await buildRig({ dir, cap: { inferences: 8 }, schedId: "rpc-cf01-r-unbound", objectiveId: undefined, effectRef: "effect:valve-status-read-cf01r" });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-r-unbound", sessionId: "main", message: "report zone A valve status" });
  assert.match(String(text), /envelope|REFUSED/i, "the UNBOUND launch is REFUSED (the structured refusal names the missing verifiable envelope)");
  assert.equal(rig.fake.requests.length, 0, "ZERO provider HTTP requests (the gate precedes ANY chat/inference)");
  assert.equal(rig.deviceCalls(), 0, "ZERO device calls");
  assert.ok(rig.pg.ledger.list().length >= 1, "the wake is durable (the refusal is structured, never silent)");
});

test("C-F01-R (2): a deployment WITHOUT the envelope config REFUSES the governed launch — ZERO provider HTTP requests", async (t) => {
  const dir = tmpDir("oi-cf01-r-noenv-");
  const rig = await buildRig({ dir, cap: undefined, schedId: "rpc-cf01-r-noenv", objectiveId: "obj-cf01-r-noenv", effectRef: "effect:valve-status-read-cf01r" });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-r-noenv", sessionId: "main", message: "report zone A valve status" });
  assert.match(String(text), /envelope|REFUSED/i, "the launch is REFUSED (the deployment carries NO verifiable envelope)");
  assert.equal(rig.fake.requests.length, 0, "ZERO provider HTTP requests (the gate precedes ANY chat/inference)");
  assert.equal(rig.deviceCalls(), 0, "ZERO device calls");
});

test("C-F01-R (3): the envelope tokensReserved cap REFUSES the FIRST inference BEFORE the provider HTTP (the REAL per-inference token cap — the model output reserve reserved in the envelope); the refused inference NEVER credits", async (t) => {
  const dir = tmpDir("oi-cf01-r-tokcap-");
  const rig = await buildRig({ dir, cap: { inferences: 5, tokensReserved: 1 }, schedId: "rpc-cf01-r-tokcap", objectiveId: "obj-cf01-r-tokcap", effectRef: "effect:valve-status-read-cf01r" });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-r-tokcap", sessionId: "main", message: "report zone A valve status" });
  // The REAL output reserve (2048 by default) is RESERVED per inference:
  // 0 + 2048 > 1 => REFUSED BEFORE the provider HTTP (ZERO requests).
  assert.equal(rig.fake.requests.length, 0, "the FIRST inference is REFUSED BEFORE the provider HTTP (the counter comes from the REAL transport): ZERO requests");
  assert.equal(rig.deviceCalls(), 0, "ZERO device calls");
  assert.equal(typeof text, "string");
  assert.equal(rig.pg.objectives.aggregateAccounting("obj-cf01-r-tokcap").inferencesUsed, 0, "the refused inference NEVER credits (monotonic)");
  assert.equal(rig.pg.objectives.missionEnvelopeUsage("obj-cf01-r-tokcap", rig.missionId()).reserved.tokensReserved, 0, "NO tokens reserved for the mission");
});

// ============================================================================
// C-F01-R2 (REV-C-001-09) COUNTEREXAMPLES — an envelope that EXISTS but
// carries NO effective limit (EMPTY, or EVERY dimension INVALID/stripped by
// the sanitizers) is NOT a verifiable BOUNDED envelope: the launch gate
// REFUSES it BEFORE any provider request (GPT: "Envelope vuoto, invalido o
// incompleto: rifiuto oppure default conservativi espliciti").
// ============================================================================

test("C-F01-R2 (1): an EMPTY mission envelope (no effective limit) is REFUSED at the launch gate — ZERO provider HTTP requests", async (t) => {
  const dir = tmpDir("oi-cf01-r2-empty-");
  const rig = await buildRig({ dir, cap: {}, schedId: "rpc-cf01-r2-empty", objectiveId: "obj-cf01-r2-empty", effectRef: "effect:valve-status-read-cf01r2" });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-r2-empty", sessionId: "main", message: "report zone A valve status" });
  assert.match(String(text), /envelope|REFUSED|EMPTY|INVALID/i, "the EMPTY-envelope launch is REFUSED (the structured refusal names the missing bounded envelope)");
  assert.equal(rig.fake.requests.length, 0, "ZERO provider HTTP requests (the gate precedes ANY chat/inference)");
  assert.equal(rig.deviceCalls(), 0, "ZERO device calls");
  assert.ok(rig.pg.ledger.list().length >= 1, "the wake is durable (the refusal is structured, never silent)");
});

test("C-F01-R2 (2): a mission envelope with ALL-INVALID dimensions (negative inferences, stripped by the sanitizers => NO effective limit) is REFUSED at the launch gate — ZERO provider HTTP requests", async (t) => {
  const dir = tmpDir("oi-cf01-r2-invalid-");
  const rig = await buildRig({ dir, cap: { inferences: -1 }, schedId: "rpc-cf01-r2-invalid", objectiveId: "obj-cf01-r2-invalid", effectRef: "effect:valve-status-read-cf01r2" });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-r2-invalid", sessionId: "main", message: "report zone A valve status" });
  assert.match(String(text), /envelope|REFUSED|EMPTY|INVALID/i, "the ALL-INVALID-envelope launch is REFUSED");
  assert.equal(rig.fake.requests.length, 0, "ZERO provider HTTP requests (the gate precedes ANY chat/inference)");
  assert.equal(rig.deviceCalls(), 0, "ZERO device calls");
});

// ============================================================================
// FCL-01 (REV-C-001-10) — AUTHORITATIVE TOKEN RESERVATION (additive:
// the existing assertions are NEVER modified). The Presence
// reservation binds the AUTHORITATIVE provider count whenever it is
// available — the counterexample (GPT): local estimate 3000 + reserve
// 2048 must NOT under-reserve 5048 when the provider counts 4000 (the
// reservation must become 4000 + 2048 = 6048). WITHOUT a verifiable
// bound the inference is REFUSED (fail closed; ZERO provider inference
// requests). A-005 discipline UNTOUCHED; NO new tokenizer.
// ============================================================================

test("C-F01-R2 FCL-01 (1): the reservation binds the AUTHORITATIVE provider count — providerInputTokens 4000 + the validated output reserve (NEVER the under-reserved local-estimate bound)", async (t) => {
  const dir = tmpDir("oi-cf01-fcl01-");
  let seenOutputReserve = -1;
  const fakeTokenizer = {
    identity: { providerId: "tp", servedModelId: "qwen-test" },
    estimateCandidates: () => 0,
    validateFinalPayload: async (_mode: unknown, _payload: unknown, o2: { outputReserve: number }) => {
      seenOutputReserve = o2.outputReserve;
      return { status: "exact", providerInputTokens: 4000, effectiveContextWindow: 131072, fits: true, localEstimate: 3000, identity: { providerId: "tp", servedModelId: "qwen-test" } };
    },
  };
  const caps: Array<number | undefined> = [];
  const rig = await buildRig({ dir, cap: { inferences: 2 }, schedId: "rpc-cf01-fcl01", objectiveId: "obj-cf01-fcl01", effectRef: "effect:valve-status-read-fcl01", providerTokenizer: fakeTokenizer, captureCaps: caps });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-fcl01", sessionId: "main", message: "report zone A valve status" });
  assert.equal(typeof text, "string", "the run COMPLETES (the authoritative bound IS verifiable)");
  assert.equal(seenOutputReserve, 2048, "the validated output reserve (the default 2048) was seen by the provider tokenizer");
  assert.ok(caps.length >= 1, "the reservation seam ran");
  for (const c of caps) {
    assert.equal(c, 4000 + 2048, "FCL-01: EVERY reservation binds providerInputTokens (4000) + outputReserve (2048) = 6048 — the AUTHORITATIVE count REPLACES the local estimate (5048 would UNDER-reserve)");
  }
});

test("C-F01-R2 FCL-01 (2): NO finite authoritative count => the inference is REFUSED (fail closed; ZERO provider inference requests; the reservation NEVER binds an unverifiable bound)", async (t) => {
  const dir = tmpDir("oi-cf01-fcl01b-");
  const nullTokenizer = {
    identity: { providerId: "tp", servedModelId: "qwen-test" },
    estimateCandidates: () => 0,
    validateFinalPayload: async () => ({ status: "exact", providerInputTokens: null, effectiveContextWindow: 131072, fits: true, localEstimate: 3000, identity: { providerId: "tp", servedModelId: "qwen-test" } }),
  };
  const caps: Array<number | undefined> = [];
  const rig = await buildRig({ dir, cap: { inferences: 2 }, schedId: "rpc-cf01-fcl01b", objectiveId: "obj-cf01-fcl01b", effectRef: "effect:valve-status-read-fcl01b", providerTokenizer: nullTokenizer, captureCaps: caps });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  let outcomeText = "";
  let threw = false;
  try {
    outcomeText = String(await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-fcl01b", sessionId: "main", message: "report zone A valve status" }));
  } catch (err) {
    threw = true;
    outcomeText = String(err instanceof Error ? err.message : err);
  }
  assert.ok(threw || /NOT verifiable|REFUSED|FCL-01|NO finite|verifiable/i.test(outcomeText), "the inference is REFUSED when the authoritative count is NOT verifiable (FCL-01; fail closed)");
  assert.match(outcomeText, /NOT verifiable|REFUSED|FCL-01|NO finite|verifiable/i, "the refusal names the unverifiable reservation bound");
  assert.equal(rig.fake.requests.length, 0, "ZERO provider inference requests (the refusal precedes the provider HTTP call)");
  assert.equal(caps.length, 0, "the reservation NEVER binds an unverifiable bound");
});

// ============================================================================
// FCL-01 residual (REV-C-001-11 — NON_TOKENIZER_CONSERVATIVE_BOUND):
// WITHOUT the authoritative tokenizer the local estimate is NOT a
// guaranteed upper bound — the PRESENCE RESERVATION binds the
// DEPLOYMENT'S EFFECTIVE CONTEXT WINDOW (the SAME resolved limit A-005
// checks) as the conservative upper bound of the ENTIRE governed
// inference (over-reservation ACCEPTABLE — the accounting invariant
// holds). Ordinary chat (no reservation seam) keeps A-005 UNCHANGED.
// ============================================================================

test("C-F01-R2 FCL-01 residual (1): the conservative fallback — WITHOUT the authoritative tokenizer the reservation binds the DEPLOYMENT'S EFFECTIVE CONTEXT WINDOW (131072), never the local-estimate bound", async (t) => {
  const dir = tmpDir("oi-cf01-fcl01r-");
  const caps: Array<number | undefined> = [];
  // NO providerTokenizer: the rig runs the not-wired path — the fallback is the ONLY conservative bound.
  const rig = await buildRig({ dir, cap: { inferences: 2 }, schedId: "rpc-cf01-fcl01r", objectiveId: "obj-cf01-fcl01r", effectRef: "effect:valve-status-read-fcl01r", captureCaps: caps });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-fcl01r", sessionId: "main", message: "report zone A valve status" });
  assert.equal(typeof text, "string", "the governed run COMPLETES (the deployment window IS a verifiable bound)");
  assert.ok(caps.length >= 1, "the reservation seam ran");
  for (const c of caps) {
    assert.equal(c, 131072, "FCL-01 residual: EVERY reservation binds the DEPLOYMENT'S EFFECTIVE CONTEXT WINDOW (131072) — the conservative fallback (the local estimate + reserve would UNDER-bound the inference)");
  }
  assert.equal(rig.pg.objectives.aggregateAccounting("obj-cf01-fcl01r").inferencesUsed >= 1, true, "the reservation FUNDED the inference (the window bound is consistent with the envelope)");
});

test("C-F01-R2 FCL-01 residual (2): the residual envelope CANNOT fund the full window => the inference is REFUSED BEFORE the provider HTTP (ZERO requests; the reservation NEVER credits)", async (t) => {
  const dir = tmpDir("oi-cf01-fcl01rf-");
  const caps: Array<number | undefined> = [];
  const rig = await buildRig({ dir, cap: { inferences: 2, tokensReserved: 1000 }, schedId: "rpc-cf01-fcl01rf", objectiveId: "obj-cf01-fcl01rf", effectRef: "effect:valve-status-read-fcl01rf", captureCaps: caps });
  t.after(() => { rig.fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const text = await rig.pg.governedScheduleRunNow({ scheduleId: "rpc-cf01-fcl01rf", sessionId: "main", message: "report zone A valve status" });
  // The conservative bound (131072) CANNOT be funded by the residual envelope (1000) =>
  // the reservation REFUSES BEFORE the provider HTTP (the SAME verified reservation path).
  assert.equal(rig.fake.requests.length, 0, "ZERO provider HTTP requests (the refusal precedes the transport)");
  assert.equal(rig.deviceCalls(), 0, "ZERO device calls");
  assert.equal(typeof text, "string");
  assert.equal(rig.pg.objectives.aggregateAccounting("obj-cf01-fcl01rf").inferencesUsed, 0, "the refused inference NEVER credits (monotonic)");
  assert.equal(rig.pg.objectives.missionEnvelopeUsage("obj-cf01-fcl01rf", rig.missionId()).reserved.tokensReserved, 0, "NO tokens reserved for the mission");
});
