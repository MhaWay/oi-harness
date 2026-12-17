// SPEC-E001 Tranche E — S-C targeted tests: the outbound correlation layer
// (E-CF04 / E-N06). Node --test; repo conventions (node:test + assert/strict
// + tmpdir cleanup). NO conditional skips.
//
// DISCLOSURE: these tests validate the CORRELATION + LEDGER discipline only
// (no real platform is involved; no real credentials exist in this
// environment).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateOutboundCorrelation } from "../src/ordis-channel-runtime.ts";
import {
  OutboundCorrelationLedger,
  OrdisOutboundRefusalError,
  materializeOutboundCorrelation,
  planOutboundCorrelation,
  type OutboundDeliveryRecord,
  type OutboundObservationPort,
} from "../src/ordis-outbound.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

const DEST = "telegram:instance-01:chat-1";

function observer(obs: { observed: boolean; ref?: string; correlatedTo?: "sourceEventId" | "deliveryId"; reason?: string }): OutboundObservationPort {
  return {
    observe: () => ({
      observed: obs.observed,
      reason: obs.reason,
      ...(obs.observed ? { evidence: { kind: "read-receipt", ref: obs.ref ?? "ev-1", correlatedTo: obs.correlatedTo ?? "deliveryId" } } : {}),
    }),
  };
}

// ============================================================================
// 1. Per-kind correlation planning (E-CF04)
// ============================================================================

test("conversational_reply: correlates to the inbound event id and creates NO synthetic mission/subscription", () => {
  const plan = planOutboundCorrelation({
    kind: "conversational_reply",
    authorizedDestination: DEST,
    content: "hello back",
    inboundEventId: "evt-abc123",
  });
  assert.equal(plan.correlationId, "evt-abc123", "the inbound event id IS the correlation identity");
  assert.equal(plan.authorizedDestination, DEST);
  assert.ok(plan.contentRef.startsWith("content:sha256:"), "the content has a durable reference");
  // a synthetic mission/subscription id is refused even if smuggled in
  assert.throws(
    () => planOutboundCorrelation({
      kind: "conversational_reply",
      authorizedDestination: DEST,
      content: "x",
      inboundEventId: "evt-1",
      missionId: "mission-fake",
    } as never),
    /NO synthetic mission\/subscription/,
  );
  // a synthetic-looking correlation id is refused (frozen validator rule)
  assert.throws(
    () => planOutboundCorrelation({
      kind: "conversational_reply",
      authorizedDestination: DEST,
      content: "x",
      inboundEventId: "synthetic-mission-7",
    }),
    /MUST NOT use a synthetic mission\/subscription id/,
  );
  // a placeholder correlation id is refused too
  assert.throws(
    () => planOutboundCorrelation({
      kind: "conversational_reply",
      authorizedDestination: DEST,
      content: "x",
      inboundEventId: "placeholder-1",
    }),
    /MUST NOT use a synthetic mission\/subscription id/,
  );
});

test("supervision_result: requires the authenticated request id + the scoped subject", () => {
  const plan = planOutboundCorrelation({
    kind: "supervision_result",
    authorizedDestination: DEST,
    content: "mission m-1 completed",
    authenticatedRequestId: "req-9",
    subject: { kind: "mission", id: "m-1" },
  });
  assert.equal(plan.correlationId, "req-9");
  assert.deepEqual(plan.detail.subject, { kind: "mission", id: "m-1" });
  // missing subject refuses
  assert.throws(
    () => planOutboundCorrelation({
      kind: "supervision_result",
      authorizedDestination: DEST,
      content: "x",
      authenticatedRequestId: "req-9",
    } as never),
    /scoped subject/,
  );
  // a subject kind outside the frozen vocabulary refuses
  assert.throws(
    () => planOutboundCorrelation({
      kind: "supervision_result",
      authorizedDestination: DEST,
      content: "x",
      authenticatedRequestId: "req-9",
      subject: { kind: "vibes", id: "m-1" },
    } as never),
    /agent\|mission\|objective/,
  );
});

test("mission_notification: requires subscription + mission + authoritative event (canonical triple)", () => {
  const plan = planOutboundCorrelation({
    kind: "mission_notification",
    authorizedDestination: DEST,
    content: "your mission finished",
    subscriptionId: "sub-1",
    missionId: "m-1",
    authoritativeEventId: "evt-auth-1",
  });
  assert.equal(plan.correlationId, "sub:sub-1|mission:m-1|event:evt-auth-1");
  assert.throws(
    () => planOutboundCorrelation({
      kind: "mission_notification",
      authorizedDestination: DEST,
      content: "x",
      subscriptionId: "sub-1",
      missionId: "m-1",
    } as never),
    /authoritativeEventId/,
  );
  assert.throws(
    () => planOutboundCorrelation({
      kind: "mission_notification",
      authorizedDestination: DEST,
      content: "x",
      missionId: "m-1",
      authoritativeEventId: "evt-1",
    } as never),
    /subscriptionId/,
  );
});

test("cancellation: requires the authorized request id + the effective outcome", () => {
  const plan = planOutboundCorrelation({
    kind: "cancellation",
    authorizedDestination: DEST,
    content: "cancelled",
    authorizedRequestId: "req-cancel-1",
    effectiveOutcome: "cancelled_before_dispatch",
  });
  assert.equal(plan.correlationId, "req-cancel-1");
  assert.equal(plan.detail.effectiveOutcome, "cancelled_before_dispatch");
  assert.throws(
    () => planOutboundCorrelation({
      kind: "cancellation",
      authorizedDestination: DEST,
      content: "x",
      authorizedRequestId: "req-cancel-1",
    } as never),
    /effectiveOutcome/,
  );
});

test("delivery_retry: requires the original delivery identity + evidence (blind retry refuses)", () => {
  const plan = planOutboundCorrelation({
    kind: "delivery_retry",
    authorizedDestination: DEST,
    content: "retry of od-1",
    originalDeliveryId: "od-1",
    retryEvidence: "ev:journal:seq-42",
  });
  assert.equal(plan.correlationId, "od-1", "the retry preserves the original delivery identity");
  assert.throws(
    () => planOutboundCorrelation({
      kind: "delivery_retry",
      authorizedDestination: DEST,
      content: "x",
      originalDeliveryId: "od-1",
      retryEvidence: "",
    }),
    /retryEvidence/,
  );
});

test("destination is runtime-determined: an empty authorizedDestination refuses (E-CE10)", () => {
  assert.throws(
    () => planOutboundCorrelation({
      kind: "conversational_reply",
      authorizedDestination: "",
      content: "x",
      inboundEventId: "evt-1",
    }),
    OrdisOutboundRefusalError,
  );
  // an unknown kind refuses (the vocabulary is frozen)
  assert.throws(
    () => planOutboundCorrelation({ kind: "carrier-pigeon", authorizedDestination: DEST, content: "x" } as never),
    /frozen/,
  );
});

// ============================================================================
// 2. Materialization — the frozen OutboundCorrelation validates
// ============================================================================

test("materialize: the frozen validateOutboundCorrelation runs on the materialized correlation", () => {
  const plan = planOutboundCorrelation({
    kind: "conversational_reply",
    authorizedDestination: DEST,
    content: "reply",
    inboundEventId: "evt-1",
  });
  const correlation = materializeOutboundCorrelation(plan, "accept-1");
  assert.equal(validateOutboundCorrelation(correlation), null);
  assert.equal(correlation.kind, "conversational_reply");
  assert.equal(correlation.correlationId, "evt-1");
  assert.equal(correlation.transportEvidence, "accept-1");
  // an empty transport evidence refuses
  assert.throws(() => materializeOutboundCorrelation(plan, ""), OrdisOutboundRefusalError);
});

// ============================================================================
// 3. The durable ledger — transitions, evidence, restarts
// ============================================================================

test("ledger: reserve -> dispatch -> acknowledge; a platform acceptance is NOT a user read", () => {
  const dir = freshDir("oh-ordis-obl-");
  const ledger = new OutboundCorrelationLedger({ stateDir: dir });
  const reserved = ledger.reserve({
    kind: "conversational_reply",
    authorizedDestination: DEST,
    content: "reply text",
    inboundEventId: "evt-1",
  });
  assert.equal(reserved.state, "delivery_reserved");
  assert.equal(reserved.correlationId, "evt-1");
  assert.equal(reserved.content, "reply text", "the content itself is preserved");
  assert.ok(reserved.contentRef.startsWith("content:sha256:"), "the durable reference is preserved");

  // dispatch with the transport acceptance: the state becomes "sent" — and
  // ONLY "sent": a platform-API acceptance is NOT the user reading it.
  const dispatched = ledger.dispatch(reserved.deliveryId, { kind: "telegram-bot-api-acceptance", ref: "accept-1", acceptedAt: 1000 });
  assert.equal(dispatched.state, "sent");
  assert.equal(dispatched.transportEvidence?.ref, "accept-1");
  // the materialized frozen correlation validates
  assert.equal(validateOutboundCorrelation({
    schemaVersion: "outbound-correlation-v1",
    kind: dispatched.kind,
    correlationId: dispatched.correlationId,
    authorizedDestination: dispatched.authorizedDestination,
    contentRef: dispatched.contentRef,
    transportEvidence: dispatched.transportEvidence!.ref,
  }), null);

  // acknowledge WITHOUT an observation port FAILS CLOSED
  assert.throws(() => ledger.acknowledge(reserved.deliveryId), /observation port is REQUIRED/);
  // a port that did NOT observe refuses (stays "sent")
  const ledger2 = new OutboundCorrelationLedger({ stateDir: dir, transportObserver: observer({ observed: false, reason: "no read receipt" }) });
  assert.throws(() => ledger2.acknowledge(reserved.deliveryId), /did NOT observe/);
  assert.equal(ledger2.get(reserved.deliveryId)?.state, "sent");
  // a port that observed with correlated evidence acknowledges
  const ledger3 = new OutboundCorrelationLedger({ stateDir: dir, transportObserver: observer({ observed: true, ref: "read-1", correlatedTo: "deliveryId" }) });
  const acked = ledger3.acknowledge(reserved.deliveryId);
  assert.equal(acked.state, "acknowledged");
  assert.equal(acked.ackEvidence?.correlatedTo, "deliveryId");
});

test("ledger: markUncertain is explicit from any state; the reason is never smoothed", () => {
  const dir = freshDir("oh-ordis-obu-");
  const ledger = new OutboundCorrelationLedger({ stateDir: dir });
  const r = ledger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "x", inboundEventId: "evt-1" });
  const u = ledger.markUncertain(r.deliveryId, "the transport timed out");
  assert.equal(u.state, "delivery_uncertain");
  // a dispatch from delivery_uncertain refuses (no blind resend)
  assert.throws(
    () => ledger.dispatch(r.deliveryId, { kind: "k", ref: "v" }),
    /no blind resend|delivery_reserved/,
  );
});

test("ledger: the record survives a restart (durable correlated identity)", () => {
  const dir = freshDir("oh-ordis-obr-");
  const l1 = new OutboundCorrelationLedger({ stateDir: dir });
  const r1 = l1.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "persistent", inboundEventId: "evt-9" });
  l1.dispatch(r1.deliveryId, { kind: "telegram-bot-api-acceptance", ref: "accept-9" });
  // RESTART: a fresh ledger over the SAME directory
  const l2 = new OutboundCorrelationLedger({ stateDir: dir });
  const r2 = l2.get(r1.deliveryId);
  assert.ok(r2, "the record survives the restart");
  assert.equal(r2!.state, "sent");
  assert.equal(r2!.correlationId, "evt-9");
  // an idempotent re-reserve returns the SAME identity (CF-D04 stability)
  const r3 = l2.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "persistent", inboundEventId: "evt-9" });
  assert.equal(r3.deliveryId, r1.deliveryId);
});

test("ledger: a retry correlates to the original delivery identity + evidence; the original is preserved", () => {
  const dir = freshDir("oh-ordis-obt-");
  // E-RC05: the retry requires an AUTHORITATIVE verifier of the previous
  // outcome (wired here to CONFIRM; absent => the retry REFUSES).
  const ledger = new OutboundCorrelationLedger({ stateDir: dir, retryOutcomeVerifier: () => true });
  const original = ledger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "first attempt", inboundEventId: "evt-1" });
  ledger.markUncertain(original.deliveryId, "transport failure");
  const retry = ledger.retry(original.deliveryId, {
    authorizedDestination: DEST,
    content: "first attempt (retry)",
    retryEvidence: "ev:journal:seq-42",
  });
  assert.equal(retry.kind, "delivery_retry");
  assert.equal(retry.correlationId, original.deliveryId, "the retry correlates to the ORIGINAL delivery identity");
  assert.equal(retry.detail.originalDeliveryId, original.deliveryId);
  assert.equal(retry.detail.retryEvidence, "ev:journal:seq-42");
  // the original record is PRESERVED untouched
  const originalAfter = ledger.get(original.deliveryId)!;
  assert.equal(originalAfter.state, "delivery_uncertain");
  assert.equal(originalAfter.content, "first attempt");
  // a retry WITHOUT evidence refuses (blind resend FORBIDDEN)
  assert.throws(
    () => ledger.retry(original.deliveryId, { authorizedDestination: DEST, content: "x", retryEvidence: "" }),
    /retryEvidence/,
  );
  // a retry of an UNKNOWN original refuses
  assert.throws(() => ledger.retry("od-unknown", { authorizedDestination: DEST, content: "x", retryEvidence: "e" }), /unknown deliveryId/);
  // E-RC05: WITHOUT an authoritative verifier of the previous outcome the
  // retry REFUSES (unverifiable_retry REFUSE — the structured grammar
  // alone NEVER authorizes a blind resend). The original record is
  // delivery_uncertain (the NECESSARY condition holds) — the refusal
  // comes from the MISSING verifier.
  const ledgerNoVerifier = new OutboundCorrelationLedger({ stateDir: dir });
  assert.throws(
    () => ledgerNoVerifier.retry(original.deliveryId, { authorizedDestination: DEST, content: "x", retryEvidence: "ev:journal:seq-42" }),
    /authoritative verifier|REFUSED/i,
    "a retry WITHOUT an authoritative outcome verifier refuses (E-RC05)",
  );
  // A verifier that does NOT CONFIRM the previous outcome also refuses.
  const ledgerFalseVerifier = new OutboundCorrelationLedger({ stateDir: dir, retryOutcomeVerifier: () => false });
  assert.throws(
    () => ledgerFalseVerifier.retry(original.deliveryId, { authorizedDestination: DEST, content: "x", retryEvidence: "ev:journal:seq-42" }),
    /authoritative verifier|REFUSED/i,
    "a retry whose verifier does not confirm refuses (E-RC05)",
  );
  // The ORIGINAL record is untouched by the refusals.
  assert.equal(ledger.get(original.deliveryId)!.state, "delivery_uncertain");
});

test("ledger: the dispatch claim is EXCLUSIVE (E-W05) — a concurrent second reserve refuses; a completed delivery re-reserves idempotently", () => {
  const dir = freshDir("oh-ordis-obi-");
  const ledger = new OutboundCorrelationLedger({ stateDir: dir });
  const input = { kind: "mission_notification" as const, authorizedDestination: DEST, content: "n", subscriptionId: "s1", missionId: "m1", authoritativeEventId: "e1" };
  const a = ledger.reserve(input);
  assert.equal(a.state, "delivery_reserved");
  assert.ok(a.dispatchClaim, "the reserve acquires the exclusive dispatch claim (durable BEFORE the transport send — E-W05)");
  // E-W05: a second (concurrent) reserve over the LIVE claim REFUSES — two
  // concurrent calls must NOT both reach the transport with the same
  // delivery_reserved (the bare idempotent re-reserve WAS that window).
  assert.throws(() => ledger.reserve(input), /exclusive dispatch claim/i);
  // the claim resolves at dispatch.
  ledger.dispatch(a.deliveryId, { kind: "telegram-send", ref: "t-1" });
  // after completion the re-reserve returns the SAME identity (the stable
  // deliveryId — the CF-D04 discipline is preserved for completed
  // deliveries).
  const c = ledger.reserve(input);
  assert.equal(c.deliveryId, a.deliveryId);
  assert.equal(c.state, "sent");
  assert.equal(ledger.list().length, 1);
});

test("ledger: a corrupted store fails closed (fail-closed load)", () => {
  const dir = freshDir("oh-ordis-obc-");
  const ledger = new OutboundCorrelationLedger({ stateDir: dir });
  const r = ledger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "x", inboundEventId: "evt-1" });
  // corrupt the file on disk
  writeFileSync(ledger.storeFile, "{ not json", "utf8");
  const ledger2 = new OutboundCorrelationLedger({ stateDir: dir });
  assert.throws(() => ledger2.get(r.deliveryId), /fail closed/);
});