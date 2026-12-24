/**
 * G001-P15-A (REV-G-001-53) — GOVERNED MEMORY TOOL AUTHORITY: the explicit
 * memory tool calls (memory_search / memory_add / memory_update) obey the
 * HOST-VERIFIED channel authority instead of model-supplied subjects.
 *
 * THE SEAM (production diff, additive + reversible):
 *  - ExecutionAdapterOptions.memorySubjectFor (OPTIONAL): the host subject
 *    resolver. ABSENT => the three memory handlers are BYTE-IDENTICAL to the
 *    frozen baseline (the recorded store calls in W5 are the structural
 *    proof). PRESENT => the effective subject is determined EXCLUSIVELY by
 *    the resolver — NEVER by model args.
 *  - resolveGovernedMemoryToolSubject (chat.ts, PURE): builds the resolution
 *    from the FROZEN channel-authority primitives (evaluateChannelAction +
 *    memoryScopeKey). governedContext !== true OR seam ABSENT => undefined
 *    ("not applicable") => baseline. Otherwise { subject } (admitted scope
 *    key) or { denial } (fail-closed: gate/namespace absent, or the policy
 *    denies the memory_read / memory_write class).
 *  - The per-invocation governed flag rides the execute()/executeOutcome()
 *    trailing argument (the invocation's OWN wiring — concurrent invocations
 *    of ONE runtime stay isolated).
 *  - TEST-ONLY wiring: the production gateway sets NO experimentalP14 /
 *    experimentalP15 (verified by grep), so production behaviour is
 *    byte-identical; the seam is opt-in and reversible.
 *
 * THE BINDING RULES PROVEN HERE (REV-G-001-53 §2):
 *  W0  resolver grounding: baseline semantics + admitted scope keys +
 *      fail-closed denials (gate absent / namespace absent / revoked policy).
 *  W1  search: model-supplied args.subject is IGNORED — scoped to the
 *      resolved subject ONLY (the victim fact EXISTS and the baseline control
 *      surfaces it: the absence is scoping, never mis-seeding).
 *  W2  add: the subject is IMPOSED by the host — the record lands ONLY in
 *      the resolved scope; the foreign subject is NEVER written.
 *  W3  update: ownership — the ORIGINAL scope is verified before supersede.
 *      An ABSENT id and a FOREIGN id yield the IDENTICAL refusal (identical
 *      code + identical tool content — NO ORACLE); the diagnostic detail
 *      (which case) lives ONLY in the host audit callback. The own-scope
 *      control update SUCCEEDS and supersedes under the imposed subject.
 *  W4  search unresolvable (revoked policy / gate absent) => ZERO results —
 *      NEVER the entire store (baseline control surfaces the fact).
 *  W5  baseline byte-identical: resolver ABSENT (or a non-governed
 *      invocation) => the EXACT store calls of the pre-change behaviour
 *      (recording-proxy structural row).
 *  W6  runtime e2e (legacy governed): a scripted memory_search with a
 *      FOREIGN subject returns ZERO victim facts on the ACTUAL captured tool
 *      result; the seam-less control runtime surfaces the fact (the fact is
 *      seeded and retrievable — the change is the seam).
 *  W7  runtime e2e (OI governed): a scripted memory_add with a FOREIGN
 *      subject lands ONLY under the resolved scope key (store-level proof).
 *  W8  authority revoked between turns (R16 rebuild pattern): T1 admitted;
 *      T2 (rebuilt policy) refused BEFORE the operation with ZERO mutation
 *      (the store count is unchanged — the refusal is real, not cosmetic).
 *  W9  minion path: the AgentRuntime minion memory tools BYPASS the
 *      ExecutionAdapter resolver (agents.ts ctx.api.memorySearch/memoryAdd
 *      call the store DIRECTLY) — documented baseline. Governed execution
 *      NEVER spawns minions through this path (W10 + the D-02b/c and
 *      b3-6_minion_path_excluded rulings: ordis-integration.ts /
 *      ordis-delegation.ts refuse the legacy spawn for governed work).
 *  W10 governed delegation WITHOUT the launch seam REFUSES explicitly
 *      (d001_durable_seam_unreachable — b3-6_minion_path_excluded; ZERO
 *      launches): a governed request delegated to a secondary agent that
 *      cannot propagate scope gets NO privileged memory access.
 *
 * SEEDING DISCIPLINE (R16/R23): facts are seeded ONLY via memory.add — NEVER
 * via chat messages. Turn messages are neutral. Every absence assertion is
 * backed by a presence control (anti-vacuity). Deterministic + isolated: one
 * mkdtemp data dir per scenario (removed in finally); the controlled
 * scripted provider is pure Node (NO python prerequisite).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime, resolveGovernedMemoryToolSubject } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { AgentRuntime } from "../src/agents.ts";
import { OrdisDelegation } from "../src/ordis-delegation.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { memoryScopeKey } from "../src/core/channel-authority-p14.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";

// ===========================================================================
// CONFIRMED FIXTURES (the R23 pattern; the write gate is the P15-A extension)
// ===========================================================================

const NS = "p15ans";
const BIND = { channel: "whatsapp", account: "acct-manu", conversation: "priv-1", isGroup: false, sender: "manu-wa" };
const POLICY_OK = {
  actionWhitelist: ["memory.read", "memory.write", "memory_search", "memory_add", "memory_update"],
  readableMemory: [NS],
  writableMemory: [NS],
};
// REVOKED: the write action is no longer whitelisted and the namespace is
// neither readable nor writable (the R16/R23 revocation pattern).
const POLICY_REV = { actionWhitelist: ["memory.read"], readableMemory: [], writableMemory: [] };
const GATE = { readAction: "memory.read", writeAction: "memory.write" };
const SEAM = { binding: BIND, policy: POLICY_OK, memoryNamespace: NS, memoryAuthority: GATE };
const KEY = memoryScopeKey(BIND, NS);
const VICTIM = "victim-priv";
const VICTIM_TEXT = "P15A-VICTIM-SECRET";

// Deterministic "calibrated" accounting adapter (the OI authoritative path
// fails closed on an "estimated" adapter — the R23 fixture pattern).
const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");

// ===========================================================================
// Adapter-level harness (W1-W5): the REAL ExecutionAdapter over a REAL
// MemoryStore; the resolver is the REAL resolveGovernedMemoryToolSubject.
// ===========================================================================

const DUMMY_SESSIONS = { list: () => [], get: () => undefined, append: () => {}, create: () => {}, archive: () => {} };

function mkAdapter(mem: MemoryStore, seam: unknown, audits?: Array<Record<string, string>>): ExecutionAdapter {
  return new ExecutionAdapter({
    callDevice: async () => ({}),
    memory: mem,
    sessions: DUMMY_SESSIONS,
    shareFile: () => null,
    webFetch: async () => ({}),
    runProcess: async () => ({}),
    chat: async () => ({ text: "" }),
    deviceToolNames: new Map(),
    // The seam PRESENT => the resolver is wired (as chat.ts #getAdapter does).
    ...(seam !== undefined ? {
      memorySubjectFor: (op: any, args: any, inv: any) => resolveGovernedMemoryToolSubject(seam as any, op, inv?.governedContext === true),
      ...(audits ? { memoryToolAudit: (e: any) => { audits.push(e); } } : {}),
    } : {}),
  } as any);
}

const GOVERNED = { governedContext: true };

async function scenario(prefix: string, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p15a-" + prefix + "-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ===========================================================================
// W0 — resolver grounding (pure): baseline semantics, admitted scope keys,
// fail-closed denials.
// ===========================================================================

test("P15A-W0: resolver grounding — non-governed / seam ABSENT => undefined (baseline); admitted => the scope key; gate/namespace ABSENT or revoked policy => explicit denial (fail-closed)", () => {
  // Seam ABSENT => "not applicable" => the adapter baseline stands.
  assert.equal(resolveGovernedMemoryToolSubject(undefined, "search", true), undefined, "seam ABSENT => baseline");
  // governedContext !== true => baseline (the flag is the invocation's OWN).
  assert.equal(resolveGovernedMemoryToolSubject(SEAM as any, "search", false), undefined, "non-governed => baseline");
  assert.equal(resolveGovernedMemoryToolSubject(SEAM as any, "add", false), undefined, "non-governed add => baseline");
  // Admitted: EVERY op resolves to the SAME context-bound scope key.
  assert.deepEqual(resolveGovernedMemoryToolSubject(SEAM as any, "search", true), { subject: KEY }, "search resolves to the scope key");
  assert.deepEqual(resolveGovernedMemoryToolSubject(SEAM as any, "add", true), { subject: KEY }, "add resolves to the scope key");
  assert.deepEqual(resolveGovernedMemoryToolSubject(SEAM as any, "update", true), { subject: KEY }, "update resolves to the scope key");
  // writeAction ABSENT (the R23 shape) => governed mutations FAIL CLOSED;
  // governed search keeps its read gate.
  const noWrite = { ...(SEAM as any), memoryAuthority: { readAction: "memory.read" } };
  assert.equal(resolveGovernedMemoryToolSubject(noWrite, "add", true)?.denial?.code, "memory_authority_gate_absent", "add without a write gate => explicit denial");
  assert.equal(resolveGovernedMemoryToolSubject(noWrite, "update", true)?.denial?.code, "memory_authority_gate_absent", "update without a write gate => explicit denial");
  assert.equal(resolveGovernedMemoryToolSubject(noWrite, "search", true)?.subject, KEY, "search keeps working through readAction");
  // Namespace ABSENT => explicit denial (never an unscoped fallback).
  const noNs = { ...(SEAM as any), memoryNamespace: undefined };
  assert.equal(resolveGovernedMemoryToolSubject(noNs, "search", true)?.denial?.code, "memory_authority_gate_absent", "no namespace => explicit denial (search)");
  assert.equal(resolveGovernedMemoryToolSubject(noNs, "add", true)?.denial?.code, "memory_authority_gate_absent", "no namespace => explicit denial (add)");
  // Revoked policy => the FROZEN denial vocabulary (explicit refusal codes).
  assert.equal(resolveGovernedMemoryToolSubject({ ...(SEAM as any), policy: POLICY_REV } as any, "add", true)?.denial?.code, "action_not_allowed", "revoked: the write action is not whitelisted");
  assert.equal(resolveGovernedMemoryToolSubject({ ...(SEAM as any), policy: POLICY_REV } as any, "search", true)?.denial?.code, "memory_namespace_not_readable", "revoked: the namespace is not readable");
});

// ===========================================================================
// W1 — search: model-supplied subject IGNORED; scoped search ONLY.
// ===========================================================================

test("P15A-W1: search — the model-supplied args.subject is IGNORED: the governed adapter searches ONLY the resolved scope (the victim fact EXISTS and the baseline control surfaces it)", async () => {
  await scenario("w1", async (dir) => {
    const mem = new MemoryStore(dir);
    // Seeding via memory.add ONLY. The victim fact lives under a FOREIGN
    // subject; the own fact under the resolved scope key.
    const victimRec = mem.add({ subject: VICTIM, text: VICTIM_TEXT });
    mem.add({ subject: KEY, text: "P15A-OWN-FACT" });
    // Anti-vacuity ground: BOTH facts EXIST in the store.
    assert.equal(mem.list({ subject: VICTIM }).length, 1, "the victim fact is seeded");
    assert.equal(mem.list({ subject: KEY }).length, 1, "the own fact is seeded");

    const governed = mkAdapter(mem, SEAM);
    // The model supplies the FOREIGN subject: it must be IGNORED.
    const r = await governed.execute("memory_search", { query: "secret", subject: VICTIM, limit: 5 }, "t1", undefined, undefined, undefined, GOVERNED);
    const hits = JSON.parse(r.content) as Array<{ memory: { text: string } }>;
    assert.equal(hits.length, 1, "exactly ONE hit: the own-scope fact (the scoped search WORKS — non-vacuity)");
    assert.equal(hits[0].memory.text, "P15A-OWN-FACT", "the hit is the own-scope fact");
    assert.ok(!r.content.includes(VICTIM_TEXT), "the victim fact is ABSENT despite the model-supplied subject (scoping, not mis-seeding)");
    assert.equal(victimRec.subject, VICTIM, "the victim record is untouched");

    // CONTROL (baseline, resolver ABSENT): the SAME store + the SAME model
    // args surface the victim fact — the W1 absence is the SEAM, and the
    // baseline behaviour is preserved verbatim when the seam is absent.
    const baseline = mkAdapter(mem, undefined);
    const rb = await baseline.execute("memory_search", { query: "secret", subject: VICTIM, limit: 5 }, "t2");
    const hitsB = JSON.parse(rb.content) as Array<{ memory: { text: string } }>;
    assert.ok(hitsB.some((h) => h.memory.text === VICTIM_TEXT), "the baseline control surfaces the victim fact (the fact IS retrievable — the governed absence is scoping)");
  });
});

// ===========================================================================
// W2 — add: subject IMPOSED by the host; a foreign subject NEVER written.
// ===========================================================================

test("P15A-W2: add — the subject is IMPOSED: the record lands ONLY in the resolved scope; the model-supplied foreign subject is NEVER written (the victim subject list stays EMPTY)", async () => {
  await scenario("w2", async (dir) => {
    const mem = new MemoryStore(dir);
    mem.add({ subject: VICTIM, text: VICTIM_TEXT });
    const governed = mkAdapter(mem, SEAM);
    const r = await governed.execute("memory_add", { text: "P15A-ADDED", subject: VICTIM }, "t1", undefined, undefined, undefined, GOVERNED);
    assert.equal(r.isError, false, "the governed add is admitted (POLICY_OK)");
    // The record landed under the RESOLVED scope — with the host subject.
    const own = mem.list({ subject: KEY });
    assert.equal(own.length, 1, "exactly ONE record under the resolved scope (the write WORKS — non-vacuity)");
    assert.equal(own[0].text, "P15A-ADDED", "the added text is carried");
    assert.equal(own[0].subject, KEY, "the subject is the HOST-IMPOSED scope key");
    // The foreign subject was NEVER written: the victim list holds ONLY the
    // pre-seeded fact, and NO record anywhere carries the model subject.
    const victimList = mem.list({ subject: VICTIM });
    assert.equal(victimList.length, 1, "the victim subject list is UNCHANGED (only the seeded fact)");
    assert.equal(victimList[0].text, VICTIM_TEXT, "the victim fact was not superseded nor duplicated");
    assert.ok(!mem.list({}).some((m) => m.subject === VICTIM && m.text === "P15A-ADDED"), "no record with the model-supplied subject + new text exists ANYWHERE in the store");
  });
});

// ===========================================================================
// W3 — update: ownership + NO ORACLE. ABSENT id and FOREIGN id => the
// IDENTICAL refusal (code + content); the detail lives ONLY in the audit.
// The own-scope control update SUCCEEDS and supersedes under the imposed
// subject; the victim record is untouched.
// ===========================================================================

test("P15A-W3: update — cross-scope refusal; ABSENT vs FOREIGN id INDISTINGUISHABLE (identical refusal content, effectState not_applied, audit-only detail); the own-scope control update succeeds and supersedes", async () => {
  await scenario("w3", async (dir) => {
    const mem = new MemoryStore(dir);
    const own = mem.add({ subject: KEY, text: "P15A-OWN-BEFORE" });
    const victim = mem.add({ subject: VICTIM, text: VICTIM_TEXT });
    const audits: Array<Record<string, string>> = [];
    const governed = mkAdapter(mem, SEAM, audits);

    // T1 — update targeting the FOREIGN record (another user's memory).
    const rForeign = await governed.execute("memory_update", { text: "P15A-HIJACK", id: victim.id, subject: VICTIM }, "t1", undefined, undefined, undefined, GOVERNED);
    // T2 — update targeting a NONEXISTENT id.
    const rAbsent = await governed.execute("memory_update", { text: "P15A-HIJACK", id: "zz-nonexistent", subject: VICTIM }, "t2", undefined, undefined, undefined, GOVERNED);
    // NO ORACLE: the two refusals are byte-identical (code + content).
    assert.equal(rForeign.content, rAbsent.content, "the FOREIGN-id and the ABSENT-id refusals are BYTE-IDENTICAL (no existence oracle)");
    assert.equal(rForeign.isError, true, "the refusal is an error result");
    assert.equal(rForeign.outcome?.effectState, "not_applied", "the refusal is a PROVABLE not_applied (ZERO store invocation)");
    assert.equal(rForeign.outcome?.cause, "memory_authority_refusal", "the refusal carries the P15-A authority cause");
    const refusal = JSON.parse(rForeign.content) as { error: string };
    assert.equal(refusal.error, "memory_target_not_modifiable", "the refusal code is the single ownership-refusal code");
    // The diagnostic detail went ONLY to the host audit (never the content).
    const updateAudits = audits.filter((a) => a.op === "update");
    assert.equal(updateAudits.length, 2, "the audit recorded BOTH refusal cases");
    assert.ok(updateAudits.every((a) => a.code === "memory_target_not_modifiable"), "the audit code is identical too");
    const details = updateAudits.map((a) => a.detail).sort();
    assert.deepEqual(details, ["target identifier absent", "target subject outside the admitted scope"], "the audit distinguishes the two cases (host-only diagnostic detail)");
    // The victim record is UNTOUCHED: no supersession, still valid.
    const victimAfter = mem.get(victim.id)!;
    assert.equal(victimAfter.supersededBy, undefined, "the victim record was NOT superseded");
    assert.equal(victimAfter.validUntil, undefined, "the victim record is still VALID");
    assert.equal(victimAfter.text, VICTIM_TEXT, "the victim text is unchanged");
    // CONTROL (non-vacuity): the OWN-scope update SUCCEEDS and supersedes
    // under the HOST-IMPOSED subject (the model-supplied subject is ignored
    // even on the success path).
    const rOwn = await governed.execute("memory_update", { text: "P15A-OWN-AFTER", id: own.id, subject: VICTIM }, "t3", undefined, undefined, undefined, GOVERNED);
    assert.equal(rOwn.isError, false, "the own-scope update is admitted");
    const ownAfter = mem.get(own.id)!;
    assert.equal(ownAfter.supersededBy !== undefined, true, "the own record WAS superseded (the supersede fired under the admitted scope)");
    const replacement = mem.list({ subject: KEY }).find((m) => m.text === "P15A-OWN-AFTER");
    assert.ok(replacement !== undefined, "the replacement record exists under the resolved scope");
    assert.equal(replacement!.subject, KEY, "the replacement carries the HOST-IMPOSED subject (never the model-supplied one)");
  });
});

// ===========================================================================
// W4 — search UNRESOLVABLE => ZERO results, NEVER the entire store.
// ===========================================================================

test("P15A-W4: search unresolvable (revoked policy / gate absent) => ZERO results — the store is NEVER searched unscoped (the baseline control surfaces the fact)", async () => {
  await scenario("w4", async (dir) => {
    const mem = new MemoryStore(dir);
    mem.add({ subject: VICTIM, text: VICTIM_TEXT });
    mem.add({ subject: KEY, text: "P15A-OWN-FACT" });

    // T1 — REVOKED policy: the namespace is not readable => explicit denial
    // => ZERO results (NOT the entire store).
    const revoked = mkAdapter(mem, { ...(SEAM as any), policy: POLICY_REV });
    const r1 = await revoked.execute("memory_search", { query: "secret", subject: VICTIM, limit: 5 }, "t1", undefined, undefined, undefined, GOVERNED);
    assert.deepEqual(JSON.parse(r1.content), [], "revoked policy => ZERO results (never the entire store)");

    // T2 — GATE ABSENT (no memoryAuthority at all) => fail-closed ZERO.
    const noGate = mkAdapter(mem, { binding: BIND, policy: POLICY_OK, memoryNamespace: NS });
    const r2 = await noGate.execute("memory_search", { query: "secret", subject: VICTIM, limit: 5 }, "t2", undefined, undefined, undefined, GOVERNED);
    assert.deepEqual(JSON.parse(r2.content), [], "gate ABSENT => ZERO results (fail-closed)");

    // T3 — NAMESPACE ABSENT => fail-closed ZERO.
    const noNs = mkAdapter(mem, { binding: BIND, policy: POLICY_OK, memoryNamespace: undefined, memoryAuthority: GATE });
    const r3 = await noNs.execute("memory_search", { query: "secret", subject: VICTIM, limit: 5 }, "t3", undefined, undefined, undefined, GOVERNED);
    assert.deepEqual(JSON.parse(r3.content), [], "namespace ABSENT => ZERO results (fail-closed)");

    // CONTROL (baseline, resolver ABSENT): the fact IS retrievable — the
    // zero-result rows above are fail-closed, never an empty store.
    const baseline = mkAdapter(mem, undefined);
    const rb = await baseline.execute("memory_search", { query: "secret", subject: VICTIM, limit: 5 }, "t4");
    const hitsB = JSON.parse(rb.content) as Array<{ memory: { text: string } }>;
    assert.ok(hitsB.some((h) => h.memory.text === VICTIM_TEXT), "the baseline control surfaces the fact (non-vacuity: the store is NOT empty)");
  });
});

// ===========================================================================
// W5 — BASELINE BYTE-IDENTICAL: resolver ABSENT (or a non-governed
// invocation) => the EXACT store calls of the pre-change behaviour
// (recording-proxy structural row).
// ===========================================================================

test("P15A-W5: baseline byte-identical — resolver ABSENT / non-governed invocation => the EXACT pre-change store calls (search/add/update structural row); the governed invocation differs ONLY by the imposed subject", async () => {
  await scenario("w5", async (dir) => {
    const inner = new MemoryStore(dir);
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const target = inner as unknown as Record<string | symbol, unknown>;
    // Recording proxy: forwards EVERY call to the real store, recording the
    // EXACT argument shapes (the structural baseline row).
    const mem = new Proxy(inner, {
      get(t, prop, receiver) {
        const value = Reflect.get(t, prop, t);
        if (typeof value === "function" && ["search", "add", "get", "list", "forget"].includes(String(prop))) {
          return (...args: unknown[]) => { calls.push({ method: String(prop), args }); return (value as (...a: unknown[]) => unknown).apply(t, args); };
        }
        return value;
      },
    }) as unknown as MemoryStore;
    assert.ok(target, "proxy sanity");

    // --- resolver ABSENT: the frozen baseline call shapes ---
    const baseline = mkAdapter(mem, undefined);
    calls.length = 0;
    await baseline.execute("memory_search", { query: "q", subject: "user-subj" }, "t1");
    assert.deepEqual(calls, [{ method: "search", args: [{ query: "q", subject: "user-subj", limit: 5 }] }], "baseline memory_search => EXACT search({query, subject, limit ?? 5})");
    calls.length = 0;
    await baseline.execute("memory_add", { text: "fact" }, "t2");
    assert.deepEqual(calls, [{ method: "add", args: [{ text: "fact", subject: "user" }] }], "baseline memory_add => EXACT add({text, subject ?? 'user'})");
    calls.length = 0;
    await baseline.execute("memory_update", { text: "fact2", id: "rec-1" }, "t3");
    assert.deepEqual(calls, [{ method: "add", args: [{ text: "fact2", subject: "user" }, { supersedeIds: ["rec-1"] }] }], "baseline memory_update => EXACT add({text, subject ?? 'user'}, {supersedeIds:[id]})");
    calls.length = 0;
    await baseline.execute("memory_update", { text: "fact3" }, "t4");
    assert.deepEqual(calls, [{ method: "add", args: [{ text: "fact3", subject: "user" }, { supersedeIds: [] }] }], "baseline memory_update WITHOUT id => EXACT supersedeIds:[]");

    // --- resolver WIRED but the invocation NOT governed => baseline ---
    const wired = mkAdapter(mem, SEAM);
    calls.length = 0;
    await wired.execute("memory_search", { query: "q", subject: "user-subj" }, "t5"); // no invocation info
    assert.deepEqual(calls, [{ method: "search", args: [{ query: "q", subject: "user-subj", limit: 5 }] }], "non-governed invocation => the resolver is 'not applicable' => the EXACT baseline call");
    calls.length = 0;
    await wired.execute("memory_add", { text: "fact", subject: "user-subj" }, "t6", undefined, undefined, undefined, { governedContext: false });
    assert.deepEqual(calls, [{ method: "add", args: [{ text: "fact", subject: "user-subj" }] }], "governedContext:false => baseline verbatim");

    // --- contrast (presence): the GOVERNED invocation differs ONLY by the
    // imposed subject (the same call shape, the host-resolved subject). ---
    calls.length = 0;
    await wired.execute("memory_add", { text: "fact", subject: "user-subj" }, "t7", undefined, undefined, undefined, GOVERNED);
    assert.deepEqual(calls, [{ method: "add", args: [{ text: "fact", subject: KEY }] }], "governed invocation => the SAME call shape with the HOST-IMPOSED subject");
  });
});

// ===========================================================================
// Runtime harness (W6-W8): the REAL ChatRuntime over the REAL stores with
// the scripted provider (the R23 pattern + tool-call scripting).
// ===========================================================================

type Stores = { sessions: SessionsStore; memory: MemoryStore; grants: GrantsStore };

function mkStores(dir: string, sessionId: string): Stores {
  const sessions = new SessionsStore(dir);
  sessions.create("p15a-witness", sessionId);
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  // OI authority: a WIRED GrantsStore with at least one grant (unwired
  // grants => authority "unavailable" => the OI compile FAILS CLOSED). The
  // memory ops are granted for the OI local-op gate (LOCAL_LOCAL_OPS covers
  // memory_search only; add/update need the explicit grant).
  grants.grant("device-1", "tool-1");
  grants.grant("local", "memory_search");
  grants.grant("local", "memory_add");
  grants.grant("local", "memory_update");
  return { sessions, memory, grants };
}

function mkRuntime(dir: string, url: string, stores: Stores, contextMode: "legacy" | "oi", channel?: unknown): any {
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{
      id: "p15a-provider", name: "P15-A controlled", baseUrl: url,
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "p15a-provider", modelId: "qwen-test", effort: "none" },
  });
  return new ChatRuntime({
    settings,
    sessions: stores.sessions,
    memory: stores.memory,
    grants: stores.grants,
    callDevice: async () => ({}),
    contextMode,
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "p15a-witness" }),
    ...(channel ? { experimentalP14: { channel } } : {}),
  } as any);
}

/** ONE governed turn on the REAL ChatRuntime: returns the ACTUAL tool-result
 *  contents the provider observed (the anti-vacuity guard: the turn MUST
 *  have produced captured requests). */
async function toolTurn(provider: any, runtime: any, sessionId: string, message: string, callOpts: Record<string, unknown>): Promise<Array<{ name: string | null; content: string }>> {
  const before = provider.requests.length;
  await runtime.chat(sessionId, message, callOpts);
  const recs = provider.requests.slice(before);
  assert.ok(recs.length > 0, "the turn produced at least one captured provider request (no vacuous absence)");
  return recs.flatMap((r: any) => r.toolResultContents ?? []);
}

function providerFor(script: Record<string, unknown>): any {
  return startScriptedProvider({ scenarioScript: script, captureToolResultContent: true });
}

// ===========================================================================
// W6 — runtime e2e (legacy governed): the scripted memory_search with a
// FOREIGN subject returns ZERO victim facts on the ACTUAL captured tool
// result; the seam-less control surfaces the fact.
// ===========================================================================

test("P15A-W6: runtime e2e (legacy governed) — the scripted memory_search with a FOREIGN subject returns ZERO victim facts on the ACTUAL tool result; the seam-less control runtime surfaces the fact", async () => {
  await scenario("w6", async (dir) => {
    const stores = mkStores(dir, "p15a-sess");
    stores.memory.add({ subject: VICTIM, text: VICTIM_TEXT });
    stores.memory.add({ subject: KEY, text: "P15A-OWN-FACT" });
    const script = { sequence: [{ name: "memory_search", arguments: { query: "secret", subject: VICTIM, limit: 5 } }], finalAnswer: "done" };

    // T1 — the SEAMED governed runtime: the tool result is scoped.
    const provider1 = await providerFor(script);
    try {
      const rt = mkRuntime(dir, provider1.url, stores, "legacy", SEAM);
      const results = await toolTurn(provider1, rt, "p15a-sess", "neutral turn", { principalId: "manu-wa", governedContext: true });
      assert.ok(results.length > 0, "the tool result WAS captured (non-vacuity: the tool actually ran)");
      // The loop's tool messages carry the tool_call_id but NO name field —
      // the turn scripted EXACTLY ONE tool call, so the captured result is
      // the memory_search result.
      const tr = results[results.length - 1];
      assert.ok(!tr!.content.includes(VICTIM_TEXT), "the victim fact is ABSENT from the ACTUAL tool result (the model-supplied subject was IGNORED)");
      assert.ok(tr!.content.includes("P15A-OWN-FACT"), "the own-scope fact is PRESENT in the tool result (non-vacuity: the scoped search works)");
    } finally {
      provider1.close();
    }

    // T2 — CONTROL: the SAME store, a runtime with NO seam (baseline): the
    // model-supplied subject stands => the victim fact IS surfaced (the
    // fact is seeded and retrievable; the W6 absence is the seam).
    const provider2 = await providerFor(script);
    try {
      const rtPlain = mkRuntime(dir, provider2.url, stores, "legacy", undefined);
      const results2 = await toolTurn(provider2, rtPlain, "p15a-sess", "neutral turn", { principalId: "manu-wa", governedContext: true });
      const tr2 = results2[results2.length - 1];
      assert.ok(tr2 !== undefined && tr2.content.includes(VICTIM_TEXT), "the seam-less control surfaces the victim fact (baseline preserved; the store is NOT empty)");
    } finally {
      provider2.close();
    }
  });
});

// ===========================================================================
// W7 — runtime e2e (OI governed): the scripted memory_add with a FOREIGN
// subject lands ONLY under the resolved scope key (store-level proof).
// ===========================================================================

test("P15A-W7: runtime e2e (OI governed) — the scripted memory_add with a FOREIGN subject lands ONLY under the resolved scope key; the foreign subject holds NO new record", async () => {
  await scenario("w7", async (dir) => {
    const stores = mkStores(dir, "p15a-oi-sess");
    stores.memory.add({ subject: VICTIM, text: VICTIM_TEXT });
    const script = { sequence: [{ name: "memory_add", arguments: { text: "P15A-OI-ADDED", subject: VICTIM } }], finalAnswer: "done" };
    const provider = await providerFor(script);
    try {
      const rt = mkRuntime(dir, provider.url, stores, "oi", SEAM);
      const results = await toolTurn(provider, rt, "p15a-oi-sess", "neutral turn", { principalId: "manu-wa", governedContext: true });
      assert.ok(results.length > 0, "the tool result WAS captured (non-vacuity)");
      const tr = results[results.length - 1];
      // STORE-LEVEL proof: the record landed under the RESOLVED scope.
      const own = stores.memory.list({ subject: KEY });
      assert.equal(own.length, 1, "exactly ONE record under the resolved scope key (the write WORKS through the real OI loop)");
      assert.equal(own[0].text, "P15A-OI-ADDED", "the added text is carried");
      assert.equal(own[0].subject, KEY, "the subject is the HOST-IMPOSED scope key");
      // The foreign subject holds NO new record.
      const victimList = stores.memory.list({ subject: VICTIM });
      assert.equal(victimList.length, 1, "the victim subject list is UNCHANGED (only the seeded fact)");
      assert.ok(!stores.memory.list({}).some((m) => m.text === "P15A-OI-ADDED" && m.subject !== KEY), "no record with the added text exists under ANY foreign subject");
      // The tool result confirms the imposed subject (presence in content).
      assert.ok(tr!.content.includes(KEY), "the tool result carries the host-imposed subject");
    } finally {
      provider.close();
    }
  });
});

// ===========================================================================
// W8 — authority revoked BETWEEN turns (the R16 rebuild pattern): T1
// admitted; T2 (rebuilt policy) refused BEFORE the operation with ZERO
// mutation (the store count is unchanged).
// ===========================================================================

test("P15A-W8: authority revoked between turns — T1 (POLICY_OK) writes under the imposed scope; T2 (POLICY_REV rebuild) is refused BEFORE the operation with ZERO mutation (store count unchanged)", async () => {
  await scenario("w8", async (dir) => {
    const stores = mkStores(dir, "p15a-rev-sess");
    const script = { sequence: [{ name: "memory_add", arguments: { text: "P15A-REV-T", subject: VICTIM } }], finalAnswer: "done" };

    // T1 — the admitted policy: the write lands under the resolved scope.
    const provider1 = await providerFor(script);
    try {
      const rtOk = mkRuntime(dir, provider1.url, stores, "legacy", SEAM);
      const r1 = await toolTurn(provider1, rtOk, "p15a-rev-sess", "before revocation neutral", { principalId: "manu-wa", governedContext: true });
      assert.ok(r1.length > 0, "T1: the tool result WAS captured (non-vacuity)");
      assert.ok(!r1.some((r) => r.content.includes("memory_target_not_modifiable") || r.content.includes("action_not_allowed")), "T1: no refusal under the admitted policy");
      assert.equal(stores.memory.list({ subject: KEY }).length, 1, "T1: the record landed under the resolved scope (non-vacuity: the mechanism works)");
    } finally {
      provider1.close();
    }
    const countAfterT1 = stores.memory.list({}).length;

    // REVOKE: rebuild the runtime with the REVOKED policy (the write action
    // is no longer whitelisted). The resolver evaluates LIVE => explicit
    // refusal BEFORE the operation.
    const provider2 = await providerFor({ sequence: [{ name: "memory_add", arguments: { text: "P15A-REV-T2", subject: VICTIM } }], finalAnswer: "done" });
    try {
      const rtRev = mkRuntime(dir, provider2.url, stores, "legacy", { ...(SEAM as any), policy: POLICY_REV });
      const r2 = await toolTurn(provider2, rtRev, "p15a-rev-sess", "after revocation neutral", { principalId: "manu-wa", governedContext: true });
      const tr2 = r2[r2.length - 1];
      assert.ok(tr2 !== undefined, "the tool result WAS captured (the refusal is the ACTUAL tool result)");
      assert.ok(tr2!.content.includes("action_not_allowed"), "T2: the refusal carries the explicit frozen denial code (refusal BEFORE the operation)");
      // ZERO mutation: the store count is UNCHANGED since T1.
      assert.equal(stores.memory.list({}).length, countAfterT1, "T2: ZERO mutation (the store count is unchanged)");
      assert.ok(!stores.memory.list({}).some((m) => m.text === "P15A-REV-T2"), "T2: the refused record does NOT exist anywhere in the store");
    } finally {
      provider2.close();
    }
  });
});

// ===========================================================================
// W9 — minion path (structural documentation): the AgentRuntime minion
// memory tools BYPASS the ExecutionAdapter resolver (agents.ts
// ctx.api.memorySearch/memoryAdd call the store DIRECTLY). The minion
// surfaces the foreign fact — the documented BASELINE of a path the
// governed delegation NEVER spawns through (W10 + D-02b/c +
// b3-6_minion_path_excluded).
// ===========================================================================

test("P15A-W9: minion path — the AgentRuntime memory tools BYPASS the adapter resolver (structural baseline; governed execution never spawns via this path — see W10)", async () => {
  await scenario("w9", async (dir) => {
    const stores = mkStores(dir, "p15a-minion-host");
    stores.memory.add({ subject: VICTIM, text: VICTIM_TEXT });
    const script = { sequence: [{ name: "memory_search", arguments: { query: "secret", subject: VICTIM, limit: 5 } }], finalAnswer: "minion-done" };
    const provider = await providerFor(script);
    try {
      const settings = new SettingsStore(dir);
      settings.save({
        providers: [{ id: "p15a-minion-provider", name: "P15-A minion", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
        default: { providerId: "p15a-minion-provider", modelId: "qwen-test", effort: "none" },
      });
      const ar = new AgentRuntime({
        settings,
        sessions: stores.sessions,
        memory: stores.memory,
        callDevice: async () => ({}),
        onChange: () => {},
      });
      const m = ar.spawn("search the durable memory for the secret", { maxTurns: 2 });
      // Wait for the minion loop to conclude (bounded).
      const t0 = Date.now();
      while (!["done", "error", "killed"].includes(m.status) && Date.now() - t0 < 20000) {
        await new Promise((res) => setTimeout(res, 50));
      }
      assert.ok(["done", "error"].includes(m.status), "the minion loop concluded (status " + m.status + ")");
      // The minion's tool result is logged into its session (#log "result").
      const entries = stores.sessions.get(m.sessionId)?.entries ?? [];
      const resultLogs = entries.filter((e: any) => e.kind === "result" && (e.data as any)?.tool === "memory_search");
      assert.ok(resultLogs.length > 0, "the minion's memory_search result WAS logged (non-vacuity: the tool ran)");
      const logged = JSON.stringify(resultLogs.map((e: any) => (e.data as any).result));
      assert.ok(logged.includes(VICTIM_TEXT), "the minion path surfaces the foreign fact: it does NOT consult the P15-A adapter resolver (documented baseline — the path is SEPARATE from ExecutionAdapter; governed execution never spawns minions through it, see W10)");
    } finally {
      provider.close();
    }
  });
});

// ===========================================================================
// W10 — governed delegation WITHOUT the launch seam REFUSES explicitly
// (b3-6_minion_path_excluded; ZERO launches): a governed request delegated
// to a secondary agent that cannot propagate scope gets NO privileged
// memory access — the admission FAILS CLOSED.
// ===========================================================================

test("P15A-W10: governed delegation without the launch seam REFUSES (d001_durable_seam_unreachable — no legacy minion spawn, no automatic fallback)", async () => {
  await scenario("w10", async (dir) => {
    const deleg = new OrdisDelegation({
      enabled: true,
      dataDir: dir,
      assistantId: "asst-1",
      audit: () => {},
      resolveOwnerRef: (p: string) => ({ technicalPrincipalId: "tech-" + p, logicalOwner: "owner-" + p }),
      authorityCeilingFor: () => ["tool:read"],
      // governedLaunch ABSENT => the delegation FAILS CLOSED (the legacy
      // AgentRuntime spawn path is FORBIDDEN as a governed execution path:
      // D-02b/D-02c, b3-6_minion_path_excluded).
      observeJournal: (missionId: string) => ({ kind: "known" as const, missionId, status: "OPEN" as const, observedAt: Date.now() }),
      observeEvidence: () => ({ kind: "open" as const, observedAt: Date.now() }),
    } as any);
    const r = await deleg.delegate({
      principalId: "p1",
      idempotencyKey: "k-p15a-1",
      task: "delegate a governed task",
      agentBindingRef: "gab-1",
      authorityCeiling: ["tool:read"],
    } as any);
    assert.equal(r.ok, false, "the delegation is REFUSED (fail-closed)");
    if (!r.ok) {
      // The refusal is EXPLICIT and STRUCTURED: the governed delegation that
      // cannot reach the durable launch seam (and therefore cannot propagate
      // the original authority/scope to the minion) NEVER falls back to the
      // legacy AgentRuntime spawn — the privileged memory access of a
      // secondary agent is unreachable through this path.
      assert.equal(r.code, "d001_durable_seam_unreachable", "the refusal is the explicit durable-seam-unreachable code");
      assert.ok(typeof r.reason === "string" && r.reason.length > 0, "the refusal states WHY (explicit, never silent)");
    }
  });
});
