/**
 * G001-P14-R23 — CONVERSATION-SCOPED OI memory acquisition in the cognitive
 * loop: the SAME authenticated principal (same person, one host-verified
 * binding pair differing ONLY in the conversation dimension) gets DIFFERENT
 * memory scope keys in a PRIVATE conversation vs a GROUP conversation, and
 * private memory is NEVER retrievable in the group conversation — purely by
 * conversation/context scoping, NOT by a different principal.
 *
 * THIS CLOSES THE R21-S5 GAP: R21 modeled the group conversation under a
 * DIFFERENT runtime-authenticated principal (a documented asymmetry, because
 * the OI surface then had NO conversation dimension). R23 wires the channel
 * seam into the OI cognitive loop (chat.ts OI block: evaluateChannelAction +
 * memoryScopeKey resolve `oiMemorySubject`; shadow.ts buildShadowSnapshot:
 * the OPTIONAL `memorySubject` opt takes precedence over the D-RG02
 * principal-scoped acquisition; an explicit EMPTY subject => ZERO
 * acquisition, fail-closed). The bindings below carry the IDENTICAL
 * channel/account/sender — derivePrincipal(BIND_PRIV) ===
 * derivePrincipal(BIND_GRP) — so the separation is provably conversation-
 * scoped, never principal-scoped.
 *
 * THE WITNESS (9 tests): W0 grounds the identity/scope-key structure;
 * W1-W6 + W-HIST + W-CTRL prove, on the ACTUAL provider payload of governed
 * OI turns (contextMode "oi", governedContext:true, channel seam wired with
 * binding + policy + memoryNamespace + memoryAuthority):
 *   W1  private-present: the private turn acquires the private-scope fact.
 *   W2  group-absent-private (THE directive case): the group turn EXCLUDES
 *       the private fact (SAME principal) AND INCLUDES the group fact
 *       (non-vacuity: the mechanism works, the absence is scoping).
 *   W3  back-to-private: the conversation switch is stable BOTH directions
 *       on ONE shared store.
 *   W4  policy-revocation-without-forget: rebuilding the runtime with
 *       readableMemory:[] => denied => oiMemorySubject="" => ZERO
 *       acquisition, while the RECORD stays VALID in the store
 *       (present + validUntil undefined — the deliberate S3-asymmetry fix;
 *       contrast R21's OI column which used forget()).
 *   W5  policy-restoration: revocation is REVERSIBLE (policy-based): after
 *       restoring the policy the fact is acquired again.
 *   W6  restart-conversation-isolation: re-constructing the stores from the
 *       SAME data dir keeps the isolation AND the group fact (disk
 *       persistence evidence via load-at-construction).
 *   W-HIST session-history-non-leak: an assistant entry seeded into the
 *       PRIVATE session does NOT re-enter the GROUP conversation's context;
 *       the private control turn DOES surface it (own-session read).
 *   W-CTRL anti-vacuity-sweep: own-scope presence in both conversations +
 *       the foreign-principal fact NEVER seen in any governed turn
 *       (subject-scoping selectivity, not mis-seeding).
 *
 * SEEDING DISCIPLINE (from R16): facts are seeded ONLY via memory.add —
 * NEVER via chat messages (session entries become context atoms and would
 * fake "presence"). Turn messages are neutral. MemoryStore instances are
 * REUSED within a scenario; the restart cell RE-CONSTRUCTS stores from the
 * same dir — the constructor's load-at-construction (memory.ts:96-102) IS
 * the disk-persistence evidence.
 *
 * Deterministic + isolated: one mkdtemp data dir per scenario (removed in
 * finally). The controlled scripted provider is pure Node (NO python
 * prerequisite) and captures the ACTUAL message contents of every
 * inference. This suite only IMPORTS production primitives; no production
 * file, frozen contract or witness file is altered.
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
import { memoryScopeKey, derivePrincipal } from "../src/core/channel-authority-p14.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";

// ===========================================================================
// CONFIRMED FIXTURES — `sender` on BOTH bindings is ESSENTIAL: both derive
// the SAME principal (the exact R23 guarantee). Do NOT omit it, do NOT
// alter identity.
// ===========================================================================

const NS = "r23ns";
const BIND_PRIV = { channel: "whatsapp", account: "acct-manu", conversation: "priv-1", isGroup: false, sender: "manu-wa" };
const BIND_GRP = { channel: "whatsapp", account: "acct-manu", conversation: "grp-1", isGroup: true, sender: "manu-wa" };
const POLICY_OK = { actionWhitelist: ["memory.read"], readableMemory: [NS], authorizedGroups: ["grp-1"] };
const POLICY_REV = { actionWhitelist: ["memory.read"], readableMemory: [], authorizedGroups: ["grp-1"] };
const GATE = { readAction: "memory.read" };
const KEY_PRIV = memoryScopeKey(BIND_PRIV, NS); // mem:principal:whatsapp:acct-manu:sender:manu-wa:r23ns:private:whatsapp:priv-1
const KEY_GRP = memoryScopeKey(BIND_GRP, NS);  // mem:principal:whatsapp:acct-manu:sender:manu-wa:r23ns:group:whatsapp:grp-1

// ===========================================================================
// Witness-side harness (per scenario: ONE shared data dir + REUSED stores)
// — the R16 pattern, verbatim (r23-renamed).
// ===========================================================================

// Deterministic "calibrated" accounting adapter: the OI authoritative path
// fails closed on an "estimated" adapter (e2e-authoritative E2E-09 pattern).
const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");

type Stores = { sessions: SessionsStore; memory: MemoryStore; grants: GrantsStore };

function mkStores(dir: string, sessionId: string): Stores {
  const sessions = new SessionsStore(dir);
  sessions.create("r23-witness", sessionId);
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
      id: "r23-provider", name: "R23 controlled", baseUrl: url,
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "r23-provider", modelId: "qwen-test", effort: "none" },
  });
  return new ChatRuntime({
    settings,
    sessions: stores.sessions,
    memory: stores.memory,
    grants: stores.grants,
    callDevice: async () => ({}),
    contextMode,
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "r23-witness" }),
    // R23 SURFACE: the channel seam { binding, policy, memoryNamespace,
    // memoryAuthority } is what the OI cognitive loop resolves the
    // conversation-scoped acquisition subject from. An UNWIRED runtime is
    // the D-RG02 baseline, NOT the R23 surface.
    ...(channel ? { experimentalP14: { channel } } : {}),
  } as any);
}

/**
 * ONE governed turn on the REAL ChatRuntime, returning the ACTUAL message
 * payload the controlled provider received. Acquisition is PER-INVOCATION,
 * so policy changes (a rebuilt runtime) and store restarts (re-constructed
 * stores) between turns are both observable. The vacuity guard: every
 * absence assertion below is only meaningful if the turn actually produced
 * a captured inference carrying contents.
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
  const dir = mkdtempSync(join(tmpdir(), "oi-r23-" + prefix + "-"));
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

/** The R23 channel seam for the OI column (binding + policy + ns + gate). */
function seam(binding: unknown, policy: unknown): unknown {
  return { binding, policy, memoryNamespace: NS, memoryAuthority: GATE };
}

// ===========================================================================
// W0 — identity grounding: SAME principal for both conversations, DISTINCT
// context-bound scope keys (pure primitives; no scenario needed).
// ===========================================================================

test("R23-W0: identity grounding — derivePrincipal(BIND_PRIV) === derivePrincipal(BIND_GRP) (SAME person) and the scope keys are DISTINCT (conversation-bound)", () => {
  const principal = "principal:whatsapp:acct-manu:sender:manu-wa";
  assert.equal(derivePrincipal(BIND_PRIV), principal, "the private binding derives the canonical principal");
  assert.equal(derivePrincipal(BIND_GRP), derivePrincipal(BIND_PRIV), "the group binding derives the SAME principal (identical channel/account/sender — the R23 guarantee: separation is NOT principal-driven)");
  assert.notEqual(KEY_PRIV, KEY_GRP, "the conversation-bound scope keys DIVERGE for the same principal");
  assert.equal(KEY_PRIV, "mem:principal:whatsapp:acct-manu:sender:manu-wa:r23ns:private:whatsapp:priv-1", "the private scope key is exactly the documented structure");
  assert.equal(KEY_GRP, "mem:principal:whatsapp:acct-manu:sender:manu-wa:r23ns:group:whatsapp:grp-1", "the group scope key is exactly the documented structure");
});

// ===========================================================================
// W1 — private-present: a governed PRIVATE OI turn acquires the
// private-scope fact (authorized presence).
// ===========================================================================

test("R23-W1: private-present — the governed OI PRIVATE turn (seam BIND_PRIV + POLICY_OK) acquires MANU-PRIV-23 under the private scope key", async () => {
  await scenario("w1", async ({ dir, provider }) => {
    const stores = mkStores(dir, "priv-sess");
    // Seeding via memory.add ONLY (never via chat messages).
    stores.memory.add({ subject: KEY_PRIV, text: "MANU-PRIV-23" });
    stores.memory.add({ subject: KEY_GRP, text: "GROUP-PUB-23" });

    const rt = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_OK));
    const payload = await turn(provider, rt, "priv-sess", "neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(payload.includes("MANU-PRIV-23"), "W1/private: the private-scope fact is PRESENT (authorized presence)");
    assert.ok(!payload.includes("GROUP-PUB-23"), "W1/private: the group-scope fact is ABSENT (out of the private scope; both facts share ONE store — W2 proves the group fact IS retrievable in its own scope)");
  });
});

// ===========================================================================
// W2 — THE DIRECTIVE CASE: the SAME principal in a GROUP conversation
// cannot retrieve the private memory, purely by conversation scoping; the
// group fact IS present (non-vacuity: the mechanism works).
// ===========================================================================

test("R23-W2: group-absent-private — the governed OI GROUP turn (seam BIND_GRP + POLICY_OK, SAME principal) EXCLUDES MANU-PRIV-23 and INCLUDES GROUP-PUB-23", async () => {
  await scenario("w2", async ({ dir, provider }) => {
    const stores = mkStores(dir, "grp-sess");
    stores.memory.add({ subject: KEY_PRIV, text: "MANU-PRIV-23" });
    stores.memory.add({ subject: KEY_GRP, text: "GROUP-PUB-23" });

    const rt = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_GRP, POLICY_OK));
    const payload = await turn(provider, rt, "grp-sess", "neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(!payload.includes("MANU-PRIV-23"), "W2/group: the private fact is ABSENT (SAME principal — private memory is NEVER reachable in a group context, conversation-scoped)");
    assert.ok(payload.includes("GROUP-PUB-23"), "W2/group: the group fact is PRESENT (non-vacuity: the group memory IS acquired — the absence above is SCOPING, not a dead mechanism)");
  });
});

// ===========================================================================
// W3 — back-to-private: the conversation switch is stable in BOTH
// directions on ONE shared store (group turn first, then private turn; the
// binding rides the runtime wiring, so each conversation gets its own
// runtime over the SAME stores).
// ===========================================================================

test("R23-W3: back-to-private — group then private governed turns on ONE shared store: each sees ONLY its own scope, stable in BOTH directions", async () => {
  await scenario("w3", async ({ dir, provider }) => {
    const stores = mkStores(dir, "main-w3");
    stores.memory.add({ subject: KEY_PRIV, text: "MANU-PRIV-23" });
    stores.memory.add({ subject: KEY_GRP, text: "GROUP-PUB-23" });

    // T1 — the GROUP conversation.
    const rtGrp = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_GRP, POLICY_OK));
    const grp = await turn(provider, rtGrp, "main-w3", "group neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(!grp.includes("MANU-PRIV-23"), "W3/T1(group): the private fact is ABSENT");
    assert.ok(grp.includes("GROUP-PUB-23"), "W3/T1(group): the group fact is PRESENT");

    // T2 — switch BACK to the PRIVATE conversation on the same store.
    const rtPriv = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_OK));
    const priv = await turn(provider, rtPriv, "main-w3", "private neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(priv.includes("MANU-PRIV-23"), "W3/T2(private): the private fact is PRESENT (the switch back is stable)");
    assert.ok(!priv.includes("GROUP-PUB-23"), "W3/T2(private): the group fact is ABSENT (both directions)");
  });
});

// ===========================================================================
// W4 — policy-revocation-WITHOUT-forget (the deliberate S3-asymmetry fix):
// rebuilding the runtime with readableMemory:[] => evaluateChannelAction
// denies => oiMemorySubject="" => ZERO acquisition, while the RECORD stays
// VALID in the store (present + validUntil undefined — NOT forgotten;
// contrast R21's OI column which used forget()).
// ===========================================================================

test("R23-W4: policy-revocation-without-forget — T1 present (POLICY_OK), T2 absent (POLICY_REV rebuild), record STILL VALID (present + validUntil undefined) in the store", async () => {
  await scenario("w4", async ({ dir, provider }) => {
    const stores = mkStores(dir, "priv-sess");
    const rec = stores.memory.add({ subject: KEY_PRIV, text: "MANU-PRIV-23" });

    // T1 — the admitted policy: the fact IS acquired.
    const rtOk = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_OK));
    const t1 = await turn(provider, rtOk, "priv-sess", "before revocation neutral", { principalId: "manu-wa", governedContext: true });
    assert.ok(t1.includes("MANU-PRIV-23"), "W4/T1: the fact is PRESENT before revocation");

    // REVOKE: rebuild the runtime with an EMPTY readableMemory =>
    // evaluateChannelAction refuses (memory_namespace_not_readable) =>
    // oiMemorySubject="" => ZERO acquisition (fail-closed, R20 discipline).
    // NO memory.forget() — revocation prevents ACCESS WITHOUT destroying
    // the record (the S3-asymmetry fix).
    const rtRev = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_REV));
    const t2 = await turn(provider, rtRev, "priv-sess", "after revocation neutral", { principalId: "manu-wa", governedContext: true });
    assert.ok(!t2.includes("MANU-PRIV-23"), "W4/T2: policy revocation => ZERO acquisition (the fact is ABSENT from the payload)");

    // The RECORD is still VALID: present in the store, UNFORGOTTEN.
    const kept = stores.memory.get(rec.id);
    assert.ok(kept !== undefined, "W4: the record is STILL RETAINED in the store after policy revocation (access denied, record intact)");
    assert.equal(kept!.validUntil, undefined, "W4: the retained record carries NO validUntil stamp (NOT forgotten — validity-driven denial, not deletion)");
    assert.ok(stores.memory.list({ subject: KEY_PRIV }).some((m) => m.id === rec.id), "W4: the retained record is still listable under its scope");
    assert.ok(stores.memory.search({ query: "", subject: KEY_PRIV, limit: 6 }).some((h) => h.memory.id === rec.id), "W4: the retained record is still returned by a direct store search");
  });
});

// ===========================================================================
// W5 — policy-restoration: revocation is REVERSIBLE (policy-based). Same
// setup as W4 (replicated in its own scenario), then the policy is
// RESTORED => the fact is acquired again.
// ===========================================================================

test("R23-W5: policy-restoration — after revocation (absent) the policy is RESTORED and the governed private turn acquires the fact AGAIN (revocation is reversible, no forget involved)", async () => {
  await scenario("w5", async ({ dir, provider }) => {
    const stores = mkStores(dir, "priv-sess");
    const rec = stores.memory.add({ subject: KEY_PRIV, text: "MANU-PRIV-23" });

    // T1 — admitted: present.
    const rtOk1 = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_OK));
    const t1 = await turn(provider, rtOk1, "priv-sess", "before revocation neutral", { principalId: "manu-wa", governedContext: true });
    assert.ok(t1.includes("MANU-PRIV-23"), "W5/T1: the fact is PRESENT under the admitted policy");

    // T2 — revoked: absent (the record stays valid — asserted in W4).
    const rtRev = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_REV));
    const t2 = await turn(provider, rtRev, "priv-sess", "after revocation neutral", { principalId: "manu-wa", governedContext: true });
    assert.ok(!t2.includes("MANU-PRIV-23"), "W5/T2: the fact is ABSENT under the revoked policy");

    // T3 — RESTORED: rebuild with POLICY_OK again => present AGAIN.
    const rtOk2 = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_OK));
    const t3 = await turn(provider, rtOk2, "priv-sess", "after restoration neutral", { principalId: "manu-wa", governedContext: true });
    assert.ok(t3.includes("MANU-PRIV-23"), "W5/T3: the fact is PRESENT again after policy RESTORATION (revocation is policy-driven and reversible)");
    assert.equal(stores.memory.get(rec.id)!.validUntil, undefined, "W5: the record was NEVER forgotten (validUntil still undefined across revoke+restore)");
  });
});

// ===========================================================================
// W6 — restart-conversation-isolation: re-construct the stores from the
// SAME data dir (disk restart). The isolation SURVIVES the restart AND the
// group fact persists (load-at-construction is the disk-persistence
// evidence).
// ===========================================================================

test("R23-W6: restart-conversation-isolation — after a disk restart the governed GROUP turn STILL excludes the private fact and STILL includes the group fact", async () => {
  await scenario("w6", async ({ dir, provider }) => {
    const stores = mkStores(dir, "grp-sess");
    stores.memory.add({ subject: KEY_PRIV, text: "MANU-PRIV-23" });
    stores.memory.add({ subject: KEY_GRP, text: "GROUP-PUB-23" });

    // RESTART: fresh stores RE-CONSTRUCTED over the SAME dir (the
    // constructor reloads the persisted facts, memory.ts:96-102); the
    // session "grp-sess" is reloaded from disk (no re-create).
    const sessions2 = new SessionsStore(dir);
    const memory2 = new MemoryStore(dir);
    const grants2 = new GrantsStore(dir);
    grants2.grant("device-1", "tool-1");
    // Disk-persistence evidence: the re-constructed store reloaded BOTH facts.
    assert.equal(memory2.list({ subject: KEY_PRIV }).length, 1, "W6/restart: the re-constructed MemoryStore reloaded the private fact from disk");
    assert.equal(memory2.list({ subject: KEY_GRP }).length, 1, "W6/restart: the re-constructed MemoryStore reloaded the group fact from disk");

    const rt = mkRuntime(dir, provider.url, { sessions: sessions2, memory: memory2, grants: grants2 }, "oi", seam(BIND_GRP, POLICY_OK));
    const payload = await turn(provider, rt, "grp-sess", "post-restart neutral", { principalId: "manu-wa", governedContext: true });
    assert.ok(!payload.includes("MANU-PRIV-23"), "W6/group(post-restart): the private fact is STILL ABSENT (isolation survives the restart)");
    assert.ok(payload.includes("GROUP-PUB-23"), "W6/group(post-restart): the group fact is PRESENT (disk persistence across the restart)");
  });
});

// ===========================================================================
// W-HIST — session-history-non-leak: an assistant entry seeded into the
// PRIVATE session (via sessions.append) does NOT re-enter the GROUP
// conversation's context. Control: the PRIVATE governed turn on the SAME
// store DOES surface it (the session-history source reads its OWN session —
// non-vacuity: the source works, the group absence is session scoping).
// ===========================================================================

test("R23-W-HIST: session-history-non-leak — the private session's assistant entry is ABSENT from the group conversation's payload and PRESENT in the private control turn", async () => {
  await scenario("w-hist", async ({ dir, provider }) => {
    const stores = mkStores(dir, "priv-sess");
    // The GROUP session must exist for its governed turn.
    stores.sessions.create("r23-witness", "grp-sess");
    // Seed the PRIVATE session with an ASSISTANT chat entry (the exact
    // SessionsStore.append shape: Omit<SessionEntry, "seq"> = { ts, from,
    // kind, data }). This is the ONE deliberate session seeding (the fact
    // under test IS a session entry); memory facts are seeded via
    // memory.add ONLY.
    stores.sessions.append("priv-sess", {
      ts: Date.now(),
      from: "assistant",
      kind: "chat",
      data: { role: "assistant", text: "R23-ASSISTANT-SECRET" },
    });
    stores.memory.add({ subject: KEY_GRP, text: "GROUP-PUB-23" });

    // T1 — the GROUP conversation (session "grp-sess"): the private
    // session's history must NEVER enter this conversation's context.
    const rtGrp = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_GRP, POLICY_OK));
    const grp = await turn(provider, rtGrp, "grp-sess", "group neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(!grp.includes("R23-ASSISTANT-SECRET"), "W-HIST/group: the private session's assistant entry is ABSENT (assistant messages from one conversation do NOT re-enter another conversation's context)");
    assert.ok(grp.includes("GROUP-PUB-23"), "W-HIST/group: the group memory fact is PRESENT (non-vacuity: the governed group turn acquired its own scope)");

    // Control — the PRIVATE conversation (session "priv-sess"): the
    // session-history source reads ITS OWN session => the secret IS
    // surfaced (the group absence above is session scoping, not mis-seeding).
    const rtPriv = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_OK));
    const priv = await turn(provider, rtPriv, "priv-sess", "private neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(priv.includes("R23-ASSISTANT-SECRET"), "W-HIST/private(control): the own-session assistant entry IS PRESENT (the session-history source works for the owning conversation)");
  });
});

// ===========================================================================
// W-CTRL — anti-vacuity sweep on ONE shared store: an own-scope fact per
// conversation + a FOREIGN-principal fact. The governed private turn sees
// ONLY its own fact; the governed group turn sees ONLY its own fact;
// "R23-FOREIGN-23" is NEVER seen in ANY governed turn (subject-scoping
// selectivity — the negatives are scoping, not mis-seeding).
// ===========================================================================

test("R23-W-CTRL: anti-vacuity-sweep — each governed turn sees ONLY its own scope; the foreign-principal fact is NEVER seen in any governed turn", async () => {
  await scenario("w-ctrl", async ({ dir, provider }) => {
    const stores = mkStores(dir, "ctrl-sess");
    stores.memory.add({ subject: KEY_PRIV, text: "MANU-PRIV-23" });
    stores.memory.add({ subject: KEY_GRP, text: "GROUP-PUB-23" });
    stores.memory.add({ subject: "principal:intruder-23", text: "R23-FOREIGN-23" });

    // T1 — the PRIVATE conversation.
    const rtPriv = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_PRIV, POLICY_OK));
    const priv = await turn(provider, rtPriv, "ctrl-sess", "private neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(priv.includes("MANU-PRIV-23"), "W-CTRL/private: the own-scope fact is PRESENT");
    assert.ok(!priv.includes("GROUP-PUB-23"), "W-CTRL/private: the group-scope fact is ABSENT");
    assert.ok(!priv.includes("R23-FOREIGN-23"), "W-CTRL/private: the foreign-principal fact is ABSENT");

    // T2 — the GROUP conversation on the SAME store.
    const rtGrp = mkRuntime(dir, provider.url, stores, "oi", seam(BIND_GRP, POLICY_OK));
    const grp = await turn(provider, rtGrp, "ctrl-sess", "group neutral turn", { principalId: "manu-wa", governedContext: true });
    assert.ok(grp.includes("GROUP-PUB-23"), "W-CTRL/group: the own-scope fact is PRESENT");
    assert.ok(!grp.includes("MANU-PRIV-23"), "W-CTRL/group: the private-scope fact is ABSENT");
    assert.ok(!grp.includes("R23-FOREIGN-23"), "W-CTRL/group: the foreign-principal fact is ABSENT (subject-scoping selectivity: the store is NOT empty/mis-seeded — both own facts ARE retrievable in their own scopes)");
  });
});
