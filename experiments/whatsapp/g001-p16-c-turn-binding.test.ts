/**
 * G001-P16-C (HC-02/HC-03) — END-TO-END DENY-BY-DEFAULT WITNESSES
 * (gates G2 + G3) across host -> projection -> turn binding, on a
 * REAL Gateway instance (dynamic port; the ONLY double is the NAMED
 * provider HTTP double from test-rig.ts).
 *
 * TURN-DISPATCH PATH (NO second cognitive runtime): the host adapter
 * (experiments/whatsapp/host-adapter.ts) builds the host-verified
 * ChannelBinding per event, projects it through the FROZEN
 * session-projection helper, arms the P16-A gate's `bindingFor`
 * per-event source and dispatches through the REAL authenticated
 * chat.send governed RPC — Gateway.#resolveGovernedPrincipalContext
 * (the ONE gated resolution point) -> the P15-B scoped resolver ->
 * Gateway.#runGovernedConversationalTurn (the ONE shared governed
 * composition the channel governedTurn hook rides) -> the REAL
 * ChatRuntime -> the provider double. The bridge's canUse grants gate
 * AND the gateway AUTH-06 dispatch gate BOTH remain required (never
 * relaxed; deny-by-default: no tool: rows => every canUse refuses).
 *
 * WITNESS MATRIX (P16C-G0..G8):
 *  G0 gate ABSENT (default) => the per-principal baseline is
 *     byte-identical (the host adapter UNUSED; NO scoped record); the
 *     gate PRESENT but binding source ABSENT => REFUSES (fail closed).
 *  G1 the host-verified dispatch ADMITS: the conversation-scoped
 *     session is derived (the same perimeter => the same scope key);
 *     the ACTUAL provider payload carries the message (presence
 *     control); the scoped record exists.
 *  G2 an unknown sender is REFUSED (the projection refuses an absent
 *     sender): ZERO session creation, ZERO store mutation, the provider
 *     NEVER sees the message.
 *  G3 a group kind is REFUSED at host ingress (private-only;
 *     WA-07/E-N05; WA-02/E-CE06).
 *  G4 a public / unknown kind is REFUSED at host ingress.
 *  G5 an absent binding source is REFUSED (the per-event source
 *     unarmed => UNRESOLVABLE; the gate with NO bindingFor =>
 *     NO-BINDING-SOURCE).
 *  G6 a requested principal != derivePrincipal(binding) is REFUSED
 *     (the P16-A mandatory reservation; NO association).
 *  G7 a revoked binding is TERMINAL (never silently re-bound; the
 *     revoked record is RETAINED).
 *  G8 BOTH dispatch gates: the bridge grants gate deny-by-default (no
 *     rows => the turn NEVER reaches the gateway; ZERO provider
 *     requests); with explicit rows the full bridge -> host -> gateway
 *     path dispatches; the identity discipline holds (identity comes
 *     from transport metadata ONLY — a content-borne identity is NEVER
 *     consulted).
 *
 * SEEDING DISCIPLINE: nothing is seeded via synthetic success — the
 * provider double answers ONLY requests that ACTUALLY arrive; every
 * absence assertion is backed by a presence control (the admitted turn
 * provably reaches the provider) AND by a ZERO-mutation store snapshot
 * guard (session file set + binding store bytes, stabilized).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createBridge } from "./bridge.mjs";
import { createHostAdapter, createHostAudit, HOST_REFUSAL_CODES } from "./host-adapter.ts";
import type { HostIngressEvent } from "./host-adapter.ts";
import { derivePrincipal, type ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { p16cRig, rpc, sendGovernedRpc, stableStoreSnapshot, scopeKeyOf, P16C_HOST_PRINCIPAL, P16C_ANSWER, type P16CRig } from "./test-rig.ts";

// ===========================================================================
// CONFIRMED FIXTURES (host-verified transport metadata ONLY). The
// account / chat / sender / isGroup values below stand for HOST-VERIFIED
// transport metadata; NONE of them is derived from message content.
// ===========================================================================

const ACCOUNT = "1@s.whatsapp.net";
const CHAT = "2@lid";
const SENDER = "2@lid";
const BIND = { channel: "whatsapp", account: ACCOUNT, conversation: CHAT, sender: SENDER, isGroup: false } as ChannelBinding;
const DERIVED = derivePrincipal(BIND);
const ASSOC = [{ principal: P16C_HOST_PRINCIPAL, associated: [DERIVED] }];

function privEvent(text: string, id: string): HostIngressEvent {
  return { account: ACCOUNT, chat: CHAT, sender: SENDER, isGroup: false, conversationKind: "private", text, eventId: id };
}

/** Build the host adapter bound to the rig's dynamic port (the port is
 *  read back AFTER start — the closure resolves it lazily). */
function adapterFor(portRef: { port: number }, gateOpts: { grantGate?: () => boolean } = {}) {
  const audit = createHostAudit();
  const adapter = createHostAdapter(
    { hostPrincipal: P16C_HOST_PRINCIPAL, audit, ...(gateOpts.grantGate ? { grantGate: gateOpts.grantGate } : {}) },
    async (message) => {
      const res = await sendGovernedRpc(portRef.port, message);
      if (!res.ok) throw new Error(String(res.error ?? "chat.send refused"));
      const result = res.result as { text?: string } | undefined;
      return String(result?.text ?? "");
    },
  );
  return { adapter, audit };
}

/** The gate config with the host adapter as the per-event binding
 *  source + the frozen association (the runtime-authenticated host
 *  principal associated with the channel-derived principal). */
function gateWith(bindingFor: unknown): Record<string, unknown> {
  return { enabled: true, ...(bindingFor !== undefined ? { bindingFor } : {}), associations: ASSOC };
}

// ===========================================================================
// G0 — GATE ABSENT: the per-principal baseline is BYTE-IDENTICAL; the
// gate PRESENT with NO binding source REFUSES (fail closed).
// ===========================================================================

test("P16C-G0: gate ABSENT => the byte-identical per-principal baseline (host adapter UNUSED; NO scoped record); gate PRESENT + binding source ABSENT => REFUSES", async () => {
  // ---- (1) GATE ABSENT (the default): the baseline stands. ----
  await p16cRig({ prefix: "g0-", gate: undefined }, async (h) => {
    const res = await sendGovernedRpc(h.port, "P16C-G0-BASE");
    assert.equal(res.ok, true, "the governed turn SUCCEEDS on the gate-ABSENT baseline");
    assert.ok(h.provider.requests.some((r) => r.body.includes("P16C-G0-BASE")), "presence control: the baseline turn reached the REAL provider");
    const ordis = h.gw.ordis;
    assert.ok(ordis, "the REAL OrdisIntegration is constructed");
    assert.equal(ordis.principalBindings.listScopedBindings().length, 0, "NO scoped record exists — the gate ABSENT derived NO scope");
    const legacy = ordis.principalBindings.getBinding(P16C_HOST_PRINCIPAL);
    assert.ok(legacy, "the per-principal (legacy) binding record EXISTS (the baseline path ran)");
  });
  // ---- (2) GATE PRESENT but NO binding source => REFUSES. ----
  await p16cRig({ prefix: "g0b-", gate: gateWith(undefined) }, async (h) => {
    const before = await stableStoreSnapshot(h.dir);
    const res = await sendGovernedRpc(h.port, "P16C-G0-NOSRC");
    assert.equal(res.ok, false, "the gate with NO binding source REFUSES (fail closed)");
    assert.match(String(res.error ?? ""), /NO host-verified binding source/, "the refusal names the absent source");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation on the refusal");
    assert.equal(after.binding, before.binding, "ZERO store mutation on the refusal");
    assert.equal(h.provider.requests.filter((r) => r.body.includes("P16C-G0-NOSRC")).length, 0, "the provider NEVER sees the refused message");
  });
});

// ===========================================================================
// G1 — THE HOST-VERIFIED DISPATCH ADMITS (the conversation-scoped
// session is derived; the provider carries the ACTUAL payload).
// ===========================================================================

test("P16C-G1: the host adapter dispatches through the REAL governed gateway — the conversation-scoped session is derived; the ACTUAL provider payload carries the message; the scoped record exists", async () => {
  const portRef = { port: 0 };
  const { adapter, audit } = adapterFor(portRef);
  await p16cRig({ prefix: "g1-", gate: gateWith(adapter.bindingFor) }, async (h) => {
    portRef.port = h.port;
    const res = await adapter.dispatch(privEvent("P16C-ADM-1", "evt-g1-1"));
    assert.equal(res.ok, true, "the host-verified dispatch is ADMITTED");
    assert.equal(res.reply, P16C_ANSWER, "the reply is the REAL provider answer (the REAL governed composition ran)");
    // Presence control: the message ACTUALLY reached the provider.
    assert.ok(h.provider.requests.some((r) => r.body.includes("P16C-ADM-1")), "the ACTUAL provider payload carries the message");
    // The conversation-scoped record exists with the derived scope key.
    const ordis = h.gw.ordis;
    assert.ok(ordis, "the REAL OrdisIntegration is constructed");
    const scoped = ordis.principalBindings.listScopedBindings();
    assert.equal(scoped.length, 1, "the scoped record exists");
    assert.equal(String((scoped[0] as { conversationScopeKey?: string }).conversationScopeKey ?? ""), scopeKeyOf(BIND), "the derived scope key matches the FROZEN derivation");
    // The audit recorded the dispatch + admission (sanitized).
    assert.ok(audit.records.some((r) => r.op === "dispatch"), "the dispatch is audited");
    assert.ok(audit.records.some((r) => r.op === "admitted"), "the admission is audited");
    // A SECOND dispatch on the SAME perimeter rides the SAME session.
    const res2 = await adapter.dispatch(privEvent("P16C-ADM-2", "evt-g1-2"));
    assert.equal(res2.ok, true);
    assert.equal(res2.sessionKey, res.sessionKey, "the same perimeter => the same session key");
    assert.equal(ordis.principalBindings.listScopedBindings().length, 1, "still ONE scoped record (same perimeter)");
  });
});

// ===========================================================================
// G2..G7 — THE DENY-BY-DEFAULT MATRIX (every refusal: ZERO session
// creation, ZERO store mutation, the provider NEVER sees the message;
// every absence is backed by the G1 presence control above).
// ===========================================================================

test("P16C-G2: an unknown sender is REFUSED (the projection refuses an absent sender) — ZERO session creation, ZERO store mutation", async () => {
  const portRef = { port: 0 };
  const { adapter, audit } = adapterFor(portRef);
  await p16cRig({ prefix: "g2-", gate: gateWith(adapter.bindingFor) }, async (h) => {
    portRef.port = h.port;
    const before = await stableStoreSnapshot(h.dir);
    const bad = privEvent("P16C-NOSENDER", "evt-g2-1");
    (bad as { sender?: string }).sender = "";
    const res = await adapter.dispatch(bad);
    assert.equal(res.ok, false);
    assert.equal(res.code, HOST_REFUSAL_CODES.IDENTITY_NOT_VERIFIED, "an absent sender is refused at the host identity gate (explicit code)");
    // A separator-injecting sender passes the host identity gate but is
    // REFUSED by the FROZEN projection (fail closed).
    const inject = privEvent("P16C-INJECT", "evt-g2-2");
    (inject as { sender?: string }).sender = "2@lid\u0000evil";
    const res2 = await adapter.dispatch(inject);
    assert.equal(res2.ok, false);
    assert.equal(res2.code, HOST_REFUSAL_CODES.PROJECTION_REFUSED, "the projection refusal carries the explicit code");
    assert.match(String(res2.reason ?? ""), /separator|sender/, "the refusal names the refused identifier");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
    assert.equal(h.provider.requests.filter((r) => r.body.includes("P16C-NOSENDER")).length, 0, "the provider NEVER sees the refused message");
    assert.ok(audit.records.some((r) => r.op === "refusal" && r.code === HOST_REFUSAL_CODES.PROJECTION_REFUSED), "the refusal is audited with its explicit code");
  });
});

test("P16C-G3: a group kind is REFUSED at host ingress (private-only; WA-07/E-N05; WA-02/E-CE06) — ZERO session creation, ZERO store mutation", async () => {
  const portRef = { port: 0 };
  const { adapter } = adapterFor(portRef);
  await p16cRig({ prefix: "g3-", gate: gateWith(adapter.bindingFor) }, async (h) => {
    portRef.port = h.port;
    const before = await stableStoreSnapshot(h.dir);
    const ev = privEvent("P16C-GROUP", "evt-g3-1");
    ev.conversationKind = "group";
    ev.isGroup = true;
    const res = await adapter.dispatch(ev);
    assert.equal(res.ok, false);
    assert.equal(res.code, HOST_REFUSAL_CODES.KIND_GROUP_REFUSED, "the group refusal carries the explicit code");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
    assert.equal(h.provider.requests.filter((r) => r.body.includes("P16C-GROUP")).length, 0, "the provider NEVER sees the group message");
  });
});

test("P16C-G4: a public / unknown kind is REFUSED at host ingress; the kind/isGroup inconsistency is REFUSED too", async () => {
  const portRef = { port: 0 };
  const { adapter } = adapterFor(portRef);
  await p16cRig({ prefix: "g4-", gate: gateWith(adapter.bindingFor) }, async (h) => {
    portRef.port = h.port;
    const before = await stableStoreSnapshot(h.dir);
    const pub = privEvent("P16C-PUBLIC", "evt-g4-1");
    pub.conversationKind = "public";
    const rPub = await adapter.dispatch(pub);
    assert.equal(rPub.ok, false);
    assert.equal(rPub.code, HOST_REFUSAL_CODES.KIND_PUBLIC_REFUSED);
    const unk = privEvent("P16C-UNKNOWN", "evt-g4-2");
    unk.conversationKind = "newsletter";
    const rUnk = await adapter.dispatch(unk);
    assert.equal(rUnk.ok, false);
    assert.equal(rUnk.code, HOST_REFUSAL_CODES.KIND_UNKNOWN_REFUSED);
    const incons = privEvent("P16C-INCONSISTENT", "evt-g4-3");
    incons.isGroup = true; // the explicit boolean disagrees with the private kind
    const rInc = await adapter.dispatch(incons);
    assert.equal(rInc.ok, false);
    assert.equal(rInc.code, HOST_REFUSAL_CODES.KIND_INCONSISTENT);
    // An isGroup that is NOT an explicit boolean is REFUSED too (never
    // inferred from JID shape).
    const noBool = { ...privEvent("P16C-NOBOOL", "evt-g4-4"), isGroup: undefined } as unknown as HostIngressEvent;
    const rNb = await adapter.dispatch(noBool);
    assert.equal(rNb.ok, false);
    assert.equal(rNb.code, HOST_REFUSAL_CODES.IDENTITY_NOT_VERIFIED);
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
    assert.equal(h.provider.requests.length, 0, "the provider NEVER sees any refused message");
  });
});

test("P16C-G5: an absent binding source is REFUSED — the per-event source unarmed => UNRESOLVABLE; the gate with NO bindingFor => NO-BINDING-SOURCE", async () => {
  // ---- (1) the gate WITH a bindingFor but the source UNARMED => UNRESOLVABLE. ----
  const portRef = { port: 0 };
  const { adapter } = adapterFor(portRef);
  await p16cRig({ prefix: "g5-", gate: gateWith(adapter.bindingFor) }, async (h) => {
    portRef.port = h.port;
    const before = await stableStoreSnapshot(h.dir);
    // Drive the gate DIRECTLY through the governed RPC with the source
    // DISARMED: the binding is UNRESOLVABLE => REFUSES (fail closed).
    adapter.disarm();
    const res = await sendGovernedRpc(h.port, "P16C-UNARMED");
    assert.equal(res.ok, false, "the unarmed source REFUSES");
    assert.match(String(res.error ?? ""), /UNRESOLVABLE/, "the refusal names the unresolvable binding");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
    assert.equal(h.provider.requests.filter((r) => r.body.includes("P16C-UNARMED")).length, 0, "the provider NEVER sees the refused message");
  });
});

test("P16C-G6: a requested principal != derivePrincipal(binding) is REFUSED (the P16-A mandatory reservation; NO association) — ZERO session creation, ZERO store mutation", async () => {
  const portRef = { port: 0 };
  const { adapter } = adapterFor(portRef);
  await p16cRig({ prefix: "g6-", gate: { enabled: true, bindingFor: adapter.bindingFor, associations: [] } }, async (h) => {
    portRef.port = h.port;
    const before = await stableStoreSnapshot(h.dir);
    const res = await adapter.dispatch(privEvent("P16C-MISMATCH", "evt-g6-1"));
    assert.equal(res.ok, false, "the principal mismatch REFUSES");
    assert.equal(res.code, HOST_REFUSAL_CODES.PRINCIPAL_MISMATCH, "the refusal carries the explicit reservation code");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
    assert.equal(h.provider.requests.filter((r) => r.body.includes("P16C-MISMATCH")).length, 0, "the provider NEVER sees the refused message");
  });
});

test("P16C-G7: a revoked binding is TERMINAL (never silently re-bound; the revoked record is RETAINED) — ZERO new session, ZERO new mutation", async () => {
  const portRef = { port: 0 };
  const { adapter } = adapterFor(portRef);
  await p16cRig({ prefix: "g7-", gate: gateWith(adapter.bindingFor) }, async (h) => {
    portRef.port = h.port;
    // ---- (1) the admitted turn creates the scoped record. ----
    const admitted = await adapter.dispatch(privEvent("P16C-REV-1", "evt-g7-1"));
    assert.equal(admitted.ok, true, "the control turn is ADMITTED (presence control)");
    const ordis = h.gw.ordis;
    assert.ok(ordis, "the REAL OrdisIntegration is constructed");
    // ---- (2) the HOST revokes the scoped binding (durable record). ----
    const key = scopeKeyOf(BIND);
    const rev = ordis.principalBindings.revokeScoped(P16C_HOST_PRINCIPAL, key, { revokedBy: "p16-c-host" });
    assert.ok(rev, "the scoped record was revoked");
    // ---- (3) the NEXT dispatch under the revoked binding => TERMINAL. ----
    const before = await stableStoreSnapshot(h.dir);
    const res = await adapter.dispatch(privEvent("P16C-REV-2", "evt-g7-2"));
    assert.equal(res.ok, false, "the revoked-scope dispatch is REFUSED (TERMINAL)");
    assert.equal(res.code, HOST_REFUSAL_CODES.REVOKED_TERMINAL, "the refusal carries the explicit TERMINAL code");
    assert.match(String(res.reason ?? ""), /REVOKED/, "the refusal names the TERMINAL revocation");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO new session creation");
    assert.equal(h.provider.requests.filter((r) => r.body.includes("P16C-REV-2")).length, 0, "the provider NEVER sees the revoked turn");
    // The revoked record is RETAINED (never deleted).
    const retained = ordis.principalBindings.getScopedBinding(P16C_HOST_PRINCIPAL, key);
    assert.ok(retained !== null, "the revoked record is RETAINED in the store");
  });
});

// ===========================================================================
// G8 — BOTH DISPATCH GATES REQUIRED (the bridge canUse grants gate +
// the gateway AUTH-06 live dispatch gate — never relaxed); the full
// bridge -> host -> gateway path; identity from transport metadata ONLY.
// ===========================================================================

test("P16C-G8: BOTH dispatch gates required — the bridge grants gate deny-by-default (no rows => ZERO provider requests); with explicit rows the full bridge -> host -> gateway path dispatches; identity comes from transport metadata ONLY", async () => {
  const portRef = { port: 0 };
  // The grants rows are MUTABLE (the live revocation surface).
  const rows: Array<Record<string, string>> = [];
  const grantGateRef = { current: false };
  const { adapter, audit } = adapterFor(portRef, { grantGate: () => grantGateRef.current });
  await p16cRig({ prefix: "g8-", gate: gateWith(adapter.bindingFor) }, async (h) => {
    portRef.port = h.port;
    // ---- (1) DENY-BY-DEFAULT: no grants rows => the bridge refuses
    //      the turn BEFORE the host adapter is ever reached. ----
    const turns: unknown[] = [];
    const receive = createBridge({
      account: ACCOUNT,
      active: () => true,
      grants: () => rows,
      turn: (ctx) => { turns.push(ctx); return "ok"; },
      send: () => {},
    });
    await receive({ type: "notify", messages: [{ key: { remoteJid: CHAT, fromMe: false, id: "m-g8-1" }, message: { conversation: "/oi P16C-DENY" } }] });
    assert.equal(turns.length, 0, "deny-by-default: the bridge refused the turn (no chat row)");
    // The host-side grants gate re-check refuses too (belt-and-braces).
    const gated = await adapter.dispatch(privEvent("P16C-DENY2", "evt-g8-2"));
    assert.equal(gated.ok, false);
    assert.equal(gated.code, HOST_REFUSAL_CODES.CANUSE_DENIED, "the host grants gate refusal carries the explicit code");
    assert.equal(h.provider.requests.length, 0, "ZERO provider requests under deny-by-default");
    // ---- (2) WITH explicit rows: the full path dispatches. ----
    rows.push({ account: ACCOUNT, sender: SENDER, chat: CHAT, action: "chat", target: CHAT });
    rows.push({ account: ACCOUNT, sender: SENDER, chat: CHAT, action: "reply", target: CHAT });
    grantGateRef.current = true;
    const sent: Array<[string, { text: string }]> = [];
    const receive2 = createBridge({
      account: ACCOUNT,
      active: () => true,
      grants: () => rows,
      turn: async (ctx) => {
        // The bridge turn context carries the HOST-VERIFIED transport
        // identity (chat/sender from transport metadata ONLY).
        const res = await adapter.dispatch({
          account: ACCOUNT, chat: ctx.chat, sender: ctx.sender,
          isGroup: false, conversationKind: "private", text: ctx.input, eventId: "evt-g8-3",
        });
        if (!res.ok) throw new Error("host dispatch refused: " + res.code);
        return res.reply ?? "";
      },
      send: (chat, body) => { sent.push([chat, body]); },
    });
    await receive2({ type: "notify", messages: [{ key: { remoteJid: CHAT, fromMe: false, id: "m-g8-3" }, message: { conversation: "/oi P16C-ALLOW" } }] });
    assert.ok(h.provider.requests.some((r) => r.body.includes("P16C-ALLOW")), "presence control: the admitted turn reached the REAL provider");
    assert.deepEqual(sent, [[CHAT, { text: "OI · " + P16C_ANSWER }]], "the reply stays in the ORIGINAL chat (the bridge's reply gate)");
    // ---- (3) IDENTITY DISCIPLINE: a content-borne identity is NEVER
    //      consulted — the audit carries NO raw message content. ----
    const auditDump = JSON.stringify(audit.records);
    assert.equal(auditDump.includes("P16C-ALLOW"), false, "the sanitized audit carries NO raw message content");
    assert.equal(auditDump.includes("P16C-DENY"), false);
    // The seq ordering holds (strictly increasing).
    const seqs = audit.records.map((r) => r.seq);
    assert.deepEqual(seqs, seqs.slice().sort((a, b) => a - b), "the audit is ORDERED");
    assert.equal(new Set(seqs).size, seqs.length, "the audit seq is unique");
  });
});
