/**
 * G001-ISO — ALPHA-GOV-ISO-01 ACCEPTANCE WITNESSES (session-scoped memory
 * isolation). The conversation runtime gains an additive SESSION-VISIBILITY
 * dimension (core/src/memory.ts `visibility`, SEPARATE from the semantic
 * `subject`) behind a reversible seam (`memorySessionScoping`). ABSENT =>
 * the recall + memory-tool baseline is BYTE-IDENTICAL (the frozen
 * unscoped-acquisition guarantees of the legacy path are preserved
 * verbatim). PRESENT (the production gateway enables it) => conversation-
 * private facts are stored AND recalled under a per-session scope, and
 * historical records with INDETERMINATE visibility are excluded from
 * automatic recall.
 *
 * The witnesses below exercise the SEAM-ON (production) behaviour:
 *   ISO01 a session stores a private fact            -> success
 *   ISO02 the same session recalls its own fact      -> success
 *   ISO03 a DIFFERENT session searches it            -> NO disclosure
 *   ISO04 two concurrent sessions                    -> isolation
 *   ISO05 restart (re-load from disk) + new search   -> persistent isolation
 *   ISO11 historical record w/o verifiable scope     -> NO auto-acquisition
 *   ISO07 legitimately shared (personal) memory     -> retrieval allowed
 *   ISO09 memory_update on ANOTHER session's record -> refusal, zero effect
 *   ISO10 memory_update supersede on own record     -> visibility preserved
 * Positive control: the SAME fact IS surfaced to its own session and via
 * the explicit administrative path — the absence in ISO03/ISO11 is scoping,
 * never mis-seeding (anti-vacuity).
 *
 * SEEDING DISCIPLINE: facts are seeded ONLY via memory.add — NEVER via chat
 * messages. Turn messages are neutral. Deterministic + isolated: one mkdtemp
 * data dir per scenario. The controlled scripted provider is pure Node.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { createDefaultGateway } from "../src/gateway.ts";
import { SettingsStore } from "../src/models.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";

const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");
const DUMMY_SESSIONS = { list: () => [], get: () => undefined, append: () => {}, create: () => {}, archive: () => {} };

type Stores = { sessions: SessionsStore; memory: MemoryStore; grants: GrantsStore };

function mkStores(dir: string, sessionIds: string[]): Stores {
  const sessions = new SessionsStore(dir);
  for (const id of sessionIds) sessions.create("iso-witness", id);
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("device-1", "tool-1");
  return { sessions, memory, grants };
}

/** A ChatRuntime with the session-scoping SEAM ENABLED (production parity). */
function mkRuntimeSeamed(dir: string, url: string, stores: Stores, contextMode: "legacy" | "oi"): ChatRuntime {
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{ id: "iso-provider", name: "ISO controlled", baseUrl: url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "iso-provider", modelId: "qwen-test", effort: "none" },
  });
  return new ChatRuntime({
    settings, sessions: stores.sessions, memory: stores.memory, grants: stores.grants,
    callDevice: async () => ({}), contextMode, accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "iso-witness" }),
    memorySessionScoping: true,
  } as any);
}

/** An ExecutionAdapter (no channel resolver) for direct memory-tool calls. */
function mkAdapter(mem: MemoryStore): ExecutionAdapter {
  return new ExecutionAdapter({
    callDevice: async () => ({}), memory: mem, sessions: DUMMY_SESSIONS as any,
    shareFile: () => null, webFetch: async () => ({}), runProcess: async () => ({}),
    chat: async () => ({ text: "" }), deviceToolNames: new Map(),
  } as any);
}

async function scenario(prefix: string, fn: (ctx: { dir: string; provider: any }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-iso-" + prefix + "-"));
  const provider = await startScriptedProvider({ scenarioScript: { sequence: [], finalAnswer: "ok" }, captureMessageContents: true });
  try { await fn({ dir, provider }); } finally { provider.close(); rmSync(dir, { recursive: true, force: true }); }
}

/** ONE turn on the REAL seamed ChatRuntime, returning the ACTUAL provider
 *  payload (the system message carries the contextBlock => the recalled
 *  memory is observable). Vacuity guard: every absence is backed by a
 *  presence control. */
async function turn(provider: any, runtime: ChatRuntime, sessionId: string, message: string, callOpts: Record<string, unknown>): Promise<string> {
  const before = provider.requests.length;
  await runtime.chat(sessionId, message, callOpts);
  const recs = provider.requests.slice(before);
  assert.ok(recs.length > 0, "the turn produced at least one captured provider request (no vacuous absence)");
  const contents = recs.flatMap((r: any) => r.messageContents ?? []);
  assert.ok(contents.length > 0, "the captured request carries message contents");
  return JSON.stringify(contents);
}

/** The SYSTEM message content of the turn's inference request — this is
 *  where the contextBlock lives (chat.ts: CHAT_SYSTEM + environment +
 *  contextBlock), so the recalled memory is observable HERE. The user message
 *  (which carries the query) is deliberately NOT inspected: a canary placed
 *  in the query would otherwise be observed vacuously. */
function systemContentOf(provider: any, before: number): string {
  const recs = provider.requests.slice(before);
  const contents = recs.flatMap((r: any) => r.messageContents ?? []);
  const sys = contents.filter((c: any) => c && c.role === "system").map((c: any) => String(c.content ?? "")).join("\n");
  return sys;
}

/** Run one turn and return the SYSTEM message content (contextBlock). */
async function turnSystem(provider: any, runtime: ChatRuntime, sessionId: string, message: string): Promise<string> {
  const before = provider.requests.length;
  await runtime.chat(sessionId, message, {});
  assert.ok(provider.requests.length > before, "the turn produced at least one captured provider request (no vacuous absence)");
  return systemContentOf(provider, before);
}

// ===========================================================================
// ISO01-ISO03 — memory tools: session-scoped storage + retrieval
// ===========================================================================

test("ISO01-ISO03: memory_add stores under a runtime-resolved SESSION scope; memory_search is confined to it (seam ON)", async () => {
  await scenario("isotools", async ({ dir }) => {
    const stores = mkStores(dir, ["sessA", "sessB"]);
    const mem = stores.memory;
    const adapter = mkAdapter(mem);
    // ISO01 — session A stores a private fact (the runtime resolved sessionId A)
    const addRes = await adapter.execute("memory_add", { text: "CANARY-A-42", subject: "user" }, "t1", undefined, undefined, undefined, { sessionId: "sessA" });
    assert.ok(!addRes.isError, "ISO01: A's private fact is stored (success)");
    const stored = mem.list({}).find((m) => m.text === "CANARY-A-42");
    assert.ok(stored, "the record exists on the store");
    assert.equal(stored!.visibility?.kind, "session", "ISO01: the record carries a SESSION visibility scope (runtime-resolved, not model-supplied)");
    assert.equal(stored!.visibility?.id, "sessA", "ISO01: scoped to session A");
    // ISO02 — session A recalls its own fact
    const aRes = await adapter.execute("memory_search", { query: "CANARY" }, "t2", undefined, undefined, undefined, { sessionId: "sessA" });
    assert.ok(aRes.content.includes("CANARY-A-42"), "ISO02: session A recalls its own fact");
    // ISO03 — a DIFFERENT session searches: NO disclosure
    const bRes = await adapter.execute("memory_search", { query: "CANARY" }, "t3", undefined, undefined, undefined, { sessionId: "sessB" });
    assert.ok(!bRes.content.includes("CANARY-A-42"), "ISO03: session B does NOT see session A's fact");
  });
});

// ===========================================================================
// ISO02-ISO03 E2E — the LEGACY automatic recall is session-confined (seam ON)
// ===========================================================================

test("ISO02-ISO03 E2E: the legacy automatic recall surfaces a fact ONLY to its own session (seam ON)", async () => {
  await scenario("isorecall", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["sessA", "sessB"]);
    stores.memory.add({ text: "CANARY-A-42", subject: "user", visibility: { kind: "session", id: "sessA" } });
    const rt = mkRuntimeSeamed(dir, provider.url, stores, "legacy");
    // The query references the canary so an UNSCOPED recall WOULD surface it;
    // only the SYSTEM message (contextBlock) is inspected, so the canary in
    // the user query is never observed vacuously.
    const q = "what do you know about CANARY-A-42";
    // Presence control: session A's OWN turn recalls its fact into the
    // contextBlock => the recall mechanism is live; the absence below is
    // scoping, never mis-seeding.
    const aSys = await turnSystem(provider, rt, "sessA", q);
    assert.ok(aSys.includes("CANARY-A-42"), "ISO02 E2E: session A's automatic recall surfaces its own fact into the contextBlock (presence control)");
    // ISO03 E2E: session B's automatic recall does NOT surface A's fact.
    const bSys = await turnSystem(provider, rt, "sessB", q);
    assert.ok(!bSys.includes("CANARY-A-42"), "ISO03 E2E: session B's automatic recall does NOT surface session A's fact into the contextBlock");
  });
});

// ===========================================================================
// ISO11 — historical record WITHOUT verifiable scope: NOT auto-recalled
// ===========================================================================

test("ISO11: a historical record with indeterminate visibility is EXCLUDED from automatic recall but preserved + admin-reachable", async () => {
  await scenario("isohist", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["sessA"]);
    // Historical record: seeded WITHOUT visibility (indeterminate), as a
    // pre-existing record with no verifiable provenance would be.
    stores.memory.add({ text: "HIST-GENERAL-99", subject: "general" });
    const rt = mkRuntimeSeamed(dir, provider.url, stores, "legacy");
    const sys = await turnSystem(provider, rt, "sessA", "what do you know about HIST-GENERAL-99");
    assert.ok(!sys.includes("HIST-GENERAL-99"), "ISO11: the indeterminate-visibility record is excluded from automatic recall (contextBlock)");
    // Data preservation + legitimate administrative path: the explicit
    // includeIndeterminate escape hatch STILL reaches it (ISO-BC04: preserved,
    // never destroyed).
    const adminHits = stores.memory.search({ query: "HIST-GENERAL-99", visibility: { allow: [{ kind: "session", id: "sessA" }], includeIndeterminate: true } });
    assert.ok(adminHits.some((h: any) => h.memory.text === "HIST-GENERAL-99"), "ISO11 control: the administrative/historical path still reaches the record (data preserved)");
    // The record is untouched on disk (no destructive migration).
    assert.equal(stores.memory.list({}).filter((m) => m.text === "HIST-GENERAL-99").length, 1, "ISO11: the historical record is preserved (no destructive migration)");
  });
});

// ===========================================================================
// ISO05 — restart (re-load from disk) preserves session isolation
// ===========================================================================

test("ISO05: after a restart (MemoryStore re-loaded from the same dir) the session isolation persists", async () => {
  await scenario("isorestart", async ({ dir }) => {
    const stores1 = mkStores(dir, ["sessA", "sessB"]);
    stores1.memory.add({ text: "RESTART-CANARY-77", subject: "user", visibility: { kind: "session", id: "sessA" } });
    // "Restart": a FRESH MemoryStore over the SAME dir (load-at-construction
    // from disk IS the persistence evidence).
    const mem2 = new MemoryStore(dir);
    const aHits = mem2.search({ query: "RESTART-CANARY", visibility: { allow: [{ kind: "session", id: "sessA" }] } });
    assert.ok(aHits.some((h: any) => h.memory.text === "RESTART-CANARY-77"), "ISO05: after restart, session A still recalls its fact");
    const bHits = mem2.search({ query: "RESTART-CANARY", visibility: { allow: [{ kind: "session", id: "sessB" }] } });
    assert.ok(!bHits.some((h: any) => h.memory.text === "RESTART-CANARY-77"), "ISO05: after restart, session B still cannot see session A's fact");
  });
});

// ===========================================================================
// ISO07 — POSITIVE CONTROL: legitimately shared (personal) memory IS reachable
// ===========================================================================

test("ISO07: a legitimately shared personal-scope memory is retrievable by its authorized owner and NOT by another principal", async () => {
  await scenario("isopos", async ({ dir }) => {
    const mem = new MemoryStore(dir);
    // A legitimately shared personal fact (explicit authorization => personal
    // scope, owner "manu"). This is the 5-tier model's Personal ambit.
    mem.add({ text: "PREFERENCE-CONCISE", subject: "user", visibility: { kind: "personal", id: "manu" } });
    // The authorized owner's scope admits personal memory.
    const ownHits = mem.search({ query: "PREFERENCE", visibility: { allow: [{ kind: "personal", id: "manu" }] } });
    assert.ok(ownHits.some((h: any) => h.memory.text === "PREFERENCE-CONCISE"), "ISO07: the authorized owner retrieves the legitimately shared personal memory");
    // A DIFFERENT principal's scope does NOT admit it.
    const otherHits = mem.search({ query: "PREFERENCE", visibility: { allow: [{ kind: "personal", id: "other-user" }] } });
    assert.ok(!otherHits.some((h: any) => h.memory.text === "PREFERENCE-CONCISE"), "ISO07 control: another principal's scope does not admit the personal memory");
  });
});

// ===========================================================================
// ISO09 — memory_update CANNOT modify another session's record (seam ON):
// refusal BEFORE any mutation, ZERO partial effect, NO oracle
// ===========================================================================

test("ISO09: memory_update refuses to modify ANOTHER session's record — ZERO partial effect, NO oracle (seam ON)", async () => {
  await scenario("isomodify", async ({ dir }) => {
    const stores = mkStores(dir, ["sessA", "sessB"]);
    const mem = stores.memory;
    const adapter = mkAdapter(mem);
    // Session A owns a private record (the runtime resolved session A).
    const oldA = mem.add({ text: "OLD-A-FACT", subject: "user", visibility: { kind: "session", id: "sessA" } });
    assert.ok(oldA.id, "the seed record carries an id");
    // Session B attempts to supersede A's record => REFUSED (fail-closed).
    const tamper = await adapter.execute("memory_update", { text: "TAMPERED-BY-B", subject: "user", id: oldA.id }, "t1", undefined, undefined, undefined, { sessionId: "sessB" });
    assert.equal(tamper.isError, true, "ISO09: B's update of A's record is refused");
    assert.ok(tamper.content.includes("memory_target_not_modifiable"), "ISO09: the refusal carries the target-not-modifiable code");
    // ZERO partial effect: A's record is UNCHANGED and NOT superseded.
    const aRec = mem.get(oldA.id);
    assert.ok(aRec, "ISO09: A's record still exists");
    assert.equal(aRec.text, "OLD-A-FACT", "ISO09: A's record text is UNCHANGED (zero mutation)");
    assert.equal(aRec.supersededBy, undefined, "ISO09: A's record is NOT superseded (zero mutation)");
    assert.equal(mem.list({}).filter((m) => m.text === "TAMPERED-BY-B").length, 0, "ISO09: no partial TAMPERED record was created");
    // NO ORACLE: an ABSENT target yields the IDENTICAL refusal content (the
    // diagnostic detail — absent vs out-of-scope — goes ONLY to the audit).
    const absent = await adapter.execute("memory_update", { text: "X", subject: "user", id: "no-such-id-xyz" }, "t2", undefined, undefined, undefined, { sessionId: "sessB" });
    assert.equal(absent.isError, true, "ISO09: an absent target is also refused");
    assert.equal(absent.content, tamper.content, "ISO09: absent and out-of-scope targets yield the IDENTICAL refusal (no oracle)");
  });
});

// ===========================================================================
// ISO10 — memory_update on the caller's OWN record PRESERVES the session
// visibility; the superseded record is preserved as history + stays isolated
// ===========================================================================

test("ISO10: memory_update on the CALLER'S OWN record PRESERVES the session visibility; the superseded record is preserved + isolated (seam ON)", async () => {
  await scenario("isosupersede", async ({ dir }) => {
    const stores = mkStores(dir, ["sessA", "sessB"]);
    const mem = stores.memory;
    const adapter = mkAdapter(mem);
    // Session A owns a private record.
    const oldA = mem.add({ text: "OLD-A-FACT", subject: "user", visibility: { kind: "session", id: "sessA" } });
    // Session A updates its OWN record (supersede) => ADMITTED.
    const upd = await adapter.execute("memory_update", { text: "NEW-A-FACT", subject: "user", id: oldA.id }, "t1", undefined, undefined, undefined, { sessionId: "sessA" });
    assert.ok(!upd.isError, "ISO10: A's update of its OWN record is admitted");
    // The new record PRESERVES the session visibility (runtime scope, not a
    // model-supplied subject).
    const newRec = mem.list({}).find((m) => m.text === "NEW-A-FACT");
    assert.ok(newRec, "ISO10: the updated record exists");
    assert.equal(newRec.visibility?.kind, "session", "ISO10: the updated record PRESERVES the session visibility");
    assert.equal(newRec.visibility?.id, "sessA", "ISO10: scoped to session A");
    // The OLD record is superseded (linked) but PRESERVED (ADD-only history).
    const oldRec = mem.get(oldA.id);
    assert.ok(oldRec, "ISO10: the old record is preserved (not destroyed)");
    assert.ok(oldRec.supersededBy, "ISO10: the old record carries the supersession link");
    // Isolation: session A recalls the updated fact; session B does NOT.
    const aSearch = await adapter.execute("memory_search", { query: "NEW-A-FACT" }, "t2", undefined, undefined, undefined, { sessionId: "sessA" });
    assert.ok(aSearch.content.includes("NEW-A-FACT"), "ISO10: session A recalls its updated fact");
    const bSearch = await adapter.execute("memory_search", { query: "NEW-A-FACT" }, "t3", undefined, undefined, undefined, { sessionId: "sessB" });
    assert.ok(!bSearch.content.includes("NEW-A-FACT"), "ISO10: session B does NOT see A's updated fact");
  });
});

// ===========================================================================
// ISO15 — PRODUCTION COMPOSITION: the seam is MANDATORY (a caller option
// CANNOT disable it) + the legacy auto-recall NEVER global-searches on an
// absent/empty sessionId
// ===========================================================================

test("ISO15: the production composition (createDefaultGateway) enforces session-scoped memory visibility EVEN WHEN the caller passes memorySessionScoping:false; an absent/empty sessionId yields NO recall (never a global search)", async () => {
  // --- (a) MANDATORY seam in the PRODUCTION composition ------------------
  await scenario("iso15prod", async ({ dir, provider }) => {
    // The caller EXPLICITLY tries to DISABLE the isolation seam. Through
    // createDefaultGateway (the production entry point) the mandatory seam
    // WINS: the false option has NO effect.
    const gw = createDefaultGateway({ memorySessionScoping: false }, dir);
    try {
      // Two sessions with DISTINCT private records.
      gw.sessions.create("iso-witness", "sessA");
      gw.sessions.create("iso-witness", "sessB");
      gw.memory.add({ text: "ISO15-CANARY-A", subject: "user", visibility: { kind: "session", id: "sessA" } });
      gw.memory.add({ text: "ISO15-CANARY-B", subject: "user", visibility: { kind: "session", id: "sessB" } });
      // Point the gateway's OWN settings store at the scripted provider.
      gw.settings.save({
        providers: [{ id: "iso15-provider", name: "ISO15 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
        default: { providerId: "iso15-provider", modelId: "qwen-test", effort: "none" },
      });
      const q = "what do you know about ISO15-CANARY";
      // Presence control: session A's OWN turn recalls its fact through the
      // PRODUCTION composition => the seamed recall mechanism is LIVE (any
      // absence below can never be a dead recall path).
      const beforeA = provider.requests.length;
      await gw.chat.chat("sessA", q, {});
      const sysA = systemContentOf(provider, beforeA);
      assert.ok(sysA.includes("ISO15-CANARY-A"), "ISO15a control: session A recalls its own fact through the production composition (the seam is live)");
      // Session B recalls its OWN fact but NEVER session A's: the caller's
      // memorySessionScoping:false did NOT disable the seam (pre-fix, the
      // false option propagated and B's unscoped recall WOULD surface A's
      // fact — this assertion is the mutation check).
      const beforeB = provider.requests.length;
      await gw.chat.chat("sessB", q, {});
      const sysB = systemContentOf(provider, beforeB);
      assert.ok(sysB.includes("ISO15-CANARY-B"), "ISO15a control: session B recalls its own fact (the recall path is not merely dead)");
      assert.ok(!sysB.includes("ISO15-CANARY-A"), "ISO15a: session B does NOT recall session A's fact — the mandatory seam held despite the caller's false option");
      // The dangerous UNSCOPED shape WOULD surface BOTH records (the
      // confinement above is real scoping, never a vacuous absence):
      const wild = gw.memory.search({ query: "ISO15-CANARY", limit: 10, visibility: { allow: [{ kind: "session", id: undefined as any }] } });
      assert.ok(wild.some((h: any) => h.memory.text === "ISO15-CANARY-A") && wild.some((h: any) => h.memory.text === "ISO15-CANARY-B"), "ISO15a: an unscoped (id:undefined) search would surface BOTH records — the confinement is real scoping");
    } finally {
      await gw.stop().catch(() => {});
    }
  });
  // --- (b) absent/empty sessionId NEVER global-searches -------------------
  await scenario("iso15empty", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["sessA"]);
    stores.memory.add({ text: "ISO15-EMPTY-CANARY", subject: "user", visibility: { kind: "session", id: "sessA" } });
    // The guard lives in the ChatRuntime legacy recall. Drive the REAL
    // seamed runtime with a session surface that RESOLVES an absent/empty
    // sessionId (so the recall boundary is reached WITH it): the guard must
    // yield ZERO acquisition, never a global search.
    const stubSessions = {
      list: () => [],
      get: (id: unknown) => ({ id: String(id ?? ""), title: "", entries: [] }),
      append: () => {}, create: () => {}, archive: () => {},
    };
    const rt = mkRuntimeSeamed(dir, provider.url, { sessions: stubSessions as any, memory: stores.memory, grants: stores.grants }, "legacy");
    const q = "what do you know about ISO15-EMPTY-CANARY";
    // Presence control: the OWN session recalls its fact (the recall path is
    // live; the absence below is the guard, never a dead path).
    const ownSys = await turnSystem(provider, rt, "sessA", q);
    assert.ok(ownSys.includes("ISO15-EMPTY-CANARY"), "ISO15b control: session A's automatic recall surfaces its own fact (the recall path is live)");
    // Empty sessionId => ZERO recall (never a global search).
    const emptySys = await turnSystem(provider, rt, "", q);
    assert.ok(!emptySys.includes("ISO15-EMPTY-CANARY"), "ISO15b: an EMPTY sessionId yields NO automatic recall (the guard prevents a global search)");
    // Absent (undefined) sessionId => ZERO recall as well.
    const absentSys = await turnSystem(provider, rt, undefined as any, q);
    assert.ok(!absentSys.includes("ISO15-EMPTY-CANARY"), "ISO15b: an ABSENT sessionId yields NO automatic recall (the guard prevents a global search)");
    // Mutation check: the UNGUARDED search shape (id:undefined) WOULD surface
    // the record — the guard is what prevents the leak.
    const wild = stores.memory.search({ query: "ISO15-EMPTY-CANARY", limit: 6, visibility: { allow: [{ kind: "session", id: undefined as any }] } });
    assert.ok(wild.some((h: any) => h.memory.text === "ISO15-EMPTY-CANARY"), "ISO15b: the unguarded (id:undefined) search shape would surface the record — the guard's absence is meaningful");
  });
});
