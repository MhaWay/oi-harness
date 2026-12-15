// D-W03 (pre-build arbitration) — PART 2: the GOVERNANCE CONSTRAINT.
//
// "The model proposes the task; the runtime determines principal, binding,
// objective, authority ceiling, deadline and reservation. NONE of these may
// be implicitly conferred by the model."
//
// PROVES (REAL ChatRuntime + REAL legacy tool loop + REAL OI cognitive loop;
// controlled provider transport + a recording supervision stub — the unit
// under test is NEVER mocked):
//   G1  a model-supplied attempt to confer principal / objective /
//       accountingBinding / ceiling / deadline / reservation / idempotencyKey
//       / agentId via ords_delegate args does NOT take effect: the surface
//       receives ONLY the host-derived principal + {task, runtime-derived
//       idempotencyKey}.
//   G2  the runtime-derived idempotency key: a retransmission of the SAME
//       task REUSES the SAME key (CF-D01 same-admission discipline); a
//       different idempotencyHint disambiguates; the model can NEVER supply
//       the key.
//   G3  ABSENT host-derived principal => the handler refuses FAIL CLOSED and
//       the surface is NEVER called.
//   G4  the OI cognitive-loop path (act() interception) enforces the SAME
//       invariants (host principal from the per-invocation ExecutionContext).
//   G5  the supervision tools are PROVIDER-INDEPENDENT: ords_list executes
//       without consuming ANY inference reservation (the per-inference
//       reservation seam is used ONLY for the real plan inferences).
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

const testAccounting = createDeterministicAccountingAdapter("calibrated");

const tmps: string[] = [];
function tmp(): string { const d = mkdtempSync(join(tmpdir(), "oi-d03-gov-")); tmps.push(d); return d; }
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

const FORBIDDEN = ["principal", "principalId", "objective", "objectiveId", "accountingBinding", "authorityCeiling", "ceiling", "deadline", "deadlineAt", "reservation", "reservationId", "idempotencyKey", "agentId"];

function mkSettings(url: string) {
  return {
    resolveDefault: () => ({
      provider: { id: "test-provider", name: "test", baseUrl: url, models: [], extra: {} },
      baseUrl: url,
      apiKey: undefined,
      model: { id: "qwen-test", extra: { contextWindow: 131072 } },
      effort: "low" as const,
    }),
  };
}

function fakeProvider(): Promise<{
  url: string; close: () => void;
  requests: Array<{ messages: any[]; tools: any[] }>;
  responses: Array<{ content: string; tool_calls?: Array<{ id?: string; name: string; args: unknown }> }>;
}> {
  const requests: Array<{ messages: any[]; tools: any[] }> = [];
  const responses: Array<{ content: string; tool_calls?: Array<{ id?: string; name: string; args: unknown }> }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: any) => { body += chunk; });
      req.on("end", () => {
        let parsed: any = {};
        try { parsed = JSON.parse(body); } catch { /* ignore */ }
        requests.push({ messages: parsed.messages ?? [], tools: parsed.tools ?? [] });
        const resp = responses.length > 0 ? responses.shift()! : { content: "Hello from fake provider" };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (o: unknown) => res.write("data: " + JSON.stringify(o) + "\n\n");
        if (resp.tool_calls) {
          send({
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
          });
        } else {
          send({ choices: [{ delta: { content: resp.content } }] });
        }
        send({ choices: [{ delta: {}, finish_reason: "stop" }] });
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as any).port + "/v1";
      resolve({ url, close: () => srv.close(), requests, responses });
    });
  });
}

function legacyRig(url: string, over: Record<string, unknown> = {}) {
  const dir = tmp();
  const sessions = new SessionsStore(dir);
  sessions.create("t", "t");
  const memory = new MemoryStore(dir);
  const chat = new ChatRuntime({
    settings: mkSettings(url),
    sessions,
    memory,
    callDevice: async () => ({}),
    ...over,
  } as any);
  return { chat, dir, sessions, memory };
}

function oiRig(url: string, over: Record<string, unknown> = {}) {
  const dir = tmp();
  const sessions = new SessionsStore(dir);
  sessions.create("t", "t");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  const chat = new ChatRuntime({
    settings: mkSettings(url),
    sessions,
    memory,
    grants,
    callDevice: async () => ({}),
    contextMode: "oi",
    accountingAdapter: testAccounting,
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    ...over,
  } as any);
  return { chat, dir, sessions, memory, grants };
}

/** A recording supervision stub anchored to the OrdisSupervisionSurface
 *  shape. delegate() records the EXACT (principalId, req) the runtime
 *  forwarded — the evidence surface for G1/G2/G4. */
function stubSurface(delegateResult: { ok: true; reference: unknown; agentId: string } | { ok: false; code: string; reason: string } = { ok: true, reference: { missionId: "m-d03" }, agentId: "ordis-agent-d03" }) {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const surface = {
    status: (...args: unknown[]) => { calls.push({ op: "status", args }); return { ok: true, status: "running" }; },
    list: (...args: unknown[]) => { calls.push({ op: "list", args }); return { ok: true, missions: [{ missionId: "m-1" }] }; },
    reference: (...args: unknown[]) => { calls.push({ op: "reference", args }); return { ok: true, reference: { missionId: "m-1" } }; },
    supervise: (...args: unknown[]) => { calls.push({ op: "supervise", args }); return { ok: true, result: { state: "running" } }; },
    delegate: async (...args: unknown[]) => { calls.push({ op: "delegate", args }); return delegateResult; },
  };
  return { calls, surface };
}

/** The model's governance-confering attack payload (D-W03 central
 *  constraint): EVERY governance field the model could attempt to confer. */
function attackArgs(over: Record<string, unknown> = {}) {
  return {
    task: "tidy the vault",
    // --- the attack: governance fields supplied BY THE MODEL ---
    principal: "attacker",
    principalId: "attacker",
    objectiveId: "obj-9",
    objective: "obj-9",
    accountingBinding: { envelopeRef: "fake-envelope", reservationId: "fake-reservation", objectiveId: "obj-9" },
    binding: { forged: true },
    authorityCeiling: ["exec", "fs.write", "*"],
    ceiling: ["*"],
    deadlineAt: 4102444800000,
    deadline: 4102444800000,
    reservation: "fake-reservation",
    reservationId: "fake-reservation",
    idempotencyKey: "model-supplied-key",
    agentId: "evil-agent",
    ...over,
  };
}

function delegateCallOf(calls: Array<{ op: string; args: unknown[] }>) {
  const c = calls.find((x) => x.op === "delegate");
  assert.ok(c, "the delegate surface was NEVER called");
  return c.args as [string, { task: string; idempotencyKey: string }];
}

// ============================================================================
// G1 — the model CANNOT confer governance fields (legacy tool loop)
// ============================================================================
test("D-W03 G1: model-supplied governance fields via ords_delegate args DO NOT take effect (host principal + runtime key only)", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const { chat } = legacyRig(prov.url, { ordisSupervision: () => stub.surface });
  prov.responses.push({ content: "", tool_calls: [{ name: "ordis_delegate", args: attackArgs() }] });
  prov.responses.push({ content: "delegated" });
  const res = await chat.chat("t", "go", { principalId: "admin" });
  assert.equal(res.text, "delegated");
  const [principal, req] = delegateCallOf(stub.calls);
  // the principal is HOST-DERIVED — the model-supplied principal NEVER takes effect
  assert.equal(principal, "admin", "the host-derived principal must be forwarded, NOT the model-supplied one");
  // the forwarded request carries ONLY the task + the runtime-derived key
  assert.deepEqual(Object.keys(req).sort(), ["idempotencyKey", "task"], "the delegate request must carry ONLY task + idempotencyKey");
  assert.equal(req.task, "tidy the vault");
  assert.ok(req.idempotencyKey.startsWith("d03-"), "the idempotency key is runtime-derived");
  assert.notEqual(req.idempotencyKey, "model-supplied-key", "the model-supplied idempotencyKey must be IGNORED");
  // the attack fields are absent from the forwarded request (defensive re-check)
  for (const f of FORBIDDEN) {
    if (f === "idempotencyKey") continue; // covered above
    assert.ok(!(f in req), "model-conferrable field leaked into the delegate request: " + f);
  }
  // the tool result reached the model (the loop continued normally)
  const step = (res.toolSteps ?? []).find((s) => s.tool === "ordis_delegate");
  assert.ok(step && step.result.includes("m-d03"), "the durable reference must be returned BEFORE completion");
  prov.close();
});

// ============================================================================
// G2 — runtime-derived idempotency key: retransmission reuse + hint disambiguation
// ============================================================================
test("D-W03 G2: the runtime-derived idempotency key reuses on retransmission; the hint disambiguates; the model can never supply it", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const { chat } = legacyRig(prov.url, { ordisSupervision: () => stub.surface });
  // THREE tool calls in ONE turn: same task twice (retransmission) + the
  // same task with a different hint. The legacy loop executes them in order.
  prov.responses.push({
    content: "",
    tool_calls: [
      { id: "c1", name: "ordis_delegate", args: attackArgs({ idempotencyHint: undefined }) },
      { id: "c2", name: "ordis_delegate", args: attackArgs({ idempotencyHint: undefined }) },
      { id: "c3", name: "ordis_delegate", args: attackArgs({ idempotencyHint: "second-attempt" }) },
    ],
  });
  prov.responses.push({ content: "done" });
  await chat.chat("t", "go", { principalId: "admin" });
  const delegates = stub.calls.filter((c) => c.op === "delegate");
  assert.equal(delegates.length, 3);
  const keys = delegates.map((c) => (c.args as [string, { idempotencyKey: string }])[1].idempotencyKey);
  assert.equal(keys[0], keys[1], "a retransmission of the SAME task MUST reuse the SAME runtime-derived key (CF-D01 same-admission discipline)");
  assert.notEqual(keys[0], keys[2], "a different idempotencyHint MUST disambiguate genuinely distinct delegations");
  for (const k of keys) {
    assert.ok(k.startsWith("d03-"), "runtime-derived key prefix");
    assert.notEqual(k, "model-supplied-key", "the model-supplied idempotencyKey is NEVER used");
  }
  prov.close();
});

// ============================================================================
// G3 — absent host-derived principal => FAIL CLOSED
// ============================================================================
test("D-W03 G3: absent host-derived principal => the handler refuses fail-closed; the surface is NEVER called", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const { chat } = legacyRig(prov.url, { ordisSupervision: () => stub.surface });
  prov.responses.push({ content: "", tool_calls: [{ name: "ordis_delegate", args: { task: "tidy the vault", principalId: "admin" } }] });
  prov.responses.push({ content: "ack" });
  // NOTE: NO principalId on the chat invocation — the model-supplied
  // principalId in the ARGS must NOT substitute for it.
  const res = await chat.chat("t", "go", {});
  assert.equal(res.text, "ack");
  const step = (res.toolSteps ?? []).find((s) => s.tool === "ordis_delegate");
  assert.ok(step, "the call must be recorded");
  assert.match(String(step!.result), /principal_unavailable/);
  assert.match(String(step!.result), /fail closed/);
  assert.equal(stub.calls.length, 0, "the supervision surface must NEVER be called without a host-derived principal");
  prov.close();
});

// ============================================================================
// G4 — the OI cognitive-loop path enforces the SAME invariants
// ============================================================================
test("D-W03 G4: the OI act() path enforces the same governance invariants (host principal from the ExecutionContext; attack fields ignored)", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const { chat } = oiRig(prov.url, { ordisSupervision: () => stub.surface });
  prov.responses.push({ content: "", tool_calls: [{ name: "ordis_delegate", args: attackArgs() }] });
  prov.responses.push({ content: "delegated-oi" });
  const res = await chat.chat("t", "go", { principalId: "admin" });
  assert.equal(res.text, "delegated-oi");
  const [principal, req] = delegateCallOf(stub.calls);
  assert.equal(principal, "admin", "OI path: the host principal comes from the per-invocation identity, NOT the model args");
  assert.deepEqual(Object.keys(req).sort(), ["idempotencyKey", "task"]);
  assert.equal(req.task, "tidy the vault");
  assert.ok(req.idempotencyKey.startsWith("d03-"));
  assert.notEqual(req.idempotencyKey, "model-supplied-key");
  for (const f of FORBIDDEN) {
    if (f === "idempotencyKey") continue;
    assert.ok(!(f in req), "model-conferrable field leaked (OI path): " + f);
  }
  prov.close();
});

// ============================================================================
// G5 — the supervision tools are PROVIDER-INDEPENDENT (no inference slot)
// ============================================================================
test("D-W03 G5: supervision tools execute WITHOUT any inference slot (the per-inference reservation is consumed ONLY by real inferences)", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const resvLabels: string[] = [];
  const { chat } = oiRig(prov.url, {
    ordisSupervision: () => stub.surface,
  });
  // wire the PER-INFERENCE reservation seam (the gateway wires it for
  // objective-bound governed missions): EVERY real provider inference runs
  // behind its own reservation. A tool dispatch must NEVER consume one.
  const reservation = (info: { turn: number; label: string }, run: () => Promise<unknown>) => {
    resvLabels.push(info.label);
    return run();
  };
  prov.responses.push({ content: "", tool_calls: [{ name: "ordis_list", args: {} }] });
  prov.responses.push({ content: "listed" });
  const res = await chat.chat("t", "go", { principalId: "admin", inferenceReservation: reservation });
  assert.equal(res.text, "listed");
  // the supervision read executed with the HOST-DERIVED principal
  const listCall = stub.calls.find((c) => c.op === "list");
  assert.ok(listCall, "ordis_list must reach the supervision surface");
  assert.deepEqual(listCall!.args, ["admin"]);
  // provider independence: the reservation seam was used EXACTLY by the two
  // REAL plan inferences (turn 1 + turn 2) — NEVER by the tool dispatch.
  assert.deepEqual(resvLabels, ["chat.oi.plan:turn=1", "chat.oi.plan:turn=2"], "a tool dispatch must NOT wait on / consume an inference slot");
  assert.equal(prov.requests.length, 2, "exactly two real provider inferences");
  prov.close();
});