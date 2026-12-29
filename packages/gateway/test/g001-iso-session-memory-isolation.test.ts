/**
 * G001-ISO — ALPHA-GOV-ISO-01 ACCEPTANCE WITNESSES (session-scoped memory
 * isolation) + ISO-BC10 EVIDENCE COVERAGE. The conversation runtime gains an
 * additive SESSION-VISIBILITY dimension (core/src/memory.ts `visibility`,
 * SEPARATE from the semantic `subject`) behind a reversible seam
 * (`memorySessionScoping`). ABSENT => the recall + memory-tool baseline is
 * BYTE-IDENTICAL (the frozen unscoped-acquisition guarantees of the legacy
 * path are preserved verbatim). PRESENT (the production gateway enables it
 * mandatorily) => conversation-private facts are stored AND recalled under a
 * per-session scope, and historical records with INDETERMINATE visibility are
 * excluded from automatic recall.
 *
 * ================= ISO-BC10 PER-WITNESS EVIDENCE TABLE ====================
 * ISO01..ISO15 framework -> concrete witness(es) + what each
 * proves. Every witness drives the REAL MemoryStore / ExecutionAdapter
 * memory tools / ChatRuntime / gateway-RPC surface and carries a POSITIVE
 * CONTROL plus a mutation/negative control (anti-vacuity discipline).
 *
 *  ISO01  session-scoped STORE: memory_add stores under the runtime-resolved
 *         SESSION scope (never a model-supplied subject)
 *         -> "ISO01-ISO03" (visibility kind/id assertions) -> COVERED
 *  ISO02  the OWNING session recalls its own fact
 *         -> "ISO01-ISO03" + "ISO02-ISO03 E2E" (automatic-recall presence
 *         control) -> COVERED
 *  ISO03  a DIFFERENT session gets NO disclosure
 *         -> "ISO01-ISO03" + "ISO02-ISO03 E2E"; the governed path adds
 *         ISO17, the legacy path adds ISO18 -> COVERED
 *  ISO04  CONCURRENCY: two concurrent sessions operating on memory at the
 *         same time never cross-leak; every concurrent write lands under its
 *         OWN runtime-resolved scope
 *         -> "ISO04" (Promise.all interleaving over the real adapter path:
 *         concurrent adds + concurrent reads while peer writes are in
 *         flight; controls: every own fact recalled, zero peer facts, and
 *         an unscoped search would surface BOTH sets) -> COVERED (ISO-BC10)
 *  ISO05  RESTART: isolation persists across a restart
 *         -> "ISO05" (ISO-BC10 STRENGTHENED: a FULL gateway restart — a NEW
 *         Gateway re-created over the SAME dataDir, so fresh SessionsStore +
 *         MemoryStore + ChatRuntime load from disk; the records written
 *         through the REAL add path survive AND stay confined, proven via
 *         the restarted runtime's automatic recall + an unscoped-search
 *         mutation control). Boundary covered: in-process sequential gateway
 *         restart over the same dataDir (the repo's established restart
 *         witness pattern) — every persistence layer the product owns
 *         (sessions, memory records, settings) is re-loaded from disk.
 *         -> COVERED (ISO-BC10)
 *  ISO06  FOREIGN SCOPE: a record whose visibility scope was NEVER granted
 *         to the caller -> COVERED-BY (no separate witness: the
 *         scope-mismatch refusal is ONE shared allow-list code path in
 *         MemoryStore.search/list, witnessed per visibility KIND — session:
 *         ISO01-03/17/18; personal: ISO07/16/19; project: ISO13 + ISO12-I;
 *         indeterminate: ISO11 — and at the RPC surface by ISO12-B (admin
 *         private memory not disclosed to a device), ISO16 (foreign principal
 *         zoe), ISO13 (foreign project scope) and ISO19 (scope removal =
 *         authorization revocation)) -> COVERED-BY
 *  ISO07  legitimately shared (personal) memory IS retrievable by its
 *         authorized owner -> "ISO07" + ISO16 (cross-conversation
 *         continuity) + ISO19 (full product chain) -> COVERED
 *  ISO08  another principal is excluded -> ISO16 (foreign principal zoe) +
 *         ISO07 (another principal's scope does not admit) -> COVERED
 *  ISO09  memory_update on ANOTHER session's record: refusal BEFORE any
 *         mutation, ZERO partial effect, NO oracle -> "ISO09" -> COVERED
 *  ISO10  memory_update on the CALLER'S OWN record PRESERVES the session
 *         visibility; the superseded record is preserved + isolated ->
 *         "ISO10" -> COVERED
 *  ISO11  historical record with INDETERMINATE visibility: EXCLUDED from
 *         automatic recall, preserved on disk, reachable via the explicit
 *         administrative path -> "ISO11" -> COVERED
 *  ISO12-A..L  the RPC memory-access surfaces: global memory visibility is
 *         reserved to the administrative authority; a device's access is
 *         confined to its host-derived authorized scope; an unverifiable
 *         caller gets prudent refusals; revocation is effective over an
 *         already-open connection; incomplete resolver scopes are never
 *         wildcards; write destinations are order-independent and ambiguous
 *         destinations refused; supersede preserves visibility
 *         -> g001-iso12-rpc-memory-access.test.ts -> COVERED
 *  ISO13  PROJECT-scope isolation -> "ISO13" (ISO-BC10 dedicated witness:
 *         the REAL device RPC surface with host-wired project scopes — the
 *         correctly-scoped device reads its OWN project record (positive);
 *         a device of ANOTHER project and a device with an INCOMPLETE
 *         (id-less) project scope read NOTHING and cannot write (negative);
 *         the administrative authority still reaches the record
 *         (anti-vacuity)). The RPC-level incomplete-scope VALIDATION is
 *         additionally witnessed by ISO12-I — the suite location of the
 *         project-scope logic (two project-scoped records seeded via
 *         correctly-scoped devices; an id-less project scope matches NO
 *         project record; no cross-project wildcard leak) -> COVERED (ISO-BC10)
 *  ISO14  REVOCATION: record revocation (memory.forget) + authorization
 *         revocation (host-wired scope removal) both honored, the record
 *         preserved ADD-only -> ISO19 (+ ISO12-H: revocation effective over
 *         an already-open connection) -> COVERED
 *  ISO15  DISTRIBUTED PRODUCT composition: createDefaultGateway enforces
 *         session-scoped visibility EVEN WHEN the caller passes
 *         memorySessionScoping:false; an absent/empty sessionId yields NO
 *         recall (never a global search) -> "ISO15" (a + b) -> COVERED
 *
 *  Seam reversibility: ISO20 (seam ABSENT => the pre-fix governed
 *  subject-only baseline stands VERBATIM). ISO16-ISO19 extend the coverage
 *  above the ISO01..ISO15 frame (governed continuity, session
 *  confidentiality, dimension composition, full product chain).
 *  Positive control: the SAME fact IS surfaced to its own session and via
 *  the explicit administrative path — the absence in ISO03/ISO11/ISO13/ISO17
 *  is scoping, never mis-seeding (anti-vacuity).
 *
 * =============== DENOMINATOR RECONCILIATION (ISO-BC10) ====================
 * scripts/g001-test-manifest.json holds 289 suites. `--category all`
 * resolves to the manifest defaultCategories (unit, integration, fault,
 * benchmark, e2e) and EXCLUDES the single `live`-category suite
 * (`live-smoke`, which requires a real model/environment): the cumulative
 * denominator is therefore 288 = 289 − 1 live. ISO-BC10 adds NO manifest
 * suite — the new witnesses live INSIDE the existing
 * `g001-iso-session-memory-isolation` suite file (manifest stays at 289).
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
import { WebSocket } from "ws";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { buildShadowSnapshot } from "../src/core/shadow.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";
import { memoryScopeKey } from "../src/core/channel-authority-p14.ts";

const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");
const DUMMY_SESSIONS = { list: () => [], get: () => undefined, append: () => {}, create: () => {}, archive: () => {} };

/** Dynamic port counter for the ISO05 restart / ISO13 gateway witnesses.
 *  OI_TEST_PORT is allocated by the runner; the fallback keeps standalone
 *  node --test runs safe (the same pattern as the RPC suite port base). */
const isoGwPorts = { n: Number(process.env.OI_TEST_PORT || process.env.OI_TEST_PORT_BASE || 19451) || 19451 };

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
// ISO04 — CONCURRENCY: two concurrent sessions operating on memory at the
// same time never cross-leak; every concurrent write lands under its OWN
// runtime-resolved session scope (Promise.all interleaving over the REAL
// memory-tool path + MemoryStore)
// ===========================================================================

test("ISO04: two CONCURRENT sessions operating on memory simultaneously never cross-leak — every concurrent write lands under its OWN runtime-resolved session scope (real memory-tool path)", async () => {
  await scenario("isoconc", async ({ dir }) => {
    const stores = mkStores(dir, ["sessA", "sessB"]);
    const mem = stores.memory;
    const adapter = mkAdapter(mem);
    const N = 25;
    // Phase 1 — CONCURRENT WRITES: both sessions add simultaneously. Every
    // add is an independent awaited call over the REAL adapter path; the
    // runtime resolves each call's SESSION scope at execution time.
    const writes: Array<Promise<any>> = [];
    for (let i = 0; i < N; i++) {
      writes.push(adapter.execute("memory_add", { text: `CONC-A-${i}`, subject: "user" }, `wa${i}`, undefined, undefined, undefined, { sessionId: "sessA" }));
      writes.push(adapter.execute("memory_add", { text: `CONC-B-${i}`, subject: "user" }, `wb${i}`, undefined, undefined, undefined, { sessionId: "sessB" }));
    }
    const writeResults = await Promise.all(writes);
    assert.ok(writeResults.every((r) => !r.isError), "ISO04: every concurrent add succeeds (no lost update under interleaving)");
    // Phase 2 — CONCURRENT READS WHILE MORE WRITES ARE IN FLIGHT: each
    // session searches while the peer session keeps writing.
    const late: Array<Promise<any>> = [];
    for (let i = 0; i < 5; i++) {
      late.push(adapter.execute("memory_add", { text: `CONC-A-LATE-${i}`, subject: "user" }, `la${i}`, undefined, undefined, undefined, { sessionId: "sessA" }));
      late.push(adapter.execute("memory_add", { text: `CONC-B-LATE-${i}`, subject: "user" }, `lb${i}`, undefined, undefined, undefined, { sessionId: "sessB" }));
    }
    const [aRes, bRes] = await Promise.all([
      adapter.execute("memory_search", { query: "CONC", limit: 200 }, "ra", undefined, undefined, undefined, { sessionId: "sessA" }),
      adapter.execute("memory_search", { query: "CONC", limit: 200 }, "rb", undefined, undefined, undefined, { sessionId: "sessB" }),
      Promise.all(late),
    ]);
    // Await the late writes, then assert the DETERMINISTIC final state.
    await Promise.all(late);
    // Cross-leak confinement under interleaving (the core ISO04 property).
    assert.ok(!aRes.content.includes("CONC-B-"), "ISO04: session A's concurrent search never surfaces ANY session B fact");
    assert.ok(!bRes.content.includes("CONC-A-"), "ISO04: session B's concurrent search never surfaces ANY session A fact");
    // Positive control (per-session, deterministic phase-1 facts): the
    // concurrent searches are NOT vacuously empty — every OWN fact IS there.
    for (let i = 0; i < N; i++) {
      assert.ok(aRes.content.includes(`CONC-A-${i}`), `ISO04 control: session A's concurrent search carries its own fact ${i}`);
      assert.ok(bRes.content.includes(`CONC-B-${i}`), `ISO04 control: session B's concurrent search carries its own fact ${i}`);
    }
    // Scope integrity under concurrency: EVERY concurrently written record
    // landed under its OWN runtime-resolved session scope (no interleaving
    // mix-up, no scope loss).
    const recs = mem.list({}).filter((m) => m.text.startsWith("CONC-"));
    assert.equal(recs.length, 2 * (N + 5), "ISO04: every concurrent write persisted (no lost record)");
    for (const r of recs) {
      assert.equal(r.visibility?.kind, "session", `ISO04: the record ${r.text} carries a session visibility scope`);
      assert.equal(r.visibility?.id, r.text.startsWith("CONC-A") ? "sessA" : "sessB", `ISO04: the record ${r.text} landed under its OWN session scope`);
    }
    // Final deterministic views AFTER all writes settled: each session sees
    // ALL of its own facts (phase 1 + late) and ZERO of the peer's.
    const [aFinal, bFinal] = await Promise.all([
      adapter.execute("memory_search", { query: "CONC", limit: 200 }, "rf-a", undefined, undefined, undefined, { sessionId: "sessA" }),
      adapter.execute("memory_search", { query: "CONC", limit: 200 }, "rf-b", undefined, undefined, undefined, { sessionId: "sessB" }),
    ]);
    for (let i = 0; i < N + 5; i++) {
      const tagA = i < N ? `CONC-A-${i}` : `CONC-A-LATE-${i - N}`;
      const tagB = i < N ? `CONC-B-${i}` : `CONC-B-LATE-${i - N}`;
      assert.ok(aFinal.content.includes(tagA), `ISO04 control: after settling, session A's view carries its own ${tagA}`);
      assert.ok(!aFinal.content.includes(tagB), "ISO04: after settling, session A's view carries NO peer fact");
      assert.ok(bFinal.content.includes(tagB), `ISO04 control: after settling, session B's view carries its own ${tagB}`);
      assert.ok(!bFinal.content.includes(tagA), "ISO04: after settling, session B's view carries NO peer fact");
    }
    // MUTATION CONTROL (anti-vacuity): an UNSCOPED search over the SAME
    // store would surface BOTH sets — the confinement above is real
    // scoping, never a mis-seed, a dead store or an always-empty search.
    const wild = mem.search({ query: "CONC", limit: 200 });
    assert.ok(wild.some((h: any) => h.memory.text.startsWith("CONC-A-")) && wild.some((h: any) => h.memory.text.startsWith("CONC-B-")), "ISO04: an unscoped search would surface BOTH sessions' facts — the confinement is real scoping");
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
// ISO05 — RESTART: a FULL gateway restart (a NEW Gateway over the SAME
// dataDir) preserves session isolation. Boundary covered: in-process
// sequential gateway restart over the same dataDir (the repo's established
// restart witness pattern) — every persistence layer the product owns
// (sessions, memory records, settings) is re-loaded from disk by the fresh
// gateway; the records were written through the REAL add path BEFORE the
// restart.
// ===========================================================================

test("ISO05: after a FULL restart (a NEW gateway re-created over the SAME dataDir) the session isolation persists — records written through the REAL add path survive AND stay confined across the restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-iso05-restart-"));
  const provider = await startScriptedProvider({ scenarioScript: { sequence: [], finalAnswer: "ok" }, captureMessageContents: true });
  try {
    const q = "what do you know about ISO05-RESTART";
    // --- PRE-RESTART: the first gateway + the REAL add-path writes --------
    const gw1 = createDefaultGateway({ port: ++isoGwPorts.n, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" } as any, dir);
    try {
      await gw1.start();
      gw1.sessions.create("iso-witness", "restartA");
      gw1.sessions.create("iso-witness", "restartB");
      gw1.settings.save({
        providers: [{ id: "iso05-provider", name: "ISO05 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
        default: { providerId: "iso05-provider", modelId: "qwen-test", effort: "none" },
      });
      // The writes ride the REAL memory-tool add path (runtime-resolved
      // SESSION visibility — never a model-supplied subject).
      const adapter = mkAdapter(gw1.memory);
      const addA = await adapter.execute("memory_add", { text: "ISO05-RESTART-88", subject: "user" }, "t1", undefined, undefined, undefined, { sessionId: "restartA" });
      assert.ok(!addA.isError, "ISO05: the pre-restart write through the real add path succeeds (A)");
      const addB = await adapter.execute("memory_add", { text: "ISO05-RESTART-99", subject: "user" }, "t2", undefined, undefined, undefined, { sessionId: "restartB" });
      assert.ok(!addB.isError, "ISO05: the pre-restart write through the real add path succeeds (B)");
      const storedA = gw1.memory.list({}).find((m) => m.text === "ISO05-RESTART-88");
      assert.equal(storedA?.visibility?.kind, "session", "ISO05: the pre-restart record carries a session visibility scope");
      assert.equal(storedA?.visibility?.id, "restartA", "ISO05: scoped to session restartA (runtime-resolved)");
      // Pre-restart presence control: the recall path is LIVE before the
      // restart (any absence after it can never be a dead path).
      const before1 = provider.requests.length;
      await gw1.chat.chat("restartA", q, {});
      assert.ok(systemContentOf(provider, before1).includes("ISO05-RESTART-88"), "ISO05 control: session A recalls its own fact BEFORE the restart (the recall path is live)");
    } finally {
      await gw1.stop().catch(() => {});
    }
    // --- RESTART: a NEW gateway over the SAME dataDir ---------------------
    // The persistence boundary: fresh SessionsStore + MemoryStore +
    // SettingsStore (and the fresh ChatRuntime inside) load from disk.
    const gw2 = createDefaultGateway({ port: ++isoGwPorts.n, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" } as any, dir);
    try {
      await gw2.start();
      // The records SURVIVED the restart on disk (written pre-restart).
      const survived = gw2.memory.list({}).filter((m) => m.text.startsWith("ISO05-RESTART-"));
      assert.equal(survived.length, 2, "ISO05: both pre-restart records survived (re-loaded from the SAME dataDir)");
      assert.equal(survived.find((m) => m.text === "ISO05-RESTART-88")?.visibility?.id, "restartA", "ISO05: the persisted record still carries its runtime-resolved session scope");
      // Cross-restart automatic recall through the RESTARTED runtime.
      const beforeA = provider.requests.length;
      await gw2.chat.chat("restartA", q, {});
      const sysA = systemContentOf(provider, beforeA);
      assert.ok(sysA.includes("ISO05-RESTART-88"), "ISO05: after the restart, session A still recalls its OWN fact (positive control across the restart)");
      assert.ok(!sysA.includes("ISO05-RESTART-99"), "ISO05: session A does NOT recall session B's fact across the restart");
      const beforeB = provider.requests.length;
      await gw2.chat.chat("restartB", q, {});
      const sysB = systemContentOf(provider, beforeB);
      assert.ok(sysB.includes("ISO05-RESTART-99"), "ISO05: after the restart, session B recalls its OWN fact (the recall path is not merely dead)");
      assert.ok(!sysB.includes("ISO05-RESTART-88"), "ISO05: after the restart, session B STILL cannot see session A's fact (isolation persisted across the restart)");
      // MUTATION CONTROL (anti-vacuity): an UNSCOPED search over the
      // RELOADED store would surface BOTH records — the confinement is real
      // scoping, never a mis-seed, a wiped store or an always-empty recall.
      const wild = gw2.memory.search({ query: "ISO05-RESTART", limit: 10 });
      assert.ok(wild.some((h: any) => h.memory.text === "ISO05-RESTART-88") && wild.some((h: any) => h.memory.text === "ISO05-RESTART-99"), "ISO05: an unscoped search over the reloaded store would surface BOTH records — the confinement is real scoping");
    } finally {
      await gw2.stop().catch(() => {});
    }
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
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

// ===========================================================================
// ISO16-ISO20 helpers (ISO-BC09: governed + personal memory continuity)
// ===========================================================================

/** One turn with EXPLICIT chat opts (the governed path carries
 *  governedContext + the RUNTIME-derived principalId exactly as the
 *  production gateway passes them: gateway.ts derives hostPrincipal from
 *  the REAL auth context -- admin token -> "admin", paired device -> its
 *  deviceId -- and NEVER from a caller string). Returns the SYSTEM message
 *  content (the contextBlock); vacuity-guarded like turnSystem. */
async function turnSystemOpts(provider: any, runtime: ChatRuntime, sessionId: string, message: string, callOpts: Record<string, unknown>): Promise<string> {
  const before = provider.requests.length;
  await runtime.chat(sessionId, message, callOpts);
  assert.ok(provider.requests.length > before, "the turn produced at least one captured provider request (no vacuous absence)");
  return systemContentOf(provider, before);
}

// ===========================================================================
// ISO16 — GOVERNED PERSONAL CONTINUITY: a NEW conversation of the SAME
// runtime-derived principal retrieves its authorized personal memory; a
// DIFFERENT principal never does (seam ON: the governed subject search
// composes the principal SUBJECT with the PERSONAL visibility scope)
// ===========================================================================

test("ISO16: governed personal continuity — conversation B (NEW session, SAME runtime-derived principal) retrieves the authorized personal memory; a foreign principal does NOT (seam ON)", async () => {
  await scenario("isobc09a", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["bc09-a1", "bc09-a2", "bc09-z1"]);
    // The authorized personal memory: a record carrying the runtime-derived
    // principal SUBJECT + the principal's PERSONAL visibility scope -- the
    // shape the host-derived write surfaces place (the device RPC memory.add
    // under a host-wired personal scope; witnessed end-to-end in ISO19 and
    // in ISO12-C). Seeded via memory.add ONLY (the suite's seeding
    // discipline -- never via chat messages).
    stores.memory.add({ text: "BC09-PERSONAL-42", subject: "principal:luca", visibility: { kind: "personal", id: "luca" } });
    const rt = mkRuntimeSeamed(dir, provider.url, stores, "legacy");
    const q = "what do you know about BC09-PERSONAL-42";
    const gov = { governedContext: true };
    // Positive control: the principal's conversation A recalls its personal
    // memory (the recall mechanism is LIVE -- an always-empty implementation
    // would FAIL here).
    const aSys = await turnSystemOpts(provider, rt, "bc09-a1", q, { principalId: "luca", ...gov });
    assert.ok(aSys.includes("BC09-PERSONAL-42"), "ISO16 control: conversation A of the principal recalls its personal memory");
    // Cross-conversation personal continuity: conversation B is a NEW
    // session of the SAME principal -> the personal memory IS retrieved.
    const bSys = await turnSystemOpts(provider, rt, "bc09-a2", q, { principalId: "luca", ...gov });
    assert.ok(bSys.includes("BC09-PERSONAL-42"), "ISO16: conversation B (NEW session, SAME principal) retrieves the personal memory -- cross-conversation personal continuity");
    // Foreign-principal exclusion: a DIFFERENT principal does NOT retrieve it.
    const zSys = await turnSystemOpts(provider, rt, "bc09-z1", q, { principalId: "zoe", ...gov });
    assert.ok(!zSys.includes("BC09-PERSONAL-42"), "ISO16: a DIFFERENT principal does NOT retrieve the personal memory");
    // Fail-closed: a governed turn WITHOUT an attributable principal acquires
    // NOTHING (never a foreign scope, never the unscoped pool).
    const uSys = await turnSystemOpts(provider, rt, "bc09-a2", q, { ...gov });
    assert.ok(!uSys.includes("BC09-PERSONAL-42"), "ISO16: an unattributable governed turn acquires NOTHING (fail closed)");
    // Mutation check (anti-vacuity): the raw SUBJECT-dimension search WOULD
    // surface the record -- the exclusion above is real scoping, never a
    // mis-seed or a dead store.
    const wild = stores.memory.search({ query: "BC09-PERSONAL-42", subject: "principal:luca" });
    assert.ok(wild.some((h: any) => h.memory.text === "BC09-PERSONAL-42"), "ISO16: the subject-dimension search would surface the record -- the confinement is real scoping");
  });
});

// ===========================================================================
// ISO17 — SAME-PRINCIPAL SESSION CONFIDENTIALITY on the GOVERNED path: a
// conversation-PRIVATE (session visibility) record of session S1 is NEVER
// surfaced in session S2 of the SAME principal (seam ON). This is the REAL
// isolation regression ISO-BC09 fixes: pre-fix the governed subject search
// ignored the visibility dimension, so a record carrying the principal
// subject + a session visibility scope leaked across sessions.
// ===========================================================================

test("ISO17: a session-PRIVATE record of session S1 does NOT leak into session S2 of the SAME principal on the governed path (seam ON; the subject search honors the visibility dimension)", async () => {
  await scenario("isobc09b", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["bc09-s1", "bc09-s2"]);
    // The exact shape the product's memory_add baseline writes when the
    // proposed subject is a principal subject: conversation-PRIVATE
    // (session visibility, runtime-resolved) under the principal subject.
    stores.memory.add({ text: "BC09-SESSION-91", subject: "principal:luca", visibility: { kind: "session", id: "bc09-s1" } });
    const rt = mkRuntimeSeamed(dir, provider.url, stores, "legacy");
    const q = "what do you know about BC09-SESSION-91";
    const gov = { governedContext: true, principalId: "luca" };
    // Positive control: session S1 (the OWNING session) recalls its private
    // record -- the recall path is LIVE.
    const s1Sys = await turnSystemOpts(provider, rt, "bc09-s1", q, gov);
    assert.ok(s1Sys.includes("BC09-SESSION-91"), "ISO17 control: the OWNING session S1 recalls its private record");
    // Confidentiality: session S2 of the SAME principal does NOT surface it.
    const s2Sys = await turnSystemOpts(provider, rt, "bc09-s2", q, gov);
    assert.ok(!s2Sys.includes("BC09-SESSION-91"), "ISO17: session S2 of the SAME principal does NOT surface session S1's private record (the two sessions keep their private-record confidentiality)");
    // An ABSENT/EMPTY sessionId never widens into other sessions' private
    // scopes (the ISO-BC08 discipline extends to the governed path). Drive
    // the runtime with a session surface that RESOLVES an empty sessionId
    // (so the recall boundary is reached WITH it -- ISO15b discipline).
    const stubSessions = {
      list: () => [],
      get: (id: unknown) => ({ id: String(id ?? ""), title: "", entries: [] }),
      append: () => {}, create: () => {}, archive: () => {},
    };
    const rtEmpty = mkRuntimeSeamed(dir, provider.url, { sessions: stubSessions as any, memory: stores.memory, grants: stores.grants }, "legacy");
    const emptySys = await turnSystemOpts(provider, rtEmpty, "", q, gov);
    assert.ok(!emptySys.includes("BC09-SESSION-91"), "ISO17: an empty sessionId yields NO acquisition (never a global/foreign-session recall)");
    // Mutation check (anti-vacuity): the PRE-FIX subject-only search shape
    // WOULD surface the record in S2 -- the visibility filter is what
    // preserves the confidentiality (the absence is real, not a dead path).
    const wild = stores.memory.search({ query: "BC09-SESSION-91", subject: "principal:luca" });
    assert.ok(wild.some((h: any) => h.memory.text === "BC09-SESSION-91"), "ISO17: the pre-fix subject-only search would surface the record -- the seam's visibility filter is what confines it");
  });
});

// ===========================================================================
// ISO18 — LEGACY path: automatic recall stays confined to THIS session's
// visibility scope (seam ON), and the two dimensions COMPOSE: the governed
// path composes the principal SUBJECT with visibility (ISO16/ISO17); the
// legacy path composes visibility WITHOUT a subject (no principal
// attribution exists there) -- one record, four cells, both paths.
// ===========================================================================

test("ISO18: legacy automatic recall honors the VISIBILITY dimension (session confinement) and the two dimensions compose across the governed + legacy paths (seam ON)", async () => {
  await scenario("isobc09c", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["bc09-l1", "bc09-l2"]);
    // R1: a conversation-PRIVATE record under a principal subject (the same
    // record shape as ISO17). P: an authorized PERSONAL record.
    stores.memory.add({ text: "BC09-LEGACY-7", subject: "principal:luca", visibility: { kind: "session", id: "bc09-l1" } });
    stores.memory.add({ text: "BC09-PER-7", subject: "principal:luca", visibility: { kind: "personal", id: "luca" } });
    const rt = mkRuntimeSeamed(dir, provider.url, stores, "legacy");
    // Legacy turn on session l1: its OWN private record IS recalled (the
    // legacy path confines to this session's visibility scope; the semantic
    // subject is irrelevant there -- no principal attribution exists).
    const l1 = await turnSystem(provider, rt, "bc09-l1", "what do you know about BC09-LEGACY-7");
    assert.ok(l1.includes("BC09-LEGACY-7"), "ISO18 control: session l1 recalls its OWN private record (the legacy recall path is LIVE)");
    // Session l2 does NOT surface l1's private record.
    const l2 = await turnSystem(provider, rt, "bc09-l2", "what do you know about BC09-LEGACY-7");
    assert.ok(!l2.includes("BC09-LEGACY-7"), "ISO18: session l2 does NOT surface session l1's private record (legacy visibility confinement)");
    // The PERSONAL record is NEVER auto-recalled on the legacy path: the
    // legacy allow-list admits ONLY this session's private scope; personal
    // (cross-conversation) continuity is a governed/device-RPC concern --
    // the legacy turn carries NO principal attribution.
    const l1p = await turnSystem(provider, rt, "bc09-l1", "what do you know about BC09-PER-7");
    assert.ok(!l1p.includes("BC09-PER-7"), "ISO18: the personal-visibility record is NOT auto-recalled on the legacy path (no principal attribution exists there)");
    // Mutation check (anti-vacuity): an UNSCOPED search WOULD surface BOTH
    // records -- the confinement is real scoping, never a dead store.
    const wild = stores.memory.search({ query: "BC09-", limit: 10 });
    assert.ok(wild.some((h: any) => h.memory.text === "BC09-LEGACY-7") && wild.some((h: any) => h.memory.text === "BC09-PER-7"), "ISO18: an UNSCOPED search would surface BOTH records -- the confinement is real scoping, never a mis-seed or a dead store");
  });
});

// ===========================================================================
// ISO19 — FULL PRODUCT CHAIN through the REAL gateway: an AUTHORIZED
// personal memory is received via the device RPC surface (host-derived
// scope), retrieved in a NEW governed conversation of the same principal,
// and BOTH revocation surfaces are honored: record revocation (memory.forget
// through the real RPC handler) and authorization revocation (the host-wired
// scope removed).
// ===========================================================================

const bc09Ports = { n: 19337 };
const bc09ScopeByDevice = new Map<string, readonly import("@o-harness/core").MemoryVisibility[]>();

/** RPC over a fresh admin WS connection (token). */
function bc09AdminCall(port: number, token: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + token);
    const id = "a" + Math.random();
    const timer = setTimeout(() => { s.close(); reject(new Error("rpc timeout " + method)); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; error?: string; result?: unknown };
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer); s.close();
        if (m.error) reject(new Error(m.error)); else resolve(m.result);
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

/** RPC over a fresh paired-device WS connection (secret). */
function bc09DeviceCall(port: number, secret: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + secret);
    const id = "d" + Math.random();
    const timer = setTimeout(() => { s.close(); reject(new Error("rpc timeout " + method)); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; error?: string; result?: unknown };
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer); s.close();
        if (m.error) reject(new Error(m.error)); else resolve(m.result);
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

test("ISO19: the FULL product chain — an authorized personal memory received via the device RPC surface is retrieved in a NEW governed conversation; record revocation (forget) and authorization revocation (scope removal) are both honored", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-iso19-"));
  const provider = await startScriptedProvider({ scenarioScript: { sequence: [], finalAnswer: "ok" }, captureMessageContents: true });
  bc09ScopeByDevice.clear();
  const port = ++bc09Ports.n;
  // The REAL production composition: createDefaultGateway (the MANDATORY
  // session-scoping seam) + the HOST-WIRED device memory-scope resolver
  // (host-side only -- a client param can never reach it).
  const gw = createDefaultGateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceMemoryScopeResolver: (deviceId: string) => bc09ScopeByDevice.get(deviceId) } as any, dir);
  try {
    await gw.start();
    gw.sessions.create("iso-witness", "bc09-r1");
    gw.sessions.create("iso-witness", "bc09-r2");
    gw.settings.save({
      providers: [{ id: "iso19-provider", name: "ISO19 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
      default: { providerId: "iso19-provider", modelId: "qwen-test", effort: "none" },
    });
    // Pair a real device (the runtime-authenticated identity source).
    const code = await bc09AdminCall(port, gw.config.token, "pairing.create", { kind: "test", scopes: ["read", "write"] });
    const pairRes = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: (code as any).code, name: "iso19-test" }) });
    const pairJson = (await pairRes.json()) as any;
    assert.ok(pairJson.ok, "pair redeem: " + JSON.stringify(pairJson));
    const deviceId = String(pairJson.deviceId ?? pairJson.id ?? "");
    const secret = String(pairJson.secret ?? "");
    assert.ok(deviceId && secret, "the device pair yields an id + secret");
    // HOST wiring: this device is authorized for principal-luca's personal
    // scope (host-side ONLY; never a client param).
    bc09ScopeByDevice.set(deviceId, [{ kind: "personal", id: "luca" }]);
    // (1) RECEIVE an AUTHORIZED personal memory through the REAL device RPC
    // surface: the record rides the HOST-derived scope (the client can
    // NEVER choose the visibility).
    const rec = await bc09DeviceCall(port, secret, "memory.add", { subject: "principal:luca", text: "BC09-REV-55", importance: 0.7 });
    assert.ok(rec && typeof rec.id === "string", "the device add succeeds within its authorized scope");
    assert.deepEqual(rec.visibility, { kind: "personal", id: "luca" }, "the record rides the HOST-derived personal scope (never client-declared)");
    // Positive control: the device retrieves its authorized memory.
    const devHits = await bc09DeviceCall(port, secret, "memory.search", { query: "BC09-REV-55" });
    assert.equal(devHits.length, 1, "the device retrieves its authorized personal memory");
    // (2) Cross-conversation retrieval in a NEW governed conversation of the
    // SAME principal: the production ChatRuntime (mandatory seam) recalls it
    // in a session that NEVER hosted the write (the RPC write surface is
    // conversation-free; the governed recall is session-independent for the
    // same principal).
    const before = provider.requests.length;
    await gw.chat.chat("bc09-r2", "what do you know about BC09-REV-55", { principalId: "luca", governedContext: true });
    assert.ok(provider.requests.length > before, "the governed turn produced a captured provider request (no vacuous absence)");
    const govSys = systemContentOf(provider, before);
    assert.ok(govSys.includes("BC09-REV-55"), "ISO19: the NEW governed conversation of the SAME principal retrieves the authorized personal memory (cross-conversation personal continuity through the product)");
    // (3) RECORD REVOCATION through the REAL RPC handler: the administrative
    // authority forgets the record (soft-forget: preserved on disk, excluded
    // from every "now" read).
    const fr = await gw.rpc.call("memory.forget", { id: rec.id }, { admin: true });
    assert.equal((fr as any).ok, true, "the administrative forget succeeds");
    const devAfter = await bc09DeviceCall(port, secret, "memory.search", { query: "BC09-REV-55" });
    assert.equal(devAfter.length, 0, "record revocation honored: the device no longer retrieves the forgotten memory");
    const before2 = provider.requests.length;
    await gw.chat.chat("bc09-r2", "what do you know about BC09-REV-55", { principalId: "luca", governedContext: true });
    const govSys2 = systemContentOf(provider, before2);
    assert.ok(!govSys2.includes("BC09-REV-55"), "record revocation honored: the governed conversation no longer recalls the forgotten memory");
    // Preservation (ADD-only): the record survives as HISTORY (never destroyed).
    const hist = await bc09AdminCall(port, gw.config.token, "memory.search", { query: "BC09-REV-55", validity: "history" });
    assert.ok(Array.isArray(hist) && hist.some((m: any) => m.id === rec.id), "the forgotten record is PRESERVED on disk (history) -- revocation is not destruction");
    // (4) AUTHORIZATION REVOCATION: the host removes the device's personal
    // scope (the pairing stays valid -- distinct from ISO12-H's pairing
    // revocation). The device now gets prudent EMPTY reads + refused writes.
    bc09ScopeByDevice.delete(deviceId);
    const devNoScope = await bc09DeviceCall(port, secret, "memory.search", { query: "anything" });
    assert.deepEqual(devNoScope, [], "authorization revocation honored: the device reads are prudent EMPTY");
    await assert.rejects(bc09DeviceCall(port, secret, "memory.add", { text: "BC09-POST-REVOKE" }), /refused/, "authorization revocation honored: the device write is refused");
    const evil = await bc09AdminCall(port, gw.config.token, "memory.search", { query: "BC09-POST-REVOKE", validity: "history" });
    assert.ok(!evil.some((m: any) => String(m.text).includes("BC09-POST-REVOKE")), "the refused post-revocation write created NOTHING");
  } finally {
    provider.close();
    await gw.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// ISO13 — PROJECT-SCOPE ISOLATION through the REAL device RPC surface: a
// project-authorized device reads its OWN project record; a device of
// ANOTHER project and a device with an INCOMPLETE (id-less) project scope
// read NOTHING and cannot write; the administrative authority still reaches
// the record. (The RPC-level incomplete-scope VALIDATION is additionally
// witnessed by ISO12-I in g001-iso12-rpc-memory-access.test.ts — the suite
// location of the project-scope logic.)
// ===========================================================================

test("ISO13: PROJECT-scope isolation through the REAL device RPC surface — the correctly-scoped device reads its OWN project record; a device of ANOTHER project and an id-less-scope device read NOTHING (host-wired scopes, never client-declared)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-iso13-"));
  const port = ++isoGwPorts.n;
  // HOST-wired scope map (the resolver seam reads it at every call; a client
  // param can NEVER reach it).
  const scopeByDevice = new Map<string, readonly import("@o-harness/core").MemoryVisibility[]>();
  const gw = createDefaultGateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceMemoryScopeResolver: (deviceId: string) => scopeByDevice.get(deviceId) } as any, dir);
  try {
    await gw.start();
    // Pair three REAL devices (runtime-authenticated identities).
    const pairDev = async (): Promise<{ deviceId: string; secret: string }> => {
      const code = await bc09AdminCall(port, gw.config.token, "pairing.create", { kind: "test", scopes: ["read", "write"] });
      const res = await fetch(`http://127.0.0.1:${port}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: (code as any).code, name: "iso13-test" }) });
      const j = (await res.json()) as any;
      assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
      return { deviceId: String(j.deviceId ?? j.id ?? ""), secret: String(j.secret ?? "") };
    };
    const dA = await pairDev(); scopeByDevice.set(dA.deviceId, [{ kind: "project", id: "proj-A" }]);
    const dB = await pairDev(); scopeByDevice.set(dB.deviceId, [{ kind: "project", id: "proj-B" }]);
    // dC: an INCOMPLETE host configuration — {kind:"project"} with NO id (a
    // would-be category wildcard).
    const dC = await pairDev(); scopeByDevice.set(dC.deviceId, [{ kind: "project" } as any]);
    // The project record is written through the REAL device RPC surface:
    // the visibility rides the HOST-derived scope (never client-declared).
    const rec = await bc09DeviceCall(port, dA.secret, "memory.add", { subject: "proj:a", text: "ISO13-PROJ-A-REC" });
    assert.ok(rec && typeof rec.id === "string", "ISO13: the correctly-scoped device writes within its authorized scope");
    assert.deepEqual(rec.visibility, { kind: "project", id: "proj-A" }, "ISO13: the record rides the HOST-derived project scope (never client-declared)");
    // POSITIVE CONTROL: the correctly-scoped device reads its OWN record (an
    // always-empty implementation would FAIL here).
    const own = await bc09DeviceCall(port, dA.secret, "memory.search", { query: "ISO13-PROJ-A-REC" });
    assert.equal(own.length, 1, "ISO13 control: the correctly-scoped device reads its OWN project record");
    assert.equal(own[0].id, rec.id, "ISO13 control: the retrieved record IS the seeded one");
    // NEGATIVE 1 — FOREIGN project scope: a device authorized for proj-B
    // reads NOTHING of proj-A.
    const cross = await bc09DeviceCall(port, dB.secret, "memory.search", { query: "ISO13-PROJ-A-REC" });
    assert.deepEqual(cross, [], "ISO13: a device of ANOTHER project does NOT read the project record (no cross-project leak)");
    const crossList = await bc09DeviceCall(port, dB.secret, "memory.list", {});
    assert.deepEqual(crossList, [], "ISO13: a device of ANOTHER project lists NOTHING");
    // NEGATIVE 2 — INCOMPLETE (id-less) scope: NEVER a wildcard (the
    // would-be {kind:"project"} category wildcard matches NO record).
    const wildScope = await bc09DeviceCall(port, dC.secret, "memory.search", { query: "ISO13-PROJ-A-REC" });
    assert.deepEqual(wildScope, [], "ISO13: an id-less project scope matches NO project record (never a wildcard)");
    await assert.rejects(bc09DeviceCall(port, dC.secret, "memory.add", { text: "ISO13-EVIL-WRITE" }), /refused/, "ISO13: the id-less-scope device write is refused");
    const evil = await bc09AdminCall(port, gw.config.token, "memory.search", { query: "ISO13-EVIL-WRITE", validity: "history" });
    assert.ok(!evil.some((m: any) => String(m.text).includes("ISO13-EVIL-WRITE")), "ISO13: the refused write created NOTHING (zero mutation)");
    // ANTI-VACUITY: the record EXISTS and the administrative authority still
    // reaches it — the empty device reads above are scoping, not a dead
    // store or a mis-seed.
    const adminSeen = await bc09AdminCall(port, gw.config.token, "memory.search", { query: "ISO13-PROJ-A-REC" });
    assert.ok(adminSeen.some((m: any) => m.id === rec.id), "ISO13: the administrative authority still reaches the project record (the record exists — the device absences are scoping)");
  } finally {
    await gw.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});
// ===========================================================================
// ISO20 — SEAM-GATE REVERSIBILITY: with the seam ABSENT the pre-fix
// governed subject-only baseline stands VERBATIM (the confinement of
// ISO17 is seam-gated, additive, reversible -- the frozen ABSENT-seam
// guarantee is preserved byte-identically).
// ===========================================================================

test("ISO20: seam ABSENT => the governed subject-only baseline stands VERBATIM (the ISO17 confinement is seam-gated and reversible)", async () => {
  await scenario("isobc09d", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["bc09-u1", "bc09-u2"]);
    stores.memory.add({ text: "BC09-UNSEAMED-3", subject: "principal:luca", visibility: { kind: "session", id: "bc09-u1" } });
    // A ChatRuntime constructed WITHOUT the memorySessionScoping seam (the
    // pre-fix / isolated-composition baseline).
    const settings = new SettingsStore(dir);
    settings.save({
      providers: [{ id: "iso20-provider", name: "ISO20 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
      default: { providerId: "iso20-provider", modelId: "qwen-test", effort: "none" },
    });
    const rt = new ChatRuntime({
      settings, sessions: stores.sessions, memory: stores.memory, grants: stores.grants,
      callDevice: async () => ({}), contextMode: "legacy", accountingAdapter: ACCOUNTING,
      host: () => ({ platform: "linux", arch: "x64", hostname: "iso-witness" }),
      // memorySessionScoping ABSENT => the baseline stands VERBATIM.
    } as any);
    const q = "what do you know about BC09-UNSEAMED-3";
    // The pre-fix subject-only governed search: session u2 of the SAME
    // principal surfaces the record (the visibility dimension is NOT applied
    // when the seam is absent -- the baseline is byte-identical).
    const u2 = await turnSystemOpts(provider, rt, "bc09-u2", q, { governedContext: true, principalId: "luca" });
    assert.ok(u2.includes("BC09-UNSEAMED-3"), "ISO20: seam ABSENT => the pre-fix subject-only governed baseline stands VERBATIM (no visibility filtering)");
  });
});

// ===========================================================================
// ISO21-ISO25 — ISO-BC11: the OI AUTHORITATIVE SNAPSHOT (shadow.ts
// buildShadowSnapshot) honors the SAME COMMON governed visibility decision
// (core/memory-visibility.ts) as the chat.ts governed recall (BC09) and the
// governed memory tools (BC13) — ONE decision, no divergent copies.
// Seam-gated: ABSENT => the pre-fix subject-only snapshot acquisition stands
// VERBATIM (byte-identical baseline).
// ===========================================================================

/** Build the OI authoritative snapshot through the REAL buildShadowSnapshot
 *  path with the given seam state. */
function mkSnapshot(stores: Stores, sessionId: string, o: { principalId?: string; governed?: boolean; seamed?: boolean; query?: string }) {
  return buildShadowSnapshot({
    sessions: stores.sessions,
    sessionId,
    memory: stores.memory,
    memoryQuery: o.query ?? "",
    principalId: o.principalId,
    governed: o.governed,
    ...(o.seamed ? { memoryVisibilityScoping: true } : {}),
  } as any);
}

// ===========================================================================
// ISO21 — SNAPSHOT ISOLATION: a snapshot built for session B does NOT
// contain the SAME principal's session-A private record (seam ON); the
// pre-fix subject-only baseline stands VERBATIM when the seam is ABSENT.
// ===========================================================================

test("ISO21: a snapshot built for session B does NOT contain the SAME principal's session-A private record (OI snapshot honors the COMMON visibility decision; seam ON)", async () => {
  await scenario("isobc11a", async ({ dir }) => {
    const stores = mkStores(dir, ["bc11-a", "bc11-b"]);
    stores.memory.add({ text: "BC11-PRIVATE-A", subject: "principal:luca", visibility: { kind: "session", id: "bc11-a" } });
    const snapB = mkSnapshot(stores, "bc11-b", { principalId: "luca", governed: true, seamed: true, query: "BC11-PRIVATE-A" });
    assert.ok(!snapB.memoryHits.some((h) => h.text === "BC11-PRIVATE-A"), "ISO21: session B's snapshot excludes session A's private record (same principal, different session)");
    // Seam ABSENT => the pre-fix subject-only baseline stands VERBATIM.
    const snapBUnseamed = mkSnapshot(stores, "bc11-b", { principalId: "luca", governed: true, query: "BC11-PRIVATE-A" });
    assert.ok(snapBUnseamed.memoryHits.some((h) => h.text === "BC11-PRIVATE-A"), "ISO21: seam ABSENT => the pre-fix subject-only baseline stands VERBATIM (the record surfaces -- the confinement is seam-gated)");
    // Fail-closed: a governed snapshot WITHOUT a principal acquires NOTHING (D-RG02 unchanged).
    const snapNoPid = mkSnapshot(stores, "bc11-b", { governed: true, seamed: true, query: "BC11-PRIVATE-A" });
    assert.equal(snapNoPid.memoryHits.length, 0, "ISO21: governed without a principal acquires NOTHING (fail-closed, D-RG02 unchanged)");
    // Mutation check (anti-vacuity): the subject-only search WOULD surface the record.
    const wild = stores.memory.search({ query: "BC11-PRIVATE-A", subject: "principal:luca" });
    assert.ok(wild.some((h: any) => h.memory.text === "BC11-PRIVATE-A"), "ISO21: the subject-only search would surface the record -- the snapshot confinement is real scoping");
  });
});

// ===========================================================================
// ISO22 — OWNING SESSION: the private record IS correctly available in the
// snapshot built for the OWNING session (the seam filters by visibility, it
// does NOT blank the snapshot).
// ===========================================================================

test("ISO22: the private record IS correctly available in the snapshot built for the OWNING session (seam ON)", async () => {
  await scenario("isobc11b", async ({ dir }) => {
    const stores = mkStores(dir, ["bc11-a", "bc11-b"]);
    stores.memory.add({ text: "BC11-PRIVATE-A", subject: "principal:luca", visibility: { kind: "session", id: "bc11-a" } });
    const snapA = mkSnapshot(stores, "bc11-a", { principalId: "luca", governed: true, seamed: true, query: "BC11-PRIVATE-A" });
    assert.ok(snapA.memoryHits.some((h) => h.text === "BC11-PRIVATE-A"), "ISO22: the OWNING session's snapshot contains its private record (the recall path is LIVE -- an always-empty snapshot would FAIL here)");
    // An explicit EMPTY conversation-scoped subject still acquires NOTHING (R20 discipline, unchanged by BC11).
    const snapEmpty = buildShadowSnapshot({
      sessions: stores.sessions, sessionId: "bc11-a", memory: stores.memory,
      memoryQuery: "BC11-PRIVATE-A", governed: true, memorySubject: "",
      memoryVisibilityScoping: true,
    } as any);
    assert.equal(snapEmpty.memoryHits.length, 0, "ISO22: an explicit EMPTY memorySubject acquires NOTHING (fail-closed, R20 discipline unchanged)");
  });
});

// ===========================================================================
// ISO23 — PERSONAL CONTINUITY IN THE SNAPSHOT: legitimately authorized
// PERSONAL memory IS available in the snapshots it is authorized for
// (cross-conversation personal continuity), and ONLY for records that
// THEMSELVES carry that personal visibility.
// ===========================================================================

test("ISO23: legitimately authorized PERSONAL memory IS available in a NEW session's snapshot of the same principal; another session's private record is NOT (seam ON)", async () => {
  await scenario("isobc11c", async ({ dir }) => {
    const stores = mkStores(dir, ["bc11-x", "bc11-c"]);
    // The authorized personal record: the shape the host-derived write places
    // surfaces (personal visibility carrying the runtime principal id).
    stores.memory.add({ text: "BC11-PER-7", subject: "principal:luca", visibility: { kind: "personal", id: "luca" } });
    // A foreign session's private record (the negative control).
    stores.memory.add({ text: "BC11-SESS-7", subject: "principal:luca", visibility: { kind: "session", id: "bc11-x" } });
    const snapC = mkSnapshot(stores, "bc11-c", { principalId: "luca", governed: true, seamed: true, query: "BC11" });
    assert.ok(snapC.memoryHits.some((h) => h.text === "BC11-PER-7"), "ISO23: the authorized personal memory IS retrieved in a NEW conversation's snapshot (cross-conversation personal continuity)");
    assert.ok(!snapC.memoryHits.some((h) => h.text === "BC11-SESS-7"), "ISO23: another session's private record is NOT in the snapshot (the personal admission is NOT a wildcard)");
    // Mutation check (anti-vacuity): an UNSCOPED search would surface BOTH records.
    const wild = stores.memory.search({ query: "BC11", limit: 10 });
    assert.ok(wild.some((h: any) => h.memory.text === "BC11-PER-7") && wild.some((h: any) => h.memory.text === "BC11-SESS-7"), "ISO23: an UNSCOPED search would surface BOTH records -- the confinement is real scoping, never a mis-seed or a dead store");
  });
});

// ===========================================================================
// ISO24 — INDETERMINATE VISIBILITY: a historical INDETERMINATE-visibility
// record is EXCLUDED from the ordinary snapshot (seam ON) yet preserved +
// reachable when the seam is ABSENT (the baseline is byte-identical).
// ===========================================================================

test("ISO24: historical INDETERMINATE-visibility records are EXCLUDED from the ordinary snapshot (seam ON) yet the pre-fix baseline stands VERBATIM when the seam is ABSENT", async () => {
  await scenario("isobc11d", async ({ dir }) => {
    const stores = mkStores(dir, ["bc11-d"]);
    // Both historical shapes: explicit indeterminate visibility AND no
    // visibility at all (the pre-BC02 record shape -- treated identically).
    stores.memory.add({ text: "BC11-INDET-5", subject: "principal:luca", visibility: { kind: "indeterminate" } });
    stores.memory.add({ text: "BC11-NOVIS-5", subject: "principal:luca" });
    const snapOn = mkSnapshot(stores, "bc11-d", { principalId: "luca", governed: true, seamed: true, query: "BC11" });
    assert.ok(!snapOn.memoryHits.some((h) => h.text === "BC11-INDET-5"), "ISO24: the explicit indeterminate record is EXCLUDED from the ordinary snapshot (seam ON)");
    assert.ok(!snapOn.memoryHits.some((h) => h.text === "BC11-NOVIS-5"), "ISO24: the no-visibility (historical) record is EXCLUDED from the ordinary snapshot (seam ON)");
    // Seam ABSENT => the pre-fix subject-only baseline stands VERBATIM.
    const snapOff = mkSnapshot(stores, "bc11-d", { principalId: "luca", governed: true, query: "BC11" });
    assert.ok(snapOff.memoryHits.some((h) => h.text === "BC11-INDET-5") && snapOff.memoryHits.some((h) => h.text === "BC11-NOVIS-5"), "ISO24: seam ABSENT => the pre-fix subject-only baseline stands VERBATIM (both historical records surface -- reversible)");
    // The records stay PRESERVED in the store (ADD-only discipline).
    assert.ok(stores.memory.list({ validity: "history" }).length >= 2, "ISO24: the historical records are preserved in the store");
  });
});

// ===========================================================================
// ISO25 — THE ACTUAL OI-PATH PAYLOAD: the witness inspects the snapshot
// memHits handed to buildAuthoritativeContext AND the ACTUAL provider
// payload captured on the real OI path (absence in the model's REPLY alone
// would NOT prove the model never received the record).
// ===========================================================================

test("ISO25: the ACTUAL payload delivered to the provider in the OI path excludes the foreign-session private record (snapshot memHits + captured provider payload; seam ON)", async () => {
  await scenario("isobc11e", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["bc11-oi-a", "bc11-oi-b"]);
    // The private record of session A + the authorized personal control.
    stores.memory.add({ text: "BC11-OI-PRIVATE-77", subject: "principal:luca", visibility: { kind: "session", id: "bc11-oi-a" } });
    stores.memory.add({ text: "BC11-OI-PER-88", subject: "principal:luca", visibility: { kind: "personal", id: "luca" } });
    const rt = mkRuntimeSeamed(dir, provider.url, stores, "oi");
    const before = provider.requests.length;
    // The query NEVER carries a canary (anti-vacuity: the canary exists ONLY
    // in the store, so its presence/absence in the payload is meaningful).
    await rt.chat("bc11-oi-b", "what do you know about the private record", { governedContext: true, principalId: "luca" });
    assert.ok(provider.requests.length > before, "ISO25: the OI turn produced at least one captured provider request (no vacuous absence)");
    // The ACTUAL payload handed to the provider on the OI path (every
    // captured message -- the compiled authoritative context included).
    const contents = provider.requests.slice(before).flatMap((r: any) => r.messageContents ?? []);
    const payload = JSON.stringify(contents);
    assert.ok(payload.length > 0, "ISO25: the captured OI request carries message contents (no vacuous absence)");
    assert.ok(!payload.includes("BC11-OI-PRIVATE-77"), "ISO25: the ACTUAL provider payload in the OI path does NOT contain the foreign-session private record");
    assert.ok(payload.includes("BC11-OI-PER-88"), "ISO25 control: the authorized personal memory IS present in the OI provider payload (the context pipeline is LIVE -- an always-empty snapshot would FAIL here)");
    // Direct inspection of the snapshot memHits handed to buildAuthoritativeContext.
    const snap = mkSnapshot(stores, "bc11-oi-b", { principalId: "luca", governed: true, seamed: true, query: "BC11-OI" });
    assert.ok(!snap.memoryHits.some((h) => h.text === "BC11-OI-PRIVATE-77"), "ISO25: the snapshot memHits handed to buildAuthoritativeContext exclude the foreign-session private record");
    assert.ok(snap.memoryHits.some((h) => h.text === "BC11-OI-PER-88"), "ISO25: the snapshot memHits handed to buildAuthoritativeContext include the authorized personal memory");
    // Mutation check (anti-vacuity): the pre-fix subject-only acquisition WOULD surface the private record.
    const wild = stores.memory.search({ query: "BC11-OI-PRIVATE-77", subject: "principal:luca" });
    assert.ok(wild.some((h: any) => h.memory.text === "BC11-OI-PRIVATE-77"), "ISO25: the subject-only search would surface the private record -- the OI-path confinement is real");
  });
});

// ===========================================================================
// ISO-BC13 — UNIFORMITY OF THE GOVERNED MEMORY TOOLS: the subject-resolved
// paths (memory_search / memory_add / memory_update) reuse the SAME COMMON
// visibility decision (seam ON confines; seam ABSENT baseline VERBATIM; a
// MISSING sessionId fail-closes -- it NEVER silently widens scope).
// ===========================================================================

test("BC13: the governed memory tools reuse the SAME COMMON visibility decision on the subject-resolved paths (search/add/update; seam-gated, fail-closed on missing sessionId)", async () => {
  await scenario("isobc13", async ({ dir }) => {
    const mem = new MemoryStore(dir);
    mem.add({ text: "BC13-PRIVATE-9", subject: "principal:luca", visibility: { kind: "session", id: "s-other" } });
    const adapter = new ExecutionAdapter({
      callDevice: async () => ({}), memory: mem, sessions: DUMMY_SESSIONS as any,
      shareFile: () => null, webFetch: async () => ({}), runProcess: async () => ({}),
      chat: async () => ({ text: "" }), deviceToolNames: new Map(),
      // Host-resolved subject seam (P15-A composition): the subject is
      // host-imposed; the model-supplied args.subject is IGNORED.
      memorySubjectFor: () => ({ subject: "principal:luca" }),
    } as any);
    const seamed = { governedContext: true, memoryVisibilityScoping: true, principalId: "luca", sessionId: "s-caller" };
    // 1. search: the foreign-session private record is NOT surfaced (seam ON).
    const r1 = await adapter.execute("memory_search", { query: "BC13-PRIVATE-9", subject: "principal:luca" }, "t1", undefined, undefined, undefined, seamed);
    assert.ok(!r1.content.includes("BC13-PRIVATE-9"), "BC13: the subject-resolved search does NOT surface the other session's private record (seam ON; the COMMON decision confines it)");
    // Control: the OWNING session retrieves its own record through the same path (the path is LIVE).
    const r2 = await adapter.execute("memory_search", { query: "BC13-PRIVATE-9", subject: "principal:luca" }, "t2", undefined, undefined, undefined, { ...seamed, sessionId: "s-other" });
    assert.ok(r2.content.includes("BC13-PRIVATE-9"), "BC13 control: the owning session retrieves its private record through the subject-resolved search");
    // Seam ABSENT => the subject-resolved baseline stands VERBATIM.
    const r3 = await adapter.execute("memory_search", { query: "BC13-PRIVATE-9", subject: "principal:luca" }, "t3", undefined, undefined, undefined, { governedContext: true });
    assert.ok(r3.content.includes("BC13-PRIVATE-9"), "BC13: seam ABSENT => the subject-resolved baseline stands VERBATIM (no visibility dimension)");
    // 2. add: the record carries the COMMON write scope (session s-caller).
    const r4 = await adapter.execute("memory_add", { text: "BC13-NEW-3", subject: "principal:luca" }, "t4", undefined, undefined, undefined, seamed);
    assert.ok(!r4.isError, "BC13: the governed add succeeds");
    const written = mem.list({}).find((m) => m.text === "BC13-NEW-3");
    assert.ok(written, "BC13: the record exists on the store");
    assert.equal(written!.visibility?.kind, "session", "BC13: the written record carries the COMMON write scope (session)");
    assert.equal(written!.visibility?.id, "s-caller", "BC13: scoped to the runtime-resolved session");
    // A foreign-session search NEVER surfaces it.
    const r5 = await adapter.execute("memory_search", { query: "BC13-NEW-3", subject: "principal:luca" }, "t5", undefined, undefined, undefined, { ...seamed, sessionId: "s-foreign" });
    assert.ok(!r5.content.includes("BC13-NEW-3"), "BC13: a foreign session does NOT surface the new record (seam ON)");
    // 3. add with a MISSING sessionId => ISO-BC13-R2 (REV-G-001-124): with
    // isolation ACTIVE (seam on) and NO verifiable destination the write is
    // REFUSED BEFORE persistence (ZERO mutation -- an indeterminate record is
    // NEVER written under an active seam).
    const sizeBeforeR6 = mem.list({}).length;
    const r6 = await adapter.execute("memory_add", { text: "BC13-NOSID-4" }, "t6", undefined, undefined, undefined, { governedContext: true, memoryVisibilityScoping: true, principalId: "luca" });
    assert.ok(r6.isError, "BC13-R2: the governed add with a missing sessionId is REFUSED (no verifiable destination)");
    assert.ok(r6.content.includes("memory_destination_unverifiable"), "BC13-R2: the refusal carries the distinct destination code");
    assert.equal(r6.outcome?.effectState, "not_applied", "BC13-R2: the refusal outcome is PROVABLY not_applied");
    const nosid = mem.list({}).find((m) => m.text === "BC13-NOSID-4");
    assert.equal(nosid, undefined, "BC13-R2: NO record was persisted (ZERO mutation)");
    assert.equal(mem.list({}).length, sizeBeforeR6, "BC13-R2: the store is unchanged by the refused add");
    const r7 = await adapter.execute("memory_search", { query: "BC13-NOSID-4", subject: "principal:luca" }, "t7", undefined, undefined, undefined, seamed);
    assert.ok(!r7.content.includes("BC13-NOSID-4"), "BC13: the refused record is NOT recalled through the seam-filtered search (missing sessionId NEVER silently widens scope)");
    // 4. update (supersede): the replacement carries the COMMON write scope.
    const target = mem.list({}).find((m) => m.text === "BC13-NEW-3");
    const r8 = await adapter.execute("memory_update", { text: "BC13-UPD-6", id: target!.id, subject: "principal:luca" }, "t8", undefined, undefined, undefined, seamed);
    assert.ok(!r8.isError, "BC13: the governed update succeeds");
    const upd = mem.list({}).find((m) => m.text === "BC13-UPD-6");
    assert.ok(upd, "BC13: the replacement record exists on the store");
    assert.equal(upd!.visibility?.kind, "session", "BC13: the replacement carries the COMMON write scope (session)");
    assert.equal(upd!.visibility?.id, "s-caller", "BC13: scoped to the runtime-resolved session");
  });
});

// ===========================================================================
// ISO26 -- ISO-BC13-R1 NEGATIVE CONTROL: governed modification of ANOTHER
// session's private record -- SAME principal AND SAME subject -- is REFUSED
// with ZERO mutation and NO oracle. The semantic subject check ALONE is NOT
// sufficient: the ORIGINAL record's DESTINATION visibility is verified
// before any substitution (the SAME guarantee the legacy path has).
// ===========================================================================

test("ISO26: governed modification of ANOTHER session's private record (SAME principal, SAME subject) is REFUSED with ZERO mutation and NO oracle (ISO-BC13-R1)", async () => {
  await scenario("isobc13r1neg", async ({ dir }) => {
    const mem = new MemoryStore(dir);
    const audits: Array<{ op: string; code: string; detail: string }> = [];
    const adapter = new ExecutionAdapter({
      callDevice: async () => ({}), memory: mem, sessions: DUMMY_SESSIONS as any,
      shareFile: () => null, webFetch: async () => ({}), runProcess: async () => ({}),
      chat: async () => ({ text: "" }), deviceToolNames: new Map(),
      // The SAME host-resolved subject for BOTH conversations: the EXACT P0
      // composition (same principal, same subject, DISTINCT private records).
      memorySubjectFor: () => ({ subject: "principal:luca" }),
      memoryToolAudit: (event) => { audits.push(event as any); },
    } as any);
    // Session s-other holds a PRIVATE record of principal luca.
    const foreign = mem.add({ text: "ISO26-FOREIGN-FACT", subject: "principal:luca", visibility: { kind: "session", id: "s-other" } });
    assert.ok(foreign.id, "the foreign seed record carries an id");
    const caller = { governedContext: true, memoryVisibilityScoping: true, principalId: "luca", sessionId: "s-caller" };
    const sizeBefore = mem.list({}).length;
    const refused = await adapter.execute("memory_update", { text: "ISO26-SUBSTITUTE", id: foreign.id }, "t1", undefined, undefined, undefined, caller);
    assert.equal(refused.isError, true, "ISO26: the governed modification of the foreign record is REFUSED");
    assert.ok(refused.content.includes("memory_target_not_modifiable"), "ISO26: the refusal carries the target-not-modifiable code");
    assert.equal(refused.outcome?.effectState, "not_applied", "ISO26: the refusal outcome is PROVABLY not_applied (ZERO mutation)");
    // ZERO mutation: the foreign record is UNCHANGED (text, subject, visibility, no supersession link).
    const after = mem.get(foreign.id);
    assert.ok(after, "ISO26: the foreign record still exists");
    assert.equal(after.text, "ISO26-FOREIGN-FACT", "ISO26: the foreign record text is UNCHANGED");
    assert.equal(after.subject, "principal:luca", "ISO26: the foreign record subject is UNCHANGED");
    assert.equal(after.visibility?.kind, "session", "ISO26: the foreign record visibility kind is UNCHANGED");
    assert.equal(after.visibility?.id, "s-other", "ISO26: the foreign record stays scoped to the OTHER session");
    assert.equal(after.supersededBy, undefined, "ISO26: the foreign record is NOT superseded");
    assert.equal(mem.list({}).length, sizeBefore, "ISO26: NO substitute record was created (store size unchanged)");
    assert.equal(mem.list({}).filter((m) => m.text === "ISO26-SUBSTITUTE").length, 0, "ISO26: no substitute record exists");
    // NO ORACLE: an ABSENT target yields the IDENTICAL refusal content (the
    // diagnostic detail goes ONLY to the host audit).
    const absent = await adapter.execute("memory_update", { text: "X", id: "no-such-id-xyz" }, "t2", undefined, undefined, undefined, caller);
    assert.equal(absent.isError, true, "ISO26: an absent target is also refused");
    assert.equal(absent.content, refused.content, "ISO26: absent vs foreign-destination refusals are byte-identical (no oracle)");
    // Audited: the destination diagnostic reached the host audit.
    assert.ok(audits.some((a) => a.op === "update" && a.code === "memory_target_not_modifiable" && /destination|visibility/.test(a.detail)), "ISO26: the refusal is audited with the destination diagnostic");
    // LIVENESS CONTROL (mutation control): the SAME adapter + SAME invocation
    // against the caller's OWN session-scope record IS admitted -- the
    // refusal above is the DESTINATION check, not a dead path (if the R1
    // verification were reverted, the foreign refusal above would FAIL).
    const own = mem.add({ text: "ISO26-OWN-FACT", subject: "principal:luca", visibility: { kind: "session", id: "s-caller" } });
    const admitted = await adapter.execute("memory_update", { text: "ISO26-OWN-UPDATED", id: own.id }, "t3", undefined, undefined, undefined, caller);
    assert.ok(!admitted.isError, "ISO26 liveness control: the caller's update of its OWN record is admitted through the SAME path");
  });
});

// ===========================================================================
// ISO27 -- ISO-BC13-R1 POSITIVE CONTROL: governed modification of the
// caller's OWN private record SUCCEEDS and PRESERVES the session visibility
// across the supersession (the substitute keeps the ORIGINAL visibility;
// the original is superseded but preserved add-only).
// ===========================================================================

test("ISO27: governed modification of the caller's OWN private record SUCCEEDS and PRESERVES the session visibility across the supersession (ISO-BC13-R1)", async () => {
  await scenario("isobc13r1own", async ({ dir }) => {
    const mem = new MemoryStore(dir);
    const adapter = new ExecutionAdapter({
      callDevice: async () => ({}), memory: mem, sessions: DUMMY_SESSIONS as any,
      shareFile: () => null, webFetch: async () => ({}), runProcess: async () => ({}),
      chat: async () => ({ text: "" }), deviceToolNames: new Map(),
      memorySubjectFor: () => ({ subject: "principal:luca" }),
    } as any);
    const own = mem.add({ text: "ISO27-OWN-FACT", subject: "principal:luca", visibility: { kind: "session", id: "s-caller" } });
    assert.ok(own.id, "the own seed record carries an id");
    const caller = { governedContext: true, memoryVisibilityScoping: true, principalId: "luca", sessionId: "s-caller" };
    const upd = await adapter.execute("memory_update", { text: "ISO27-UPDATED-FACT", id: own.id }, "t1", undefined, undefined, undefined, caller);
    assert.ok(!upd.isError, "ISO27: the caller's update of its OWN record is ADMITTED");
    const sub = mem.list({}).find((m) => m.text === "ISO27-UPDATED-FACT");
    assert.ok(sub, "ISO27: the substitute record exists");
    // VISIBILITY PRESERVED: the substitute carries the ORIGINAL target
    // visibility (NOT a blindly re-stamped scope).
    assert.equal(sub.visibility?.kind, "session", "ISO27: the substitute PRESERVES the session visibility");
    assert.equal(sub.visibility?.id, "s-caller", "ISO27: the substitute is scoped to the caller's OWN session");
    assert.equal(sub.subject, "principal:luca", "ISO27: the substitute carries the host-imposed subject");
    // The original is superseded (linked) but PRESERVED (add-only history).
    const oldRec = mem.get(own.id);
    assert.ok(oldRec, "ISO27: the original record is preserved");
    assert.equal(oldRec.text, "ISO27-OWN-FACT", "ISO27: the original text is intact (supersession never destroys)");
    assert.ok(oldRec.supersededBy, "ISO27: the original carries the supersession link");
    // Isolation: the OWNING session recalls the substitute; a FOREIGN
    // session of the SAME principal does NOT (the preserved visibility).
    const ownSearch = await adapter.execute("memory_search", { query: "ISO27-UPDATED-FACT" }, "t2", undefined, undefined, undefined, caller);
    assert.ok(ownSearch.content.includes("ISO27-UPDATED-FACT"), "ISO27: the owning session recalls the substitute");
    const foreignSearch = await adapter.execute("memory_search", { query: "ISO27-UPDATED-FACT" }, "t3", undefined, undefined, undefined, { ...caller, sessionId: "s-other" });
    assert.ok(!foreignSearch.content.includes("ISO27-UPDATED-FACT"), "ISO27: a foreign session does NOT recall the substitute (the preserved visibility keeps it private)");
  });
});

// ===========================================================================
// ISO28 -- ISO-BC13-R2: a governed write WITHOUT a verifiable destination
// (seam ACTIVE, sessionId ABSENT => the COMMON decision carries NO write
// scope) is REFUSED BEFORE persistence -- ZERO mutation. Compatibility of
// historical compositions WITHOUT the seam stays UNCHANGED.
// ===========================================================================

test("ISO28: governed write WITHOUT a verifiable destination (seam ON, sessionId ABSENT) is REFUSED BEFORE persistence -- ZERO mutation (ISO-BC13-R2)", async () => {
  await scenario("isobc13r2", async ({ dir }) => {
    const mem = new MemoryStore(dir);
    const adapter = new ExecutionAdapter({
      callDevice: async () => ({}), memory: mem, sessions: DUMMY_SESSIONS as any,
      shareFile: () => null, webFetch: async () => ({}), runProcess: async () => ({}),
      chat: async () => ({ text: "" }), deviceToolNames: new Map(),
      memorySubjectFor: () => ({ subject: "principal:luca" }),
    } as any);
    const nosid = { governedContext: true, memoryVisibilityScoping: true, principalId: "luca" }; // NO sessionId
    // 1. memory_add: REFUSED BEFORE persistence (ZERO mutation).
    const size0 = mem.list({}).length;
    const rAdd = await adapter.execute("memory_add", { text: "ISO28-NO-DEST" }, "t1", undefined, undefined, undefined, nosid);
    assert.equal(rAdd.isError, true, "ISO28: the governed add without a destination is REFUSED");
    assert.ok(rAdd.content.includes("memory_destination_unverifiable"), "ISO28: the refusal carries the distinct destination code");
    assert.equal(rAdd.outcome?.effectState, "not_applied", "ISO28: the refusal outcome is PROVABLY not_applied");
    assert.equal(mem.list({}).length, size0, "ISO28: the store is UNCHANGED (ZERO mutation)");
    assert.equal(mem.list({}).filter((m) => m.text === "ISO28-NO-DEST").length, 0, "ISO28: NO record was persisted");
    // 2. memory_update WITHOUT a target id (scoped-add degradation): same refusal.
    const rUpdAdd = await adapter.execute("memory_update", { text: "ISO28-NO-DEST-2" }, "t2", undefined, undefined, undefined, nosid);
    assert.equal(rUpdAdd.isError, true, "ISO28: the governed scoped-add without a destination is REFUSED");
    assert.ok(rUpdAdd.content.includes("memory_destination_unverifiable"), "ISO28: the scoped-add refusal carries the destination code");
    assert.equal(mem.list({}).filter((m) => m.text === "ISO28-NO-DEST-2").length, 0, "ISO28: NO record was persisted by the scoped add");
    // 3. memory_update WITH a target id but NO destination scope: REFUSED (the target is untouched).
    const target = mem.add({ text: "ISO28-TARGET", subject: "principal:luca", visibility: { kind: "session", id: "s-caller" } });
    const rUpd = await adapter.execute("memory_update", { text: "ISO28-TAMPER", id: target.id }, "t3", undefined, undefined, undefined, nosid);
    assert.equal(rUpd.isError, true, "ISO28: the governed supersede without a destination is REFUSED");
    assert.ok(rUpd.content.includes("memory_target_not_modifiable"), "ISO28: the supersede refusal carries the target-not-modifiable code");
    assert.equal(mem.get(target.id).text, "ISO28-TARGET", "ISO28: the target record is UNCHANGED");
    assert.equal(mem.list({}).filter((m) => m.text === "ISO28-TAMPER").length, 0, "ISO28: no substitute was created");
    // POSITIVE CONTROL: with a CONCRETE sessionId the SAME add succeeds and
    // carries the COMMON write scope (the path is LIVE, not dead).
    const rOk = await adapter.execute("memory_add", { text: "ISO28-OK" }, "t4", undefined, undefined, undefined, { ...nosid, sessionId: "s-caller" });
    assert.ok(!rOk.isError, "ISO28 control: the add with a concrete session id succeeds");
    const okRec = mem.list({}).find((m) => m.text === "ISO28-OK");
    assert.ok(okRec, "ISO28 control: the record exists");
    assert.equal(okRec.visibility?.id, "s-caller", "ISO28 control: the record carries the COMMON write scope");
    // Seam ABSENT => the historical composition stands VERBATIM (no destination refusal).
    const rBase = await adapter.execute("memory_add", { text: "ISO28-BASE" }, "t5", undefined, undefined, undefined, { governedContext: true });
    assert.ok(!rBase.isError, "ISO28: seam ABSENT => the governed add baseline stands VERBATIM");
    assert.ok(mem.list({}).some((m) => m.text === "ISO28-BASE"), "ISO28: the seam-absent baseline write persists");
  });
});

// ===========================================================================
// ISO29 -- ISO-BC11-R1 RECONCILIATION WITNESS (the two secondary paths):
//  A. the diagnostic SHADOW snapshot site (chat.ts): a governed invocation
//     there acquires NOTHING (the site never wires principalId => shadow.ts
//     governedNoPrincipal => ZERO acquisition): the isolation decision is
//     NOT applicable -- an EQUIVALENT fail-closed guarantee is demonstrated
//     (the legacy control proves the acquisition path is LIVE).
//  B. the governed CHANNEL recall: with the seam ON it honors the SAME
//     COMMON visibility allow list (uniform propagation of the ONE COMMON
//     decision); with the seam ABSENT the subject-only baseline stands
//     VERBATIM (the mutation control proves the filter is what excludes).
// ===========================================================================

test("ISO29: the shadow-snapshot site's governed invocations acquire NOTHING (equivalent fail-closed guarantee) AND the governed CHANNEL recall honors the COMMON visibility allow list (ISO-BC11-R1)", async () => {
  await scenario("isobc11r1", async ({ dir, provider }) => {
    const stores = mkStores(dir, ["iso29-s1", "iso29-s2"]);
    const mem = stores.memory;
    const canary = "ISO29-CHANNEL-FACT-77";
    const NS = "iso29ns";
    const BIND = { channel: "whatsapp", account: "acct-iso29", conversation: "priv-1", isGroup: false, sender: "iso29-sender" };
    const POLICY = { actionWhitelist: ["memory.read"], readableMemory: [NS], authorizedGroups: [] as string[] };
    const GATE = { readAction: "memory.read" };
    const KEY = memoryScopeKey(BIND, NS);
    // The fact is scoped to session iso29-s1 (channel subject + session visibility).
    mem.add({ text: canary, subject: KEY, visibility: { kind: "session", id: "iso29-s1" } });

    // --- A. SHADOW SNAPSHOT SITE (the chat.ts diagnostic-branch wiring:
    // governed:true, NO principalId, NO memoryVisibilityScoping). ---
    const shadowGov = buildShadowSnapshot({
      sessions: stores.sessions, sessionId: "iso29-s1", memory: mem, grants: stores.grants,
      memoryQuery: canary, governed: true,
    } as any);
    // EQUIVALENT GUARANTEE: a governed invocation at the shadow site acquires
    // NOTHING (shadow.ts governedNoPrincipal => ZERO acquisition; the site
    // never wires principalId) -- NO record can leak from a governed shadow
    // snapshot, so the visibility decision is NOT applicable there.
    assert.deepEqual(shadowGov.memoryHits, [], "ISO29-A: the governed shadow snapshot acquires NOTHING (fail-closed equivalent guarantee)");
    // CONTROL (non-vacuity): the LEGACY invocation at the SAME site DOES
    // acquire the record -- the acquisition path is LIVE; the absence above
    // is the governed fail-closed gate, not a dead store.
    const shadowLegacy = buildShadowSnapshot({
      sessions: stores.sessions, sessionId: "iso29-s1", memory: mem, grants: stores.grants,
      memoryQuery: canary, governed: false,
    } as any);
    assert.ok(shadowLegacy.memoryHits.some((h) => h.text === canary), "ISO29-A control: the legacy snapshot at the SAME site acquires the record (path is LIVE)");

    // --- B. GOVERNED CHANNEL RECALL (the chat.ts channel branch). ---
    const settings = new SettingsStore(dir);
    settings.save({
      providers: [{ id: "iso29-provider", name: "ISO29 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
      default: { providerId: "iso29-provider", modelId: "qwen-test", effort: "none" },
    });
    const mkChannelRuntime = (seamOn: boolean): ChatRuntime => new ChatRuntime({
      settings, sessions: stores.sessions, memory: mem, grants: stores.grants,
      callDevice: async () => ({}), accountingAdapter: ACCOUNTING,
      host: () => ({ platform: "linux", arch: "x64", hostname: "iso29-witness" }),
      experimentalP14: { channel: { binding: BIND, policy: POLICY, memoryNamespace: NS, memoryAuthority: GATE } },
      ...(seamOn ? { memorySessionScoping: true } : {}),
    } as any);
    const callOpts = { governedContext: true, principalId: "iso29-principal" };
    // B1: the OWNING session recalls the fact (seam ON; positive control).
    const rtSeamed = mkChannelRuntime(true);
    const sysOwn = await turnSystemOpts(provider, rtSeamed, "iso29-s1", "iso29 neutral probe one", callOpts);
    assert.ok(sysOwn.includes(canary), "ISO29-B1: the owning session recalls the channel fact (seam ON; positive control)");
    // B2: a DIFFERENT session of the SAME principal does NOT (seam ON: the
    // COMMON allow list admits only THIS session's private scope).
    const sysForeign = await turnSystemOpts(provider, rtSeamed, "iso29-s2", "iso29 neutral probe two", callOpts);
    assert.ok(!sysForeign.includes(canary), "ISO29-B2: a foreign session of the SAME principal does NOT recall the channel fact (seam ON; uniform visibility allow list)");
    // B3 MUTATION CONTROL: with the seam ABSENT the SAME foreign-session turn
    // DOES recall the fact (the subject-only baseline stands VERBATIM) --
    // the exclusion in B2 is the COMMON visibility filter, not a dead path.
    const rtBase = mkChannelRuntime(false);
    const sysBase = await turnSystemOpts(provider, rtBase, "iso29-s2", "iso29 neutral probe three", callOpts);
    assert.ok(sysBase.includes(canary), "ISO29-B3 control: seam ABSENT => the subject-only channel baseline stands VERBATIM (the B2 exclusion is the visibility filter)");
  });
});
