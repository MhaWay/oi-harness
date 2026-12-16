// SPEC-E001 Tranche E — S-A targeted tests: durable single-use pairing +
// canonical namespaced binding keys + isolation (E-N01/E-N02/E-CF01/E-CF02,
// E-CE02). Node --test; repo conventions (node:test + assert/strict +
// tmpdir cleanup). NO conditional skips. NEVER run the gateway/authz/
// device-profiles/live-smoke suites (they hang) — only this file.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelIdentityBinding } from "@o-harness/core";
import {
  KNOWN_PRIVATE_CHANNEL_KINDS,
  NAMESPACED_KEY_SEPARATOR,
  PairingStore,
  channelTrustDimensions,
  deriveBindingKey,
  principalFromVerifiedBinding,
  resolveScopedSurfaces,
  validateNamespacedBindingKey,
  validateSingleUsePairing,
} from "../src/ordis-pairing.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

function makeKey(platform = "telegram", instance = "inst-01", external = "42") {
  return deriveBindingKey(platform, instance, external);
}

function makeStore(dir: string, now: () => number): PairingStore {
  return new PairingStore({ stateDir: dir, now });
}

// ============================================================================
// E-N02 — canonical namespaced binding keys (collision-free)
// ============================================================================

test("E-N02/E-CE02: the same externalId on two platforms/adapter instances NEVER collides", () => {
  const k1 = deriveBindingKey("telegram", "inst-01", "42");
  const k2 = deriveBindingKey("whatsapp", "inst-01", "42");
  const k3 = deriveBindingKey("telegram", "inst-02", "42");
  assert.equal(k1.schemaVersion, "namespaced-binding-key-v1");
  assert.equal(k1.canonical, ["telegram", "inst-01", "42"].join(NAMESPACED_KEY_SEPARATOR));
  const distinct = new Set([k1.canonical, k2.canonical, k3.canonical]);
  assert.equal(distinct.size, 3, "the same externalId on different platforms/instances must not collide");
  // The canonical form is injective: splitting on the separator recovers
  // exactly the three identifiers.
  assert.deepEqual(k1.canonical.split(NAMESPACED_KEY_SEPARATOR), ["telegram", "inst-01", "42"]);
});

test("E-N02: identifiers containing the namespace separator are REFUSED (collision-freedom by construction)", () => {
  assert.throws(() => deriveBindingKey(`te${NAMESPACED_KEY_SEPARATOR}legram`, "inst", "42"), /separator/);
  assert.throws(() => deriveBindingKey("telegram", `inst${NAMESPACED_KEY_SEPARATOR}01`, "42"), /separator/);
  assert.throws(() => deriveBindingKey("telegram", "inst", `42${NAMESPACED_KEY_SEPARATOR}`), /separator/);
  // Ambiguous re-splits are structurally impossible: an empty part is
  // refused, and the separator cannot hide inside an identifier.
  assert.throws(() => deriveBindingKey("", "inst", "42"), /non-empty/);
  assert.throws(() => deriveBindingKey("telegram", "", "42"), /non-empty/);
  assert.throws(() => deriveBindingKey("telegram", "inst", ""), /non-empty/);
});

test("E-N02: validateNamespacedBindingKey rejects tampered canonical forms and empty parts", () => {
  const k = makeKey();
  assert.equal(validateNamespacedBindingKey(k), null);
  assert.notEqual(validateNamespacedBindingKey({ ...k, canonical: "telegram/inst-01/42" }), null);
  assert.notEqual(validateNamespacedBindingKey({ ...k, platform: "" }), null);
  assert.notEqual(
    validateNamespacedBindingKey({ ...k, schemaVersion: "other" as never }),
    null,
  );
});

test("E-N01: validateSingleUsePairing rejects bad shapes", () => {
  const store = makeStore(freshDir("oh-pair-vsp-"), () => 1000);
  const p = store.issue({
    key: makeKey(),
    boundPrincipalId: "principal-host",
    channelKind: "private",
    ttlMs: 5000,
  });
  assert.equal(validateSingleUsePairing(p), null);
  assert.notEqual(validateSingleUsePairing({ ...p, schemaVersion: "other" as never }), null);
  assert.notEqual(validateSingleUsePairing({ ...p, boundPrincipalId: "" }), null);
  assert.notEqual(validateSingleUsePairing({ ...p, expiresAt: Number.NaN }), null);
});

// ============================================================================
// E-N01 — issue gates
// ============================================================================

test("E-N01: issue refuses empty principal/ttl, duplicate pairingId and a second ACTIVE pairing per key", () => {
  const dir = freshDir("oh-pair-issue-");
  const store = makeStore(dir, () => 1000);
  assert.throws(
    () => store.issue({ key: makeKey(), boundPrincipalId: "", channelKind: "private", ttlMs: 1000 }),
    /boundPrincipalId/,
  );
  assert.throws(
    () => store.issue({ key: makeKey(), boundPrincipalId: "p", channelKind: "private", ttlMs: 0 }),
    /ttlMs/,
  );
  const p1 = store.issue({ pairingId: "pair-1", key: makeKey(), boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  assert.equal(p1.expiresAt, 6000);
  assert.throws(
    () => store.issue({ pairingId: "pair-1", key: makeKey(), boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 }),
    /already exists/,
  );
  // A second ACTIVE pairing for the SAME canonical key is refused.
  assert.throws(
    () => store.issue({ key: makeKey(), boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 }),
    /ACTIVE pairing already exists/,
  );
});

// ============================================================================
// E-N01/E-CF02 — redemption: happy path + durable consumption marker
// ============================================================================

test("E-N01: redemption produces a verified binding with verificationSource pairing and a DURABLE consumption marker", () => {
  const dir = freshDir("oh-pair-redeem-");
  const store = makeStore(dir, () => 1000);
  const key = makeKey("telegram", "inst-01", "user-42");
  const p = store.issue({
    pairingId: "pair-x",
    key,
    boundPrincipalId: "principal-host",
    channelKind: "private",
    ttlMs: 5000,
  });
  const verified = store.redeem("pair-x", { redeemedBy: "host-operator" });
  assert.equal(verified.state, "verified");
  assert.equal(verified.verificationSource, "pairing");
  assert.equal(verified.principalId, "principal-host");
  assert.equal(verified.channelId, key.canonical, "the binding identity is the runtime-derived canonical key");
  assert.ok(Number.isFinite(verified.verifiedAt));
  // The frozen store reports it verified + durable.
  assert.ok(store.bindingStore.requireVerified(key.canonical));
  // The consumption marker is DURABLE in the pairing store file.
  const file = JSON.parse(readFileSync(store.storeFile, "utf8"));
  const rec = file.pairings.find((x: { pairingId: string }) => x.pairingId === "pair-x");
  assert.ok(Number.isFinite(rec.consumedAt), "consumedAt must be durable (atomicWrite)");
  // A second redemption of the SAME pairing is refused (single-use).
  assert.throws(
    () => store.redeem("pair-x", { redeemedBy: "host-operator" }),
    /already consumed/,
  );
  // redeemedBy is mandatory (host accountability).
  assert.throws(() => store.redeem("pair-x", { redeemedBy: "" }), /redeemedBy/);
  // Unknown pairing fails closed.
  assert.throws(() => store.redeem("pair-nope", { redeemedBy: "host-operator" }), /unknown pairingId/);
});

test("E-N01: an EXPIRED pairing NEVER produces a verified binding (boundary: now === expiresAt is expired)", () => {
  const dir = freshDir("oh-pair-expire-");
  let now = 1000;
  const store = makeStore(dir, () => now);
  const key = makeKey();
  store.issue({ key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 500 });
  // Boundary: exactly at expiry => refused.
  now = 1500;
  assert.throws(
    () => store.redeem(store.list()[0].pairingId, { redeemedBy: "host-operator" }),
    /expired/,
  );
  // NO binding was materialised for an expired pairing.
  assert.equal(store.bindingStore.get(key.canonical), null);
});

test("E-N01: redemption just before expiry succeeds", () => {
  const dir = freshDir("oh-pair-expire-ok-");
  let now = 1000;
  const store = makeStore(dir, () => now);
  const key = makeKey("telegram", "inst-01", "u-7");
  store.issue({ key, boundPrincipalId: "principal-host", channelKind: "group", ttlMs: 500 });
  now = 1499;
  const b = store.redeem(store.list()[0].pairingId, { redeemedBy: "host-operator" });
  assert.equal(b.state, "verified");
});// ============================================================================
// E-N01 — concurrent / replayed redemption across instances
// ============================================================================

test("E-N01: a pairing consumed by ANOTHER instance is refused even from a stale in-memory copy (replay guard)", () => {
  const dir = freshDir("oh-pair-replay-");
  const storeA = makeStore(dir, () => 1000);
  const storeB = makeStore(dir, () => 2000);
  const key = makeKey();
  const p = storeA.issue({ key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  // Store B (a different process/instance) consumes it.
  const b = storeB.redeem(p.pairingId, { redeemedBy: "host-b" });
  assert.equal(b.state, "verified");
  // Store A still holds a STALE in-memory copy (unconsumed) — its redeem
  // re-reads the durable file and refuses.
  assert.throws(
    () => storeA.redeem(p.pairingId, { redeemedBy: "host-a" }),
    /already consumed \(durable record\)/,
  );
  // And B cannot re-redeem its own consumed pairing either.
  assert.throws(
    () => storeB.redeem(p.pairingId, { redeemedBy: "host-b" }),
    /already consumed/,
  );
});

test("E-N01: the consumption marker survives a restart (a fresh store instance sees it consumed)", () => {
  const dir = freshDir("oh-pair-restart-");
  const store1 = makeStore(dir, () => 1000);
  const key = makeKey("whatsapp", "inst-09", "u-1");
  const p = store1.issue({ key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  store1.redeem(p.pairingId, { redeemedBy: "host-operator" });
  // Simulate a restart: a brand-new store instance over the same stateDir.
  const store2 = makeStore(dir, () => 1500);
  assert.ok(Number.isFinite(store2.get(p.pairingId)?.consumedAt), "consumedAt is durable across restarts");
  assert.throws(
    () => store2.redeem(p.pairingId, { redeemedBy: "host-operator" }),
    /already consumed/,
  );
});

// ============================================================================
// E-CF02 — isolation: private vs group/public vs UNKNOWN
// ============================================================================

function verifiedBinding(overrides: Partial<ChannelIdentityBinding> = {}): ChannelIdentityBinding {
  return {
    schemaVersion: "channel-identity-binding-v1",
    channelId: "ch-1",
    channelKind: "private",
    principalId: "principal-host",
    state: "verified",
    verifiedAt: 1000,
    verificationSource: "pairing",
    createdAt: 900,
    updatedAt: 1000,
    ...overrides,
  };
}

test("E-CF02: a verified PRIVATE binding yields [conversation, missions]", () => {
  assert.deepEqual(resolveScopedSurfaces(verifiedBinding({ channelKind: "private" })), ["conversation", "missions"]);
  assert.deepEqual(resolveScopedSurfaces(verifiedBinding({ channelKind: "dm" })), ["conversation", "missions"]);
  assert.ok(KNOWN_PRIVATE_CHANNEL_KINDS.includes("private"));
});

test("E-CF02: a group/public binding yields [conversation] ONLY (no private context, no personal mission)", () => {
  for (const kind of ["group", "public", "channel", "broadcast", "supergroup"]) {
    assert.deepEqual(
      resolveScopedSurfaces(verifiedBinding({ channelKind: kind })),
      ["conversation"],
      `kind ${kind} must get the conversation surface ONLY`,
    );
  }
});

test("E-CF02: an UNKNOWN channelKind is REFUSED — never defaulted to private", () => {
  assert.throws(
    () => resolveScopedSurfaces(verifiedBinding({ channelKind: "unknown" })),
    /UNKNOWN — REFUSED/,
  );
  assert.throws(
    () => resolveScopedSurfaces(verifiedBinding({ channelKind: "telepathy" })),
    /UNKNOWN — REFUSED/,
  );
  // The frozen store's default (private surfaces for unrecognised kinds) is
  // never reached: this layer refuses first.
  assert.throws(
    () => resolveScopedSurfaces(verifiedBinding({ channelKind: "" })),
    /UNKNOWN — REFUSED/,
  );
});

test("E-CF02: unverified/revoked bindings get NO surfaces (fail closed)", () => {
  assert.deepEqual(resolveScopedSurfaces(verifiedBinding({ state: "unverified", verifiedAt: undefined })), []);
  assert.deepEqual(resolveScopedSurfaces(verifiedBinding({ state: "revoked" })), []);
  assert.deepEqual(resolveScopedSurfaces(null), []);
});

// ============================================================================
// E-CF02 — revocation is terminal; a revoked binding is NEVER re-verified
// ============================================================================

test("E-CF02: a revoked binding is NEVER re-verified nor re-bound through a new pairing", () => {
  const dir = freshDir("oh-pair-revoke-");
  const store = makeStore(dir, () => 1000);
  const key = makeKey("telegram", "inst-01", "u-revoked");
  const p = store.issue({ key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  store.redeem(p.pairingId, { redeemedBy: "host-operator" });
  // Host revocation (frozen store; terminal).
  store.bindingStore.revoke(key.canonical, { revokedBy: "host-operator" });
  assert.equal(store.bindingStore.requireVerified(key.canonical), null);
  assert.equal(store.bindingStore.revocationFor(key.canonical)?.revokedBy, "host-operator");
  // Re-verification through the frozen store is refused (terminal).
  assert.throws(
    () => store.bindingStore.verify(key.canonical, { principalId: "principal-host", verificationSource: "pairing" }),
    /REVOKED/,
  );
  // A NEW pairing for the same canonical key cannot re-bind it.
  const p2 = store.issue({ key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  assert.throws(
    () => store.redeem(p2.pairingId, { redeemedBy: "host-operator" }),
    /REVOKED — revocation is terminal/,
  );
});

// ============================================================================
// E-CF01 — distinct identities; no privilege inference from channel metadata
// ============================================================================

test("E-CF01: sender and conversation stay DISTINCT even when the platform assigns coincident identifiers", () => {
  const dims = channelTrustDimensions({
    adapter: {
      schemaVersion: "channel-adapter-identity-v1",
      platform: "telegram",
      adapterInstanceId: "inst-01",
      sourceKind: "user",
    },
    conversation: {
      schemaVersion: "channel-conversation-dimensions-v1",
      conversationKind: "private",
      // A platform-assignable coincidence: sender ref === conversation id.
      externalSenderRef: "42",
      conversationId: "42",
    },
    principalId: "principal-host",
  });
  // The coincident raw ids do NOT merge: both fields remain distinct
  // identities in the trust dimensions, and the binding identity is the
  // namespaced key — never the sender ref.
  assert.equal(dims.conversation.externalSenderRef, "42");
  assert.equal(dims.conversation.conversationId, "42");
  assert.equal(dims.principalId, "principal-host");
  assert.equal(dims.assistantIdentity, "ordis-singleton");
  assert.equal(dims.adapter.platform, "telegram");
  assert.notEqual(dims.adapter.adapterInstanceId, dims.conversation.conversationId);
});

test("E-CF01: an adapter whose source kind cannot map onto the frozen trust vocabulary REFUSES", () => {
  assert.throws(
    () =>
      channelTrustDimensions({
        adapter: {
          schemaVersion: "channel-adapter-identity-v1",
          platform: "telegram",
          adapterInstanceId: "inst-01",
          sourceKind: "superuser" as never,
        },
        conversation: {
          schemaVersion: "channel-conversation-dimensions-v1",
          conversationKind: "private",
          externalSenderRef: "42",
          conversationId: "chat-1",
        },
        principalId: "principal-host",
      }),
    /frozen trust vocabulary/,
  );
});

test("E-CF01: the principal comes ONLY from the verified binding — a phone-number-like sender ref grants NOTHING", () => {
  const dir = freshDir("oh-pair-principal-");
  const store = makeStore(dir, () => 1000);
  const key = makeKey("telegram", "inst-01", "u-phone");
  store.issue({
    key,
    boundPrincipalId: "principal-owner",
    channelKind: "private",
    ttlMs: 5000,
  });
  const verified = store.redeem(store.list()[0].pairingId, { redeemedBy: "host-operator" });
  // The principal is the host-issued one; redemption takes NO
  // channel-supplied principal, so a phone-number-like external ref (or a
  // chat name, or model output) can never become the principal.
  assert.equal(verified.principalId, "principal-owner");
  // Durability gate: an in-memory-only verified binding is NOT usable.
  assert.equal(principalFromVerifiedBinding(verified, false), null);
  assert.equal(principalFromVerifiedBinding(verified, true), "principal-owner");
  assert.equal(principalFromVerifiedBinding(verifiedBinding({ state: "unverified", verifiedAt: undefined }), true), null);
  assert.equal(principalFromVerifiedBinding(null, true), null);
});

test("E-CF01: the group binding of a group conversation never yields the personal mission surface", () => {
  const dir = freshDir("oh-pair-group-");
  const store = makeStore(dir, () => 1000);
  const key = makeKey("telegram", "inst-01", "group-9");
  store.issue({
    key,
    boundPrincipalId: "principal-member",
    channelKind: "group",
    ttlMs: 5000,
  });
  const verified = store.redeem(store.list()[0].pairingId, { redeemedBy: "host-operator" });
  const surfaces = resolveScopedSurfaces(verified);
  assert.deepEqual(surfaces, ["conversation"]);
  assert.ok(!surfaces.includes("missions"), "a group binding must NEVER expose the personal mission surface");
});