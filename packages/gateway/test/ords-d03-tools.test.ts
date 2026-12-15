// D-W03 (pre-build arbitration) — PART 1: the tool catalog + the gating.
//
// PROVES (no synthetic evidence — the REAL ChatRuntime + the REAL legacy tool
// loop, controlled provider transport only):
//   T1  opt-OFF baseline: the five ords tools are NEVER offered (the tools
//       payload carries NO ords name; the baseline LOCAL tools stand).
//   T2  opt-OFF stray invocation: a model that emits an ords tool name anyway
//       is refused FAIL CLOSED (d001_opt_in_off) — the tools are absent AND
//       unreachable.
//   T3  opt-ON: the five tool defs are offered (ordis_status / ordis_list /
//       ordis_getreference / ordis_supervise / ordis_delegate).
//   T4  ords_delegate's MODEL-FACING schema is EXACTLY {task} (+ optional
//       idempotencyHint) — NO principal / binding / objective / ceiling /
//       deadline / reservation / accountingBinding / idempotencyKey property,
//       required=["task"], additionalProperties=false.
//   T5  the four supervision defs are supervision-shaped (read-only scoped
//       reads; ords_supervise kind enum agent|mission|objective).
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
import { SessionsStore, MemoryStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";

const tmps: string[] = [];
function tmp(): string { const d = mkdtempSync(join(tmpdir(), "oi-d03-tools-")); tmps.push(d); return d; }
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

const ORDS_NAMES = ["ordis_status", "ordis_list", "ordis_getreference", "ordis_supervise", "ordis_delegate"];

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

/** Controlled provider transport (explicitly permitted by the freeze
 *  discipline): captures EVERY request (messages + tools) and replays a
 *  queued response script (SSE deltas, incl. tool_calls). */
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

function rig(url: string, over: Record<string, unknown> = {}) {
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

/** A recording supervision stub (the surface the gateway would wire from
 *  OrdisIntegration — here a test double; the RUNTIME under test is REAL). */
function stubSurface() {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const surface = {
    status: (...args: unknown[]) => { calls.push({ op: "status", args }); return { ok: true, status: "running" }; },
    list: (...args: unknown[]) => { calls.push({ op: "list", args }); return { ok: true, missions: [] }; },
    reference: (...args: unknown[]) => { calls.push({ op: "reference", args }); return { ok: true, reference: { missionId: "m-1" } }; },
    supervise: (...args: unknown[]) => { calls.push({ op: "supervise", args }); return { ok: true, result: { state: "running" } }; },
    delegate: async (...args: unknown[]) => { calls.push({ op: "delegate", args }); return { ok: true as const, reference: { missionId: "m-d03" }, agentId: "ordis-agent-d03" }; },
  };
  return { calls, surface };
}

// ============================================================================
// T1 — opt-OFF baseline: the ords tools are NEVER offered
// ============================================================================
test("D-W03 T1: opt-OFF baseline — the five ords tools are NOT offered (bit-identical baseline)", async () => {
  const prov = await fakeProvider();
  const { chat } = rig(prov.url);
  prov.responses.push({ content: "done" });
  const res = await chat.chat("t", "hello", {});
  assert.equal(res.text, "done");
  assert.ok(prov.requests.length >= 1);
  const names = (prov.requests[0].tools ?? []).map((t: any) => String(t?.function?.name ?? ""));
  for (const n of ORDS_NAMES) assert.ok(!names.includes(n), "opt-OFF must NOT offer " + n);
  // the baseline LOCAL tools stand UNCHANGED (a representative sample)
  for (const n of ["exec", "read_file", "write_file", "memory_search", "dot_list", "project_note", "web_fetch"]) {
    assert.ok(names.includes(n), "baseline tool lost: " + n);
  }
  prov.close();
});

// ============================================================================
// T2 — opt-OFF stray invocation: refused FAIL CLOSED
// ============================================================================
test("D-W03 T2: opt-OFF stray invocation refuses fail-closed (d001_opt_in_off)", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  // NOTE: the resolver ALWAYS resolves to null (this.ordis === null when the
  // opt-in is OFF) — the defs are absent AND a stray call refuses.
  const { chat } = rig(prov.url, { ordisSupervision: () => null });
  prov.responses.push({ content: "", tool_calls: [{ name: "ordis_status", args: { handle: "h-1" } }] });
  prov.responses.push({ content: "ack" });
  const res = await chat.chat("t", "go", { principalId: "admin" });
  assert.equal(res.text, "ack");
  const step = (res.toolSteps ?? []).find((s) => s.tool === "ordis_status");
  assert.ok(step, "the stray ords_status call must be recorded");
  assert.match(String(step!.result), /d001_opt_in_off/);
  assert.equal(stub.calls.length, 0); // the stub was never reachable anyway
  prov.close();
});

// ============================================================================
// T3 — opt-ON: the five defs are offered
// ============================================================================
test("D-W03 T3: opt-ON — the five ords tool defs are offered", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const { chat } = rig(prov.url, { ordisSupervision: () => stub.surface });
  prov.responses.push({ content: "done" });
  await chat.chat("t", "hello", { principalId: "admin" });
  const names = (prov.requests[0].tools ?? []).map((t: any) => String(t?.function?.name ?? ""));
  for (const n of ORDS_NAMES) assert.ok(names.includes(n), "opt-ON must offer " + n);
  prov.close();
});

// ============================================================================
// T4 — ords_delegate's model-facing schema is EXACTLY {task}(+hint)
// ============================================================================
test("D-W03 T4: ords_delegate model-facing parameters are ONLY {task, idempotencyHint?}", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const { chat } = rig(prov.url, { ordisSupervision: () => stub.surface });
  prov.responses.push({ content: "done" });
  await chat.chat("t", "hello", { principalId: "admin" });
  const defs = prov.requests[0].tools ?? [];
  const def = defs.find((t: any) => t?.function?.name === "ordis_delegate");
  assert.ok(def, "ordis_delegate def missing");
  const params = def.function.parameters;
  const propKeys = Object.keys(params.properties ?? {});
  assert.deepEqual(propKeys.sort(), ["idempotencyHint", "task"], "model-facing properties must be EXACTLY task + idempotencyHint");
  assert.deepEqual(params.required, ["task"]);
  assert.equal(params.additionalProperties, false, "the def must structurally reject extra governance fields");
  assert.equal(params.properties.task.type, "string");
  assert.equal(params.properties.idempotencyHint.type, "string");
  // NO governance-shaped property key, anywhere in the def (keys only — the
  // descriptions legitimately EXPLAIN the constraint).
  const FORBIDDEN_KEYS = ["principal", "principalId", "objective", "objectiveId", "ceiling", "authorityCeiling", "deadline", "deadlineAt", "reservation", "reservationId", "accountingBinding", "binding", "idempotencyKey", "agentId", "effort"];
  const scan = (obj: any): string[] => {
    const out: string[] = [];
    if (obj && typeof obj === "object") {
      for (const [k, v] of Object.entries(obj)) {
        if (FORBIDDEN_KEYS.includes(k)) out.push(k);
        out.push(...scan(v));
      }
    }
    return out;
  };
  const leaked = scan(params);
  assert.deepEqual(leaked, [], "a governance-shaped property key leaked into the def: " + leaked.join(", "));
  prov.close();
});

// ============================================================================
// T5 — the supervision defs are supervision-shaped
// ============================================================================
test("D-W03 T5: the four supervision defs are read-only scoped reads (kind enum agent|mission|objective)", async () => {
  const prov = await fakeProvider();
  const stub = stubSurface();
  const { chat } = rig(prov.url, { ordisSupervision: () => stub.surface });
  prov.responses.push({ content: "done" });
  await chat.chat("t", "hello", { principalId: "admin" });
  const defs = prov.requests[0].tools ?? [];
  const byName = (n: string) => defs.find((t: any) => t?.function?.name === n);
  const status = byName("ordis_status");
  assert.ok(status);
  assert.deepEqual(status.function.parameters.required, ["handle"]);
  const list = byName("ordis_list");
  assert.ok(list);
  assert.deepEqual(Object.keys(list.function.parameters.properties ?? {}), []);
  const ref = byName("ordis_getreference");
  assert.ok(ref);
  assert.deepEqual(ref.function.parameters.required, ["handle"]);
  const sup = byName("ordis_supervise");
  assert.ok(sup);
  assert.deepEqual(sup.function.parameters.required, ["kind", "id"]);
  assert.deepEqual(sup.function.parameters.properties.kind.enum, ["agent", "mission", "objective"]);
  // every supervision def is additionalProperties:false (no stray governance fields)
  for (const n of ["ordis_status", "ordis_list", "ordis_getreference", "ordis_supervise"]) {
    assert.equal(byName(n).function.parameters.additionalProperties, false, n + " must reject extra fields");
  }
  prov.close();
});