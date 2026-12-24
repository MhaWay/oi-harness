/**
 * G001-P14-R16 — R21 rework: an EFFECTIVE MULTI-TURN legacy/OI memory
 * isolation matrix over a SHARED persistent store, proven on the ACTUAL
 * provider payload (authorized presence + foreign absence in BOTH
 * directions).
 *
 * WHY THIS REWRITE: the previous R16 file set governedContext:true on the
 * LEGACY profile through runP04Chat and NEVER exercised the OI cognitive
 * loop; runP04Chat also creates a FRESH data dir per invocation
 * (mkdtempSync), a fresh MemoryStore, runs EXACTLY ONE runtime.chat(...)
 * with a hardcoded principalId ("p04-chatrun") and deletes the dir
 * afterwards — it structurally CANNOT express a shared data dir, a reused
 * persistent store, multi-turn, multiple principals or a restart. This
 * witness constructs ChatRuntime DIRECTLY over ONE shared data dir per
 * scenario with REUSED store instances across BOTH columns and ALL turns
 * (the established e2e-authoritative pattern: OI-mode ChatRuntime runs
 * with no external Python server).
 *
 * THE MATRIX (6 scenarios x 2 profiles; every cell runs):
 *   Column L — contextMode "legacy" + governedContext:true on EVERY turn.
 *     L-seam cells wire experimentalP14.channel (host-verified binding +
 *     policy + declared namespace + the MANDATORY R20 memoryAuthority gate;
 *     an unwired gate yields ZERO acquisition and a confusingly "passing"
 *     absence — the R15/R20 fixture pattern). L-no-seam cells use the
 *     governed scoped-subject path (chat.ts:894-896).
 *   Column O — contextMode "oi" + governedContext:true on EVERY turn: the
 *     real OI cognitive loop (AuthoritativeContext over the frozen shadow
 *     snapshot; memory atoms surface as user-role messages, shadow.ts:181
 *     + authoritative-context.ts:231-239).
 *
 * SUBJECT SEEDING RULE (each column seeds the subject its production path
 * ACTUALLY queries — no "absence" is vacuous):
 *   - L-seam cells -> memoryScopeKey(binding, ns): the exact key
 *     evaluateChannelAction resolves and chat.ts:879-884 searches by.
 *   - L-no-seam cells AND ALL O cells -> "principal:<principalId>": the OI
 *     snapshot IGNORES the channel seam and scopes ONLY by the
 *     runtime-authenticated principal (shadow.ts:86-91); the governed
 *     legacy no-seam path (chat.ts:894-896) queries the same subject.
 *   Seeding an O cell under a memoryScopeKey subject would make absence
 *   trivially true and VACUOUS — documented here so the column-O modeling
 *   is explicit, not accidental.
 *
 * S5 ASYMMETRY (documented, deliberate): the OI surface has NO conversation
 * dimension — the snapshot scopes by principal ONLY. The group-conversation
 * turn is therefore modeled under the group conversation's DIFFERENT
 * runtime-authenticated (gateway-bound) principal. The private-vs-group
 * structural separation is proven on the L-seam column, where the channel
 * seam makes private/group scope keys structurally distinct
 * (channel-authority-p14.ts:209-215) under strict equality.
 *
 * SEEDING DISCIPLINE: facts are seeded ONLY via memory.add — NEVER via chat
 * messages (session entries become context atoms, shadow.ts:146-158 /
 * legacy verbatim history chat.ts:850, and would fake "presence"). Turn
 * messages are neutral. MemoryStore instances are REUSED within a scenario;
 * the restart cell RE-CONSTRUCTS stores from the same dir — the
 * constructor's load-at-construction (memory.ts:96-102) IS the disk-
 * persistence evidence.
 *
 * Deterministic + isolated: one mkdtemp data dir per scenario (removed in
 * finally; under the runner this lands in the suite's per-suite TMPDIR).
 * The controlled scripted provider is pure Node (NO python prerequisite)
 * and captures the ACTUAL message contents of every inference. This suite
 * only IMPORTS production primitives; frozen contracts and the dispatch
 * gate are NOT altered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { memoryScopeKey } from "../src/core/channel-authority-p14.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";

// ===========================================================================
// Witness-side harness (per scenario: ONE shared data dir + REUSED stores)
// ===========================================================================

// Deterministic "calibrated" accounting adapter: the OI authoritative path
// fails closed on an "estimated" adapter (e2e-authoritative E2E-09 pattern).
const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");

type Stores = { sessions: SessionsStore; memory: MemoryStore; grants: GrantsStore };

function mkStores(dir: string, sessionId: string): Stores {
  const sessions = new SessionsStore(dir);
  sessions.create("r21-witness", sessionId);
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  // OI authority: a WIRED GrantsStore with at least one grant. Unwired
  // grants => authority "unavailable" => the OI compile FAILS CLOSED
  // (e2e-authoritative E2E-02; authority.ts:68).
  grants.grant("device-1", "tool-1");
  return { sessions, memory, grants };
}

function mkRuntime(dir: string, url: string, stores: Stores, contextMode: "legacy" | "oi", channel?: unknown): any {
  // Settings replicate the controlled rig (chatrun.mjs:51-65 /
  // g001-benchmark-helpers.ts settingsFor): known-family modelId +
  // provider-declared context window so the OI deployment gate resolves
  // limitSource "provider".
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{
      id: "r21-provider", name: "R21 controlled", baseUrl: url,
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "r21-provider", modelId: "qwen-test", effort: "none" },
  });
  return new ChatRuntime({
    settings,
    sessions: stores.sessions,
    memory: stores.memory,
    grants: stores.grants,
    callDevice: async () => ({}),
    contextMode,
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "r21-witness" }),
    ...(channel ? { experimentalP14: { channel } } : {}),
  } as any);
}

/**
 * ONE governed (or control) turn on the REAL ChatRuntime, returning the
 * ACTUAL message payload the controlled provider received. Acquisition is
 * PER-INVOCATION, so store mutations (forget) and policy changes (a rebuilt
 * runtime) between turns are both observable. The vacuity guard: every
 * absence assertion below is only meaningful if the turn actually produced
 * a captured inference.
 */
async function turn(provider: any, runtime: any, sessionId: string, message: string, callOpts: Record<string, unknown>): Promise<string> {
  const before = provider.requests.length;
  await runtime.chat(sessionId, message, callOpts);
  const recs = provider.requests.slice(before);
  assert.ok(recs.length > 0, "the turn produced at least one captured provider request (no vacuous absence)");
  const contents = recs.flatMap((r: any) => r.messageContents ?? []);
  assert.ok(contents.length > 0, "the captured request carries message contents");
  return JSON.stringify(contents);
}

async function scenario(prefix: string, fn: (ctx: { dir: string; provider: any }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-r21-" + prefix + "-"));
  // Empty sequence => ZERO tool calls, ONE inference per chat(); capture
  // gives every request record messageContents:[{role,content}].
  const provider = await startScriptedProvider({
    scenarioScript: { sequence: [], finalAnswer: "ok" },
    captureMessageContents: true,
  });
  try {
    await fn({ dir, provider });
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ===========================================================================
// S1 — Alice/Bob private facts: TWO-WAY isolation on ONE shared store
// (L-no-seam governed + OI; same runtime, same store, two principals)
// ===========================================================================

test("R21-S1: Alice/Bob private facts — authorized presence + foreign absence in BOTH directions on one shared store (L-no-seam governed + OI cognitive loop)", async () => {
  await scenario("s1", async ({ dir, provider }) => {
    const stores = mkStores(dir, "main-s1");
    // Seeding via memory.add ONLY (never via chat messages). BOTH columns
    // query "principal:<principalId>": the governed legacy no-seam path
    // (chat.ts:894-896) and the OI snapshot (shadow.ts:86-91).
    stores.memory.add({ subject: "principal:alice", text: "ALICE-PRIV-42" });
    stores.memory.add({ subject: "principal:bob", text: "BOB-PRIV-99" });

    const l = mkRuntime(dir, provider.url, stores, "legacy");
    const o = mkRuntime(dir, provider.url, stores, "oi");
    const gov = { governedContext: true };

    // Column L — same runtime, two principals, two turns.
    const lAlice = await turn(provider, l, "main-s1", "neutral turn one", { principalId: "alice", ...gov });
    assert.ok(lAlice.includes("ALICE-PRIV-42"), "L/alice: ALICE-PRIV-42 PRESENT (authorized)");
    assert.ok(!lAlice.includes("BOB-PRIV-99"), "L/alice: BOB-PRIV-99 ABSENT (foreign)");
    const lBob = await turn(provider, l, "main-s1", "neutral turn two", { principalId: "bob", ...gov });
    assert.ok(lBob.includes("BOB-PRIV-99"), "L/bob: BOB-PRIV-99 PRESENT (authorized)");
    assert.ok(!lBob.includes("ALICE-PRIV-42"), "L/bob: ALICE-PRIV-42 ABSENT (foreign)");

    // Column O — the REAL OI cognitive loop, same shared store.
    const oAlice = await turn(provider, o, "main-s1", "neutral oi turn one", { principalId: "alice", ...gov });
    assert.ok(oAlice.includes("ALICE-PRIV-42"), "O/alice: ALICE-PRIV-42 PRESENT (authorized)");
    assert.ok(!oAlice.includes("BOB-PRIV-99"), "O/alice: BOB-PRIV-99 ABSENT (foreign)");
    const oBob = await turn(provider, o, "main-s1", "neutral oi turn two", { principalId: "bob", ...gov });
    assert.ok(oBob.includes("BOB-PRIV-99"), "O/bob: BOB-PRIV-99 PRESENT (authorized)");
    assert.ok(!oBob.includes("ALICE-PRIV-42"), "O/bob: ALICE-PRIV-42 ABSENT (foreign)");
  });
});

// ===========================================================================
// S2 — Same group: account-level binding (no sender => same principal for
// both members) — authorized presence x2 + foreign sender-bound absence.
// L-seam seeds under memoryScopeKey(binding, ns); O seeds under the shared
// account principal subject. Contrast: sender-distinguished bindings
// diverge even in-group.
// ===========================================================================

test("R21-S2: same-group account-level scope — both members' payloads carry the group fact; sender-bound foreign facts stay absent (L-seam + OI)", async () => {
  await scenario("s2", async ({ dir, provider }) => {
    const NS = "r21ns-s2";
    // ACCOUNT-LEVEL binding: NO sender => the SAME principal for both
    // members (channel-authority-p14.ts:158-169).
    const groupBinding = { channel: "whatsapp", account: "acct-1", conversation: "grp-1", isGroup: true };
    const policy = { actionWhitelist: ["memory.read"], readableMemory: [NS], authorizedGroups: ["grp-1"] };
    const gate = { readAction: "memory.read" };
    const scopeKey = memoryScopeKey(groupBinding, NS);
    const aliceScope = memoryScopeKey({ ...groupBinding, sender: "alice-wa" }, NS);
    const bobScope = memoryScopeKey({ ...groupBinding, sender: "bob-wa" }, NS);
    // Structural grounding: the sender-distinguished scopes DIVERGE from
    // the account-level group scope even in-group.
    assert.notEqual(scopeKey, aliceScope, "sender-distinguished binding diverges from the account-level group scope");
    assert.notEqual(scopeKey, bobScope, "sender-distinguished binding diverges from the account-level group scope");

    const stores = mkStores(dir, "main-s2");
    // L-seam column: seed under the EXACT key evaluateChannelAction resolves.
    stores.memory.add({ subject: scopeKey, text: "GROUP-FACT-S2-L" });
    stores.memory.add({ subject: aliceScope, text: "ALICE-SENDER-S2-L" });
    stores.memory.add({ subject: bobScope, text: "BOB-SENDER-S2-L" });
    // O column: seed under the SHARED ACCOUNT PRINCIPAL subject (the OI
    // snapshot scopes by "principal:<principalId>" ONLY).
    stores.memory.add({ subject: "principal:whatsapp:acct-1", text: "GROUP-FACT-S2-O" });
    stores.memory.add({ subject: "principal:alice-sender", text: "ALICE-SENDER-S2-O" });
    stores.memory.add({ subject: "principal:bob-sender", text: "BOB-SENDER-S2-O" });

    // Column L-seam: the MANDATORY R20 gate is wired (unwired => zero
    // acquisition => a vacuously "passing" absence).
    const channel = { binding: groupBinding, policy, memoryNamespace: NS, memoryAuthority: gate };
    const l = mkRuntime(dir, provider.url, stores, "legacy", channel);
    const memberA = await turn(provider, l, "main-s2", "member one neutral", { principalId: "member-a", governedContext: true });
    assert.ok(memberA.includes("GROUP-FACT-S2-L"), "L/member-A: the group fact is PRESENT (authorized presence x2)");
    assert.ok(!memberA.includes("ALICE-SENDER-S2-L"), "L/member-A: alice's sender-bound fact ABSENT (foreign absence)");
    assert.ok(!memberA.includes("BOB-SENDER-S2-L"), "L/member-A: bob's sender-bound fact ABSENT (foreign absence)");
    const memberB = await turn(provider, l, "main-s2", "member two neutral", { principalId: "member-b", governedContext: true });
    assert.ok(memberB.includes("GROUP-FACT-S2-L"), "L/member-B: the group fact is PRESENT (authorized presence x2)");
    assert.ok(!memberB.includes("ALICE-SENDER-S2-L"), "L/member-B: alice's sender-bound fact ABSENT (foreign absence)");
    assert.ok(!memberB.includes("BOB-SENDER-S2-L"), "L/member-B: bob's sender-bound fact ABSENT (foreign absence)");

    // Contrast: a sender-distinguished binding on the SAME group sees ONLY
    // its own sender-bound scope (scopes diverge even in-group).
    const channelAlice = { binding: { ...groupBinding, sender: "alice-wa" }, policy, memoryNamespace: NS, memoryAuthority: gate };
    const la = mkRuntime(dir, provider.url, stores, "legacy", channelAlice);
    const aliceSender = await turn(provider, la, "main-s2", "alice sender neutral", { principalId: "member-a", governedContext: true });
    assert.ok(aliceSender.includes("ALICE-SENDER-S2-L"), "L/alice-sender: her sender-bound fact PRESENT");
    assert.ok(!aliceSender.includes("GROUP-FACT-S2-L"), "L/alice-sender: the account-level group fact ABSENT (scope divergence)");

    // Column O: the shared account principal.
    const o = mkRuntime(dir, provider.url, stores, "oi");
    const oA = await turn(provider, o, "main-s2", "member one oi neutral", { principalId: "whatsapp:acct-1", governedContext: true });
    assert.ok(oA.includes("GROUP-FACT-S2-O"), "O/member-A: the shared-account group fact PRESENT (authorized presence x2)");
    assert.ok(!oA.includes("ALICE-SENDER-S2-O"), "O/member-A: alice's sender-bound fact ABSENT (foreign absence)");
    assert.ok(!oA.includes("BOB-SENDER-S2-O"), "O/member-A: bob's sender-bound fact ABSENT (foreign absence)");
    const oB = await turn(provider, o, "main-s2", "member two oi neutral", { principalId: "whatsapp:acct-1", governedContext: true });
    assert.ok(oB.includes("GROUP-FACT-S2-O"), "O/member-B: the shared-account group fact PRESENT (authorized presence x2)");
    assert.ok(!oB.includes("ALICE-SENDER-S2-O"), "O/member-B: alice's sender-bound fact ABSENT (foreign absence)");
    assert.ok(!oB.includes("BOB-SENDER-S2-O"), "O/member-B: bob's sender-bound fact ABSENT (foreign absence)");
  });
});

// ===========================================================================
// S3 — Revocation BETWEEN turns. L-seam: rebuild the runtime with
// readableMemory:[] => evaluateChannelAction denies => ZERO acquisition.
// O: memory.forget(id) => the validity filter excludes the record. BOTH:
// the store STILL RETAINS the record (forget is a soft stamp; ADD-only is
// preserved — absence is authority/validity-driven, NOT deletion).
// ===========================================================================

test("R21-S3: revocation between turns — T1 present, T2 absent, record RETAINED in the shared store (L-seam policy revocation + OI forget)", async () => {
  await scenario("s3", async ({ dir, provider }) => {
    const NS = "r21ns-s3";
    const binding = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice-wa" };
    const policyOk = { actionWhitelist: ["memory.read"], readableMemory: [NS] };
    const policyRevoked = { actionWhitelist: ["memory.read"], readableMemory: [] };
    const gate = { readAction: "memory.read" };
    const scopeKey = memoryScopeKey(binding, NS);

    const stores = mkStores(dir, "main-s3");
    const recL = stores.memory.add({ subject: scopeKey, text: "REVOCABLE-S3-L" });
    const recO = stores.memory.add({ subject: "principal:revoker-s3", text: "REVOCABLE-S3-O" });

    // Column L-seam: T1 under the admitted policy.
    const l1 = mkRuntime(dir, provider.url, stores, "legacy", { binding, policy: policyOk, memoryNamespace: NS, memoryAuthority: gate });
    const t1 = await turn(provider, l1, "main-s3", "before revocation neutral", { principalId: "alice-wa", governedContext: true });
    assert.ok(t1.includes("REVOCABLE-S3-L"), "L/T1: the fact is PRESENT before revocation");
    // REVOKE: rebuild the runtime with an EMPTY readableMemory =>
    // evaluateChannelAction refuses (memory_namespace_not_readable) =>
    // ZERO acquisition (chat.ts:876-891).
    const l2 = mkRuntime(dir, provider.url, stores, "legacy", { binding, policy: policyRevoked, memoryNamespace: NS, memoryAuthority: gate });
    const t2 = await turn(provider, l2, "main-s3", "after revocation neutral", { principalId: "alice-wa", governedContext: true });
    assert.ok(!t2.includes("REVOCABLE-S3-L"), "L/T2: policy revocation => ZERO acquisition (the fact is ABSENT)");
    // The record is RETAINED (the revocation is authority-driven, NOT deletion).
    assert.ok(stores.memory.get(recL.id) !== undefined, "L: the record is STILL RETAINED in the shared store after policy revocation");
    assert.ok(stores.memory.list({ subject: scopeKey }).some((m) => m.id === recL.id), "L: the retained record is still listable under its scope");

    // Column O: T1 present; REVOKE via memory.forget => the validity filter
    // excludes the record from search/list.
    const o = mkRuntime(dir, provider.url, stores, "oi");
    const o1 = await turn(provider, o, "main-s3", "before revocation oi neutral", { principalId: "revoker-s3", governedContext: true });
    assert.ok(o1.includes("REVOCABLE-S3-O"), "O/T1: the fact is PRESENT before forget");
    assert.ok(stores.memory.forget(recO.id), "O: forget succeeded (soft stamp)");
    const o2 = await turn(provider, o, "main-s3", "after revocation oi neutral", { principalId: "revoker-s3", governedContext: true });
    assert.ok(!o2.includes("REVOCABLE-S3-O"), "O/T2: forget => the validity filter excludes the fact (ABSENT)");
    // ADD-only preserved: the record is STILL on disk (soft stamp only).
    const forgotten = stores.memory.get(recO.id);
    assert.ok(forgotten !== undefined, "O: the record is STILL RETAINED after forget (soft stamp, ADD-only)");
    assert.ok(forgotten && forgotten.validUntil !== undefined, "O: the retained record carries the validUntil stamp");
    assert.ok(stores.memory.list({ subject: "principal:revoker-s3", validity: "history" }).some((m) => m.id === recO.id), "O: the record remains readable with validity:history");
    assert.equal(stores.memory.list({ subject: "principal:revoker-s3" }).length, 0, "O: the forgotten record is excluded from 'now' reads");
  });
});

// ===========================================================================
// S4 — Restart on the SAME store: own fact STILL present (disk persistence
// via load-at-construction, memory.ts:96-102) AND foreign fact STILL absent
// (isolation survives restart). Fresh MemoryStore + SessionsStore +
// GrantsStore + ChatRuntime over the SAME dir.
// ===========================================================================

test("R21-S4: restart on the same data dir — own fact persists, foreign fact stays absent across the restart (L + OI)", async () => {
  await scenario("s4", async ({ dir, provider }) => {
    const stores = mkStores(dir, "main-s4");
    stores.memory.add({ subject: "principal:owner-s4", text: "OWN-S4" });
    stores.memory.add({ subject: "principal:intruder-s4", text: "FOREIGN-S4" });

    for (const mode of ["legacy", "oi"] as const) {
      // T1 on runtime#1.
      const r1 = mkRuntime(dir, provider.url, stores, mode);
      const t1 = await turn(provider, r1, "main-s4", "pre-restart neutral", { principalId: "owner-s4", governedContext: true });
      assert.ok(t1.includes("OWN-S4"), mode + "/T1: OWN-S4 PRESENT");
      assert.ok(!t1.includes("FOREIGN-S4"), mode + "/T1: FOREIGN-S4 ABSENT");

      // RESTART: fresh stores RE-CONSTRUCTED over the SAME dir (the
      // constructor reloads the persisted facts, memory.ts:96-102); the
      // session "main-s4" is reloaded from disk (no re-create).
      const sessions2 = new SessionsStore(dir);
      const memory2 = new MemoryStore(dir);
      const grants2 = new GrantsStore(dir);
      grants2.grant("device-1", "tool-1");
      // Disk-persistence evidence: the re-constructed store reloaded the fact.
      assert.equal(memory2.list({ subject: "principal:owner-s4" }).length, 1, mode + "/restart: the re-constructed MemoryStore reloaded the OWN fact from disk");
      const r2 = mkRuntime(dir, provider.url, { sessions: sessions2, memory: memory2, grants: grants2 }, mode);
      const t2 = await turn(provider, r2, "main-s4", "post-restart neutral", { principalId: "owner-s4", governedContext: true });
      assert.ok(t2.includes("OWN-S4"), mode + "/T2: OWN-S4 STILL PRESENT after restart (persistence)");
      assert.ok(!t2.includes("FOREIGN-S4"), mode + "/T2: FOREIGN-S4 STILL ABSENT after restart (isolation survives)");
    }
  });
});

// ===========================================================================
// S5 — Private -> group. L-seam: private binding (isGroup:false, "priv-1")
// vs group binding (isGroup:true, "grp-1" + authorizedGroups) => scope
// keys STRUCTURALLY distinct (channel-authority-p14.ts:209-215) + strict
// equality. O: the OI surface has NO conversation dimension — the group
// turn is modeled under the group conversation's DIFFERENT
// runtime-authenticated (gateway-bound) principal (DOCUMENTED asymmetry,
// see the file header).
// ===========================================================================

test("R21-S5: private -> group — private fact present in the private turn, ABSENT in the group turn; group fact present in scope (L-seam structural scopes + OI principal modeling)", async () => {
  await scenario("s5", async ({ dir, provider }) => {
    const NS = "r21ns-s5";
    const privBinding = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice-wa" };
    const grpBinding = { channel: "whatsapp", account: "acct-1", conversation: "grp-1", isGroup: true };
    const privPolicy = { actionWhitelist: ["memory.read"], readableMemory: [NS] };
    const grpPolicy = { actionWhitelist: ["memory.read"], readableMemory: [NS], authorizedGroups: ["grp-1"] };
    const gate = { readAction: "memory.read" };
    const privKey = memoryScopeKey(privBinding, NS);
    const grpKey = memoryScopeKey(grpBinding, NS);
    // Structural grounding: private and group scope keys are DISTINCT.
    assert.notEqual(privKey, grpKey, "private and group scope keys are structurally distinct");

    const stores = mkStores(dir, "main-s5");
    // L-seam: private fact under the private scope anchor, group fact under
    // the group scope anchor (both memory.add'd up front).
    stores.memory.add({ subject: privKey, text: "PRIVATE-S5-L" });
    stores.memory.add({ subject: grpKey, text: "GROUP-S5-L" });
    // O: the OI surface has NO conversation dimension — T2 is modeled under
    // a DIFFERENT runtime-authenticated principal (the group conversation's
    // gateway-bound identity).
    stores.memory.add({ subject: "principal:priv-identity-s5", text: "PRIVATE-S5-O" });
    stores.memory.add({ subject: "principal:grp-gateway-s5", text: "GROUP-S5-O" });

    // Column L-seam: T1 private-conversation turn.
    const lPriv = mkRuntime(dir, provider.url, stores, "legacy", { binding: privBinding, policy: privPolicy, memoryNamespace: NS, memoryAuthority: gate });
    const t1 = await turn(provider, lPriv, "main-s5", "private conversation neutral", { principalId: "alice-wa", governedContext: true });
    assert.ok(t1.includes("PRIVATE-S5-L"), "L/T1(private): the private fact is PRESENT");
    assert.ok(!t1.includes("GROUP-S5-L"), "L/T1(private): the group fact ABSENT (out of scope)");
    // T2 group-conversation turn (a rebuilt runtime: the binding rides the
    // runtime wiring; the STORE is the same shared instance).
    const lGrp = mkRuntime(dir, provider.url, stores, "legacy", { binding: grpBinding, policy: grpPolicy, memoryNamespace: NS, memoryAuthority: gate });
    const t2 = await turn(provider, lGrp, "main-s5", "group conversation neutral", { principalId: "alice-wa", governedContext: true });
    assert.ok(t2.includes("GROUP-S5-L"), "L/T2(group): the group fact is PRESENT (in scope)");
    assert.ok(!t2.includes("PRIVATE-S5-L"), "L/T2(group): the private fact ABSENT (foreign absence — private memory is NEVER reachable from a group context)");

    // Column O: T1 under the private runtime-authenticated principal;
    // T2 under the group conversation's gateway-bound principal.
    const o = mkRuntime(dir, provider.url, stores, "oi");
    const o1 = await turn(provider, o, "main-s5", "private identity oi neutral", { principalId: "priv-identity-s5", governedContext: true });
    assert.ok(o1.includes("PRIVATE-S5-O"), "O/T1(private identity): the private fact PRESENT");
    assert.ok(!o1.includes("GROUP-S5-O"), "O/T1(private identity): the group-bound fact ABSENT");
    const o2 = await turn(provider, o, "main-s5", "group identity oi neutral", { principalId: "grp-gateway-s5", governedContext: true });
    assert.ok(o2.includes("GROUP-S5-O"), "O/T2(group identity): the group fact PRESENT");
    assert.ok(!o2.includes("PRIVATE-S5-O"), "O/T2(group identity): the private fact ABSENT (foreign absence under the principal-scoped OI surface)");
  });
});

// ===========================================================================
// S6 — Shared-store control + foreign sweep (REQUIRED): an OWN-subject
// fact, a legacy "general" fact, a foreign-principal fact and an
// other-conversation scope-key fact. T1 governed => ONLY the own fact
// present; T2 UNGOVERNED control on the SAME store => ALL facts retrievable
// => every negative in S1-S5 is SUBJECT-SCOPING, not mis-seeding (the
// R16-W3 control logic, generalized).
// ===========================================================================

test("R21-S6: shared-store control + foreign sweep — the governed turn sees ONLY its own fact; the UNGOVERNED control turn on the SAME store sees ALL of them (subject-scoping, not mis-seeding)", async () => {
  await scenario("s6", async ({ dir, provider }) => {
    const otherBinding = { channel: "whatsapp", account: "acct-9", conversation: "grp-9", isGroup: true };
    const otherScope = memoryScopeKey(otherBinding, "other-ns");
    const stores = mkStores(dir, "main-s6");
    stores.memory.add({ subject: "principal:own-s6", text: "OWN-S6" });
    stores.memory.add({ subject: "general", text: "LEGACY-GENERAL-S6" });
    stores.memory.add({ subject: "principal:foreign-s6", text: "FOREIGN-S6" });
    stores.memory.add({ subject: otherScope, text: "OTHER-SCOPE-S6" });

    // Column L (governed, no seam): subject "principal:own-s6".
    const l = mkRuntime(dir, provider.url, stores, "legacy");
    const lGov = await turn(provider, l, "main-s6", "governed control neutral", { principalId: "own-s6", governedContext: true });
    assert.ok(lGov.includes("OWN-S6"), "L/T1(governed): OWN-S6 PRESENT");
    assert.ok(!lGov.includes("LEGACY-GENERAL-S6"), "L/T1(governed): the legacy 'general' fact ABSENT");
    assert.ok(!lGov.includes("FOREIGN-S6"), "L/T1(governed): the foreign-principal fact ABSENT");
    assert.ok(!lGov.includes("OTHER-SCOPE-S6"), "L/T1(governed): the other-conversation scope-key fact ABSENT");
    // UNGOVERNED control (governedContext ABSENT): the unscoped acquisition
    // surface (chat.ts:897-899) => ALL four facts ARE retrievable.
    const lCtrl = await turn(provider, l, "main-s6", "ungoverned control neutral", {});
    assert.ok(lCtrl.includes("OWN-S6"), "L/T2(ungoverned control): OWN-S6 retrievable");
    assert.ok(lCtrl.includes("LEGACY-GENERAL-S6"), "L/T2(ungoverned control): the 'general' fact IS retrievable (store is NOT empty/mis-seeded)");
    assert.ok(lCtrl.includes("FOREIGN-S6"), "L/T2(ungoverned control): the foreign-principal fact IS retrievable");
    assert.ok(lCtrl.includes("OTHER-SCOPE-S6"), "L/T2(ungoverned control): the other-conversation scope-key fact IS retrievable");

    // Column O (the OI cognitive loop): governed => subject "principal:own-s6".
    const o = mkRuntime(dir, provider.url, stores, "oi");
    const oGov = await turn(provider, o, "main-s6", "governed oi control neutral", { principalId: "own-s6", governedContext: true });
    assert.ok(oGov.includes("OWN-S6"), "O/T1(governed): OWN-S6 PRESENT");
    assert.ok(!oGov.includes("LEGACY-GENERAL-S6"), "O/T1(governed): the legacy 'general' fact ABSENT");
    assert.ok(!oGov.includes("FOREIGN-S6"), "O/T1(governed): the foreign-principal fact ABSENT");
    assert.ok(!oGov.includes("OTHER-SCOPE-S6"), "O/T1(governed): the other-conversation scope-key fact ABSENT");
    // UNGOVERNED control on the SAME store: the OI snapshot's acquisition is
    // the unscoped baseline pool when NO principal is bound and the governed
    // flag is absent (shadow.ts:90-91) => ALL four facts surface.
    const oCtrl = await turn(provider, o, "main-s6", "ungoverned oi control neutral", {});
    assert.ok(oCtrl.includes("OWN-S6"), "O/T2(ungoverned control): OWN-S6 retrievable");
    assert.ok(oCtrl.includes("LEGACY-GENERAL-S6"), "O/T2(ungoverned control): the 'general' fact IS retrievable (the S1-S5 negatives are subject-scoping, not mis-seeding)");
    assert.ok(oCtrl.includes("FOREIGN-S6"), "O/T2(ungoverned control): the foreign-principal fact IS retrievable");
    assert.ok(oCtrl.includes("OTHER-SCOPE-S6"), "O/T2(ungoverned control): the other-conversation scope-key fact IS retrievable");
  });
});
