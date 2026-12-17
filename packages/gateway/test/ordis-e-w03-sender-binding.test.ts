// SPEC-E001 Tranche E — S-A targeted tests: E-W03 — ACTUAL SENDER
// VERIFICATION + DURABLE BINDING PROOF. Covers: (1) the sender-vs-binding
// identity comparison (the external sender ref is UNTRUSTED channel
// metadata; the principal comes from the VERIFIED host-side binding ONLY;
// mismatch/absence/in-memory-only => REFUSE, fail closed); (2) durable
// presence proven by a DURABLE record (a fresh file read), NEVER by an
// in-memory get; (3) the additive Gateway-ownership gate for concurrent
// redemption. Node --test; repo conventions (node:test + assert/strict +
// tmpdir cleanup via mkdtempSync + after(rmSync)). NO conditional skips.
// Test doubles are LOUDLY DISCLOSED. Targeted run ONLY — never the full
// suite.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelIdentityBinding } from "@o-harness/core";
import {
  NAMESPACED_KEY_SEPARATOR,
  OrdisPairingCorruptionError,
  PairingStore,
  deriveBindingKey,
  durableBindingRecordPresent,
  verifySenderAgainstBinding,
} from "../src/ordis-pairing.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

function makeStore(dir: string, now: () => number = () => 1000): PairingStore {
  return new PairingStore({ stateDir: dir, now });
}

/** Issue + redeem through the REAL pairing store; returns the verified
 *  binding and the canonical key identity. */
function issueAndRedeem(
  store: PairingStore,
  externalId = "42",
  principalId = "principal-host",
  pairingId?: string,
): { canonical: string; verified: ChannelIdentityBinding } {
  const key = deriveBindingKey("telegram", "inst-01", externalId);
  const p = store.issue({
    pairingId: pairingId ?? "pair-" + externalId,
    key,
    boundPrincipalId: principalId,
    channelKind: "private",
    ttlMs: 5000,
  });
  const verified = store.redeem(p.pairingId, { redeemedBy: "host-operator" });
  return { canonical: key.canonical, verified };
}

// ============================================================================
// E-W03 — the ACTUAL sender identity vs the VERIFIED binding identity
// ============================================================================

test("E-W03: a sender ref MATCHING the bound identity resolves the principal from the VERIFIED binding ONLY", () => {
  const store = makeStore(freshDir("oh-ew03-match-"));
  const { verified } = issueAndRedeem(store, "42");
  const res = verifySenderAgainstBinding({
    binding: verified,
    observedExternalSenderRef: "42",
    durableRecordPresent: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.principalId, "principal-host", "the principal comes from the VERIFIED host-side binding ONLY");
  assert.equal(res.refusalReason, undefined);
});

test("E-W03: a MISMATCHED sender ref REFUSES (fail closed) and grants NOTHING", () => {
  const store = makeStore(freshDir("oh-ew03-mismatch-"));
  const { verified } = issueAndRedeem(store, "42");
  const res = verifySenderAgainstBinding({
    binding: verified,
    observedExternalSenderRef: "attacker-7",
    durableRecordPresent: true,
  });
  assert.equal(res.ok, false);
  assert.equal(res.principalId, undefined, "a mismatched sender ref grants NO principal");
  assert.match(res.refusalReason ?? "", /SENDER IDENTITY MISMATCH/);
});

test("E-W03: an absent/empty/non-string sender ref REFUSES (an absent identity authorizes NOTHING)", () => {
  const store = makeStore(freshDir("oh-ew03-empty-"));
  const { verified } = issueAndRedeem(store, "42");
  for (const bad of ["", undefined, null, 42]) {
    const res = verifySenderAgainstBinding({
      binding: verified,
      observedExternalSenderRef: bad as never,
      durableRecordPresent: true,
    });
    assert.equal(res.ok, false, `sender ref ${String(bad)} must refuse`);
    assert.match(res.refusalReason ?? "", /ACTUAL sender identity is required/);
    assert.equal(res.principalId, undefined);
  }
});

test("E-W03: an in-memory-only verified binding (durableRecordPresent false) REFUSES", () => {
  const store = makeStore(freshDir("oh-ew03-inmem-"));
  const { verified } = issueAndRedeem(store, "42");
  const res = verifySenderAgainstBinding({
    binding: verified,
    observedExternalSenderRef: "42",
    durableRecordPresent: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.principalId, undefined);
  assert.match(res.refusalReason ?? "", /NOT verified AND durable/);
  // An UNVERIFIED binding refuses even when a durable record is claimed.
  const unverified = { ...verified, state: "unverified", verifiedAt: undefined } as ChannelIdentityBinding;
  const res2 = verifySenderAgainstBinding({
    binding: unverified,
    observedExternalSenderRef: "42",
    durableRecordPresent: true,
  });
  assert.equal(res2.ok, false);
  // A null/absent binding refuses.
  const res3 = verifySenderAgainstBinding({
    binding: null as never,
    observedExternalSenderRef: "42",
    durableRecordPresent: true,
  });
  assert.equal(res3.ok, false);
});

test("E-W03: a non-canonical / tampered binding channelId REFUSES (tamper-evident re-derivation)", () => {
  const store = makeStore(freshDir("oh-ew03-tamper-"));
  const { verified } = issueAndRedeem(store, "42");
  const tampered = [
    "telegram/inst-01/42", // not the canonical NUL-separated form
    "not-a-key", // single part
    ["telegram", "", "42"].join(NAMESPACED_KEY_SEPARATOR), // empty part
    ["telegram", "inst-01"].join(NAMESPACED_KEY_SEPARATOR), // two parts
  ];
  for (const channelId of tampered) {
    const b = { ...verified, channelId } as ChannelIdentityBinding;
    const res = verifySenderAgainstBinding({
      binding: b,
      observedExternalSenderRef: "42",
      durableRecordPresent: true,
    });
    assert.equal(res.ok, false, `channelId ${JSON.stringify(channelId)} must refuse`);
    assert.match(res.refusalReason ?? "", /namespaced canonical key/);
  }
});

test("E-W03: sender/conversation DISTINCTNESS — a sender ref equal to the conversation id (but NOT the bound identity) REFUSES", () => {
  const store = makeStore(freshDir("oh-ew03-distinct-"));
  const { verified } = issueAndRedeem(store, "42");
  // The platform may assign coincident ids; the ACTUAL sender ref here is
  // the conversation id "chat-1", but the bound identity is "42".
  const res = verifySenderAgainstBinding({
    binding: verified,
    observedExternalSenderRef: "chat-1",
    durableRecordPresent: true,
  });
  assert.equal(res.ok, false);
  assert.match(res.refusalReason ?? "", /SENDER IDENTITY MISMATCH/);
  // The comparison NEVER consults any conversation identity: matching the
  // bound identity passes regardless of the conversation.
  const res2 = verifySenderAgainstBinding({
    binding: verified,
    observedExternalSenderRef: "42",
    durableRecordPresent: true,
  });
  assert.equal(res2.ok, true);
});

// ============================================================================
// E-W03 — durable presence proven by a DURABLE record (not an in-memory get)
// ============================================================================

test("E-W03: redemption's durability gate is backed by the DURABLE store FILE", () => {
  const dir = freshDir("oh-ew03-durable-");
  const store = makeStore(dir);
  const { canonical, verified } = issueAndRedeem(store, "u-9");
  // The durable record exists in the binding store FILE (atomicWrite =
  // temp + fsync + rename) and the exported proof helper agrees.
  assert.equal(durableBindingRecordPresent(store.bindingStore, canonical), true);
  const file = JSON.parse(readFileSync(store.bindingStore.storeFile, "utf8"));
  const rec = file.bindings.find((b: { channelId: string }) => b.channelId === canonical);
  assert.ok(rec, "the binding record is durable in the store file");
  assert.equal(rec.state, "verified");
  assert.equal(rec.principalId, verified.principalId);
});

test("E-W03: durableBindingRecordPresent is FALSE when no durable record exists (never an in-memory get)", () => {
  const dir = freshDir("oh-ew03-nodurable-");
  const store = makeStore(dir);
  const key = deriveBindingKey("telegram", "inst-01", "u-x");
  assert.equal(durableBindingRecordPresent(store.bindingStore, key.canonical), false);
});

// DISCLOSED TEST DOUBLE: an in-memory-only binding store — it reports the
// verified binding through get()/verify() (the IN-MEMORY presence an
// in-memory get would prove) but its storeFile points at a NON-EXISTENT
// file. E-W03 requires redeem to REFUSE: an in-memory-only verified
// binding is NOT usable. The double implements ONLY the surface redeem
// consumes (storeFile/get/create/verify); the REAL ChannelIdentityBindingStore
// is exercised by the durable-file tests above.
class InMemoryOnlyBindingStoreStub {
  #records = new Map<string, ChannelIdentityBinding>();
  readonly storeFile: string;
  constructor(storeFile: string) { this.storeFile = storeFile; }
  get(channelId: string): ChannelIdentityBinding | null {
    return this.#records.get(String(channelId)) ?? null;
  }
  create(input: { channelId: string; channelKind: string; verificationSource: "pairing" | "grants" | "host" }): ChannelIdentityBinding {
    const now = 1000;
    const b: ChannelIdentityBinding = {
      schemaVersion: "channel-identity-binding-v1",
      channelId: input.channelId,
      channelKind: input.channelKind,
      state: "unverified",
      verificationSource: input.verificationSource,
      createdAt: now,
      updatedAt: now,
    };
    this.#records.set(input.channelId, b);
    return b;
  }
  verify(channelId: string, input: { principalId: string }): ChannelIdentityBinding {
    const b = this.#records.get(String(channelId));
    if (!b) throw new Error("stub: unknown channelId");
    b.state = "verified";
    b.principalId = input.principalId;
    b.verifiedAt = 1000;
    b.updatedAt = 1000;
    return b;
  }
}

test("E-W03: redeem REFUSES when the verified binding has NO durable record (in-memory-only binding is NOT usable)", () => {
  const dir = freshDir("oh-ew03-stub-");
  const stub = new InMemoryOnlyBindingStoreStub(join(dir, "bindings-missing.json"));
  const store = new PairingStore({ stateDir: dir, now: () => 1000, bindingStore: stub as never });
  const key = deriveBindingKey("telegram", "inst-01", "u-1");
  store.issue({ pairingId: "pair-1", key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  assert.throws(
    () => store.redeem("pair-1", { redeemedBy: "host-operator" }),
    /NO durable record/,
  );
  // The consumption marker stayed DURABLE (the refusal is fail closed —
  // the marker is written BEFORE the binding materialisation, so a crash
  // can never leave a redeemed-but-unconsumed pairing).
  const file = JSON.parse(readFileSync(store.storeFile, "utf8"));
  const rec = file.pairings.find((x: { pairingId: string }) => x.pairingId === "pair-1");
  assert.ok(Number.isFinite(rec.consumedAt), "the consumption marker is durable even when the durability gate refuses");
  // NO binding file was fabricated.
  assert.equal(existsSync(join(dir, "bindings-missing.json")), false);
});

test("E-W03: redeem REFUSES when the durable record DISAGREES with the verified binding (divergent durable file)", () => {
  const dir = freshDir("oh-ew03-diverge-");
  const key = deriveBindingKey("telegram", "inst-01", "u-2");
  const bindingsFile = join(dir, "bindings-divergent.json");
  writeFileSync(bindingsFile, JSON.stringify({
    version: 1,
    savedAt: 900,
    bindings: [{
      schemaVersion: "channel-identity-binding-v1",
      channelId: key.canonical,
      channelKind: "private",
      principalId: "principal-OTHER",
      state: "verified",
      verifiedAt: 950,
      verificationSource: "pairing",
      createdAt: 900,
      updatedAt: 950,
    }],
    revocations: {},
  }), "utf8");
  const stub = new InMemoryOnlyBindingStoreStub(bindingsFile);
  const store = new PairingStore({ stateDir: dir, now: () => 1000, bindingStore: stub as never });
  store.issue({ pairingId: "pair-2", key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  assert.throws(
    () => store.redeem("pair-2", { redeemedBy: "host-operator" }),
    /DISAGREES/,
  );
});

test("E-W03: an unreadable/corrupt binding store file REFUSES redeem (fail closed)", () => {
  const dir = freshDir("oh-ew03-corrupt-");
  const bindingsFile = join(dir, "bindings-corrupt.json");
  writeFileSync(bindingsFile, "{ not json", "utf8");
  const stub = new InMemoryOnlyBindingStoreStub(bindingsFile);
  const store = new PairingStore({ stateDir: dir, now: () => 1000, bindingStore: stub as never });
  const key = deriveBindingKey("telegram", "inst-01", "u-3");
  store.issue({ pairingId: "pair-3", key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  assert.throws(
    () => store.redeem("pair-3", { redeemedBy: "host-operator" }),
    OrdisPairingCorruptionError,
  );
});

// ============================================================================
// E-W03 — concurrent protection backed by Gateway ownership (additive gate)
// ============================================================================

test("E-W03: with a Gateway-owned gate, redemption under HELD ownership REFUSES (pairing NOT consumed)", () => {
  const dir = freshDir("oh-ew03-gate-held-");
  let releases = 0;
  const gate = {
    tryAcquire: () => null,
    release: () => { releases += 1; },
  };
  const store = new PairingStore({ stateDir: dir, now: () => 1000, ownershipGate: gate });
  const key = deriveBindingKey("telegram", "inst-01", "u-4");
  store.issue({ pairingId: "pair-4", key, boundPrincipalId: "principal-host", channelKind: "private", ttlMs: 5000 });
  assert.throws(
    () => store.redeem("pair-4", { redeemedBy: "host-operator" }),
    /ownership gate is held by ANOTHER owner/,
  );
  // The refusal PRECEDES the consumption write: the pairing stays
  // unconsumed and no token was acquired/released.
  assert.equal(store.get("pair-4")?.consumedAt, undefined);
  assert.equal(releases, 0);
});

test("E-W03: with a Gateway-owned gate, GRANTED ownership redeems successfully and releases the token", () => {
  const dir = freshDir("oh-ew03-gate-ok-");
  const acquired: string[] = [];
  const released: string[] = [];
  const gate = {
    tryAcquire: () => { acquired.push("tok-1"); return "tok-1"; },
    release: (t: string) => { released.push(t); },
  };
  const store = new PairingStore({ stateDir: dir, now: () => 1000, ownershipGate: gate });
  const { verified } = issueAndRedeem(store, "u-5");
  assert.equal(verified.state, "verified");
  assert.equal(durableBindingRecordPresent(store.bindingStore, deriveBindingKey("telegram", "inst-01", "u-5").canonical), true);
  assert.deepEqual(acquired, ["tok-1"]);
  assert.deepEqual(released, ["tok-1"], "the ownership token is released after redemption");
});

test("E-W03: WITHOUT a gate (legacy_default PRESERVE) redemption keeps working (additive seam only)", () => {
  const dir = freshDir("oh-ew03-nogate-");
  const store = makeStore(dir);
  const { verified } = issueAndRedeem(store, "u-6");
  assert.equal(verified.state, "verified");
  assert.equal(verified.verificationSource, "pairing");
});