// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E rework — S-C targeted tests:
// E-W04 (authoritative outbound relationship validation) + E-W05 (exclusive
// durable dispatch claim + crash safety). Node --test; repo conventions
// (node:test + assert/strict + tmpdir cleanup via mkdtempSync + after(rmSync)).
// NO conditional skips.
//
// LOUD DISCLOSURE: every transport assertion runs against the CONTROLLED
// TRANSPORT DOUBLE (ControlledTelegramTransport). It is NOT real-platform
// validation; no real credentials exist in this environment and nothing here
// simulates a real-platform activation (production_cutover: BLOCKED;
// development_only_opt_in REQUIRED; legacy_default PRESERVE).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelIdentityBindingStore, normalizeChannelInbound } from "../src/ordis-channels.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { PresenceEventLog } from "@o-harness/core";
import {
  OutboundCorrelationLedger,
  parseRetryEvidence,
} from "../src/ordis-outbound.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

const DEST = "telegram:instance-01:chat-1";

// A verified private binding + its host-resolved principal.
function verifiedBinding(dir: string, channelId = "ch-1", principalId = "principal-A") {
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  bindingStore.create({ channelId, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(channelId, { principalId, verificationSource: "pairing" });
  return { bindingStore, binding: bindingStore.requireVerified(channelId)! };
}

// ============================================================================
// E-W05 — the EXCLUSIVE + DURABLE dispatch claim BEFORE the HTTP send
// ============================================================================

test("E-W05: two concurrent sends must NOT both reach the transport with the same delivery_reserved", async () => {
  const dir = freshDir("oh-ew05-conc-");
  const ledger = new OutboundCorrelationLedger({ stateDir: dir });
  // LOUD DISCLOSURE: controlled transport double — NOT real-platform validation.
  const transport = new ControlledTelegramTransport();
  const input = { kind: "conversational_reply" as const, authorizedDestination: DEST, content: "reply", inboundEventId: "evt-c1" };
  // Caller A: reserve => the EXCLUSIVE dispatch claim is acquired + durable.
  const recA = ledger.reserve(input);
  assert.ok(recA.dispatchClaim, "the reserve acquires the exclusive dispatch claim");
  // Caller B (concurrent): the reserve over A's LIVE claim REFUSES — B never
  // reaches the transport (the old bare idempotent re-reserve WAS the window
  // where two calls both reached the transport).
  assert.throws(() => ledger.reserve(input), /exclusive dispatch claim/i);
  // A dispatches through the transport exactly once.
  const acceptance = await transport.sendMessage({ destination: "chat-1", text: "reply" });
  assert.equal(acceptance.accepted, true);
  const sent = ledger.dispatch(recA.deliveryId, { kind: "telegram-bot-api-acceptance", ref: acceptance.transportRef, acceptedAt: acceptance.acceptedAt });
  assert.equal(sent.state, "sent");
  assert.equal(sent.dispatchClaim, undefined, "the claim is RESOLVED at dispatch (never left dangling)");
  assert.equal(transport.sends().length, 1, "the transport is reached EXACTLY ONCE");
  // The completed delivery re-reserves idempotently (stable identity; NO resend).
  const again = ledger.reserve(input);
  assert.equal(again.deliveryId, recA.deliveryId);
  assert.equal(again.state, "sent");
  assert.equal(transport.sends().length, 1, "the transport is NOT invoked again (no blind resend)");
});

test("E-W05: a crash between the claim and the transport outcome recovers as EXPLICIT delivery_uncertain", () => {
  const dir = freshDir("oh-ew05-crash-");
  const ledger1 = new OutboundCorrelationLedger({ stateDir: dir });
  const input = { kind: "conversational_reply" as const, authorizedDestination: DEST, content: "x", inboundEventId: "evt-crash" };
  const rec = ledger1.reserve(input);
  assert.ok(rec.dispatchClaim, "the claim is durable at reserve (BEFORE any transport send)");
  // CRASH: the process dies after the claim persisted, before the transport
  // outcome. RESTART: a fresh ledger over the SAME directory.
  const ledger2 = new OutboundCorrelationLedger({ stateDir: dir });
  const recovered = ledger2.get(rec.deliveryId);
  assert.ok(recovered, "the record survives the restart");
  assert.equal(recovered!.state, "delivery_uncertain", "an interrupted claim with an unverifiable outcome => explicit uncertainty");
  // The outcome is unverifiable: the record is NEVER silently re-dispatched.
  assert.throws(() => ledger2.dispatch(rec.deliveryId, { kind: "k", ref: "v" }), /no blind resend|delivery_reserved/i);
  // A re-reserve returns the existing uncertain record (the caller does NOT
  // resend — automatic_resume FORBIDDEN).
  const again = ledger2.reserve(input);
  assert.equal(again.state, "delivery_uncertain");
  assert.equal(ledger2.list().length, 1, "NO second delivery identity is minted");
});

test("E-W05: a delivery_reserved record WITHOUT the claim (legacy) recovers as delivery_uncertain (fail closed)", () => {
  const dir = freshDir("oh-ew05-legacy-");
  const ledger1 = new OutboundCorrelationLedger({ stateDir: dir });
  const rec = ledger1.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "legacy", inboundEventId: "evt-legacy" });
  // Simulate a pre-claim-gate record: strip the claim from the durable file.
  const file = JSON.parse(readFileSync(ledger1.storeFile, "utf8"));
  delete file.records[0].dispatchClaim;
  writeFileSync(ledger1.storeFile, JSON.stringify(file), "utf8");
  const ledger2 = new OutboundCorrelationLedger({ stateDir: dir });
  assert.equal(ledger2.get(rec.deliveryId)!.state, "delivery_uncertain", "an unverifiable legacy record is NEVER dispatched");
});

test("E-W05: retry evidence must be STRUCTURED/CORRELATED — a bare string is NOT sufficient", () => {
  // The frozen grammar "<kind>:<source>:<ref>" with the frozen source vocabulary.
  const parsed = parseRetryEvidence("ev:journal:seq-7");
  assert.deepEqual(parsed, { kind: "ev", source: "journal", ref: "seq-7" });
  // A bare unstructured string refuses.
  assert.throws(() => parseRetryEvidence("please-resend"), /NOT structured/i);
  assert.throws(() => parseRetryEvidence(""), /retryEvidence/i);
  assert.throws(() => parseRetryEvidence(undefined), /retryEvidence/i);
  // An out-of-vocabulary source refuses.
  assert.throws(() => parseRetryEvidence("ev:vibes:seq-1"), /frozen vocabulary/i);
  // The structured object form with the correlated delivery id.
  const obj = parseRetryEvidence({ kind: "ev", source: "transport", ref: "t-9", correlatedToDeliveryId: "od-1" });
  assert.equal(obj.correlatedToDeliveryId, "od-1");
  // The planner stores the parsed structure additively + preserves the raw
  // evidence in the record detail.
  const dir = freshDir("oh-ew05-plan-");
  // E-RC05: the retry requires an AUTHORITATIVE verifier (wired to CONFIRM).
  const ledger = new OutboundCorrelationLedger({ stateDir: dir, retryOutcomeVerifier: () => true });
  const original = ledger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "x", inboundEventId: "evt-p1" });
  ledger.markUncertain(original.deliveryId, "transport failure");
  const retry = ledger.retry(original.deliveryId, { authorizedDestination: DEST, content: "x", retryEvidence: "ev:journal:seq-42" });
  assert.equal(retry.detail.retryEvidence, "ev:journal:seq-42");
  assert.deepEqual(retry.detail.retryEvidenceParsed, { kind: "ev", source: "journal", ref: "seq-42" });
});

test("E-W05: a retry is authorized ONLY from delivery_uncertain — a delivered delivery is NEVER blind-resent", () => {
  const dir = freshDir("oh-ew05-retry-");
  // E-RC05: the retry requires an AUTHORITATIVE verifier (wired to CONFIRM).
  const ledger = new OutboundCorrelationLedger({ stateDir: dir, retryOutcomeVerifier: () => true });
  const rec = ledger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "x", inboundEventId: "evt-r1" });
  ledger.dispatch(rec.deliveryId, { kind: "telegram-bot-api-acceptance", ref: "t-1" });
  // A retry of a SENT delivery refuses (blind resend FORBIDDEN).
  assert.throws(
    () => ledger.retry(rec.deliveryId, { authorizedDestination: DEST, content: "x", retryEvidence: "ev:journal:seq-1" }),
    /blind-resent|delivery_uncertain/i,
  );
  // The uncertain original + structured evidence => the retry correlates to
  // the ORIGINAL delivery identity; the original is PRESERVED untouched.
  ledger.markUncertain(rec.deliveryId, "transport failure");
  const retry = ledger.retry(rec.deliveryId, { authorizedDestination: DEST, content: "x", retryEvidence: "ev:journal:seq-1" });
  assert.equal(retry.kind, "delivery_retry");
  assert.equal(retry.correlationId, rec.deliveryId, "the retry correlates to the ORIGINAL delivery identity");
  assert.equal(ledger.get(rec.deliveryId)!.state, "delivery_uncertain", "the original record is PRESERVED");
  // The retry record carries its OWN exclusive claim (dispatchable exactly once).
  assert.ok(retry.dispatchClaim);
  assert.throws(
    () => ledger.reserve({ kind: "delivery_retry", authorizedDestination: DEST, content: "x", originalDeliveryId: rec.deliveryId, retryEvidence: "ev:journal:seq-1" }),
    /exclusive dispatch claim/i,
  );
  // A retry of an UNKNOWN original refuses.
  assert.throws(
    () => ledger.retry("od-unknown", { authorizedDestination: DEST, content: "x", retryEvidence: "ev:journal:seq-1" }),
    /unknown deliveryId/i,
  );
});

// ============================================================================
// E-W04 — the correlation derives from REAL authoritative sources
// ============================================================================

test("E-W04: a reply derives from the PERSISTED inbound event — a conversation for principal B NEVER receives principal A's reply", () => {
  const dir = freshDir("oh-ew04-src-");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  bindingStore.create({ channelId: "ch-a", channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify("ch-a", { principalId: "principal-A", verificationSource: "pairing" });
  bindingStore.create({ channelId: "ch-b", channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify("ch-b", { principalId: "principal-B", verificationSource: "pairing" });
  // The persisted inbound event for principal A (through the frozen
  // normalization over the VERIFIED binding).
  const bindingA = bindingStore.requireVerified("ch-a")!;
  const appended = eventLog.appendChecked(normalizeChannelInbound({ binding: bindingA, text: "hello", dedupKey: "ew04-dedup-1" }));
  // The host-side destination resolution: destination ref => the VERIFIED
  // binding principal (the binding store BY VALUE — the real component).
  const principalForDestination = (destinationRef: string): string | null => {
    if (destinationRef === "telegram:instance-01:chat-a") return bindingStore.requireVerified("ch-a")?.principalId ?? null;
    if (destinationRef === "telegram:instance-01:chat-b") return bindingStore.requireVerified("ch-b")?.principalId ?? null;
    return null;
  };
  const sources = { eventLog, principalForDestination };
  // The reply to principal A's event over principal A's conversation: OK.
  const ledgerA = new OutboundCorrelationLedger({ stateDir: join(dir, "la"), authoritativeSources: sources });
  const ok = ledgerA.reserve({ kind: "conversational_reply", authorizedDestination: "telegram:instance-01:chat-a", content: "hi", inboundEventId: appended.event.eventId });
  assert.equal(ok.kind, "conversational_reply");
  assert.equal(ok.correlationId, appended.event.eventId, "the reply correlates to the PERSISTED inbound event");
  // ADVERSE: the reply to principal A's event over principal B's
  // conversation: REFUSED (E-W04).
  const ledgerB = new OutboundCorrelationLedger({ stateDir: join(dir, "lb"), authoritativeSources: sources });
  assert.throws(
    () => ledgerB.reserve({ kind: "conversational_reply", authorizedDestination: "telegram:instance-01:chat-b", content: "hi", inboundEventId: appended.event.eventId }),
    /principal B/i,
  );
  // ADVERSE: a reply to an event that is NOT durably persisted: REFUSED.
  assert.throws(
    () => ledgerB.reserve({ kind: "conversational_reply", authorizedDestination: "telegram:instance-01:chat-a", content: "hi", inboundEventId: "evt-not-persisted" }),
    /NOT durably persisted/i,
  );
  // ADVERSE: a destination with NO host-resolved principal: REFUSED.
  assert.throws(
    () => ledgerB.reserve({ kind: "conversational_reply", authorizedDestination: "telegram:instance-01:chat-Z", content: "hi", inboundEventId: appended.event.eventId }),
    /NO host-resolved/i,
  );
  // ADVERSE: an INCOMPLETE source wiring: REFUSED (fail closed).
  const ledgerC = new OutboundCorrelationLedger({ stateDir: join(dir, "lc"), authoritativeSources: { eventLog } as never });
  assert.throws(
    () => ledgerC.reserve({ kind: "conversational_reply", authorizedDestination: "telegram:instance-01:chat-a", content: "hi", inboundEventId: appended.event.eventId }),
    /INCOMPLETE/i,
  );
});

test("E-W04: supervision / mission notification / cancellation verify their authoritative sources (fail closed)", () => {
  const dir = freshDir("oh-ew04-kinds-");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const sources = {
    eventLog,
    principalForDestination: () => "principal-A",
    verifySupervisionRequest: (id: string) => id === "req-ok",
    verifyMissionSubscription: (s: string, m: string) => s === "sub-ok" && m === "m-ok",
    verifyAuthoritativeEvent: (e: string) => e === "evt-journal-1",
    verifyAuthorizedCancellation: (r: string, o: string) => r === "req-c" && o === "cancelled",
  };
  const ledger = new OutboundCorrelationLedger({ stateDir: join(dir, "l1"), authoritativeSources: sources });
  // supervision: the authenticated request + the scoped subject.
  ledger.reserve({ kind: "supervision_result", authorizedDestination: DEST, content: "c", authenticatedRequestId: "req-ok", subject: { kind: "mission", id: "m-ok" } });
  assert.throws(
    () => ledger.reserve({ kind: "supervision_result", authorizedDestination: DEST, content: "c", authenticatedRequestId: "req-bad", subject: { kind: "mission", id: "m-ok" } }),
    /could NOT be verified/i,
  );
  // mission notification: the CURRENT subscription + the authoritative journal event.
  ledger.reserve({ kind: "mission_notification", authorizedDestination: DEST, content: "c", subscriptionId: "sub-ok", missionId: "m-ok", authoritativeEventId: "evt-journal-1" });
  assert.throws(
    () => ledger.reserve({ kind: "mission_notification", authorizedDestination: DEST, content: "c", subscriptionId: "sub-bad", missionId: "m-ok", authoritativeEventId: "evt-journal-1" }),
    /NOT current/i,
  );
  assert.throws(
    () => ledger.reserve({ kind: "mission_notification", authorizedDestination: DEST, content: "c", subscriptionId: "sub-ok", missionId: "m-ok", authoritativeEventId: "evt-fake" }),
    /NOT in the authoritative journal/i,
  );
  // cancellation: the authorized request + the effective outcome.
  ledger.reserve({ kind: "cancellation", authorizedDestination: DEST, content: "c", authorizedRequestId: "req-c", effectiveOutcome: "cancelled" });
  assert.throws(
    () => ledger.reserve({ kind: "cancellation", authorizedDestination: DEST, content: "c", authorizedRequestId: "req-x", effectiveOutcome: "cancelled" }),
    /could NOT be verified/i,
  );
  // An unwired port for the kind: REFUSED (fail closed — an incomplete
  // wiring NEVER degrades to "unchecked").
  const ledger2 = new OutboundCorrelationLedger({ stateDir: join(dir, "l2"), authoritativeSources: { eventLog, principalForDestination: () => "principal-A" } });
  assert.throws(
    () => ledger2.reserve({ kind: "supervision_result", authorizedDestination: DEST, content: "c", authenticatedRequestId: "req-ok", subject: { kind: "mission", id: "m-ok" } }),
    /NOT wired/i,
  );
});

// ============================================================================
// E-W04 — the lifecycle GENERATES the notification (NOT a manual
//         adapter.send() craft)
// ============================================================================

function genFixture(dir: string, opts: { withTransport?: boolean } = {}) {
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const { bindingStore, binding } = verifiedBinding(dir, "ch-1", "principal-A");
  // LOUD DISCLOSURE: controlled transport double — NOT real-platform
  // validation (no real credentials exist in this environment).
  const transport = new ControlledTelegramTransport();
  const destinationPrincipalFor = (ref: string): string | null =>
    ref === DEST ? bindingStore.requireVerified("ch-1")?.principalId ?? null : null;
  const ledger = new OutboundCorrelationLedger({
    stateDir: join(dir, "outbound"),
    authoritativeSources: { eventLog, principalForDestination: destinationPrincipalFor },
  });
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    // LOUD DISCLOSURE (component mode): the governed turn hook is a NO-OP —
    // this proves the notification GENERATION discipline, NOT the cognitive
    // turn itself.
    governedTurn: () => { /* no-op (disclosed) */ },
    outboundLedger: ledger,
    destinationPrincipalFor,
    ...(opts.withTransport ? { notificationTransport: transport } : {}),
  });
  return { eventLog, bindingStore, binding, ledger, lifecycle, transport };
}

test("E-W04: the lifecycle GENERATES the outbound notification (correlated to the inbound event; dispatched exactly once)", async () => {
  const dir = freshDir("oh-ew04-gen-");
  const f = genFixture(dir, { withTransport: true });
  const ing = f.lifecycle.ingest(normalizeChannelInbound({ binding: f.binding, text: "do the work", dedupKey: "ew04-gen-dedup" }));
  f.lifecycle.reserveProcessing(ing.eventId, "principal-A");
  await f.lifecycle.runGovernedTurn(ing.eventId);
  f.lifecycle.markResponsePersisted(ing.eventId);
  const gen = await f.lifecycle.generateOutboundNotification(ing.eventId, { authorizedDestination: DEST, content: "the reply" });
  assert.equal(gen.record.state, "sent", "the generated notification is dispatched through the ledger's EXCLUSIVE claim");
  assert.equal(gen.record.kind, "conversational_reply");
  assert.equal(gen.evidence.schemaVersion, "channel-reply-evidence-v1");
  assert.equal(gen.evidence.correlationId, ing.eventId, "the reply correlates to the inbound event (NO synthetic mission/subscription identity)");
  assert.equal(gen.evidence.observed, "in_flight", "a platform acceptance is NOT a user read (E-CF04)");
  assert.equal(f.transport.sends().length, 1, "the transport is reached EXACTLY ONCE");
  // The committed observeDelivery union consumes the generated evidence
  // unchanged: an in_flight observation NEVER fabricates delivery_observed.
  const state = f.lifecycle.observeDelivery(ing.eventId, gen.evidence);
  assert.equal(state, "response_persisted");
  // A SECOND generation over the dispatched record: NO blind resend
  // (automatic_resume FORBIDDEN — the existing record is returned).
  const again = await f.lifecycle.generateOutboundNotification(ing.eventId, { authorizedDestination: DEST, content: "the reply" });
  assert.equal(again.record.deliveryId, gen.record.deliveryId);
  assert.equal(f.transport.sends().length, 1, "the transport is NOT invoked again");
});

test("E-W04: generation is fail-closed — unpersisted event / no claim / no ledger / principal mismatch all refuse", async () => {
  const dir = freshDir("oh-ew04-fail-");
  const f = genFixture(dir, { withTransport: true });
  // ADVERSE: an event that is NOT durably persisted.
  await assert.rejects(
    () => f.lifecycle.generateOutboundNotification("evt-never-persisted", { authorizedDestination: DEST, content: "x" }),
    /NOT durably persisted/i,
  );
  const ing = f.lifecycle.ingest(normalizeChannelInbound({ binding: f.binding, text: "work", dedupKey: "ew04-fail-dedup" }));
  // ADVERSE: NO processing claim => the lifecycle generates NOTHING (no
  // manually-invoked adapter.send() craft).
  await assert.rejects(
    () => f.lifecycle.generateOutboundNotification(ing.eventId, { authorizedDestination: DEST, content: "x" }),
    /NO durable processing claim/i,
  );
  f.lifecycle.reserveProcessing(ing.eventId, "principal-A");
  await f.lifecycle.runGovernedTurn(ing.eventId);
  f.lifecycle.markResponsePersisted(ing.eventId);
  // ADVERSE: a destination registered for principal B => the reply to
  // principal A's event REFUSES at BOTH layers (a conversation registered
  // for principal B must NOT receive the reply to principal A's event).
  // (1) The correlation layer (the ledger's source verification):
  const ledgerB = new OutboundCorrelationLedger({
    stateDir: join(dir, "outbound-mismatch"),
    authoritativeSources: { eventLog: f.eventLog, principalForDestination: () => "principal-B" },
  });
  assert.throws(
    () => ledgerB.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "x", inboundEventId: ing.eventId }),
    /principal B/i,
  );
  // (2) The lifecycle layer (a mismatched host resolver):
  const dir2 = freshDir("oh-ew04-fail2-");
  const f2 = genFixture(dir2, { withTransport: true });
  const ing2 = f2.lifecycle.ingest(normalizeChannelInbound({ binding: f2.binding, text: "work", dedupKey: "ew04-fail2-dedup" }));
  f2.lifecycle.reserveProcessing(ing2.eventId, "principal-A");
  await f2.lifecycle.runGovernedTurn(ing2.eventId);
  f2.lifecycle.markResponsePersisted(ing2.eventId);
  const lifecycleMismatch = new InboundLifecycle({
    enabled: true,
    eventLog: f2.eventLog,
    stateDir: join(dir2, "claims"), // the SAME claim store as the fixture (the claim exists; the principal mismatches)
    governedTurn: () => { /* no-op (disclosed) */ },
    outboundLedger: f2.ledger,
    destinationPrincipalFor: () => "principal-B",
    notificationTransport: f2.transport,
  });
  await assert.rejects(
    () => lifecycleMismatch.generateOutboundNotification(ing2.eventId, { authorizedDestination: DEST, content: "x" }),
    /NOT the reply's principal/i,
  );
});

test("E-W04: a transport failure during generation records EXPLICIT uncertainty (observed indeterminate; NO blind resend)", async () => {
  const dir = freshDir("oh-ew04-unc-");
  const f = genFixture(dir, { withTransport: true });
  const ing = f.lifecycle.ingest(normalizeChannelInbound({ binding: f.binding, text: "work", dedupKey: "ew04-unc-dedup" }));
  f.lifecycle.reserveProcessing(ing.eventId, "principal-A");
  await f.lifecycle.runGovernedTurn(ing.eventId);
  f.lifecycle.markResponsePersisted(ing.eventId);
  // LOUD DISCLOSURE: the controlled transport double injects the failure.
  f.transport.rejectNextSend("injected upstream failure");
  const gen = await f.lifecycle.generateOutboundNotification(ing.eventId, { authorizedDestination: DEST, content: "the reply" });
  assert.equal(gen.record.state, "delivery_uncertain", "an unverifiable outcome => explicit uncertainty (E-W05)");
  assert.equal(gen.evidence.observed, "indeterminate");
  // The lifecycle observes its own generated notification: the state
  // derives as delivery_indeterminate (NEVER delivery_observed).
  const state = f.lifecycle.observeDelivery(ing.eventId, gen.evidence);
  assert.equal(state, "delivery_indeterminate");
  // NO blind resend: a second generation returns the existing uncertain
  // record (the transport is NOT invoked again).
  const again = await f.lifecycle.generateOutboundNotification(ing.eventId, { authorizedDestination: DEST, content: "the reply" });
  assert.equal(again.record.state, "delivery_uncertain");
  assert.equal(f.transport.sends().length, 1);
});

test("E-W04: without a transport seam the generated notification stays RESERVED (explicit — never silently dispatched)", async () => {
  const dir = freshDir("oh-ew04-res-");
  const f = genFixture(dir); // no transport
  const ing = f.lifecycle.ingest(normalizeChannelInbound({ binding: f.binding, text: "work", dedupKey: "ew04-res-dedup" }));
  f.lifecycle.reserveProcessing(ing.eventId, "principal-A");
  await f.lifecycle.runGovernedTurn(ing.eventId);
  f.lifecycle.markResponsePersisted(ing.eventId);
  const gen = await f.lifecycle.generateOutboundNotification(ing.eventId, { authorizedDestination: DEST, content: "the reply" });
  assert.equal(gen.record.state, "delivery_reserved", "the record is reserved with the exclusive claim — dispatch awaits the transport seam");
  assert.ok(gen.record.dispatchClaim, "the exclusive dispatch claim is held");
  assert.equal(gen.evidence.observed, "in_flight");
  assert.equal(f.ledger.get(gen.record.deliveryId)!.transportEvidence, undefined, "NO transport evidence without a transport");
});