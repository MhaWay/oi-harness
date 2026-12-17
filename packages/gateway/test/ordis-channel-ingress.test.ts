// Tranche E — LEAD shared ingress seam (E-N03) enforcement tests.
// These verify the seam's ENFORCEMENT logic with controlled ports (unit level). The
// integrated REAL-component witness (E-INT-W1) + the full E-CE01..E-CE14 matrix are
// built by the independent validation workstream (S-D) against the real components.
//
// Run: node --experimental-strip-types --no-warnings --test --test-reporter=spec --test-force-exit packages/gateway/test/ordis-channel-ingress.test.ts

import { test } from "node:test";
import * as assert from "node:assert/strict";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";

// ---- controlled fixtures (frozen shapes) ----

const ADAPTER = {
  schemaVersion: "channel-adapter-identity-v1",
  platform: "telegram",
  adapterInstanceId: "tg-instance-01",
  sourceKind: "user", // frozen source kind (E-CF01)
};

const CONVERSATION = {
  schemaVersion: "channel-conversation-dimensions-v1",
  conversationKind: "private",
  externalSenderRef: "sender-42",
  conversationId: "conv-42",
};

const KEY = {
  schemaVersion: "namespaced-binding-key-v1",
  canonical: "telegram\u0000tg-instance-01\u0000sender-42",
  platform: "telegram",
  adapterInstanceId: "tg-instance-01",
  externalId: "sender-42",
};

const ADDRESSING = { key: KEY, conversation: CONVERSATION };

function binding(over = {}) {
  return {
    schemaVersion: "channel-identity-binding-v1",
    channelId: KEY.canonical,
    channelKind: "private",
    principalId: "principal-1",
    state: "verified",
    verifiedAt: 1000,
    verificationSource: "pairing",
    createdAt: 900,
    updatedAt: 1000,
    ...over,
  };
}

function lifecycleStub(over = {}) {
  const calls = [];
  const base = {
    calls,
    ingest(_input, _opts) { calls.push("ingest"); return { eventId: "evt-1", duplicate: false, acknowledged: true, state: "persisted_deduplicated" }; },
    reserveProcessing(_eid, _pid) { calls.push("reserve"); return { claim: { claimState: "reserved" }, acquired: true, state: "processing_reserved" }; },
    async runGovernedTurn(_eid) { calls.push("turn"); return "governed_turn"; },
    markResponsePersisted(_eid) { calls.push("response"); return "response_persisted"; },
    observeDelivery(_eid, _d) { calls.push("observed"); return "delivery_observed"; },
  };
  return { ...base, ...over };
}

function bindingsStub(b, durable = true) {
  return { resolveBinding: (_key) => b, bindingIsDurable: (_x) => durable };
}

function outboundStub(delivery = { state: "acknowledged", deliveryId: "d-1" }, throwErr = null) {
  return { deliver: async (_input) => { if (throwErr) throw throwErr; return delivery; } };
}

function seam(opts = {}) {
  return createChannelIngressSeam({
    enabled: true,
    adapter: ADAPTER,
    lifecycle: opts.lifecycle ?? lifecycleStub(),
    bindings: opts.bindings ?? bindingsStub(binding()),
    outbound: opts.outbound ?? outboundStub(),
    audit: opts.audit,
  });
}

const INPUT = { kind: "message" }; // opaque normalized input; passed through to ingest

// ---- tests ----

test("E-N03 happy path: verified private binding drives the full governed sequence in order", async () => {
  const lc = lifecycleStub();
  const s = seam({ lifecycle: lc });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, true);
  assert.equal(r.duplicate, false);
  assert.equal(r.eventId, "evt-1");
  // E-RC03: the seam NO LONGER calls markResponsePersisted standalone —
  // the ordering lives in the deliver port (the sequence ends at the
  // delivery observation).
  assert.deepEqual(lc.calls, ["ingest", "reserve", "turn", "observed"]);
});

test("E-N01/E-CE01: an UNVERIFIED binding is refused (no verified principal)", async () => {
  const lc = lifecycleStub();
  const s = seam({ lifecycle: lc, bindings: bindingsStub(binding({ state: "unverified", verifiedAt: undefined })) });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.match(r.refusalReason ?? "", /verified/i);
  assert.deepEqual(lc.calls, []);
});

test("E-CE03: a binding REVOKED after receipt is refused before execution", async () => {
  const lc = lifecycleStub();
  const s = seam({ lifecycle: lc, bindings: bindingsStub(binding({ state: "revoked" })) });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.deepEqual(lc.calls, []);
});

test("E-CF02: a verified binding WITHOUT a durable record is NOT usable (in-memory-only refused)", async () => {
  const lc = lifecycleStub();
  const s = seam({ lifecycle: lc, bindings: bindingsStub(binding(), false) });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.deepEqual(lc.calls, []);
});

test("E-N02/E-CE06: an UNKNOWN channelKind is REFUSED (never defaulted to private)", async () => {
  const lc = lifecycleStub();
  const s = seam({ lifecycle: lc, bindings: bindingsStub(binding({ channelKind: "totally-unknown-kind" })) });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.match(r.refusalReason ?? "", /isolation|UNKNOWN/i);
  assert.deepEqual(lc.calls, []);
});

test("E-CE07: a retransmission of a potentially-started turn => explicit uncertainty — NO second turn (E-RC03 routing)", async () => {
  const lc = lifecycleStub({
    ingest(_i, _o) { lc.calls.push("ingest"); return { eventId: "evt-1", duplicate: true, acknowledged: true, state: "governed_turn" }; },
    markIndeterminate(_eid) { lc.calls.push("indeterminate"); },
  });
  const s = seam({ lifecycle: lc });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, true);
  assert.equal(r.duplicate, true);
  assert.equal(r.state, "delivery_indeterminate");
  assert.deepEqual(lc.calls, ["ingest", "indeterminate"]);
});

test("E-RC03: a retransmission with NO processing started => revalidate + allow authorized processing", async () => {
  const lc = lifecycleStub({ ingest(_i, _o) { lc.calls.push("ingest"); return { eventId: "evt-1", duplicate: true, acknowledged: true, state: "persisted_deduplicated" }; } });
  const s = seam({ lifecycle: lc });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, true);
  assert.equal(r.duplicate, true, "the retransmission is REPORTED as a duplicate");
  assert.deepEqual(lc.calls, ["ingest", "reserve", "turn", "observed"]);
});

test("development_only_opt_in REQUIRED: with the opt-in OFF every mutation refuses", async () => {
  const lc = lifecycleStub();
  const s = createChannelIngressSeam({ enabled: false, adapter: ADAPTER, lifecycle: lc, bindings: bindingsStub(binding()), outbound: outboundStub() });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.match(r.refusalReason ?? "", /opt-in|development_only_opt_in/i);
  assert.deepEqual(lc.calls, []);
});

test("E-CE09: a failed governed turn is NEVER blind-replayed (explicit uncertainty)", async () => {
  const lc = lifecycleStub({ async runGovernedTurn(_eid) { lc.calls.push("turn"); throw new Error("provider saturation"); } });
  const s = seam({ lifecycle: lc });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.match(r.refusalReason ?? "", /uncertainty|blind replay/i);
  assert.deepEqual(lc.calls, ["ingest", "reserve", "turn"]);
});

test("E-CE09/E-CE10: an outbound delivery failure performs NO blind resend", async () => {
  const lc = lifecycleStub();
  const s = seam({ lifecycle: lc, outbound: outboundStub(undefined, new Error("transport down")) });
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.match(r.refusalReason ?? "", /NO blind resend|delivery failed/i);
  // E-RC03: the seam NO LONGER calls markResponsePersisted standalone —
  // the deliver port owns the ordering (the refusal sequence ends at the
  // failed delivery).
  assert.deepEqual(lc.calls, ["ingest", "reserve", "turn"]);
});

test("E-CE12: stop() is TERMINAL — subsequent inbound refuses and conserves ownership", async () => {
  const lc = lifecycleStub();
  const s = seam({ lifecycle: lc });
  s.stop();
  const r = await s.processInbound(INPUT, ADDRESSING);
  assert.equal(r.accepted, false);
  assert.match(r.refusalReason ?? "", /TERMINAL|ownership/i);
  assert.deepEqual(lc.calls, []);
});

test("E-CF01: a missing/invalid adapter identity is rejected at construction", () => {
  assert.throws(() => createChannelIngressSeam({ enabled: true, adapter: { schemaVersion: "wrong", platform: "telegram", adapterInstanceId: "x", sourceKind: "user" }, lifecycle: lifecycleStub(), bindings: bindingsStub(binding()), outbound: outboundStub() }), /adapter identity/i);
});