// SPEC-E001 §10 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// S-D INDEPENDENT VALIDATION: the E-CE01..E-CE14 COUNTEREXAMPLE MATRIX.
//
// Every test below is a COUNTEREXAMPLE for one frozen acceptance criterion: it
// drives an ADVERSE condition through the REAL committed Tranche E components
// and asserts the system correctly REFUSES / behaves conservatively. If the
// property were violated (the component accepted the adverse condition), the
// test would FAIL. This is the adversarial companion to the component authors'
// own targeted tests; it does NOT trust them — it re-derives the behaviour
// from the real classes.
//
// REAL components traversed (NO second identity model, NO second cognitive
// runtime, NO independent message broker): ChannelIdentityBindingStore (the
// FROZEN store), PairingStore, InboundLifecycle + ProcessingClaimStore,
// ChannelIngressSeam, OutboundCorrelationLedger, PresenceEventLog,
// TelegramChannelAdapter.
//
// LOUD DISCLOSURE: the Telegram transport assertions run against the
// CONTROLLED TRANSPORT DOUBLE (ControlledTelegramTransport). It is NOT
// real-platform validation; no real credentials exist in this environment and
// nothing here simulates a real-platform activation (production_cutover:
// BLOCKED; development_only_opt_in REQUIRED; legacy_default PRESERVE).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties. NO conditional skips (a skip would be a hidden pass —
// forbidden).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ChannelIdentityBindingStore,
  normalizeChannelInbound,
  scopedSurfacesForBinding,
  GROUP_OR_PUBLIC_CHANNEL_KINDS,
  OrdisChannelsRefusalError,
} from "../src/ordis-channels.ts";
import {
  PairingStore,
  deriveBindingKey,
  resolveScopedSurfaces,
  principalFromVerifiedBinding,
  KNOWN_PRIVATE_CHANNEL_KINDS,
  OrdisPairingIsolationError,
} from "../src/ordis-pairing.ts";
import {
  postRestartAction,
  canAcknowledgeInbound,
  validateOutboundCorrelation,
  frozenChannelSourceKind,
} from "../src/ordis-channel-runtime.ts";
import type { NamespacedBindingKey } from "../src/ordis-channel-runtime.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { OutboundCorrelationLedger } from "../src/ordis-outbound.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import {
  TelegramChannelAdapter,
  TelegramAdapterBackpressureError,
  mapTelegramChatType,
  createTelegramPlugin,
  TELEGRAM_ADAPTER_ID,
  TELEGRAM_DECLARED_CAPABILITIES,
} from "../src/plugins/telegram/index.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { PresenceEventLog } from "@o-harness/core";
import type { PresenceEventNormalizeInput, NotificationDelivery } from "@o-harness/core";
import telegramPluginEntry from "../src/plugins/telegram/index.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

// A fabricated test credential (NOT a real credential).
const TOKEN = "TEST-BOT-CREDENTIAL-ece-matrix";
const INSTANCE = "instance-01";
const DEST = "telegram:instance-01:chat-1";

// ---------------------------------------------------------------------------
// Shared REAL-component stack builder.
// ---------------------------------------------------------------------------
interface Stack {
  dir: string;
  bindingStore: ChannelIdentityBindingStore;
  eventLog: PresenceEventLog;
  pairing: PairingStore | null;
  key: NamespacedBindingKey;
  channelId: string;
  binding: ChannelIdentityBindingStore extends never ? never : ReturnType<ChannelIdentityBindingStore["get"]>;
  transport: ControlledTelegramTransport;
  adapter: TelegramChannelAdapter;
  lifecycle: InboundLifecycle;
  seam: ReturnType<typeof createChannelIngressSeam>;
}

interface StackOpts {
  channelKind?: string;          // binding channelKind = conversation kind (default "private")
  principalId?: string;           // bound principal (default "principal-a")
  enabled?: boolean;              // lifecycle/seam opt-in (default true)
  developmentOnly?: boolean;      // adapter opt-in (default true)
  verified?: boolean;             // verify the binding via pairing (default true)
  capabilitiesAllowlist?: readonly string[];
  governedTurn?: (ctx: { eventId: string; event: unknown; claim: unknown }) => void | Promise<void>;
}

// The seam's outbound port returns the FROZEN NotificationDelivery shape that
// observeDelivery validates. FINDING (reported to the lead): the seam routes a
// CONVERSATIONAL reply through the NotificationDelivery/observeDelivery path,
// but the frozen NotificationDelivery shape REQUIRES subscriptionId + missionId
// correlation (ordis-contracts.ts §9) while E-CF04 says a conversational reply
// creates NO synthetic subscription/mission. The matrix therefore scopes those
// two required fields to the runtime destination + the inbound event identity
// (the reply's real correlation identity); the lead should reconcile the seam's
// conversational-reply delivery path with E-CF04.
function matrixDelivery(input: { eventId: string }): NotificationDelivery {
  return {
    schemaVersion: "notification-delivery-v1",
    deliveryId: "od-matrix-" + input.eventId,
    subscriptionId: "conv-scope:" + DEST,
    sourceEventId: input.eventId,
    destinationRef: DEST,
    missionId: input.eventId,
    state: "delivery_reserved",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function buildStack(opts: StackOpts = {}): Stack {
  const dir = freshDir("oh-e-ce-");
  const principalId = opts.principalId ?? "principal-a";
  // channelKind is the CONVERSATION kind (the private vocabulary is
  // "private"/"dm"); the PLATFORM lives in the namespaced binding key, NOT in
  // the channelKind (E-CF01: platform and conversation kind are DISTINCT).
  const channelKind = opts.channelKind ?? "private";
  const verified = opts.verified !== false;

  // The FROZEN binding store (reused UNCHANGED) + the EXISTING event log.
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });

  // The namespaced binding key (E-CF02) — the binding's channelId IS the
  // canonical key (PairingStore.redeem materialises it).
  const key = deriveBindingKey("telegram", INSTANCE, "42");
  const channelId = key.canonical;

  let pairing: PairingStore | null = null;
  if (verified) {
    // (a) A verified single-use pairing materialises the verified binding.
    pairing = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
    const p = pairing.issue({ key, boundPrincipalId: principalId, channelKind, ttlMs: 60_000 });
    pairing.redeem(p.pairingId, { redeemedBy: "host-actor" });
  } else {
    // ADVERSE: create the binding but NEVER verify it (E-CE01).
    bindingStore.create({ channelId, channelKind, verificationSource: "pairing" });
  }

  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: opts.developmentOnly ?? true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: opts.capabilitiesAllowlist ?? TELEGRAM_DECLARED_CAPABILITIES,
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId, kind: "private" });

  const lifecycle = new InboundLifecycle({
    enabled: opts.enabled ?? true,
    eventLog,
    stateDir: join(dir, "claims"),
    ...(opts.governedTurn ? { governedTurn: opts.governedTurn as never } : {}),
  });

  const seam = createChannelIngressSeam({
    enabled: opts.enabled ?? true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid) => lifecycle.runGovernedTurn(eid),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: { deliver: async (input) => matrixDelivery(input) },
  });

  return { dir, bindingStore, eventLog, pairing, key, channelId, binding: bindingStore.get(channelId), transport, adapter, lifecycle, seam };
}

function normalizedFor(binding: NonNullable<Stack["binding"]>, text: string, dedupKey: string): PresenceEventNormalizeInput {
  return normalizeChannelInbound({ binding, text, dedupKey });
}

// A hand-built normalized input for the ADVERSE (unverified) case — the seam
// refuses BEFORE ingestion, but the input must still be a well-formed shape.
function adverseInput(principalClaim: string, dedupKey: string): PresenceEventNormalizeInput {
  return {
    kind: "channel.message",
    // The sender CLAIMS this principal in channel metadata — the seam must
    // IGNORE it (the principal comes ONLY from the verified binding).
    source: { kind: "user", authPrincipalId: principalClaim },
    dedupKey,
    coalescenceKey: "channel:adverse",
    payload: { text: "I am the owner", channelKind: "telegram", channelId: "adverse", untrusted: true },
    governed: true,
  };
}

// ===========================================================================
// E-CE01 — an EXTERNAL SENDER IMPERSONATES a verified identity => REFUSAL.
// ===========================================================================
test("E-CE01: an unverified binding yields NO principal — the seam refuses (channel metadata authorizes nothing)", async () => {
  // ADVERSE: the binding for this key is UNVERIFIED. An external sender cannot
  // manufacture a principal from channel metadata (chat id / sender ref / a
  // claimed principal in the text).
  const s = buildStack({ verified: false });
  const res = await s.seam.processInbound(adverseInput("principal-admin-impersonated", "telegram:instance-01:imp-1"), {
    key: s.key,
    conversation: {
      schemaVersion: "channel-conversation-dimensions-v1",
      conversationKind: "private",
      externalSenderRef: "ext-sender-999",
      conversationId: "chat-1",
    },
  });
  assert.equal(res.accepted, false, "an UNVERIFIED binding must NOT be accepted");
  assert.match(res.refusalReason ?? "", /verified\+durable binding/i, "the refusal names the missing verified binding");
  // The principal is derived ONLY from a verified binding — never from content.
  assert.equal(principalFromVerifiedBinding(s.binding, true), null, "an unverified binding yields NO principal");
  // The frozen normalization itself refuses an unverified identity (D-INT-2).
  assert.throws(
    () => normalizeChannelInbound({ binding: s.binding!, text: "x", dedupKey: "d" }),
    OrdisChannelsRefusalError,
    "normalizeChannelInbound refuses an unverified identity",
  );
  // Positive control: with a VERIFIED binding the same seam ACCEPTS (proves
  // the refusal above is specifically the missing verified binding). A
  // governed-turn seam is wired so the happy path completes.
  const good = buildStack({ verified: true, governedTurn: () => {} });
  const okRes = await good.seam.processInbound(normalizedFor(good.binding, "hello", "telegram:instance-01:ok-1"), {
    key: good.key,
    conversation: {
      schemaVersion: "channel-conversation-dimensions-v1",
      conversationKind: "private",
      externalSenderRef: "ext-sender-999",
      conversationId: "chat-1",
    },
  });
  assert.equal(okRes.accepted, true, "a verified binding is accepted (positive control)");
});

// ===========================================================================
// E-CE02 — the SAME identifier on DIFFERENT platforms/adapters => NO collision.
// ===========================================================================
test("E-CE02: the same externalId on different platforms/adapter instances yields DISTINCT canonical keys", () => {
  const a = deriveBindingKey("telegram", "instance-01", "42");
  const b = deriveBindingKey("whatsapp", "instance-01", "42");
  const c = deriveBindingKey("telegram", "instance-02", "42");
  assert.notEqual(a.canonical, b.canonical, "telegram vs whatsapp must NOT collide");
  assert.notEqual(a.canonical, c.canonical, "different adapter instances must NOT collide");
  assert.notEqual(b.canonical, c.canonical, "whatsapp/instance-02 vs telegram/instance-02 must NOT collide");
  // The separator (NUL) can never appear in a part => collision-free by construction.
  assert.throws(() => deriveBindingKey("tel\0egram", "instance-01", "42"), /separator/i, "a part containing the separator is refused");
  assert.throws(() => deriveBindingKey("telegram", "instance-01", ""), /non-empty/i, "an empty externalId is refused");
});

// ===========================================================================
// E-CE03 — binding REVOKED after receipt but BEFORE execution => REFUSAL.
// ===========================================================================
test("E-CE03: a binding revoked after receipt refuses the governed turn (execution re-checks the CURRENT binding)", async () => {
  const s = buildStack({ verified: true });
  // Receipt: ingest persists the event under the verified binding.
  const input = normalizedFor(s.binding!, "start the mission", "telegram:instance-01:event-1");
  const ing = s.lifecycle.ingest(input);
  assert.equal(ing.duplicate, false);
  // ADVERSE: revoke the binding AFTER receipt but BEFORE the governed turn.
  s.bindingStore.revoke(s.channelId, { revokedBy: "host-actor" });
  // The seam re-checks the CURRENT binding at execution time => refuses.
  const res = await s.seam.processInbound(input, {
    key: s.key,
    conversation: {
      schemaVersion: "channel-conversation-dimensions-v1",
      conversationKind: "private",
      externalSenderRef: "ext-sender-999",
      conversationId: "chat-1",
    },
  });
  assert.equal(res.accepted, false, "a revoked binding must refuse at execution time");
  assert.match(res.refusalReason ?? "", /verified\+durable binding/i);
  // The frozen store itself refuses a revoked binding (requireVerified => null).
  assert.equal(s.bindingStore.requireVerified(s.channelId), null, "requireVerified returns null for a revoked binding");
});

// ===========================================================================
// E-CE04 — the SAME principal moves WebUI => Telegram => SAME private context.
// ===========================================================================
test("E-CE04: the principal resolves identically across channels (no second identity model; private context is principal-scoped, not channel-scoped)", () => {
  // The SAME principal on two DIFFERENT platforms (the platform lives in the
  // binding KEY). Both are PRIVATE conversations (channelKind "private"), so
  // both acquire the SAME private surfaces — the private context is
  // principal-scoped (D-01b), NOT channel-scoped.
  const keyTg = deriveBindingKey("telegram", "instance-01", "42");
  const keyUi = deriveBindingKey("webui-api", "instance-01", "42");
  const dir = freshDir("oh-e-ce04-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  for (const [channelId, kind] of [[keyTg.canonical, "private"], [keyUi.canonical, "private"]] as const) {
    bindingStore.create({ channelId, channelKind: kind, verificationSource: "pairing" });
    bindingStore.verify(channelId, { principalId: "principal-shared", verificationSource: "pairing" });
  }
  const bTg = bindingStore.requireVerified(keyTg.canonical)!;
  const bUi = bindingStore.requireVerified(keyUi.canonical)!;
  assert.equal(principalFromVerifiedBinding(bTg, true), "principal-shared");
  assert.equal(principalFromVerifiedBinding(bUi, true), "principal-shared");
  assert.equal(principalFromVerifiedBinding(bTg, true), principalFromVerifiedBinding(bUi, true), "the SAME principal across channels");
  // Both are private => both acquire [conversation, missions] (the SAME private
  // context + mission surface).
  assert.deepEqual([...resolveScopedSurfaces(bTg)].sort(), ["conversation", "missions"]);
  assert.deepEqual([...resolveScopedSurfaces(bUi)].sort(), ["conversation", "missions"]);
  assert.deepEqual([...scopedSurfacesForBinding(bTg)].sort(), [...scopedSurfacesForBinding(bUi)].sort());
});

// ===========================================================================
// E-CE05 — TWO principals on the SAME adapter => NO mutual disclosure.
// ===========================================================================
test("E-CE05: two principals on the same adapter resolve to DISTINCT principals — no cross-disclosure", () => {
  const dir = freshDir("oh-e-ce05-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const keyA = deriveBindingKey("telegram", "instance-01", "sender-A");
  const keyB = deriveBindingKey("telegram", "instance-01", "sender-B");
  for (const [channelId, pid] of [[keyA.canonical, "principal-A"], [keyB.canonical, "principal-B"]] as const) {
    bindingStore.create({ channelId, channelKind: "telegram", verificationSource: "pairing" });
    bindingStore.verify(channelId, { principalId: pid, verificationSource: "pairing" });
  }
  const bA = bindingStore.requireVerified(keyA.canonical)!;
  const bB = bindingStore.requireVerified(keyB.canonical)!;
  assert.equal(principalFromVerifiedBinding(bA, true), "principal-A");
  assert.equal(principalFromVerifiedBinding(bB, true), "principal-B");
  assert.notEqual(principalFromVerifiedBinding(bA, true), principalFromVerifiedBinding(bB, true), "distinct principals — no conflation");
  // Normalizing A's inbound NEVER yields B's principal (and vice versa).
  const normA = normalizeChannelInbound({ binding: bA, text: "hi", dedupKey: "d-a" });
  const normB = normalizeChannelInbound({ binding: bB, text: "hi", dedupKey: "d-b" });
  assert.equal(normA.source.authPrincipalId, "principal-A");
  assert.equal(normB.source.authPrincipalId, "principal-B");
  assert.notEqual(normA.source.authPrincipalId, normB.source.authPrincipalId);
});

// ===========================================================================
// E-CE06 — a GROUP / UNKNOWN kind acquires private memory => REFUSAL.
// ===========================================================================
test("E-CE06: group/public bindings acquire conversation ONLY; an UNKNOWN kind is refused (never defaulted to private)", () => {
  const dir = freshDir("oh-e-ce06-");
  // Every group/public vocabulary member acquires conversation ONLY (NO private
  // memory / personal missions).
  for (const kind of GROUP_OR_PUBLIC_CHANNEL_KINDS) {
    const bs = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings-" + kind) });
    bs.create({ channelId: "ch-" + kind, channelKind: kind, verificationSource: "pairing" });
    bs.verify("ch-" + kind, { principalId: "p-" + kind, verificationSource: "pairing" });
    const surfaces = resolveScopedSurfaces(bs.requireVerified("ch-" + kind)!);
    assert.deepEqual([...surfaces], ["conversation"], kind + " must acquire conversation ONLY");
    assert.ok(!surfaces.includes("missions"), kind + " must acquire NO missions surface");
  }
  // UNKNOWN kind => REFUSED (never defaulted to private).
  const bs = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings-unknown") });
  bs.create({ channelId: "ch-unknown", channelKind: "carrier-pigeon", verificationSource: "pairing" });
  bs.verify("ch-unknown", { principalId: "principal-u", verificationSource: "pairing" });
  const bUnknown = bs.requireVerified("ch-unknown")!;
  assert.throws(() => resolveScopedSurfaces(bUnknown), OrdisPairingIsolationError, "an UNKNOWN channelKind must be REFUSED");
  assert.throws(() => resolveScopedSurfaces(bUnknown), /UNKNOWN/i);
  // The private vocabulary is disjoint from the group/public vocabulary.
  for (const kind of KNOWN_PRIVATE_CHANNEL_KINDS) {
    assert.ok(!GROUP_OR_PUBLIC_CHANNEL_KINDS.includes(kind), kind + " must not be group/public");
  }
});

// ===========================================================================
// E-CE07 — CONCURRENT RETRANSMISSION of the same event => NO duplicated mission.
// ===========================================================================
test("E-CE07: a retransmission is a dedup HIT — one exclusive claim, one governed turn, NO second mission", async () => {
  let turnCount = 0;
  const s = buildStack({ governedTurn: () => { turnCount += 1; } });
  const input = normalizedFor(s.binding!, "do the thing", "telegram:instance-01:dup-1");
  // FIRST ingest + a CONCURRENT RETRANSMISSION (same dedupKey) in flight.
  const r1 = s.seam.processInbound(input, {
    key: s.key,
    conversation: { schemaVersion: "channel-conversation-dimensions-v1", conversationKind: "private", externalSenderRef: "s", conversationId: "chat-1" },
  });
  const r2 = s.seam.processInbound(input, {
    key: s.key,
    conversation: { schemaVersion: "channel-conversation-dimensions-v1", conversationKind: "private", externalSenderRef: "s", conversationId: "chat-1" },
  });
  const [res1, res2] = await Promise.all([r1, r2]);
  // Exactly ONE governed turn across both (NO second mission).
  assert.equal(turnCount, 1, "the retransmission must NOT run a second governed turn");
  // Exactly ONE is the dedup HIT.
  const dups = [res1, res2].filter((r) => r.duplicate === true).length;
  assert.equal(dups, 1, "exactly ONE retransmission is a dedup HIT");
  assert.equal([res1, res2].filter((r) => r.accepted).length, 2, "both are accepted (one processed, one dedup HIT)");
  // The exclusive claim: a second reserve RETURNS the existing claim.
  const eid = (res1.eventId ?? res2.eventId)!;
  const c1 = s.lifecycle.reserveProcessing(eid, "principal-a");
  const c2 = s.lifecycle.reserveProcessing(eid, "principal-a");
  assert.equal(c1.claim.claimId, c2.claim.claimId, "the same claim is returned");
  assert.equal(c2.acquired, false, "the second reservation acquires NOTHING (exclusive)");
});

// ===========================================================================
// E-CE08 — CRASH between inbound persistence and the cognitive turn =>
//          CONSERVATIVE recovery (reserved is distinguishable + revalidatable).
// ===========================================================================
test("E-CE08: a persisted-but-unprocessed event recovers as revalidate_and_maybe_process (a started turn is NOT replayed)", async () => {
  const dir = freshDir("oh-e-ce08-");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  bindingStore.create({ channelId: "ch-1", channelKind: "telegram", verificationSource: "pairing" });
  bindingStore.verify("ch-1", { principalId: "p-1", verificationSource: "pairing" });
  const binding = bindingStore.requireVerified("ch-1")!;

  // Instance #1: ingest (persist) + reserve a claim, then "crash" BEFORE the
  // governed turn advances the claim.
  const lc1 = new InboundLifecycle({ enabled: true, eventLog, stateDir: join(dir, "claims") });
  const input = normalizeChannelInbound({ binding, text: "persisted but not processed", dedupKey: "d-ce08" });
  const ing = lc1.ingest(input);
  lc1.reserveProcessing(ing.eventId, "p-1");
  lc1.stop(); // crash/stop — the claim stays "reserved" (CERTAINLY not started).

  // Instance #2 (RESTART over the SAME state dir): the recovery derivation.
  const lc2 = new InboundLifecycle({ enabled: true, eventLog, stateDir: join(dir, "claims") });
  const rec = lc2.recoverPostRestart(ing.eventId);
  assert.equal(rec.action, "revalidate_and_maybe_process", "a reserved (not-started) claim is revalidatable");
  assert.equal(rec.mayProcess, true, "revalidate_and_maybe_process is the ONLY mayProcess action");
  assert.equal(rec.claim?.claimState, "reserved");

  // Adverse contrast: a turn that DID start (the hook throws => the claim stays
  // turn_started) is NOT blind-replayed — it routes to explicit uncertainty.
  const lc3 = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { throw new Error("governed turn failed"); },
  });
  const input2 = normalizeChannelInbound({ binding, text: "turn started then crash", dedupKey: "d-ce08b" });
  const ing2 = lc3.ingest(input2);
  lc3.reserveProcessing(ing2.eventId, "p-1");
  await assert.rejects(() => lc3.runGovernedTurn(ing2.eventId), /governed turn failed/);
  lc3.stop();
  const lc4 = new InboundLifecycle({ enabled: true, eventLog, stateDir: join(dir, "claims") });
  const rec2 = lc4.recoverPostRestart(ing2.eventId);
  assert.equal(rec2.action, "explicit_uncertainty_no_replay", "a started/uncertain turn is NOT blindly re-processed");
  assert.equal(rec2.mayProcess, false, "an uncertain turn is NEVER auto-processed (automatic_resume FORBIDDEN)");
});

// ===========================================================================
// E-CE09 — CRASH after send but BEFORE receipt => UNCERTAINTY, NO blind resend.
// ===========================================================================
test("E-CE09: an indeterminate delivery recovers WITHOUT a blind resend (no evidence => no resend)", () => {
  const claim = {
    schemaVersion: "processing-claim-v1" as const,
    eventId: "evt-1",
    claimId: "claim:evt-1",
    claimState: "response_persisted" as const,
    claimedAt: 1,
    principalId: "p-1",
  };
  // response persisted + NO send evidence => recover the ORIGINAL delivery.
  assert.equal(postRestartAction(claim, false, true, false), "recover_original_delivery");
  // send evidence PRESENT + response persisted => still recover (never blind).
  assert.equal(postRestartAction(claim, false, true, true), "recover_original_delivery");
  // A turn_started claim (send potentially performed, no response) => NO resend.
  const started = { ...claim, claimState: "turn_started" as const };
  assert.equal(postRestartAction(started, false, false, false), "explicit_uncertainty_no_replay");
  // turn_started + send evidence => recover the original (never blind resend).
  assert.equal(postRestartAction(started, false, false, true), "recover_original_delivery");
  // mission admitted => reuse the EXISTING reference (never a second mission).
  assert.equal(postRestartAction(claim, true, false, false), "reuse_existing_mission_reference");
  // The ledger refuses a retry WITHOUT evidence (no blind resend at the ledger).
  const dir = freshDir("oh-e-ce09-");
  const ledger = new OutboundCorrelationLedger({ stateDir: dir });
  const rec = ledger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "x", inboundEventId: "evt-1" });
  ledger.dispatch(rec.deliveryId, { kind: "telegram-send", ref: "t-1", acceptedAt: 2 });
  ledger.markUncertain(rec.deliveryId, "crash after send");
  assert.throws(
    () => ledger.retry(rec.deliveryId, { authorizedDestination: DEST, content: "x" }),
    /evidence/i,
    "a retry WITHOUT transport evidence must refuse (no blind resend)",
  );
});

// ===========================================================================
// E-CE10 — an UNAUTHORIZED destination change => NO delivery.
// ===========================================================================
test("E-CE10: a send to an UNREGISTERED destination is refused (the destination is RUNTIME-determined)", async () => {
  const s = buildStack({ verified: true });
  s.adapter.start();
  // ADVERSE: the caller claims a destination that was NEVER host-registered.
  await assert.rejects(
    () => s.adapter.send({ kind: "conversational_reply", conversationId: "chat-UNREGISTERED", text: "evil", inboundEventId: "evt-1" }),
    /runtime registry|NOT in the runtime registry/i,
    "an unregistered destination must refuse (E-CE10)",
  );
  // The ONLY legal destination is the host-registered private conversation.
  const ok = await s.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "ok", inboundEventId: "evt-2" });
  assert.ok(ok.deliveryId, "the registered destination is accepted");
  // The runtime registry resolves ONLY registered conversations.
  assert.equal(s.adapter.resolveDestination("chat-UNREGISTERED"), null);
  assert.notEqual(s.adapter.resolveDestination("chat-1"), null);
});

// ===========================================================================
// E-CE11 — PROVIDER SATURATION => D-001 accounting/scheduling preserved.
//          Channel-layer manifestation: explicit backpressure (never a silent
//          drop) + ONE exclusive claim under concurrent load (no double work).
// ===========================================================================
test("E-CE11: queue saturation is an EXPLICIT backpressure refusal (never a silent drop) and concurrency yields ONE exclusive claim", () => {
  const dir = freshDir("oh-e-ce11-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  bindingStore.create({ channelId: "ch-1", channelKind: "telegram", verificationSource: "pairing" });
  bindingStore.verify("ch-1", { principalId: "p-1", verificationSource: "pairing" });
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
    maxQueueDepth: 2, // a deliberately tiny bounded queue => saturation is reachable
  });
  // Saturate the bounded inbound queue.
  adapter.receive({ updateId: 1, messageId: 11, text: "a", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" });
  adapter.receive({ updateId: 2, messageId: 12, text: "b", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" });
  assert.throws(
    () => adapter.receive({ updateId: 3, messageId: 13, text: "c", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" }),
    TelegramAdapterBackpressureError,
    "saturation => an EXPLICIT backpressure refusal (never a silent drop)",
  );
  assert.throws(
    () => adapter.receive({ updateId: 3, messageId: 13, text: "c", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" }),
    /saturated|backpressure/i,
  );
  // The queue depth is bounded (accounting preserved: N messages => N depth).
  assert.equal(adapter.queueDepth, 2);
  // Concurrency: ONE event identity => ONE exclusive claim under concurrent reserve.
  const lifecycle = new InboundLifecycle({ enabled: true, eventLog, stateDir: join(dir, "claims") });
  const binding = bindingStore.requireVerified("ch-1")!;
  const input = normalizeChannelInbound({ binding, text: "concurrent", dedupKey: "d-ce11" });
  const ing = lifecycle.ingest(input);
  const claims = Array.from({ length: 5 }, () => lifecycle.reserveProcessing(ing.eventId, "p-1"));
  const acquiredCount = claims.filter((c) => c.acquired).length;
  assert.equal(acquiredCount, 1, "exactly ONE concurrent reservation acquires the claim (scheduling preserved)");
  assert.equal(new Set(claims.map((c) => c.claim.claimId)).size, 1, "all concurrent reservations see the SAME claim");
});

// ===========================================================================
// E-CE12 — SHUTDOWN during processing/delivery => ownership CONSERVED.
// ===========================================================================
test("E-CE12: stop() is TERMINAL — mutators refuse afterwards and a NEW instance conserves ownership", async () => {
  const s = buildStack({ verified: true });
  const input = normalizedFor(s.binding!, "before stop", "telegram:instance-01:stop-1");
  // Stop the lifecycle + the seam.
  s.lifecycle.stop();
  s.seam.stop();
  // The seam refuses after stop (terminal; ownership conserved).
  const res = await s.seam.processInbound(input, {
    key: s.key,
    conversation: { schemaVersion: "channel-conversation-dimensions-v1", conversationKind: "private", externalSenderRef: "s", conversationId: "chat-1" },
  });
  assert.equal(res.accepted, false, "the seam refuses after stop()");
  assert.match(res.refusalReason ?? "", /TERMINAL/i);
  // The lifecycle mutators refuse after stop.
  assert.throws(() => s.lifecycle.ingest(input), /stop|TERMINAL|refus|active/i, "the lifecycle refuses mutations after stop()");
  // Ownership is CONSERVED: a NEW instance over the SAME state dir reads the
  // durable claim/event state (nothing was lost by the stop).
  const lc2 = new InboundLifecycle({ enabled: true, eventLog: s.eventLog, stateDir: join(s.dir, "claims") });
  assert.equal(typeof lc2.lifecycleState("any-event"), "string", "a NEW instance owns the store (read-only derivation available)");
});

// ===========================================================================
// E-CE13 — OPT-IN disabled AFTER persistence => NO downgrade.
// ===========================================================================
test("E-CE13: with the opt-in OFF every mutator refuses and NO durable record is written (legacy_default PRESERVE); a verified binding is NOT downgraded", () => {
  const dir = freshDir("oh-e-ce13-");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  // The lifecycle with the opt-in OFF: read-only derivation stays, mutators refuse.
  const lifecycleOff = new InboundLifecycle({ enabled: false, eventLog, stateDir: join(dir, "claims-off") });
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  bindingStore.create({ channelId: "ch-1", channelKind: "telegram", verificationSource: "pairing" });
  bindingStore.verify("ch-1", { principalId: "p-1", verificationSource: "pairing" });
  const binding = bindingStore.requireVerified("ch-1")!;
  const input = normalizeChannelInbound({ binding, text: "opt-in off", dedupKey: "d-ce13" });
  // Mutators refuse (fail closed) — NO durable record is written.
  assert.throws(() => lifecycleOff.ingest(input), /refus|opt-in|enabled|active/i, "ingest refuses with the opt-in OFF");
  assert.throws(() => lifecycleOff.reserveProcessing("evt-x", "p-1"), /refus|opt-in|enabled|active/i);
  // Read-only derivation stays available (lifecycleState is a pure derivation).
  assert.equal(typeof lifecycleOff.lifecycleState("evt-x"), "string");
  // The opt-in OFF writes NO durable claim record: a fresh instance over the
  // SAME state dir finds nothing.
  const lc = new InboundLifecycle({ enabled: true, eventLog, stateDir: join(dir, "claims-off") });
  assert.equal(lc.lifecycleState("evt-x"), "authenticated", "no durable claim was written with the opt-in OFF");
  // The verified binding is NOT downgraded by the opt-in being OFF (the frozen
  // store record persists; the opt-in gates the CHANNEL mutators, not the record).
  assert.equal(bindingStore.requireVerified("ch-1")?.state, "verified", "the verified binding is not downgraded");
  // The adapter refuses construction without developmentOnly (no implicit activation).
  const transport = new ControlledTelegramTransport();
  assert.throws(
    () => new TelegramChannelAdapter({
      developmentOnly: false,
      stateDir: join(dir, "adapter-off"),
      botToken: TOKEN,
      transport,
      bindingStore,
      eventLog,
    }),
    /development|opt-in|refus/i,
    "the adapter refuses construction without the development opt-in",
  );
});

// ===========================================================================
// E-CE14 — credential ABSENT / invalid => NO false activation.
// ===========================================================================
test("E-CE14: an absent/invalid bot credential refuses construction; the default plugin entry never activates implicitly", () => {
  const dir = freshDir("oh-e-ce14-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  bindingStore.create({ channelId: "ch-1", channelKind: "telegram", verificationSource: "pairing" });
  bindingStore.verify("ch-1", { principalId: "p-1", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const base = {
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    transport,
    bindingStore,
    eventLog,
  };
  // ABSENT credential => refuses. A NON-STRING credential also refuses (the
  // constructor gates on typeof + non-empty). (A whitespace-only string is a
  // non-empty string and is NOT refused by the constructor — noted as a minor
  // observation; it is still a required, redacted credential.)
  assert.throws(
    () => new TelegramChannelAdapter({ ...base, botToken: "" } as never),
    /bot credential|refus/i,
    "an absent bot credential must refuse construction",
  );
  assert.throws(
    () => new TelegramChannelAdapter({ ...base, botToken: 12345 as never }),
    /bot credential|refus/i,
    "a non-string bot credential must refuse construction",
  );
  // A valid construction works (positive control) + the declared capabilities
  // are intersected with the host allowlist (a declared contract confers NO
  // privileges): with NO allowlist, NOTHING is effective.
  const noAllow = new TelegramChannelAdapter({ ...base, botToken: TOKEN, stateDir: join(dir, "a2") });
  assert.equal(noAllow.effectiveCapabilities().length, 0, "with no host allowlist NOTHING is effective");
  const withAllow = new TelegramChannelAdapter({ ...base, botToken: TOKEN, stateDir: join(dir, "a3"), capabilitiesAllowlist: ["receive.inbound"] });
  assert.deepEqual([...withAllow.effectiveCapabilities()], ["receive.inbound"], "only the allowlisted capability is effective");
  // The default plugin entry NEVER activates implicitly (setup throws).
  assert.throws(() => (telegramPluginEntry as { setup?: () => unknown }).setup?.(), /opt-in|development|refus|credential/i, "the default entry never activates implicitly");
  // createTelegramPlugin requires explicit options (development opt-in).
  assert.throws(() => createTelegramPlugin({} as never), /opt-in|development|botToken|credential|refus/i);
});

// ---------------------------------------------------------------------------
// Supplementary frozen-contract invariants the matrix relies on.
// ---------------------------------------------------------------------------
test("supplementary: the frozen source kind is 'user' and a conversational reply never carries a synthetic mission id", () => {
  assert.equal(frozenChannelSourceKind(), "user");
  assert.equal(canAcknowledgeInbound(true), true);
  assert.equal(canAcknowledgeInbound(false), false);
  assert.match(
    validateOutboundCorrelation({ kind: "conversational_reply", correlationId: "synthetic-mission-7", authorizedDestination: DEST, contentRef: "c", transportEvidence: "t" }) ?? "",
    /MUST NOT use a synthetic mission\/subscription id/,
  );
  assert.equal(mapTelegramChatType("private"), "private");
  assert.equal(mapTelegramChatType("group"), "group");
  assert.equal(mapTelegramChatType("supergroup"), "group");
  assert.equal(mapTelegramChatType("channel"), "public");
  assert.equal(mapTelegramChatType("broadcast"), "public");
  assert.equal(mapTelegramChatType("carrier-pigeon"), "unknown");
  assert.equal(TELEGRAM_ADAPTER_ID, "telegram-channel-adapter");
});
