/**
 * G001-P15-B (REV-G-001-53) — GOVERNED CONVERSATION-SCOPED SESSIONS: the
 * SAME authenticated principal interacting across DIFFERENT conversations
 * (private vs group, different conversations, different channel accounts,
 * different devices, different senders) gets ISOLATED core-context sessions
 * — private information NEVER leaks across conversations. A shared
 * collaborative GROUP context is isolated BY DEFAULT (only an explicit,
 * host-verified authorization shares it — the frozen vocabulary).
 *
 * THE SEAM (production diff, additive + reversible + opt-in):
 *  - OrdisIntegrationOptions: NO new top-level seam. ensurePrincipalContext
 *    gains an OPTIONAL second argument (ConversationSessionScopeInput — the
 *    SAME frozen ChannelBinding shape the experimentalP14.channel seam
 *    carries). ABSENT => ensurePrincipalContext is BYTE-IDENTICAL to the
 *    pre-P15-B per-principal behaviour (the production gateway wires NO
 *    seam — verified by grep; this is production behaviour since the seam
 *    is TEST-ONLY). PRESENT + governed => conversation-scoped.
 *  - deriveConversationScopeKey (ordis-integration.ts, PURE): the canonical
 *    scope key REUSES the frozen channel-authority primitives
 *    (derivePrincipal: channel + account + authenticated sender;
 *    conversationScope: channel + conversation + private/group) + the
 *    frozen canonical-separator discipline of deriveBindingKey
 *    (NAMESPACED_KEY_SEPARATOR — separator-injecting fields are REFUSED, so
 *    the key is injective/collision-free by construction). Deterministic +
 *    restart-stable. The device dimension joins the perimeter when present.
 *  - PrincipalContextBindingStore is REUSED (ordis-identity.ts, ADDITIVE):
 *    the SAME store, the SAME atomic file, the SAME frozen validators. A
 *    scoped record is a PrincipalContextBinding record carrying the
 *    OPTIONAL conversationScopeKey marker (the frozen contract is NOT
 *    extended — validatePrincipalContextBinding does not consult unknown
 *    fields). Legacy records WITHOUT the marker load UNCHANGED (the store
 *    still fails closed on ANY corrupt record).
 *  - Revocation discipline preserved: a REVOKED scope is TERMINAL
 *    (revokeScoped + assertActiveScoped; never silently re-bound); an
 *    unresolvable principal is INACCESSIBLE; an externally supplied,
 *    incompatible session id is REFUSED (the derived scope governs).
 *
 * THE WITNESS (9 tests — B-W00 grounding + B-W01..B-W08):
 *  B-W00 derivation grounding: frozen-primitive reuse, determinism,
 *       restart-stability, injectivity (distinct perimeters => distinct
 *       keys), fail-closed refusals (separator injection, non-boolean
 *       isGroup, empty perimeter), additive-marker validator acceptance,
 *       legacy-record validity.
 *  B-W01 continuity: same sender + same conversation => the SAME derived
 *       session across turns (context persists on the ACTUAL provider
 *       payload — the legacy-governed path); the per-principal BASELINE
 *       (scope input ABSENT) stays intact and distinct (the seam does not
 *       collapse the baseline).
 *  B-W02 private vs group (THE DIRECTIVE CASE): same sender, PRIVATE vs
 *       GROUP => different derived sessions; the private fact is NOT
 *       retrievable in the group session — verified on the ACTUAL provider
 *       payload in BOTH the legacy-governed path (session scoping) AND
 *       the OI cognitive path (channel-seam memory scoping), each absence
 *       backed by a presence control.
 *  B-W03 two senders in the SAME group: each sender's private information
 *       is isolated; the shared collaborative group context is isolated by
 *       DEFAULT (mayShareIdentities grounding: no association => NO
 *       sharing; an explicit host-verified association is the ONLY path).
 *  B-W04 different channel accounts: the same sender id under DIFFERENT
 *       accounts => different derived scopes/sessions (the account
 *       dimension of the perimeter); payload isolation.
 *  B-W05 process restart: the binding is PERSISTENT and the derived key
 *       is STABLE — the stores/runtime are RE-CONSTRUCTED from the SAME
 *       data dir (disk-restart witness); the same conversation resolves
 *       the SAME session and the persisted context survives; the persisted
 *       governed registry recognizes the scoped session (D-W04-R).
 *  B-W06 external session id: an EXTERNALLY supplied, incompatible session
 *       id is REFUSED (fail closed; the derived scope governs — the anchor,
 *       foreign, non-core and already-used session ids are all refused;
 *       ensurePrincipalContext NEVER returns a non-derived id).
 *  B-W07 revocation during an open session: REFUSAL before the operation
 *       (the revoked scope loses access; ZERO mutation/acquisition after
 *       revocation; re-binding is refused — TERMINAL; the control scope is
 *       unaffected: revocation is scope-precise).
 *  B-W08 owner main-session non-contamination: other conversations and
 *       principals NEVER write into or read the owner's (Manu's) main
 *       session; the owner's own derived scope NEVER routes into it.
 *
 * SEEDING DISCIPLINE (R16/R23/P15-A): facts are seeded ONLY via
 * memory.add / session appends — NEVER via chat messages; turn messages
 * are neutral. Every absence assertion is backed by a presence control
 * (anti-vacuity). One mkdtemp data dir per scenario (removed in finally);
 * the controlled scripted provider is pure Node (NO python prerequisite).
 * The ACTUAL provider payload is captured (captureMessageContents) — the
 * witnesses assert what the provider REALLY received, in BOTH the
 * legacy-governed and the OI cognitive path.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore, validatePrincipalContextBinding } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration, deriveConversationScopeKey } from "../src/ordis-integration.ts";
import { readPersistedGovernedSessionRegistry } from "../src/ordis-identity.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { memoryScopeKey, derivePrincipal, conversationScope, mayShareIdentities } from "../src/core/channel-authority-p14.ts";
import { NAMESPACED_KEY_SEPARATOR } from "../src/ordis-pairing.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";

// ===========================================================================
// CONFIRMED FIXTURES (the R23 pattern). BIND_PRIV / BIND_GRP carry the
// IDENTICAL channel/account/sender — derivePrincipal is EQUAL for both, so
// every separation proved below is CONVERSATION-scoped, never
// principal-scoped.
// ===========================================================================

const NS = "p15bns";
const CH = "whatsapp";
const BIND_PRIV = { channel: CH, account: "acct-manu", conversation: "priv-1", isGroup: false, sender: "manu-wa" };
const BIND_GRP = { channel: CH, account: "acct-manu", conversation: "grp-1", isGroup: true, sender: "manu-wa" };
const POLICY_OK = { actionWhitelist: ["memory.read"], readableMemory: [NS], authorizedGroups: ["grp-1"] };
const GATE = { readAction: "memory.read" };
const KEY_PRIV = memoryScopeKey(BIND_PRIV, NS);
const KEY_GRP = memoryScopeKey(BIND_GRP, NS);

// Deterministic "calibrated" accounting adapter (the OI authoritative path
// fails closed on an "estimated" adapter — the R23/P15-A fixture pattern).
const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");

/** The derived scope key of a binding (the derivation must succeed for the
 *  confirmed fixtures — a failure here is a fixture error, not a refusal
 *  under test). */
function keyOf(binding: unknown): string {
  const r = deriveConversationScopeKey(binding as any);
  if (!r.ok) throw new Error("fixture derivation refused: " + r.reason);
  return r.value;
}

/** The R23 channel seam for the OI/legacy channel columns (binding +
 *  policy + ns + gate). */
function seam(binding: unknown, policy: unknown): unknown {
  return { binding, policy, memoryNamespace: NS, memoryAuthority: GATE };
}

// ===========================================================================
// The OrdisIntegration rig (the E-BC03/E-RC04 component-rig pattern: REAL
// stores + REAL PresenceGateway + REAL OrdisIntegration; the ONLY doubles
// are the disclosed chat bridge — never reached here — and the audit sink).
// ===========================================================================

type Rig = {
  integration: OrdisIntegration;
  sessions: SessionsStore;
  grants: GrantsStore;
  dir: string;
};

function mkIntegration(dir: string, opts: { ownerPrincipalId?: string } = {}): Rig {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    // DISCLOSED test double: the mission chat bridge — NEVER reached by
    // this suite (no governed delegation is exercised here).
    chat: async () => ({ text: "" }),
    principalId: "p15b-host",
    ownerAuthorizations: ["fs.read"],
    principalPolicy: ["fs.read"],
    developmentOnly: true,
  });
  const integration = new OrdisIntegration({
    enabled: true,
    dataDir: dir,
    sessions,
    audit: { note: () => { /* observational */ } },
    grants,
    presence,
    ...(opts.ownerPrincipalId ? { ownerPrincipalId: opts.ownerPrincipalId } : {}),
  });
  const boot = integration.bootstrapIdentity();
  if (!boot.ok) throw new Error("the identity bootstrap failed: " + boot.reason);
  return { integration, sessions, grants, dir };
}

/** The ensure helper: the scoped resolution MUST succeed for the confirmed
 *  fixtures (a refusal here is a fixture/production error). */
function ensureScoped(rig: Rig, principalId: string, binding: unknown): string {
  const r = rig.integration.ensurePrincipalContext(principalId, { binding } as any);
  if (!r.ok) throw new Error("ensurePrincipalContext(scoped) refused: " + r.reason);
  return r.value.coreContextSessionId;
}

// ===========================================================================
// Runtime harness (the R23/P15-A pattern): the REAL ChatRuntime over the
// rig's sessions + a fresh MemoryStore/GrantsStore, with the scripted
// provider capturing the ACTUAL message contents of every inference.
// ===========================================================================

function mkRuntime(dir: string, url: string, sessions: SessionsStore, contextMode: "legacy" | "oi", channel?: unknown): any {
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  // OI authority: a WIRED GrantsStore with at least one grant (unwired
  // grants => authority "unavailable" => the OI compile FAILS CLOSED — the
  // R23 fixture pattern).
  grants.grant("device-1", "tool-1");
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{
      id: "p15b-provider", name: "P15-B controlled", baseUrl: url,
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "p15b-provider", modelId: "qwen-test", effort: "none" },
  });
  return new ChatRuntime({
    settings,
    sessions,
    memory,
    grants,
    callDevice: async () => ({}),
    contextMode,
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "p15b-witness" }),
    // R23 SURFACE: the channel seam is what the OI cognitive loop resolves
    // the conversation-scoped acquisition subject from. An UNWIRED runtime
    // is the D-RG02 baseline, NOT the channel surface.
    ...(channel ? { experimentalP14: { channel } } : {}),
  } as any);
}

/** ONE governed turn on the REAL ChatRuntime, returning the ACTUAL message
 *  payload the controlled provider received. The vacuity guard: every
 *  absence assertion below is only meaningful if the turn actually
 *  produced a captured inference carrying contents. */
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
  const dir = mkdtempSync(join(tmpdir(), "oi-p15b-" + prefix + "-"));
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

const GOVERNED = (principalId: string) => ({ principalId, governedContext: true });

// ===========================================================================
// B-W00 — DERIVATION GROUNDING (pure): frozen-primitive reuse,
// determinism, restart-stability, injectivity, fail-closed refusals,
// additive-marker validator acceptance + legacy-record validity.
// ===========================================================================

test("P15B-B-W00: derivation grounding — the key REUSES derivePrincipal + conversationScope + the canonical separator; deterministic; injective over the full perimeter; fail-closed refusals; the additive marker keeps the frozen validator + legacy records valid", () => {
  const kPriv = keyOf(BIND_PRIV);
  const kGrp = keyOf(BIND_GRP);
  // Frozen-primitive reuse: the canonical key IS derivePrincipal + SEP +
  // conversationScope (no ad-hoc vocabulary).
  assert.equal(kPriv, derivePrincipal(BIND_PRIV) + NAMESPACED_KEY_SEPARATOR + conversationScope(BIND_PRIV), "the private key IS the frozen-primitive composition");
  assert.equal(kGrp, derivePrincipal(BIND_GRP) + NAMESPACED_KEY_SEPARATOR + conversationScope(BIND_GRP), "the group key IS the frozen-primitive composition");
  // SAME principal (identical channel/account/sender) => DISTINCT keys:
  // the separation is CONVERSATION-scoped, never principal-scoped.
  assert.equal(derivePrincipal(BIND_PRIV), derivePrincipal(BIND_GRP), "the two bindings derive the SAME principal (the R23 guarantee)");
  assert.notEqual(kPriv, kGrp, "private vs group => DISTINCT scope keys");
  // Determinism + restart-stability: the SAME inputs re-derive the SAME key.
  assert.equal(keyOf(BIND_PRIV), kPriv, "deterministic re-derivation (restart-stable)");
  // The device dimension joins the perimeter.
  const BIND_DEV = { ...BIND_PRIV, device: "dev-1" };
  const kDev = keyOf(BIND_DEV);
  assert.ok(kDev.startsWith(kPriv + NAMESPACED_KEY_SEPARATOR), "the device variant extends the base perimeter");
  assert.ok(kDev.endsWith(NAMESPACED_KEY_SEPARATOR + "device:dev-1"), "the device dimension is part of the key");
  assert.notEqual(kDev, kPriv, "a different device => a different key");
  // Injectivity over the full perimeter: distinct perimeters => distinct keys.
  const BIND_ACCT2 = { ...BIND_PRIV, account: "acct-other" };
  const BIND_SENDER2 = { ...BIND_PRIV, sender: "other-wa" };
  const BIND_CONV2 = { ...BIND_PRIV, conversation: "priv-2" };
  const keys = [kPriv, kGrp, keyOf(BIND_DEV), keyOf(BIND_ACCT2), keyOf(BIND_SENDER2), keyOf(BIND_CONV2)].map((k) => String(k));
  assert.equal(new Set(keys).size, keys.length, "six distinct perimeters => six distinct keys (collision-free by construction)");
  // Fail-closed refusals (each is an EXPLICIT refusal, never a default).
  const refusals: Array<[string, unknown]> = [
    ["channel separator injection", { ...BIND_PRIV, channel: "wa" + NAMESPACED_KEY_SEPARATOR + "x" }],
    ["account separator injection", { ...BIND_PRIV, account: "ac" + NAMESPACED_KEY_SEPARATOR + "x" }],
    ["conversation separator injection", { ...BIND_PRIV, conversation: "cv" + NAMESPACED_KEY_SEPARATOR + "x" }],
    ["sender separator injection", { ...BIND_PRIV, sender: "sd" + NAMESPACED_KEY_SEPARATOR + "x" }],
    ["device separator injection", { ...BIND_PRIV, device: "dv" + NAMESPACED_KEY_SEPARATOR + "x" }],
    ["empty channel", { ...BIND_PRIV, channel: "" }],
    ["empty account", { ...BIND_PRIV, account: "  " }],
    ["empty conversation", { ...BIND_PRIV, conversation: "" }],
    ["non-boolean isGroup", { ...BIND_PRIV, isGroup: "yes" }],
    ["absent isGroup", { channel: CH, account: "a", conversation: "c" }],
    ["empty sender when present", { ...BIND_PRIV, sender: "" }],
    ["empty device when present", { ...BIND_PRIV, device: "" }],
    ["absent binding", undefined],
  ];
  for (const [name, binding] of refusals) {
    const r = deriveConversationScopeKey(binding as any);
    assert.equal(r.ok, false, name + " => explicit refusal (fail closed; never defaulted)");
    if (!r.ok) assert.ok(r.reason.startsWith("P15-B:"), name + " => the refusal states WHY");
  }
  // Additive marker: the frozen validator accepts a scoped record (it does
  // NOT consult unknown fields) AND legacy records (marker ABSENT) remain
  // valid — the backward-compatibility requirement.
  const base = {
    schemaVersion: "principal-context-binding-v1",
    bindingId: "b-1",
    assistantId: "ordis",
    principalId: "p-1",
    ownerRef: { technicalPrincipalId: "p-1", logicalOwner: "owner-1" },
    coreContextSessionId: "s-1",
    scopedSurfaces: ["conversation"],
    createdAt: 1,
    updatedAt: 1,
  };
  const scoped = { ...base, conversationScopeKey: kPriv };
  assert.equal(validatePrincipalContextBinding(scoped as any), null, "the frozen validator accepts the additive scope marker");
  assert.equal(validatePrincipalContextBinding(base as any), null, "the frozen validator still accepts the legacy record (no marker)");
});

// ===========================================================================
// B-W01 — CONTINUITY: same sender + same conversation => the SAME derived
// session across turns (context persists on the ACTUAL provider payload,
// legacy-governed path). The per-principal BASELINE (scope input ABSENT)
// stays intact and distinct (the seam never collapses the baseline).
// ===========================================================================

test("P15B-B-W01: continuity — same sender + same conversation resolves the SAME derived session across turns; the ACTUAL provider payload shows the context persisting; the ABSENT-scope baseline stays intact and distinct", async () => {
  await scenario("w1", async ({ dir, provider }) => {
    const rig = mkIntegration(dir);
    const PID = "p15b-w1-device";
    // T1 + T2 — the SAME (principal, conversation) resolves the SAME
    // session (deterministic derivation + persistent binding).
    const s1 = ensureScoped(rig, PID, BIND_PRIV);
    const s2 = ensureScoped(rig, PID, BIND_PRIV);
    assert.equal(s1, s2, "the same conversation resolves the SAME derived session (continuity)");
    const sess = rig.sessions.get(s1);
    assert.ok(sess !== undefined, "the derived session exists");
    assert.equal(sess!.kind, "core", "the derived session is kind 'core'");
    // The binding record carries the derived scope key (REUSE of the
    // PrincipalContextBindingStore — no second store).
    const rec = rig.integration.principalBindings.getScopedBinding(PID, keyOf(BIND_PRIV));
    assert.ok(rec !== null, "the scoped binding record exists in the SAME store");
    assert.equal(rec!.conversationScopeKey, keyOf(BIND_PRIV), "the record carries the derived scope key");
    assert.equal(rec!.coreContextSessionId, s1, "the record points at the derived session");
    // BASELINE CONTROL (the seam ABSENT): the per-principal resolution is
    // INTACT and DISTINCT from the scoped session (the seam never
    // collapses the production baseline).
    const base1 = rig.integration.ensurePrincipalContext(PID);
    assert.ok(base1.ok, "the ABSENT-scope baseline still resolves");
    const base2 = rig.integration.ensurePrincipalContext(PID);
    assert.ok(base2.ok && base1.ok && base2.value.coreContextSessionId === base1.value.coreContextSessionId, "the baseline is stable (per-principal, as before)");
    assert.notEqual(base1.ok ? base1.value.coreContextSessionId : "", s1, "the baseline session is DISTINCT from the scoped session");
    // ACTUAL provider payload (legacy-governed path): turn 1 then turn 2
    // on the derived session — turn 2's payload CARRIES turn 1 (the
    // context persists); turn 1's payload NEVER carries turn 2.
    const rt = mkRuntime(dir, provider.url, rig.sessions, "legacy");
    const t1 = await turn(provider, rt, s1, "P15B-W1-TURN-ONE-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(!t1.includes("P15B-W1-TURN-TWO-NEUTRAL"), "T1: no future content (trivial non-leak)");
    const t2 = await turn(provider, rt, s1, "P15B-W1-TURN-TWO-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(t2.includes("P15B-W1-TURN-ONE-NEUTRAL"), "T2: the ACTUAL payload carries the earlier turn of the SAME conversation (context persists)");
    assert.ok(t2.includes("P15B-W1-TURN-TWO-NEUTRAL"), "T2: the current message is carried (non-vacuity: the turn really ran)");
    // The baseline session holds NONE of the scoped conversation's content
    // (the two sessions stay isolated).
    const basePayload = await turn(provider, rt, base1.ok ? base1.value.coreContextSessionId : "main", "P15B-W1-BASE-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(!basePayload.includes("P15B-W1-TURN-ONE-NEUTRAL"), "the baseline session NEVER carries the scoped conversation's content");
  });
});

// ===========================================================================
// B-W02 — THE DIRECTIVE CASE: same sender, PRIVATE vs GROUP => different
// derived sessions; the private fact is NOT retrievable in the group
// session. Verified on the ACTUAL provider payload in BOTH the
// legacy-governed path (session scoping) AND the OI cognitive path
// (channel-seam memory scoping), every absence backed by a presence
// control.
// ===========================================================================

test("P15B-B-W02: private vs group — same sender, different conversation kind => different derived sessions; the private fact is ABSENT from the group session's ACTUAL payload in BOTH the legacy-governed AND the OI path (presence controls back every absence)", async () => {
  await scenario("w2", async ({ dir, provider }) => {
    const rig = mkIntegration(dir);
    const PID = "p15b-w2-device";
    // The SAME sender (identical channel/account/sender) resolves TWO
    // DISTINCT sessions: private vs group.
    const sPriv = ensureScoped(rig, PID, BIND_PRIV);
    const sGrp = ensureScoped(rig, PID, BIND_GRP);
    assert.notEqual(sPriv, sGrp, "private vs group => DIFFERENT derived sessions (same sender)");
    assert.notEqual(keyOf(BIND_PRIV), keyOf(BIND_GRP), "the derived scope keys diverge");
    // ---- LEGACY-GOVERNED COLUMN (session scoping) ----------------------
    // Seed the PRIVATE session with an assistant entry (the ONE deliberate
    // session seeding — the fact under test IS a session entry; R23 W-HIST
    // pattern). Turn messages are neutral.
    rig.sessions.append(sPriv, { ts: Date.now(), from: "assistant", kind: "chat", data: { role: "assistant", text: "P15B-W2-PRIV-SECRET-LEGACY" } });
    const rtLegacy = mkRuntime(dir, provider.url, rig.sessions, "legacy");
    // The GROUP session's governed turn: the private session's entry must
    // NEVER enter this conversation's context.
    const grpPayload = await turn(provider, rtLegacy, sGrp, "P15B-W2-GRP-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(!grpPayload.includes("P15B-W2-PRIV-SECRET-LEGACY"), "legacy/group: the private session's entry is ABSENT (session scoping)");
    assert.ok(grpPayload.includes("P15B-W2-GRP-NEUTRAL"), "legacy/group: the current message is carried (non-vacuity)");
    // CONTROL — the PRIVATE session's own governed turn surfaces it (the
    // session-history source works for the owning conversation: the group
    // absence above is SCOPING, not mis-seeding).
    const privPayload = await turn(provider, rtLegacy, sPriv, "P15B-W2-PRIV-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(privPayload.includes("P15B-W2-PRIV-SECRET-LEGACY"), "legacy/private(control): the own-session entry IS present (non-vacuity)");
    // ---- OI COGNITIVE COLUMN (channel-seam memory scoping) -------------
    // The OI column drives a DEDICATED memory store (seeded below) over the
    // SAME data dir; the legacy column above used mkRuntime's own stores.
    const memStore = new MemoryStore(dir);
    memStore.add({ subject: KEY_PRIV, text: "P15B-W2-PRIV-FACT-OI" });
    memStore.add({ subject: KEY_GRP, text: "P15B-W2-GRP-FACT-OI" });
    // Anti-vacuity ground: BOTH facts EXIST in the store.
    assert.equal(memStore.list({ subject: KEY_PRIV }).length, 1, "the private fact is seeded");
    assert.equal(memStore.list({ subject: KEY_GRP }).length, 1, "the group fact is seeded");
    // Rebuild the OI runtimes over the seeded memory: mkRuntime creates a
    // fresh MemoryStore — so drive the OI turns through a runtime wired to
    // THIS store (the R23 harness pattern).
    const settings = new SettingsStore(dir + "-oi");
    settings.save({
      providers: [{
        id: "p15b-provider-oi", name: "P15-B controlled OI", baseUrl: provider.url,
        models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
      }],
      default: { providerId: "p15b-provider-oi", modelId: "qwen-test", effort: "none" },
    });
    const grants = new GrantsStore(dir + "-oi");
    grants.grant("device-1", "tool-1");
    const mkOi = (channel: unknown) => new ChatRuntime({
      settings,
      sessions: rig.sessions,
      memory: memStore,
      grants,
      callDevice: async () => ({}),
      contextMode: "oi",
      accountingAdapter: ACCOUNTING,
      host: () => ({ platform: "linux", arch: "x64", hostname: "p15b-witness" }),
      ...(channel ? { experimentalP14: { channel } } : {}),
    } as any);
    // The GROUP conversation: the private fact is EXCLUDED (SAME sender),
    // the group fact IS included (non-vacuity: the mechanism works — the
    // absence is SCOPING, not a dead mechanism).
    const rtOiGrp = mkOi(seam(BIND_GRP, POLICY_OK));
    const oiGrp = await turn(provider, rtOiGrp, sGrp, "P15B-W2-OI-GRP-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(!oiGrp.includes("P15B-W2-PRIV-FACT-OI"), "OI/group: the private-scope fact is ABSENT (SAME sender — conversation-scoped, never principal-scoped)");
    assert.ok(!oiGrp.includes("P15B-W2-PRIV-SECRET-LEGACY"), "OI/group: the private session's entry is ABSENT too");
    assert.ok(oiGrp.includes("P15B-W2-GRP-FACT-OI"), "OI/group: the group-scope fact is PRESENT (non-vacuity)");
    // CONTROL — the PRIVATE conversation acquires the private fact and
    // excludes the group fact (stable in BOTH directions).
    const rtOiPriv = mkOi(seam(BIND_PRIV, POLICY_OK));
    const oiPriv = await turn(provider, rtOiPriv, sPriv, "P15B-W2-OI-PRIV-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(oiPriv.includes("P15B-W2-PRIV-FACT-OI"), "OI/private(control): the private-scope fact is PRESENT");
    assert.ok(!oiPriv.includes("P15B-W2-GRP-FACT-OI"), "OI/private: the group-scope fact is ABSENT");
    assert.ok(oiPriv.includes("P15B-W2-PRIV-SECRET-LEGACY"), "OI/private(control): the own-session entry IS present (the session-history source works)");
  });
});

// ===========================================================================
// B-W03 — TWO SENDERS in the SAME group: each sender's private information
// is isolated; the shared collaborative group context is isolated BY
// DEFAULT (an explicit, host-verified association is the ONLY sharing path
// — the frozen vocabulary).
// ===========================================================================

test("P15B-B-W03: two senders in the SAME group — each sender's private information is isolated; the shared group context is isolated BY DEFAULT (explicit authorization is the ONLY sharing path)", async () => {
  await scenario("w3", async ({ dir, provider }) => {
    // Grounding (the frozen vocabulary): two senders on the SAME account +
    // conversation are DIFFERENT principals; mayShareIdentities is FALSE
    // without an explicit association and TRUE only WITH one.
    const BIND_G_A = { channel: CH, account: "acct-shared", conversation: "grp-shared", isGroup: true, sender: "alice-wa" };
    const BIND_G_B = { channel: CH, account: "acct-shared", conversation: "grp-shared", isGroup: true, sender: "bob-wa" };
    const BIND_ALICE_PRIV = { channel: CH, account: "acct-shared", conversation: "priv-alice", isGroup: false, sender: "alice-wa" };
    const pA = derivePrincipal(BIND_G_A);
    const pB = derivePrincipal(BIND_G_B);
    assert.notEqual(pA, pB, "two senders on the SAME account => DIFFERENT principals (R09/BC07)");
    assert.equal(mayShareIdentities(BIND_G_A, BIND_G_B, []), false, "DEFAULT: no association => NO sharing (the group context is isolated by default)");
    const assoc = [{ principal: pA, associated: [pB] }];
    assert.equal(mayShareIdentities(BIND_G_A, BIND_G_B, assoc), true, "an explicit, host-verified association is the ONLY sharing path");
    // The derived scope keys diverge per sender.
    assert.notEqual(keyOf(BIND_G_A), keyOf(BIND_G_B), "the same group + same account but different senders => DIFFERENT scope keys");
    // Runtime proof on the OI path (the ACTUAL provider payload).
    const rig = mkIntegration(dir);
    const sA = ensureScoped(rig, pA, BIND_G_A);
    const sB = ensureScoped(rig, pB, BIND_G_B);
    assert.notEqual(sA, sB, "two senders => DIFFERENT derived sessions (even in the SAME group conversation)");
    const memStore = new MemoryStore(dir);
    const K_ALICE_PRIV = memoryScopeKey(BIND_ALICE_PRIV, NS);
    const K_ALICE_GRP = memoryScopeKey(BIND_G_A, NS);
    const K_BOB_GRP = memoryScopeKey(BIND_G_B, NS);
    memStore.add({ subject: K_ALICE_PRIV, text: "P15B-W3-ALICE-PRIV-FACT" });
    memStore.add({ subject: K_ALICE_GRP, text: "P15B-W3-ALICE-GROUP-FACT" });
    memStore.add({ subject: K_BOB_GRP, text: "P15B-W3-BOB-GROUP-FACT" });
    const settings = new SettingsStore(dir + "-oi");
    settings.save({
      providers: [{ id: "p15b-provider-oi", name: "P15-B controlled OI", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
      default: { providerId: "p15b-provider-oi", modelId: "qwen-test", effort: "none" },
    });
    const grants = new GrantsStore(dir + "-oi");
    grants.grant("device-1", "tool-1");
    const POLICY_SHARED = { actionWhitelist: ["memory.read"], readableMemory: [NS], authorizedGroups: ["grp-shared"] };
    const mkOi = (channel: unknown) => new ChatRuntime({
      settings, sessions: rig.sessions, memory: memStore, grants,
      callDevice: async () => ({}), contextMode: "oi", accountingAdapter: ACCOUNTING,
      host: () => ({ platform: "linux", arch: "x64", hostname: "p15b-witness" }),
      ...(channel ? { experimentalP14: { channel } } : {}),
    } as any);
    // BOB in the shared group: his OWN group fact is PRESENT (non-vacuity);
    // ALICE's private fact AND ALICE's group fact are ABSENT (the shared
    // group context is NOT shared by default).
    const bobPayload = await turn(provider, mkOi(seam(BIND_G_B, POLICY_SHARED)), sB, "P15B-W3-BOB-NEUTRAL", GOVERNED("bob-wa"));
    assert.ok(bobPayload.includes("P15B-W3-BOB-GROUP-FACT"), "bob/group: his own group-scope fact is PRESENT (non-vacuity)");
    assert.ok(!bobPayload.includes("P15B-W3-ALICE-PRIV-FACT"), "bob/group: ALICE's PRIVATE fact is ABSENT (each sender's private information is isolated)");
    assert.ok(!bobPayload.includes("P15B-W3-ALICE-GROUP-FACT"), "bob/group: ALICE's group-scope fact is ABSENT (the group context is per-sender isolated BY DEFAULT)");
    // ALICE in the shared group: her own facts PRESENT; BOB's fact ABSENT.
    const alicePayload = await turn(provider, mkOi(seam(BIND_G_A, POLICY_SHARED)), sA, "P15B-W3-ALICE-NEUTRAL", GOVERNED("alice-wa"));
    assert.ok(alicePayload.includes("P15B-W3-ALICE-GROUP-FACT"), "alice/group: her own group-scope fact is PRESENT (non-vacuity)");
    assert.ok(!alicePayload.includes("P15B-W3-ALICE-PRIV-FACT"), "alice/group: her OWN PRIVATE fact is ABSENT from the group context (private memory is NEVER reachable in a group — the per-sender directive case)");
    assert.ok(!alicePayload.includes("P15B-W3-BOB-GROUP-FACT"), "alice/group: BOB's group-scope fact is ABSENT");
  });
});

// ===========================================================================
// B-W04 — DIFFERENT CHANNEL ACCOUNTS: the same sender id under different
// accounts => different derived scopes/sessions (the account dimension of
// the perimeter); payload isolation on the legacy-governed path.
// ===========================================================================

test("P15B-B-W04: different channel accounts — the same sender id under DIFFERENT accounts => different derived scopes/sessions; the account-A fact is ABSENT from account-B's session payload (presence control backstops)", async () => {
  await scenario("w4", async ({ dir, provider }) => {
    const BIND_ACCT1 = { channel: CH, account: "acct-1", conversation: "priv-1", isGroup: false, sender: "manu-wa" };
    const BIND_ACCT2 = { channel: CH, account: "acct-2", conversation: "priv-1", isGroup: false, sender: "manu-wa" };
    // Same sender id, SAME conversation id — ONLY the account differs.
    assert.equal(BIND_ACCT1.sender, BIND_ACCT2.sender, "the sender id is IDENTICAL in both fixtures");
    assert.equal(BIND_ACCT1.conversation, BIND_ACCT2.conversation, "the conversation id is IDENTICAL in both fixtures");
    assert.notEqual(derivePrincipal(BIND_ACCT1), derivePrincipal(BIND_ACCT2), "the account is part of the principal derivation => DIFFERENT principals");
    assert.notEqual(keyOf(BIND_ACCT1), keyOf(BIND_ACCT2), "different accounts => DIFFERENT scope keys");
    const rig = mkIntegration(dir);
    const PID = "p15b-w4-device";
    const s1 = ensureScoped(rig, PID, BIND_ACCT1);
    const s2 = ensureScoped(rig, PID, BIND_ACCT2);
    assert.notEqual(s1, s2, "different accounts => DIFFERENT derived sessions");
    // Seed account-1's session with a private entry.
    rig.sessions.append(s1, { ts: Date.now(), from: "assistant", kind: "chat", data: { role: "assistant", text: "P15B-W4-ACCT1-SECRET" } });
    const rt = mkRuntime(dir, provider.url, rig.sessions, "legacy");
    // Account-2's governed turn: the account-1 fact is ABSENT.
    const p2 = await turn(provider, rt, s2, "P15B-W4-ACCT2-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(!p2.includes("P15B-W4-ACCT1-SECRET"), "account-2: the account-1 session's entry is ABSENT (the account dimension isolates)");
    assert.ok(p2.includes("P15B-W4-ACCT2-NEUTRAL"), "account-2: the current message is carried (non-vacuity)");
    // CONTROL — account-1's own governed turn surfaces its entry.
    const p1 = await turn(provider, rt, s1, "P15B-W4-ACCT1-NEUTRAL", GOVERNED("manu-wa"));
    assert.ok(p1.includes("P15B-W4-ACCT1-SECRET"), "account-1(control): the own-session entry IS present (non-vacuity)");
    assert.ok(!p1.includes("P15B-W4-ACCT2-NEUTRAL"), "account-1: no future content (trivial non-leak)");
  });
});

// ===========================================================================
// B-W05 — PROCESS RESTART: the binding is PERSISTENT and the derived key
// is STABLE. The stores/runtime are RE-CONSTRUCTED from the SAME data dir
// (the disk-restart witness: the constructor load IS the persistence
// evidence); the same conversation resolves the SAME session and the
// persisted context survives; the persisted governed registry recognizes
// the scoped session (D-W04-R persisted non-downgrade).
// ===========================================================================

test("P15B-B-W05: restart — the binding is PERSISTENT and the derived key is STABLE: after a disk restart the same conversation resolves the SAME session, the persisted context survives, and the persisted governed registry recognizes the scoped session", async () => {
  await scenario("w5", async ({ dir, provider }) => {
    const rig = mkIntegration(dir);
    const PID = "p15b-w5-device";
    const derivedKey = keyOf(BIND_PRIV);
    const s1 = ensureScoped(rig, PID, BIND_PRIV);
    // Pre-restart activity on the derived session (legacy-governed path).
    const rt = mkRuntime(dir, provider.url, rig.sessions, "legacy");
    const pre = await turn(provider, rt, s1, "P15B-W5-PRE-RESTART", GOVERNED("manu-wa"));
    assert.ok(pre.includes("P15B-W5-PRE-RESTART"), "pre-restart: the turn ran (non-vacuity)");
    // DISK EVIDENCE: the binding record (with the derived scope key) is in
    // the SAME atomic file the pre-P15-B store writes (0o600).
    // The EXISTING store layout: OrdisIntegration passes <dir>/ordis as
    // the store's data dir and the store appends "ordis" again (the
    // pre-P15-B layout — UNCHANGED; the scoped records ride the SAME file).
    const bindingFile = join(dir, "ordis", "ordis", "principal-context-bindings.json");
    const rawRecords = JSON.parse(readFileSync(bindingFile, "utf-8")) as Array<Record<string, unknown>>;
    const diskRec = rawRecords.find((r) => r.principalId === PID && r.conversationScopeKey === derivedKey);
    assert.ok(diskRec !== undefined, "the scoped record is PERSISTED in the binding file");
    assert.equal(diskRec!.coreContextSessionId, s1, "the persisted record points at the derived session");
    // ---- RESTART: re-construct EVERYTHING from the SAME data dir --------
    const sessions2 = new SessionsStore(join(dir, "sessions"));
    const grants2 = new GrantsStore(join(dir, "grants"));
    grants2.grant("local", "fs.read");
    const memory2 = new MemoryStore(dir);
    const presence2 = new PresenceGateway({
      dataDir: dir, grants: grants2, chat: async () => ({ text: "" }),
      principalId: "p15b-host", ownerAuthorizations: ["fs.read"], principalPolicy: ["fs.read"], developmentOnly: true,
    });
    const integration2 = new OrdisIntegration({
      enabled: true, dataDir: dir, sessions: sessions2, audit: { note: () => { /* observational */ } },
      grants: grants2, presence: presence2,
    });
    const boot2 = integration2.bootstrapIdentity();
    assert.ok(boot2.ok, "the identity reloaded after the restart (never auto-repaired, never re-created)");
    // The SAME conversation resolves the SAME session (restart-stable).
    const r2 = integration2.ensurePrincipalContext(PID, { binding: BIND_PRIV } as any);
    assert.ok(r2.ok, "the scoped resolution survives the restart");
    assert.equal(r2.ok ? r2.value.coreContextSessionId : "", s1, "the SAME conversation resolves the SAME session after the restart");
    const reloaded = sessions2.get(s1);
    assert.ok(reloaded !== undefined, "the derived session reloaded from disk");
    assert.equal(reloaded!.kind, "core", "the reloaded session keeps kind 'core'");
    // The persisted context SURVIVES the restart (the pre-restart turn is
    // in the reloaded session; the post-restart payload carries it).
    assert.ok(reloaded!.entries.some((e) => JSON.stringify(e.data ?? "").includes("P15B-W5-PRE-RESTART")), "the pre-restart entry survived the restart");
    const rt2 = mkRuntime(dir, provider.url, sessions2, "legacy");
    void memory2;
    const post = await turn(provider, rt2, s1, "P15B-W5-POST-RESTART", GOVERNED("manu-wa"));
    assert.ok(post.includes("P15B-W5-PRE-RESTART"), "post-restart: the ACTUAL payload carries the PRE-restart context (the context persists across the restart)");
    assert.ok(post.includes("P15B-W5-POST-RESTART"), "post-restart: the current message is carried (non-vacuity)");
    // The re-derived key equals the persisted marker (stability of the
    // derivation itself).
    assert.equal(keyOf(BIND_PRIV), derivedKey, "the derivation re-derives the SAME key (restart-stable)");
    // The persisted governed registry RECOGNIZES the scoped session
    // (D-W04-R: the legacy surface NEVER downgrades a governed session —
    // a caller cannot smuggle the scoped session as a plain session).
    // The SAME data dir the GATEWAY passes (join(dataDir, "ordis") — the
    // gateway's own call site; the registry reads <dir>/ordis/ordis/*.json).
    const registry = readPersistedGovernedSessionRegistry(join(dir, "ordis"));
    assert.equal(registry.state, "ok", "the persisted governed registry is readable");
    assert.ok(registry.sessionIds.has(s1), "the scoped session is RECOGNIZED as governed after the restart");
  });
});

// ===========================================================================
// B-W06 — EXTERNAL SESSION ID: an EXTERNALLY supplied, incompatible
// session id is REFUSED (fail closed; the derived scope governs; a caller
// cannot smuggle a session id outside the derived scope).
// ===========================================================================

test("P15B-B-W06: external session id REFUSED — the anchor, foreign, non-core, absent and already-used session ids are all refused (fail closed); ensurePrincipalContext NEVER returns a non-derived id; the scoped sessions stay recognized as governed", async () => {
  await scenario("w6", async ({ dir, provider }) => {
    const rig = mkIntegration(dir);
    const PID = "p15b-w6-device";
    const store = rig.integration.principalBindings;
    const ident = rig.integration.identityStore.getIdentity();
    assert.ok(ident !== undefined, "the identity is live (the rig bootstrapped it)");
    const anchorId = ident!.coreSessionId;
    const ownerRef = { technicalPrincipalId: PID, logicalOwner: "manu-owner" };
    // REFUSAL ROWS (the binding surface refuses every incompatible,
    // externally supplied session id — the derived scope governs).
    // 1. The identity ANCHOR (CF-D02: the anchor is NEVER a context).
    const rAnchor = store.bindScoped({ principalId: PID + "-w6b", ownerRef, coreContextSessionId: anchorId, conversationScopeKey: keyOf(BIND_PRIV) });
    assert.equal(rAnchor.ok, false, "the ANCHOR session id is REFUSED (CF-D02)");
    // 2. A foreign NON-core session.
    const foreignChat = rig.sessions.create("p15b-w6-foreign-chat", undefined, "chat");
    const rChat = store.bindScoped({ principalId: PID + "-w6c", ownerRef, coreContextSessionId: foreignChat.id, conversationScopeKey: keyOf(BIND_PRIV) });
    assert.equal(rChat.ok, false, "a non-core foreign session id is REFUSED");
    // 3. An ABSENT session id.
    const rAbsent = store.bindScoped({ principalId: PID + "-w6d", ownerRef, coreContextSessionId: "zz-p15b-absent", conversationScopeKey: keyOf(BIND_PRIV) });
    assert.equal(rAbsent.ok, false, "an absent session id is REFUSED (never invented)");
    // 4. An ALREADY-USED session (the derived scope of another principal):
    //    the legitimate derivation comes FIRST (non-vacuity: the derived
    //    session exists), then the foreign claim on it is REFUSED.
    const s1 = ensureScoped(rig, PID, BIND_PRIV);
    const rUsed = store.bindScoped({ principalId: PID + "-w6e", ownerRef, coreContextSessionId: s1, conversationScopeKey: keyOf(BIND_GRP) });
    assert.equal(rUsed.ok, false, "a session ALREADY used by another scope's binding is REFUSED (D-CE-4 across record kinds)");
    // DERIVED-SCOPE GOVERNS: ensurePrincipalContext returns ONLY derived
    // sessions — repeated resolution is stable, distinct perimeters
    // diverge, and a foreign session id is NEVER returned.
    const s2 = ensureScoped(rig, PID, BIND_GRP);
    assert.notEqual(s1, s2, "distinct perimeters => distinct derived sessions");
    const s1again = ensureScoped(rig, PID, BIND_PRIV);
    assert.equal(s1again, s1, "repeated resolution returns the SAME derived session");
    const foreignCore = rig.sessions.create("p15b-w6-foreign-core", undefined, "core");
    const returned = [s1, s2, s1again];
    assert.ok(!returned.includes(foreignCore.id), "a FOREIGN session id is NEVER returned by the derivation");
    assert.ok(!returned.includes(anchorId), "the ANCHOR session id is NEVER returned by the derivation");
    // GOVERNED RECOGNITION: the scoped sessions are recognized as governed
    // by the persisted registry (the legacy surface never downgrades them).
    const registry = readPersistedGovernedSessionRegistry(join(dir, "ordis"));
    assert.equal(registry.state, "ok", "the persisted governed registry is readable");
    assert.ok(registry.sessionIds.has(s1) && registry.sessionIds.has(s2), "both scoped sessions are recognized as governed (a caller cannot smuggle them as plain sessions)");
    // Non-vacuity: the derived sessions exist as kind "core" with scoped records.
    assert.equal(rig.sessions.get(s1)!.kind, "core", "the derived session is kind 'core'");
    assert.ok(store.getScopedBinding(PID, keyOf(BIND_PRIV)) !== null, "the scoped record exists (the legitimate derivation WORKS)");
    void provider;
  });
});

// ===========================================================================
// B-W07 — REVOCATION DURING AN OPEN SESSION: REFUSAL before the operation
// (the revoked scope loses access; ZERO mutation/acquisition after
// revocation; re-binding is refused — TERMINAL; the control scope is
// unaffected: revocation is scope-precise).
// ===========================================================================

test("P15B-B-W07: authority revoked during an open session — the revoked scope is TERMINAL: ensure REFUSES before any operation, ZERO mutation after revocation, re-binding refused, the record RETAINED (revocation is not deletion), the control scope unaffected", async () => {
  await scenario("w7", async ({ dir, provider }) => {
    const rig = mkIntegration(dir);
    const PID = "p15b-w7-device";
    const store = rig.integration.principalBindings;
    const derivedKey = keyOf(BIND_PRIV);
    const s1 = ensureScoped(rig, PID, BIND_PRIV);
    // T1 — the scope is ACTIVE: a governed turn runs on it (non-vacuity:
    // the session was open and operative BEFORE the revocation).
    const rt = mkRuntime(dir, provider.url, rig.sessions, "legacy");
    const t1 = await turn(provider, rt, s1, "P15B-W7-PRE-REVOKE", GOVERNED("manu-wa"));
    assert.ok(t1.includes("P15B-W7-PRE-REVOKE"), "T1: the turn ran under the active scope (non-vacuity)");
    const entriesBefore = rig.sessions.get(s1)!.entries.length;
    assert.ok(entriesBefore > 0, "the open session carries entries (non-vacuity)");
    const scopedCountBefore = store.listScopedBindings().length;
    const sessionCountBefore = rig.sessions.list().length;
    // REVOKE (the host action; durable record — state + revokedAt +
    // revokedBy; TERMINAL for future deliveries).
    const rev = store.revokeScoped(PID, derivedKey, { revokedBy: "p15b-host-owner" });
    assert.ok(rev.ok, "the scoped revocation is recorded");
    // The record is RETAINED (revocation prevents ACCESS without
    // destroying the record — the R23 W4 discipline).
    const retained = store.getScopedBinding(PID, derivedKey);
    assert.ok(retained !== null, "the revoked record is RETAINED in the store");
    assert.ok(retained!.revocation !== undefined, "the revocation is DURABLY represented (revokedAt + revokedBy)");
    assert.equal(retained!.revocation!.revokedBy, "p15b-host-owner", "the revocation carries the host identity");
    // T2 — REFUSAL before the operation: the scoped resolution REFUSES.
    const t2 = rig.integration.ensurePrincipalContext(PID, { binding: BIND_PRIV } as any);
    assert.equal(t2.ok, false, "T2: the revoked scope REFUSES (fail closed)");
    if (!t2.ok) assert.match(t2.reason, /REVOKED|terminal/i, "the refusal names the revocation (explicit, never silent)");
    const gate = store.assertActiveScoped(PID, derivedKey);
    assert.equal(gate.ok, false, "the governed-operations gate REFUSES the revoked scope");
    // ZERO mutation/acquisition after revocation: the open session gained
    // NO entry, NO new binding and NO new session appeared.
    assert.equal(rig.sessions.get(s1)!.entries.length, entriesBefore, "ZERO mutation: the open session gained no entry after revocation");
    assert.equal(store.listScopedBindings().length, scopedCountBefore, "ZERO mutation: no new binding appeared");
    assert.equal(rig.sessions.list().length, sessionCountBefore, "ZERO mutation: no new session appeared");
    // RE-BINDING REFUSED (TERMINAL — never silently re-bound).
    const reBindSession = rig.sessions.create("p15b-w7-rebind", undefined, "core");
    const reBind = store.bindScoped({ principalId: PID, ownerRef: { technicalPrincipalId: PID, logicalOwner: PID }, coreContextSessionId: reBindSession.id, conversationScopeKey: derivedKey });
    assert.equal(reBind.ok, false, "re-binding the revoked scope is REFUSED (TERMINAL)");
    const reRevoke = store.revokeScoped(PID, derivedKey, { revokedBy: "p15b-host-owner" });
    assert.equal(reRevoke.ok, false, "re-revoking the revoked scope is REFUSED (TERMINAL)");
    // CONTROL — a DIFFERENT scope (not revoked) still resolves: the
    // revocation is scope-precise, not a global kill.
    const sGrp = ensureScoped(rig, PID, BIND_GRP);
    assert.ok(rig.sessions.get(sGrp) !== undefined, "the control scope still resolves (revocation is scope-precise)");
    assert.notEqual(sGrp, s1, "the control scope is a DIFFERENT session");
  });
});

// ===========================================================================
// B-W08 — OWNER MAIN-SESSION NON-CONTAMINATION: other conversations and
// principals NEVER write into or read the owner's (Manu's) main session;
// the owner's OWN derived scope NEVER routes into it.
// ===========================================================================

test("P15B-B-W08: owner main-session non-contamination — foreign conversations/principals NEVER write into or read the owner's main session (ACTUAL provider payloads); the owner's derived scope is DISJOINT from it; the baseline control surfaces the owner's own secret", async () => {
  await scenario("w8", async ({ dir, provider }) => {
    const rig = mkIntegration(dir, { ownerPrincipalId: "manu-owner" });
    // The owner's (Manu's) MAIN session — the chat default — seeded with
    // the owner's private secret (the ONE deliberate session seeding; the
    // fact under test IS a session entry).
    const main = rig.sessions.create("Owner main (Manu)", "main");
    assert.ok(main !== undefined, "the owner's main session exists");
    rig.sessions.append("main", { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "P15B-W8-OWNER-MAIN-SECRET" } });
    const entriesBefore = rig.sessions.get("main")!.entries.length;
    // The owner's OWN derived conversation scope + two FOREIGN principals
    // in different conversations. ALL derived sessions must be DISJOINT
    // from the owner's main session and from each other.
    const sOwner = ensureScoped(rig, "manu-owner", BIND_PRIV);
    const f1 = ensureScoped(rig, "p15b-w8-dev-1", BIND_PRIV);
    const f2 = ensureScoped(rig, "p15b-w8-dev-2", BIND_GRP);
    const all = [sOwner, f1, f2];
    assert.ok(!all.includes("main"), "NO derived session is the owner's main session");
    assert.equal(new Set(all).size, 3, "the derived sessions are pairwise DISTINCT");
    // FOREIGN turns (legacy-governed path): the owner's main secret must
    // NEVER enter any foreign conversation's ACTUAL payload.
    const rt = mkRuntime(dir, provider.url, rig.sessions, "legacy");
    const pF1 = await turn(provider, rt, f1, "P15B-W8-F1-NEUTRAL", GOVERNED("p15b-w8-dev-1"));
    const pF2 = await turn(provider, rt, f2, "P15B-W8-F2-NEUTRAL", GOVERNED("p15b-w8-dev-2"));
    const pOwner = await turn(provider, rt, sOwner, "P15B-W8-OWNER-NEUTRAL", GOVERNED("manu-owner"));
    assert.ok(!pF1.includes("P15B-W8-OWNER-MAIN-SECRET"), "foreign conversation 1: the owner's main secret is ABSENT");
    assert.ok(!pF2.includes("P15B-W8-OWNER-MAIN-SECRET"), "foreign conversation 2: the owner's main secret is ABSENT");
    assert.ok(!pOwner.includes("P15B-W8-OWNER-MAIN-SECRET"), "the owner's OWN derived scope: the MAIN session's secret is ABSENT too (the derived scope is disjoint from main)");
    assert.ok(pF1.includes("P15B-W8-F1-NEUTRAL") && pF2.includes("P15B-W8-F2-NEUTRAL") && pOwner.includes("P15B-W8-OWNER-NEUTRAL"), "every foreign/owner turn carried its own message (non-vacuity: the turns really ran)");
    // ZERO contamination: the owner's main session was NEVER written into
    // by any of the turns above.
    assert.equal(rig.sessions.get("main")!.entries.length, entriesBefore, "the owner's main session gained NO entry (never written into)");
    assert.ok(rig.sessions.get("main")!.entries.some((e) => JSON.stringify(e.data ?? "").includes("P15B-W8-OWNER-MAIN-SECRET")), "the owner's main secret is INTACT");
    // BASELINE CONTROL (the owner's own surface): a plain turn on the main
    // session DOES surface the secret (the fact is seeded and retrievable —
    // the foreign absences above are ISOLATION, not mis-seeding).
    await rt.chat("main", "P15B-W8-OWNER-CONTROL", {});
    const before = provider.requests.length;
    await rt.chat("main", "P15B-W8-OWNER-CONTROL-2", {});
    const recs = provider.requests.slice(before);
    const contents = recs.flatMap((r: any) => r.messageContents ?? []);
    const payload = JSON.stringify(contents);
    assert.ok(contents.length > 0, "the control turn captured contents (non-vacuity)");
    assert.ok(payload.includes("P15B-W8-OWNER-MAIN-SECRET"), "the owner's OWN main-session surface DOES surface the secret (baseline control)");
  });
});
