// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// E-W02 + E-W06 targeted tests: the UNIFIED GOVERNED INGRESS (the adapter
// traverses the SHARED ChannelIngressSeam as the ONE owner of ingest) + the
// lifecycle fixes (ack-after-durability, NO poll re-entrancy, quiesce).
//
// REAL components traversed: ChannelIdentityBindingStore (FROZEN),
// PresenceEventLog (EXISTING), InboundLifecycle + ProcessingClaimStore
// (durable), ChannelIngressSeam (SHARED), TelegramChannelAdapter.
//
// LOUD DISCLOSURE: the controlled transport double (and the inline hanging
// transport stub below) is NOT real-platform validation; no real credentials
// exist in this environment; production_cutover: BLOCKED;
// development_only_opt_in REQUIRED; legacy_default PRESERVE. The governed
// turn hook is a NO-OP here (the cognitive turn itself is the central
// witness's concern — E-INT-W1/E-W07); this suite proves the INGRESS
// DISCIPLINE (one owner of ingest, durable ack, exclusive claim, dedup,
// quiescence).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties. NO conditional skips.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelIdentityBindingStore } from "../src/ordis-channels.ts";
import { deriveBindingKey } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import {
  TelegramChannelAdapter,
  TelegramAdapterError,
  TelegramAdapterIsolationError,
} from "../src/plugins/telegram/index.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { PresenceEventLog } from "@o-harness/core";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

const TOKEN = "TEST-BOT-CREDENTIAL-e-w02";
const INSTANCE = "telegram-instance-01";

function msg(updateId: number, over: Record<string, unknown> = {}) {
  return {
    updateId,
    messageId: 1000 + updateId,
    text: "owner says hi",
    chat: { id: "chat-1", type: "private" },
    externalSenderRef: "ext-sender-999",
    ...over,
  };
}

interface WFixture {
  dir: string;
  adapter: TelegramChannelAdapter;
  transport: ControlledTelegramTransport;
  bindingStore: ChannelIdentityBindingStore;
  eventLog: PresenceEventLog;
  lifecycle: InboundLifecycle;
  audits: Array<{ event: string; detail: Record<string, unknown> }>;
  turnCount: { n: number };
  replies: Array<{ eventId: string; deliveryId: string }>;
  bindingChannelId: string;
}

function wFixture(over: { channelId?: string; instanceId?: string; principalId?: string } = {}): WFixture {
  const dir = freshDir("oh-e-w02-");
  const instanceId = over.instanceId ?? INSTANCE;
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const bindingChannelId = over.channelId ?? deriveBindingKey("telegram", instanceId, "ext-sender-999").canonical;
  bindingStore.create({ channelId: bindingChannelId, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(bindingChannelId, { principalId: over.principalId ?? "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const turnCount = { n: 0 };
  const replies: Array<{ eventId: string; deliveryId: string }> = [];
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: instanceId,
    capabilitiesAllowlist: ["receive.inbound", "send.outbound"],
    audit: (event, detail) => audits.push({ event, detail }),
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: bindingChannelId, kind: "private" });
  // The REAL governed ingress (InboundLifecycle + the SHARED seam) — the ONE
  // owner of ingest. The governedTurn hook counts (NO-OP otherwise; the
  // cognitive turn itself is the central witness's concern — E-W07).
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { turnCount.n += 1; },
  });
  const seam = createChannelIngressSeam({
    enabled: true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid) => lifecycle.runGovernedTurn(eid),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      responseContentFor: (eid) => lifecycle.responseContentFor(eid),
      markIndeterminate: (eid, detail) => lifecycle.markIndeterminate(eid, detail),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: {
      // The KIND-APPROPRIATE reply evidence recorder (NO synthetic
      // subscription/mission for a conversational reply — E-CF04).
      deliver: async ({ eventId }) => {
        // E-RC03: the DELIVER port OWNS the response-milestone ordering —
        // the stub mirrors the real port's contract (the milestone is
        // recorded by the port, ONCE per event).
        const c = lifecycle.claims.claimFor(eventId);
        if (!c || c.claimState !== "response_persisted") lifecycle.markResponsePersisted(eventId);
        const deliveryId = "channel-reply-" + eventId;
        // Idempotent per event (the real port is idempotent through the
        // ledger): a redelivery recovery NEVER records a SECOND reply.
        if (!replies.some((r) => r.eventId === eventId)) replies.push({ eventId, deliveryId });
        return {
          schemaVersion: "channel-reply-evidence-v1" as const,
          kind: "conversational_reply" as const,
          deliveryId,
          correlationId: eventId,
          destinationRef: "telegram:" + instanceId + ":chat-1",
          observed: "in_flight" as const,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      },
    },
  });
  adapter.attachIngress(seam);
  adapter.start();
  return { dir, adapter, transport, bindingStore, eventLog, lifecycle, audits, turnCount, replies, bindingChannelId };
}

// ===========================================================================
// E-W02 — ONE owner of ingest (the shared governed seam).
// ===========================================================================

test("E-W02/W1: NO seam attached => ingest REFUSES explicitly (ONE owner of ingest); the offset does NOT advance", async () => {
  // A seam-less adapter over the SAME frozen machinery: the operational
  // path MUST refuse (fail closed) rather than ingest on its own.
  const dir = freshDir("oh-e-w02-noseam-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const channelId = deriveBindingKey("telegram", INSTANCE, "ext-sender-999").canonical;
  bindingStore.create({ channelId, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(channelId, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: ["receive.inbound"],
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId, kind: "private" });
  adapter.start();
  transport.enqueue(msg(11));
  await assert.rejects(() => adapter.pollOnce(), /ONE owner of ingest/);
  assert.equal(adapter.offset, 0, "the offset does NOT advance on the no-seam refusal (redelivery is dedup-safe)");
  assert.equal(eventLog.list().length, 0, "the event is NEVER persisted without the governed seam");
  // CONTRAST: the fixture's adapter (seam attached) processes the same shape.
  const f = wFixture();
  f.transport.enqueue(msg(12));
  const r = await f.adapter.pollOnce();
  assert.equal(r.processed, 1, "with the seam attached the SAME ingest path processes");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 1);
});

test("E-W02/W2: the FULL ladder — seam-driven persistence + dedup + durable ack + exclusive claim + governed turn + correlated reply evidence", async () => {
  const f = wFixture();
  f.transport.enqueue(msg(21));
  const r = await f.adapter.pollOnce();
  assert.equal(r.fetched, 1);
  assert.equal(r.processed, 1);
  assert.equal(r.refused, 0);
  // (1) persistence + dedup through the EXISTING event log (ONE owner).
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.equal(events.length, 1);
  const eventId = events[0].eventId;
  assert.equal(events[0].origin.principalId, "principal-a", "the principal comes from the VERIFIED binding (runtime-stamped)");
  // (2) the exclusive durable claim rode the lifecycle ladder; the governed
  //     turn hook ran EXACTLY ONCE (NO content-based routing — the turn is
  //     driven by the seam over the EXISTING governed path).
  assert.equal(f.turnCount.n, 1, "the governed turn hook ran EXACTLY ONCE");
  assert.equal(f.lifecycle.lifecycleState(eventId), "response_persisted");
  // (3) the correlated reply evidence (KIND-APPROPRIATE — NO synthetic
  //     subscription/mission for a conversational reply; E-CF04). A bare
  //     platform acceptance is NOT a user read: the state stays
  //     "response_persisted" (NOT "delivery_observed").
  assert.equal(f.replies.length, 1);
  assert.equal(f.replies[0].eventId, eventId, "the reply correlates to the inbound event (CF-D04)");
  // (4) the ack offset advanced ONLY after the durable persistence (E-CF03).
  assert.equal(f.adapter.offset, 22);
});

test("E-W02/W3: a redelivery is a dedup HIT — ONE event, ONE claim, ONE governed turn (E-CE07)", async () => {
  const f = wFixture();
  f.transport.enqueue(msg(31));
  const r1 = await f.adapter.pollOnce();
  assert.equal(r1.processed, 1);
  assert.equal(r1.duplicates, 0);
  // the SAME update is re-delivered through the receive path — the event
  // log dedups on the stable dedupKey (ONE owner of ingest).
  f.adapter.receive(msg(31));
  const r2 = await f.adapter.pollOnce();
  assert.equal(r2.fetched, 0);
  assert.equal(r2.processed, 1);
  assert.equal(r2.duplicates, 1, "the redelivery is a dedup HIT");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 1, "ONE event");
  assert.equal(f.turnCount.n, 1, "ONE governed turn (NO second mission)");
  assert.equal(f.replies.length, 1, "ONE correlated reply");
});

test("E-W02/W4: a non-canonical binding channelId REFUSES (deterministic; audited + acked — poison-message defence)", async () => {
  const f = wFixture({ channelId: "ch-plain" });
  f.transport.enqueue(msg(41));
  const r = await f.adapter.pollOnce();
  assert.equal(r.refused, 1);
  assert.equal(r.processed, 0);
  assert.equal(f.eventLog.list().length, 0, "the event is NEVER persisted");
  assert.ok(
    f.audits.some((a) => a.event === "telegram.inbound.refused" && /canonical key/.test(String(a.detail.reason ?? ""))),
    "the refusal is audited with an explicit reason",
  );
  assert.ok(f.adapter.offset >= 42, "the deterministic refusal is acked (poison-message defence)");
});

test("E-W02/W5: a namespaced key from ANOTHER adapter instance REFUSES (E-CF02)", async () => {
  const foreign = deriveBindingKey("telegram", "other-instance", "ext-sender-999").canonical;
  const f = wFixture({ channelId: foreign });
  f.transport.enqueue(msg(51));
  const r = await f.adapter.pollOnce();
  assert.equal(r.refused, 1);
  assert.equal(f.eventLog.list().length, 0);
  assert.ok(
    f.audits.some((a) => a.event === "telegram.inbound.refused" && /does NOT match this adapter instance/.test(String(a.detail.reason ?? ""))),
    "the instance-mismatch refusal is audited with an explicit reason",
  );
});

test("E-W03/W8: an IMPOSTOR sender ref REFUSES at the adapter (deterministic; audited + acked — the event is NEVER persisted)", async () => {
  const f = wFixture();
  // E-W03: the binding is verified + DURABLE, but the ACTUAL sender
  // ref does NOT match the identity associated with the VERIFIED
  // binding (the sender ref is UNTRUSTED channel metadata — it is
  // COMPARED against the binding's runtime-derived externalId, NEVER
  // trusted as authority).
  f.transport.enqueue(msg(61, { externalSenderRef: "impostor-sender" }));
  const r = await f.adapter.pollOnce();
  assert.equal(r.refused, 1);
  assert.equal(r.processed, 0);
  assert.equal(f.eventLog.list().length, 0, "the impostor event is NEVER persisted");
  assert.ok(
    f.audits.some((a) => a.event === "telegram.inbound.refused" && /SENDER IDENTITY MISMATCH/.test(String(a.detail.reason ?? ""))),
    "the sender-mismatch refusal is audited with an explicit reason",
  );
  assert.ok(f.adapter.offset >= 62, "the deterministic refusal is acked (poison-message defence)");
});

// ===========================================================================
// E-W06 — the lifecycle discipline (re-entrancy, durability order, quiesce).
// ===========================================================================

test("E-W06/W6: NO poll re-entrancy — a tick NEVER overlaps an in-flight poll; quiesce() reports the in-flight state", async () => {
  const dir = freshDir("oh-e-w02-reentrancy-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const channelId = deriveBindingKey("telegram", INSTANCE, "ext-sender-999").canonical;
  bindingStore.create({ channelId, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(channelId, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  // INLINE HANGING TRANSPORT STUB (disclosed test double — NOT
  // real-platform validation): getUpdates NEVER resolves until released.
  let release: (() => void) | null = null;
  const hanging = {
    platform: "telegram" as const,
    getUpdates: () => new Promise<{ updateId: number }[]>((resolve) => { release = () => resolve([]); }),
    sendMessage: async () => ({ accepted: true, transportRef: "stub", acceptedAt: Date.now() }),
  };
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport: hanging,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: ["receive.inbound"],
    audit: (event, detail) => audits.push({ event, detail }),
  });
  adapter.start();
  const first = adapter.pollOnce(); // in-flight (never resolves until released)
  await new Promise((r) => setTimeout(r, 30));
  const second = await adapter.pollOnce(); // MUST be skipped (no re-entrancy)
  assert.equal(second.fetched, 0, "the second poll is SKIPPED while the first is in-flight");
  assert.ok(
    audits.some((a) => a.event === "telegram.poll.skipped"),
    "the skipped tick is audited explicitly, never silent",
  );
  const q1 = await adapter.quiesce(40);
  assert.equal(q1.quiescent, false, "quiesce reports the in-flight state (NOT quiescent)");
  release!();
  await first;
  const q2 = await adapter.quiesce(500);
  assert.equal(q2.quiescent, true, "after the in-flight poll completes, quiescence holds");
});

test("E-W06/W7: the ack is NEVER ahead of durability — a state-write failure leaves the offset untouched; the redelivery converges via dedup", async () => {
  const f = wFixture();
  const stateFilePath = join(f.dir, "adapter", "telegram-adapter-state.json");
  // Block the durable ack write AFTER construction (the constructor already
  // created the directory): the state-file path becomes a DIRECTORY =>
  // atomicWrite fails => the offset MUST NOT advance in memory.
  mkdirSync(stateFilePath, { recursive: true });
  f.transport.enqueue(msg(71));
  await assert.rejects(() => f.adapter.pollOnce(), (err: unknown) => {
    // transient family: the ack write failed AFTER the governed ingress
    // accepted (the event IS persisted; the claim stays explicit).
    assert.ok(err instanceof TelegramAdapterError);
    assert.ok(!(err instanceof TelegramAdapterIsolationError), "an ack-write failure is NOT a deterministic isolation refusal");
    return true;
  });
  assert.equal(f.adapter.offset, 0, "the in-memory offset does NOT advance when the durable write failed");
  // unblock + redeliver: the update converges via the dedup HIT (ONE event,
  // ONE turn) and the ack now succeeds.
  rmSync(stateFilePath, { recursive: true, force: true });
  // NO re-enqueue: the controlled transport re-delivers via the OFFSET
  // FILTER naturally (the queue kept the first copy while the offset
  // stayed 0 — the ack never advanced); a re-enqueue would
  // DOUBLE-deliver the update.
  const r = await f.adapter.pollOnce();
  assert.equal(r.duplicates, 1, "the redelivery is a dedup HIT (the event was persisted before the ack failed)");
  assert.equal(f.eventLog.list().length, 1);
  assert.equal(f.turnCount.n, 1, "NO second governed turn");
  assert.ok(f.adapter.offset >= 72, "the ack advances ONLY after the durable write succeeded");
});
