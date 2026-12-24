/**
 * G001-P16-C (HC-05) — DURABILITY / ORDERING / AUDIT WITNESSES
 * (gate G4), DEDICATED ACCOUNT (the fixtures below are a dedicated
 * test account — distinct from every other suite's fixtures).
 *
 * WITNESS MATRIX (P16C-D0..D3):
 *  D0 durable replay protection + ordering: inbound event dedup holds
 *     (a retransmission is a dedup HIT — the handler is NOT re-notified
 *     and NO second governed turn); per-session ordering is preserved
 *     (the seq order across the event log); post-restart recovery rides
 *     the SAME idempotent ingest path (the NEW lifecycle instance owns
 *     the SAME durable stores; recovery derives the FROZEN action; the
 *     re-ingest is a dedup HIT).
 *  D1 a crash MID-TURN is explicit uncertainty, NEVER a blind replay:
 *     the claim stays turn_started (durable); recovery reports
 *     explicit_uncertainty_no_replay (mayProcess false); the re-ingest
 *     is a dedup HIT; runGovernedTurn REFUSES on the started claim.
 *  D2 a clean restart re-processes ONLY through the caller's explicit
 *     decision + the SAME idempotent ingest path (auto-resume is
 *     forbidden: the module NEVER processes on its own).
 *  D3 live grant revocation stops an in-flight turn's tools + reply
 *     (the bridge's finally-scope close; the grants re-read flips the
 *     canUse gate MID-TURN) and is reflected host-side (the sanitized
 *     audit records the revocation; the reply is NEVER sent; the
 *     NEXT event is refused deny-by-default — ZERO provider requests).
 *
 * The lifecycle witnesses (D0-D2) ride the REAL exported InboundLifecycle
 * + PresenceEventLog (production modules, READ-ONLY use; the governed
 * turn seam is a DISCLOSED spy — the cognitive path itself is witnessed
 * in the G2/G3 suite on the REAL Gateway). D3 rides the REAL bridge +
 * the REAL host adapter + the REAL Gateway (dynamic port; the ONLY
 * double is the NAMED provider HTTP double with a response delay).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. EXPERIMENTAL ONLY.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PresenceEventLog } from "../../packages/core/src/presence-event-log.ts";
import { InboundLifecycle } from "../../packages/gateway/src/ordis-inbound-lifecycle.ts";
import { createBridge } from "./bridge.mjs";
import { createHostAdapter, createHostAudit, HOST_REFUSAL_CODES } from "./host-adapter.ts";
import type { HostIngressEvent } from "./host-adapter.ts";
import { p16cRig, sendGovernedRpc, P16C_HOST_PRINCIPAL, P16C_ANSWER } from "./test-rig.ts";
import { derivePrincipal, type ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";

// ===========================================================================
// DEDICATED ACCOUNT FIXTURES (HC-05: "with a dedicated test account").
// ===========================================================================

const DED_ACCOUNT = "91@s.whatsapp.net";
const DED_CHAT = "92@lid";
const DED_SENDER = "92@lid";

function inboundInput(dedupKey: string, text: string) {
  return {
    kind: "chat.message",
    source: { kind: "user" as const, authPrincipalId: "p16c-dedicated-user" },
    dedupKey,
    coalescenceKey: "coal-" + dedupKey,
    payload: { text },
    governed: true,
  };
}

function makeLifecycle(dir: string, hook: (ctx: { eventId: string }) => string | Promise<string>) {
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  return new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: async (ctx) => hook(ctx as { eventId: string }),
    audit: () => { /* observational */ },
  });
}

// ===========================================================================
// D0 — DURABLE REPLAY PROTECTION + ORDERING + POST-RESTART RECOVERY
// ===========================================================================

test("P16C-D0: inbound dedup/ordering holds across a restart — retransmission is a dedup HIT (no second turn); recovery rides the SAME idempotent ingest path; seq ordering preserved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16c-d0-"));
  try {
    let hookCalls = 0;
    let notified = 0;
    const lc1 = makeLifecycle(dir, () => { hookCalls++; return "ok-D0"; });
    lc1.receive(() => { notified++; });
    // ---- (1) FIRST ingest: durable persistence + ack + ONE notification. ----
    const rA1 = lc1.ingest(inboundInput("p16c-d0-A", "hello-d0"));
    assert.equal(rA1.duplicate, false, "the first occurrence is NEW");
    assert.equal(rA1.acknowledged, true, "the ack is gated on durable persistence");
    assert.equal(notified, 1, "the handler is notified EXACTLY ONCE per event identity");
    // ---- (2) a completed turn: claim reserved -> turn -> response persisted. ----
    const resA = lc1.reserveProcessing(rA1.eventId, "p16c-dedicated-user");
    assert.equal(resA.acquired, true, "the exclusive claim is acquired");
    await lc1.runGovernedTurn(rA1.eventId);
    assert.equal(hookCalls, 1, "the governed turn ran ONCE");
    lc1.markResponsePersisted(rA1.eventId);
    // ---- (3) RETRANSMISSION: a dedup HIT — nothing re-notified, NO second turn. ----
    const rA2 = lc1.ingest(inboundInput("p16c-d0-A", "hello-d0"));
    assert.equal(rA2.duplicate, true, "the retransmission is a dedup HIT");
    assert.equal(rA2.eventId, rA1.eventId, "the SAME occurrence identity maps to the SAME eventId");
    assert.equal(notified, 1, "the handler is NOT re-notified (E-CE07: NO second mission)");
    assert.equal(hookCalls, 1, "NO second governed turn");
    // ---- (4) ORDERING: B and C append in seq order. ----
    const rB = lc1.ingest(inboundInput("p16c-d0-B", "hello-d0-b"));
    const rC = lc1.ingest(inboundInput("p16c-d0-C", "hello-d0-c"));
    assert.ok(rB.eventId !== rA1.eventId && rC.eventId !== rB.eventId);
    // The handler was notified for A, B and C (EXACTLY ONCE each).
    assert.equal(notified, 3, "A + B + C each notified EXACTLY ONCE");
    // ---- (5) RESTART: stop() is TERMINAL; a NEW instance owns the store. ----
    lc1.stop();
    assert.equal(lc1.stopped, true);
    const lc2 = makeLifecycle(dir, () => { hookCalls++; return "ok-D0-restart"; });
    // The post-restart recovery derivation (READ-ONLY; the module NEVER
    // executes the action — auto-resume FORBIDDEN).
    const recA = lc2.recoverPostRestart(rA1.eventId);
    assert.equal(recA.action, "recover_original_delivery", "a response-persisted event recovers the ORIGINAL delivery");
    assert.equal(recA.mayProcess, false, "only revalidate_and_maybe_process EVER permits processing");
    // ---- (6) the SAME idempotent ingest path across the restart: the
    //      re-ingest is a dedup HIT (the durable log survives). ----
    const rA3 = lc2.ingest(inboundInput("p16c-d0-A", "hello-d0"));
    assert.equal(rA3.duplicate, true, "durable dedup survives the restart");
    assert.equal(notified, 3, "the retransmission NEVER re-notifies after the restart");
    assert.equal(hookCalls, 1, "NO second governed turn after the restart");
    // ---- (7) ORDERING preserved across the restart (seq order): the
    //      recovery sweep walks the durable log in SEQ order. ----
    const sweep = lc2.sweepPostRestart();
    assert.ok(sweep.length >= 3, "the sweep covers every durable event");
    assert.equal(sweep[0].eventId, rA1.eventId, "the sweep is in SEQ order (the first event is A)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// D1 — CRASH MID-TURN: EXPLICIT UNCERTAINTY, NEVER A BLIND REPLAY
// ===========================================================================

test("P16C-D1: a crash mid-turn stays turn_started (durable) — recovery reports explicit_uncertainty_no_replay (mayProcess false); the started claim is NEVER blind-replayed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16c-d1-"));
  try {
    let hookCalls = 0;
    const lc1 = makeLifecycle(dir, async () => { hookCalls++; throw new Error("simulated crash mid-turn"); });
    const rX = lc1.ingest(inboundInput("p16c-d1-X", "hello-d1"));
    lc1.reserveProcessing(rX.eventId, "p16c-dedicated-user");
    await assert.rejects(() => lc1.runGovernedTurn(rX.eventId), /simulated crash/);
    assert.equal(hookCalls, 1, "the turn started (the hook ran) and failed");
    // The claim STAYS turn_started (durable): a failed turn is a
    // potentially-started turn.
    const claimAfterFail = lc1.claims.claimFor(rX.eventId);
    assert.equal(claimAfterFail?.claimState, "turn_started", "the claim stays turn_started (durable)");
    lc1.stop();
    // ---- RESTART: recovery = explicit uncertainty, NEVER a blind replay. ----
    const lc2 = makeLifecycle(dir, () => { hookCalls++; return "ok-D1"; });
    const rec = lc2.recoverPostRestart(rX.eventId);
    assert.equal(rec.action, "explicit_uncertainty_no_replay", "a potentially-started turn recovers with EXPLICIT uncertainty");
    assert.equal(rec.mayProcess, false, "mayProcess is false (NO automatic resume; NO blind replay)");
    // The re-ingest is a dedup HIT (the SAME idempotent path).
    const rX2 = lc2.ingest(inboundInput("p16c-d1-X", "hello-d1"));
    assert.equal(rX2.duplicate, true);
    // The started claim is NEVER advanced: runGovernedTurn REFUSES.
    await assert.rejects(() => lc2.runGovernedTurn(rX.eventId), /NEVER blind-replayed|claimState|turn_started/);
    assert.equal(hookCalls, 1, "NO second governed turn (E-CE09)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// D2 — CLEAN RESTART: re-processing ONLY through the caller's explicit
// decision + the SAME idempotent ingest path (auto-resume FORBIDDEN)
// ===========================================================================

test("P16C-D2: a clean restart re-processes ONLY through the caller's explicit decision + the SAME idempotent ingest path (auto-resume forbidden)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16c-d2-"));
  try {
    let hookCalls = 0;
    const lc1 = makeLifecycle(dir, () => { hookCalls++; return "ok-D2"; });
    let notified = 0;
    lc1.receive(() => { notified++; });
    // Event Y is ingested but the process dies BEFORE any claim (clean
    // restart: persisted, never started).
    const rY = lc1.ingest(inboundInput("p16c-d2-Y", "hello-d2"));
    lc1.stop();
    // ---- RESTART: recovery derives revalidate_and_maybe_process. ----
    const lc2 = makeLifecycle(dir, () => { hookCalls++; return "ok-D2-restart"; });
    const rec = lc2.recoverPostRestart(rY.eventId);
    assert.equal(rec.action, "revalidate_and_maybe_process", "an unstarted persisted event MAY be processed");
    assert.equal(rec.mayProcess, true, "only this action EVER permits processing");
    assert.equal(hookCalls, 0, "the module NEVER processes on its own (auto-resume FORBIDDEN)");
    // ---- The CALLER decides: the SAME idempotent ingest path first. ----
    const rY2 = lc2.ingest(inboundInput("p16c-d2-Y", "hello-d2"));
    assert.equal(rY2.duplicate, true, "the re-ingest is a dedup HIT (NO second notification)");
    assert.equal(notified, 1, "the handler was notified EXACTLY ONCE");
    // ---- Then the explicit processing decision: claim + turn. ----
    lc2.reserveProcessing(rY.eventId, "p16c-dedicated-user");
    await lc2.runGovernedTurn(rY.eventId);
    assert.equal(hookCalls, 1, "the governed turn ran EXACTLY ONCE (across the restart)");
    lc2.markResponsePersisted(rY.eventId);
    assert.equal(lc2.claims.claimFor(rY.eventId)?.claimState, "response_persisted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// D3 — LIVE GRANT REVOCATION STOPS AN IN-FLIGHT TURN + IS REFLECTED
// HOST-SIDE (the REAL bridge + the REAL host adapter + the REAL
// Gateway; the provider double holds the response ~150ms so the
// revocation lands MID-TURN).
// ===========================================================================

test("P16C-D3: live grant revocation stops an in-flight turn's tools + reply (bridge finally-scope close) and is reflected host-side; the NEXT event is refused deny-by-default", async () => {
  const portRef = { port: 0 };
  const audit = createHostAudit();
  // The host adapter's grants-gate re-check (the bridge's live family).
  const gateRef = { current: true };
  const adapter = createHostAdapter(
    { hostPrincipal: P16C_HOST_PRINCIPAL, audit, grantGate: () => gateRef.current },
    async (message) => {
      const res = await sendGovernedRpc(portRef.port, message);
      if (!res.ok) throw new Error(String(res.error ?? "chat.send refused"));
      return String((res.result as { text?: string } | undefined)?.text ?? "");
    },
  );
  const BIND_D = { channel: "whatsapp", account: DED_ACCOUNT, conversation: DED_CHAT, sender: DED_SENDER, isGroup: false } as ChannelBinding;
  const DERIVED_D = derivePrincipal(BIND_D);
  await p16cRig(
    {
      prefix: "d3-",
      providerDelayMs: 150,
      gate: { enabled: true, bindingFor: adapter.bindingFor, associations: [{ principal: P16C_HOST_PRINCIPAL, associated: [DERIVED_D] }] },
    },
    async (h) => {
      portRef.port = h.port;
      // ---- The DEDICATED-account bridge rig (mutable grant rows). ----
      const rows: Array<Record<string, string>> = [
        { account: DED_ACCOUNT, sender: DED_SENDER, chat: DED_CHAT, action: "chat", target: DED_CHAT },
        { account: DED_ACCOUNT, sender: DED_SENDER, chat: DED_CHAT, action: "reply", target: DED_CHAT },
        { account: DED_ACCOUNT, sender: DED_SENDER, chat: DED_CHAT, action: "tool:status", target: "spark" },
      ];
      const sent: Array<[string, { text: string }]> = [];
      const canUseSnapshots: boolean[] = [];
      const receive = createBridge({
        account: DED_ACCOUNT,
        active: () => true,
        grants: () => rows,
        turn: async (ctx) => {
          // The tool gate BEFORE the governed dispatch: GRANTED.
          canUseSnapshots.push(ctx.canUse("status", "spark"));
          // Dispatch the turn through the REAL governed gateway (the
          // provider double holds the response ~150ms).
          const pending = adapter.dispatch({
            account: DED_ACCOUNT, chat: DED_CHAT, sender: DED_SENDER,
            isGroup: false, conversationKind: "private", text: ctx.input, eventId: "evt-d3-1",
          } as HostIngressEvent);
          // ---- MID-TURN: revoke the grants LIVE (the bridge re-reads
          //      grants() at every check; the host gate flips too). ----
          await new Promise((r) => setTimeout(r, 40));
          rows.length = 0;
          gateRef.current = false;
          audit.note("revocation", "P16C-HOST-REVOKED-LIVE", { eventId: "evt-d3-1" });
          const res = await pending;
          // The tool gate AFTER the revocation: REFUSED (the canUse
          // gate flipped mid-turn — the bridge's live re-read).
          canUseSnapshots.push(ctx.canUse("status", "spark"));
          assert.equal(res.ok, true, "the in-flight governed turn itself completed (the reply gate is the bridge's)");
          return res.reply ?? "";
        },
        send: (chat, body) => { sent.push([chat, body]); },
      });
      await receive({ type: "notify", messages: [{ key: { remoteJid: DED_CHAT, fromMe: false, id: "m-d3-1" }, message: { conversation: "/oi P16C-D3-REV" } }] });
      // Presence control: the in-flight turn DID reach the provider.
      assert.ok(h.provider.requests.some((r) => r.body.includes("P16C-D3-REV")), "the in-flight turn reached the REAL provider");
      // The tool gate flipped mid-turn: granted BEFORE, refused AFTER.
      assert.deepEqual(canUseSnapshots, [true, false], "the bridge canUse gate flipped LIVE at revocation");
      // The reply was NEVER sent (the bridge's send-time re-check +
      // the finally-scope close).
      assert.equal(sent.length, 0, "the revoked turn's reply was NEVER sent");
      // HOST-SIDE REFLECTION: the sanitized audit carries the revocation.
      assert.ok(audit.records.some((r) => r.op === "revocation" && r.code === "P16C-HOST-REVOKED-LIVE"), "the revocation is recorded host-side");
      assert.equal(JSON.stringify(audit.records).includes("P16C-D3-REV"), false, "the sanitized audit carries NO raw message content");
      // ---- The NEXT event is refused deny-by-default (no rows). ----
      const turns2: unknown[] = [];
      const receive2 = createBridge({
        account: DED_ACCOUNT,
        active: () => true,
        grants: () => rows,
        turn: (ctx) => { turns2.push(ctx); return "ok"; },
        send: () => {},
      });
      await receive2({ type: "notify", messages: [{ key: { remoteJid: DED_CHAT, fromMe: false, id: "m-d3-2" }, message: { conversation: "/oi P16C-D3-NEXT" } }] });
      assert.equal(turns2.length, 0, "the post-revocation event is refused (deny-by-default)");
      assert.equal(h.provider.requests.filter((r) => r.body.includes("P16C-D3-NEXT")).length, 0, "ZERO provider requests for the revoked sender");
      // The P16C_ANSWER constant is the scripted reply (no vacuity: the
      // presence control above pins the ACTUAL payload).
      assert.equal(P16C_ANSWER, "P16C-ANSWER");
    },
  );
});
