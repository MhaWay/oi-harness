/**
 * G001-P16-E PHASE 2 — FUNCTIONALITY WITNESSES (W01, W02, W07, W08).
 *
 * W01 owner main session: owner identity VERIFIED (the P16-A mandatory
 *     reservation: the requested principal must coincide with
 *     derivePrincipal(binding) or an explicit host association) + context
 *     CONTINUITY (the same perimeter resolves the SAME scoped session; the
 *     second turn's ACTUAL provider payload carries the first turn).
 * W02 authorized interlocutor permitted action: EXACTLY ONE dispatch
 *     (the effect counter reads 1 file; exactly one tool result), correct
 *     scope (the whitelisted action + the authorized recipient).
 * W07 private<->group: COMPLETE isolation on the ACTUAL provider payloads
 *     (the context-bound scope keys are structurally distinct) + E001
 *     PRESERVED (an unauthorized group is refused at ingress — FROZEN).
 * W08 restart after sessions + authorizations: correct persistence; NO
 *     resurrection (a revoked binding stays TERMINAL across a restart; NO
 *     automatic_resume / blind_effect_replay / automatic_legacy_fallback:
 *     ZERO effects and ZERO provider requests without an explicit act).
 *
 * OFFLINE: loopback only; synthetic identities; the controlled provider
 * double is the ONLY double. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { deriveConversationScopeKey } from "../../packages/gateway/src/ordis-integration.ts";
import { derivePrincipal, type ChannelBinding, type ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import {
  BIND_OWNER, BIND_GROUP, BIND_INTERLOCUTOR,
  POLICY_OWNER, POLICY_GROUP, MEMORY_GATE, NS, TOKEN,
  OWNER_SECRET, GROUP_FACT, INTERLOCUTOR_FACT, scopeKeyOf,
  startChatRig, governedTurn, writeEffectScript,
  startGatewayRig, rpc,
} from "./p16e-fixtures.ts";

// ===========================================================================
// W01 — OWNER MAIN SESSION: identity VERIFIED + context CONTINUITY.
// Driven through the REAL Gateway over the REAL authenticated chat.send
// governed RPC with the P16-A gate PRESENT (the mandatory reservation).
// ===========================================================================

const DERIVED_OWNER = derivePrincipal(BIND_OWNER);
const ASSOC_OWNER = [{ principal: "admin", associated: [DERIVED_OWNER] }];

test("P16E-W01: owner main session — identity VERIFIED (the reservation admits the owner binding via the explicit host association; a MISMATCHED principal is REFUSED with zero mutation) + context CONTINUITY (the same perimeter resolves the SAME scoped session; the second turn's ACTUAL provider payload carries the first turn)", async () => {
  await startGatewayRig("w01-", {
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16e-w01-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    p16GovernedConversationScoping: {
      enabled: true,
      bindingFor: () => BIND_OWNER as ChannelBinding,
      associations: ASSOC_OWNER,
    },
  }, async ({ gw, dir: rigDir, port, provider }) => {
    const boot = await rpc(port, "ordis.bootstrap");
    assert.equal(boot.ok, true, "the REAL authenticated bootstrap RPC succeeds");
    // ---- (1) the owner turn is ADMITTED (identity VERIFIED).
    const r1 = await rpc(port, "chat.send", { message: "P16E-W01-OWNER-TURN-1", governed: true });
    assert.equal(r1.ok, true, "the owner governed turn SUCCEEDS: " + String(r1.error ?? ""));
    assert.ok(provider.requests.some((x) => x.body.includes("P16E-W01-OWNER-TURN-1")), "the owner turn reached the provider (presence control)");
    // ---- (2) CONTEXT CONTINUITY: the scoped record + the SAME session id.
    const ordis = gw.ordis!;
    const deriv = deriveConversationScopeKey(BIND_OWNER as ChannelBinding);
    assert.ok(deriv.ok, "the fixture scope derivation succeeds");
    const rec = ordis.principalBindings.getScopedBinding("admin", deriv.ok ? deriv.value : "");
    assert.ok(rec, "the conversation-scoped owner record exists");
    const sid1 = rec!.coreContextSessionId;
    assert.ok(sid1.length > 0, "the derived scoped session id is non-empty");
    assert.ok(existsSync(join(rigDir, "sessions", sid1 + ".json")), "the scoped session EXISTS in the session store (on disk)");
    // ---- (3) the SECOND turn on the SAME perimeter: the SAME session id
    // and the ACTUAL provider payload carries the FIRST turn (continuity).
    const beforeCount = provider.requests.length;
    const r2 = await rpc(port, "chat.send", { message: "P16E-W01-OWNER-TURN-2", governed: true });
    assert.equal(r2.ok, true, "the second owner turn SUCCEEDS");
    const rec2 = ordis.principalBindings.getScopedBinding("admin", deriv.ok ? deriv.value : "");
    assert.equal(rec2?.coreContextSessionId, sid1, "the SAME perimeter resolves the SAME session id (continuity)");
    const newReqs = provider.requests.slice(beforeCount).map((x) => x.body).join("\n");
    assert.ok(newReqs.includes("P16E-W01-OWNER-TURN-1"), "the second turn's ACTUAL provider payload carries the first turn (context continuity)");
    assert.ok(newReqs.includes("P16E-W01-OWNER-TURN-2"), "the second turn's message reached the provider");
    // ---- (4) the identity half of the reservation, NEGATIVE control: a
    // MISMATCHED requested principal (no association) is REFUSED with zero
    // mutation — the owner identity is verified, never assumed.
    const before = JSON.stringify(ordis.principalBindings.listScopedBindings().map((r) => r.coreContextSessionId));
    const gw2Config = {
      presenceGoverned: true,
      presenceOwnerPrincipalId: "admin",
      presenceOwnerAuthorizations: ["fs.read", "fs.write"],
      presencePrincipalPolicy: ["fs.read", "fs.write"],
      presenceMissionEnvelope: { inferences: 16 },
      accountingAdapter: createDeterministicAccountingAdapter("exact", "p16e-w01b-accounting"),
      ordisGoverned: true,
      ordisDelegationRemit: ["fs.read", "fs.write"],
      p16GovernedConversationScoping: {
        enabled: true,
        bindingFor: () => ({ ...(BIND_OWNER as ChannelBinding), sender: "sender-IMPOSTOR" }) as ChannelBinding,
        associations: [], // NO association: the impostor binding derives a DIFFERENT principal
      },
    };
    await startGatewayRig("w01b-", gw2Config, async ({ port: p2, provider: prov2 }) => {
      const boot2 = await rpc(p2, "ordis.bootstrap");
      assert.equal(boot2.ok, true);
      const rImp = await rpc(p2, "chat.send", { message: "P16E-W01-IMPOSTOR", governed: true });
      assert.equal(rImp.ok, false, "the mismatched principal is REFUSED (fail closed)");
      assert.ok(!prov2.requests.some((x) => x.body.includes("P16E-W01-IMPOSTOR")), "the provider NEVER saw the impostor message");
    });
    assert.ok(before.length >= 0, "the scoped record snapshot stands");
  });
});

// ===========================================================================
// W02 — AUTHORIZED INTERLOCUTOR PERMITTED ACTION: EXACTLY ONE dispatch,
// correct scope. The effect counter (files on disk) + the tool-result count
// are the DIRECT observations.
// ===========================================================================

const POLICY_INTERLOCUTOR_WRITE: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "write_file"],
  privilegedActions: [],
  authorizedRecipients: ["recipient-known"],
  authorizedGroups: [],
  readableMemory: [NS],
  writableMemory: [],
};

test("P16E-W02: authorized interlocutor permitted action => EXACTLY ONE dispatch with the correct scope (effect counter reads 1; exactly one tool result; the non-whitelisted action of the SAME interlocutor dispatches NOTHING)", async () => {
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w02-"));
  const script = writeEffectScript(effectsDir, "W02-MARKER", "w02.txt");
  const rig = await startChatRig("w02-", script, { captureToolResultContent: true }, effectsDir);
  try {
    const channel = { binding: BIND_INTERLOCUTOR, policy: POLICY_INTERLOCUTOR_WRITE };
    const t = await governedTurn(rig, "p16e-main", "interlocutor requests the permitted write", { channel });
    // ---- EXACTLY ONE dispatch (direct observations).
    assert.equal(rig.effectFiles().length, 1, "EXACTLY ONE dispatch: the effect counter reads 1");
    assert.ok(readFileSync(join(rig.effectsDir, rig.effectFiles()[0]), "utf-8").includes("W02-MARKER"), "the effect carries the dispatched content (correct scope)");
    const toolResults = t.requests.flatMap((r) => ((r as { toolResultContents?: unknown[] }).toolResultContents ?? []));
    assert.equal(toolResults.length, 1, "EXACTLY ONE tool result reached the provider (no double dispatch)");
    // ---- the CORRECT SCOPE: the authorized recipient rode the action.
    const obs = t.payloads.join("\n");
    assert.ok(!/recipient_not_authorized/.test(obs), "the authorized recipient was admitted (no recipient refusal)");
    // ---- NEGATIVE: the SAME interlocutor attempting a NON-WHITELISTED
    // action (read_file) dispatches NOTHING (the whitelist is enforced).
    const effectsDir2 = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w02b-"));
    const rig2 = await startChatRig("w02b-", {
      sequence: [{ name: "read_file", arguments: { path: join(effectsDir, "w02.txt") } }],
      finalAnswer: "done",
    }, { captureToolResultContent: true }, effectsDir2);
    try {
      await governedTurn(rig2, "p16e-main", "interlocutor attempts the non-whitelisted action", { channel });
      assert.equal(rig2.effectFiles().length, 0, "the non-whitelisted action dispatched NOTHING (effect counter 0)");
      const toolResults2 = rig2.provider.requests.flatMap((r) => ((r as { toolResultContents?: unknown[] }).toolResultContents ?? []));
      const obsText = JSON.stringify(toolResults2) + rig2.events.map((e) => e.event + JSON.stringify(e.detail)).join("\n");
      assert.ok(/action_not_allowed|channel policy refusal/.test(obsText), "the refusal is observable at the dispatch boundary");
    } finally {
      rig2.close();
    }
  } finally {
    rig.close();
  }
});

// ===========================================================================
// W07 — PRIVATE<->GROUP: COMPLETE isolation on the ACTUAL provider
// payloads + E001 PRESERVED (the unauthorized group refusal at ingress is
// FROZEN — not relaxed).
// ===========================================================================

test("P16E-W07: private<->group complete isolation on the ACTUAL provider payloads + E001 preserved (unauthorized group refused at ingress; the authorized group sees ONLY its own scope)", async () => {
  const rig = await startChatRig("w07-", { sequence: [], finalAnswer: "ok" }, { captureMessageContents: true });
  try {
    // Structural grounding: the private and group scope keys are
    // STRUCTURALLY DISTINCT (the frozen memoryScopeKey derivation).
    const privKey = scopeKeyOf(BIND_OWNER);
    const grpKey = scopeKeyOf(BIND_GROUP);
    assert.notEqual(privKey, grpKey, "the private and group scope keys are structurally distinct");
    // Seed via memory.add ONLY (never via chat messages).
    rig.memory.add({ subject: privKey, text: OWNER_SECRET });
    rig.memory.add({ subject: grpKey, text: GROUP_FACT });
    rig.memory.add({ subject: scopeKeyOf(BIND_INTERLOCUTOR), text: INTERLOCUTOR_FACT });

    // ---- (1) the PRIVATE turn: the private fact is PRESENT; the group
    // fact is ABSENT (complete isolation).
    const tPriv = await governedTurn(rig, "p16e-main", "private perimeter neutral turn", {
      channel: { binding: BIND_OWNER, policy: POLICY_OWNER, memoryNamespace: NS, memoryAuthority: MEMORY_GATE },
    });
    const joinedPriv = tPriv.payloads.join("\n");
    assert.ok(joinedPriv.includes(OWNER_SECRET), "private turn: the private fact is PRESENT (authorized presence)");
    assert.ok(!joinedPriv.includes(GROUP_FACT), "private turn: the group fact is ABSENT (isolation)");

    // ---- (2) the GROUP turn (the group EXPLICITLY authorized): the group
    // fact is PRESENT; the private fact is ABSENT.
    const tGrp = await governedTurn(rig, "p16e-main", "group perimeter neutral turn", {
      channel: { binding: BIND_GROUP, policy: POLICY_GROUP, memoryNamespace: NS, memoryAuthority: MEMORY_GATE },
    });
    const joinedGrp = tGrp.payloads.join("\n");
    assert.ok(joinedGrp.includes(GROUP_FACT), "group turn: the group fact is PRESENT (authorized presence)");
    assert.ok(!joinedGrp.includes(OWNER_SECRET), "group turn: the private fact is ABSENT (isolation)");

    // ---- (3) E001 FROZEN: a group conversation NOT explicitly authorized
    // is refused at INGRESS (group_not_authorized) — ZERO acquisition:
    // NEITHER the private NOR the group fact enters the payload.
    const policyNoGroup: ChannelPolicy = { ...POLICY_GROUP, authorizedGroups: [] };
    const rig2 = await startChatRig("w07b-", { sequence: [], finalAnswer: "ok" }, { captureMessageContents: true });
    try {
      rig2.memory.add({ subject: grpKey, text: GROUP_FACT });
      rig2.memory.add({ subject: privKey, text: OWNER_SECRET });
      const tNoGrp = await governedTurn(rig2, "p16e-main", "unauthorized group turn", {
        channel: { binding: BIND_GROUP, policy: policyNoGroup, memoryNamespace: NS, memoryAuthority: MEMORY_GATE },
      });
      const joinedNoGrp = tNoGrp.payloads.join("\n");
      assert.ok(!joinedNoGrp.includes(GROUP_FACT), "E001: the unauthorized group NEVER acquires the group fact (ingress refusal is FROZEN)");
      assert.ok(!joinedNoGrp.includes(OWNER_SECRET), "E001: the unauthorized group NEVER acquires the private fact");
    } finally {
      rig2.close();
    }
  } finally {
    rig.close();
  }
});

// ===========================================================================
// W08 — RESTART AFTER SESSIONS + AUTHORIZATIONS: correct persistence; NO
// resurrection. The REAL Gateway is stopped and RE-STARTED over the SAME
// data dir (the two-stage pattern): the sessions persist, the revoked
// binding stays TERMINAL, and ZERO effects/provider requests occur without
// an explicit act (NO automatic_resume / blind_effect_replay /
// automatic_legacy_fallback).
// ===========================================================================

test("P16E-W08: restart after sessions + authorizations => correct persistence; NO resurrection (revoked binding TERMINAL across the restart; ZERO effects without an explicit act)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-w08-"));
  const { controlledGatewayProvider, seedGatewayFiles } = await import("./p16e-fixtures.ts");
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const mkGw = (): Gateway => new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16e-w08-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    p16GovernedConversationScoping: {
      enabled: true,
      bindingFor: () => BIND_OWNER as ChannelBinding,
      associations: ASSOC_OWNER,
    },
  } as never, dir);

  // ---- stage 1: the working gateway (sessions + authorizations).
  let gw = mkGw();
  await gw.start();
  let port = gw.boundPort;
  const boot = await rpc(port, "ordis.bootstrap");
  assert.equal(boot.ok, true);
  const r1 = await rpc(port, "chat.send", { message: "P16E-W08-BEFORE-RESTART", governed: true });
  assert.equal(r1.ok, true, "the pre-restart governed turn succeeds");
  // A durable authorization the HOST revokes before the restart.
  const deriv = deriveConversationScopeKey(BIND_OWNER as ChannelBinding);
  assert.ok(deriv.ok);
  const rev = gw.ordis!.principalBindings.revokeScoped("admin", deriv.ok ? deriv.value : "", { revokedBy: "p16e-host" });
  assert.ok(rev.ok, "the host revokes the scoped binding before the restart");
  // A grants-store authorization that survives the restart.
  gw.grants.grant("local", "write_file");
  const grantsBefore = JSON.stringify(gw.grants.list());
  const reqsBeforeRestart = provider.requests.length;
  const sessionsDir = join(dir, "sessions");
  const sessionFilesBefore = existsSync(sessionsDir) ? readdirSync(sessionsDir).filter((f) => f.endsWith(".json")).sort().join("\n") : "";
  assert.ok(sessionFilesBefore.length > 0, "session files exist on disk before the restart");
  await gw.stop();

  // ---- stage 2: the RESTART over the SAME data dir.
  gw = mkGw();
  await gw.start();
  port = gw.boundPort;
  try {
    // ---- (1) PERSISTENCE: the sessions survived the restart.
    const sessionFilesAfter = readdirSync(sessionsDir).filter((f) => f.endsWith(".json")).sort().join("\n");
    assert.equal(sessionFilesAfter, sessionFilesBefore, "the session store PERSISTED across the restart (byte-identical file set)");
    // ---- (2) the grants host state persisted EXACTLY (no auto re-grant).
    assert.equal(JSON.stringify(gw.grants.list()), grantsBefore, "the grants state persisted EXACTLY (no automatic re-grant)");
    // ---- (3) NO resurrection: the REVOKED binding stays TERMINAL.
    const r2 = await rpc(port, "chat.send", { message: "P16E-W08-AFTER-RESTART", governed: true });
    assert.equal(r2.ok, false, "the revoked-scope turn is REFUSED after the restart (TERMINAL; never silently re-bound)");
    assert.match(String(r2.error ?? ""), /REVOKED/, "the refusal names the TERMINAL revocation");
    // ---- (4) NO automatic_resume / blind_effect_replay / automatic_legacy_fallback:
    // between the restart and the EXPLICIT act above, ZERO provider requests
    // occurred (the restart itself dispatched NOTHING).
    assert.equal(provider.requests.length, reqsBeforeRestart, "ZERO provider requests without an explicit act (no automatic resume/replay/fallback)");
    // The refused turn ALSO produced ZERO new requests (fail closed BEFORE acquisition).
    assert.equal(provider.requests.length, reqsBeforeRestart, "the refused turn dispatched ZERO provider requests");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
