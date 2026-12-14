// SPEC-D001 Tranche D — S-C targeted tests: ChannelIdentityBinding store +
// ChannelAdapterContract validation wiring (TYPES + stores ONLY — real
// platform integration is Tranche E, D-06a). Node --test; repo conventions
// (node:test + assert/strict + tmpdir cleanup). NO conditional skips.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PresenceEventLog } from "@o-harness/core";
import type { ChannelAdapterContract } from "@o-harness/core";
import {
  ChannelIdentityBindingStore,
  isGroupOrPublicChannel,
  mapAdapterSourceKind,
  normalizeChannelInbound,
  scopedSurfacesForBinding,
  validateAdapterLoad,
} from "../src/ordis-channels.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

const ADAPTER: ChannelAdapterContract = {
  schemaVersion: "channel-adapter-contract-v1",
  adapterId: "adapter-telegram",
  channelKind: "telegram",
  optIn: { ownerOptIn: true },
  outbound: { scoped: true, auditable: true },
  inboundNormalization: "presence-event-compatible",
  capabilities: ["inbound", "outbound"],
};

// ============================================================================
// ChannelIdentityBinding store — host-side verification only
// ============================================================================

test("channel binding: unverified => NO principal binding; verified requires the host-side flow + durable verifiedAt", () => {
  const dir = freshDir("oh-ordis-cbind-");
  const store = new ChannelIdentityBindingStore({ stateDir: dir });
  store.create({ channelId: "ch-1", channelKind: "telegram", verificationSource: "pairing" });
  // unverified => refuse governed operations (D-INT-2 negative)
  assert.equal(store.requireVerified("ch-1"), null);
  // possession of a channelId authorizes NOTHING
  assert.equal(store.requireVerified("ch-unknown"), null);
  // verify WITHOUT a principalId refuses
  assert.throws(
    () => store.verify("ch-1", { principalId: "", verificationSource: "pairing" }),
    /principalId/,
  );
  // explicit host-side verification
  const verified = store.verify("ch-1", { principalId: "principal-a", verificationSource: "pairing" });
  assert.equal(verified.state, "verified");
  assert.ok(Number.isFinite(verified.verifiedAt), "durable verifiedAt");
  assert.equal(verified.verificationSource, "pairing");
  assert.ok(store.requireVerified("ch-1"));
  // idempotent re-verification; a conflicting one fails closed
  assert.equal(store.verify("ch-1", { principalId: "principal-a", verificationSource: "pairing" }).state, "verified");
  assert.throws(
    () => store.verify("ch-1", { principalId: "principal-b", verificationSource: "host" }),
    /conflicting verifications fail closed/,
  );
});

test("channel binding: verificationSource outside pairing|grants|host refuses (no channel-supplied claim)", () => {
  const dir = freshDir("oh-ordis-cbindsrc-");
  const store = new ChannelIdentityBindingStore({ stateDir: dir });
  assert.throws(
    () => store.create({ channelId: "ch-x", channelKind: "telegram", verificationSource: "channel-claim" as never }),
    /pairing\|grants\|host/,
  );
});

test("channel binding: revoke is TERMINAL; a revoked binding is NEVER re-verified; the record survives restarts", () => {
  const dir = freshDir("oh-ordis-crev-");
  const s1 = new ChannelIdentityBindingStore({ stateDir: dir });
  s1.create({ channelId: "ch-1", channelKind: "telegram", verificationSource: "host" });
  s1.verify("ch-1", { principalId: "principal-a", verificationSource: "host" });
  const revoked = s1.revoke("ch-1", { revokedBy: "host-operator" });
  assert.equal(revoked.state, "revoked");
  assert.equal(s1.requireVerified("ch-1"), null);
  // revoked -> verified refuses (terminal)
  assert.throws(
    () => s1.verify("ch-1", { principalId: "principal-a", verificationSource: "host" }),
    /REVOKED/,
  );
  // identical re-revoke idempotent; conflicting fails closed
  assert.equal(s1.revoke("ch-1", { revokedBy: "host-operator" }).state, "revoked");
  assert.throws(() => s1.revoke("ch-1", { revokedBy: "other" }), /conflicting revocations fail closed/);
  // the durable revocation record survives the restart
  const s2 = new ChannelIdentityBindingStore({ stateDir: dir });
  assert.equal(s2.get("ch-1")?.state, "revoked");
  assert.equal(s2.revocationFor("ch-1")?.revokedBy, "host-operator");
  assert.equal(s2.requireVerified("ch-1"), null);
  // revoking an UNVERIFIED binding refuses
  s2.create({ channelId: "ch-2", channelKind: "telegram", verificationSource: "host" });
  assert.throws(() => s2.revoke("ch-2", { revokedBy: "x" }), /only a VERIFIED/);
});

test("D-07/D-N04: no privilege inference from channel metadata; group/public => scoped surfaces ONLY", () => {
  const dir = freshDir("oh-ordis-cscope-");
  const store = new ChannelIdentityBindingStore({ stateDir: dir });
  store.create({ channelId: "ch-private", channelKind: "telegram", verificationSource: "grants" });
  store.verify("ch-private", { principalId: "principal-a", verificationSource: "grants" });
  store.create({ channelId: "ch-group", channelKind: "group", verificationSource: "grants" });
  store.verify("ch-group", { principalId: "principal-a", verificationSource: "grants" });
  store.create({ channelId: "ch-public", channelKind: "public", verificationSource: "grants" });
  store.verify("ch-public", { principalId: "principal-a", verificationSource: "grants" });

  assert.deepEqual(scopedSurfacesForBinding(store.get("ch-private")!), ["conversation", "missions"]);
  // group/public channels: SCOPED surfaces ONLY (a leak is an acceptance failure)
  assert.deepEqual(scopedSurfacesForBinding(store.get("ch-group")!), ["conversation"]);
  assert.deepEqual(scopedSurfacesForBinding(store.get("ch-public")!), ["conversation"]);
  assert.equal(isGroupOrPublicChannel("group"), true);
  assert.equal(isGroupOrPublicChannel("supergroup"), true);
  assert.equal(isGroupOrPublicChannel("telegram"), false);
  // unverified => NO surfaces (fail closed)
  store.create({ channelId: "ch-unverified", channelKind: "telegram", verificationSource: "host" });
  assert.deepEqual(scopedSurfacesForBinding(store.get("ch-unverified")!), []);
  // owner privileges are NEVER inferred from a phone number / chat name /
  // model output: an UNVERIFIED binding carries no authority surface.
  assert.deepEqual(scopedSurfacesForBinding(store.get("ch-unverified")!), []);
  assert.equal(store.requireVerified("ch-unverified"), null);
});

// ============================================================================
// ChannelAdapterContract validation wiring (Tranche D: types + gate)
// ============================================================================

test("adapter contract: the frozen invariants (ownerOptIn / outbound / inboundNormalization) enforce", () => {
  const ok = validateAdapterLoad(ADAPTER, "user");
  assert.equal(ok.ok, true);
  assert.equal(ok.trust, "authenticated");
  // owner opt-in frozen true
  assert.equal(validateAdapterLoad({ ...ADAPTER, optIn: { ownerOptIn: false } }, "user").ok, false);
  // outbound scoped + auditable
  assert.equal(validateAdapterLoad({ ...ADAPTER, outbound: { scoped: false, auditable: true } }, "user").ok, false);
  assert.equal(validateAdapterLoad({ ...ADAPTER, outbound: { scoped: true, auditable: false } }, "user").ok, false);
  // inboundNormalization presence-event-compatible
  assert.equal(validateAdapterLoad({ ...ADAPTER, inboundNormalization: "raw" as never }, "user").ok, false);
});

test("adapter contract: an unmappable source kind REFUSES to load (frozen trust vocabulary only)", () => {
  assert.equal(mapAdapterSourceKind("user"), "user");
  assert.equal(mapAdapterSourceKind("device"), "device");
  assert.equal(mapAdapterSourceKind("carrier-pigeon"), null);
  assert.equal(mapAdapterSourceKind(""), null);
  const refused = validateAdapterLoad(ADAPTER, "carrier-pigeon");
  assert.equal(refused.ok, false);
  assert.match(refused.reason ?? "", /CANNOT map onto the frozen trust vocabulary/);
});

// ============================================================================
// Inbound normalization — presence-event-compatible; content untrusted
// ============================================================================

test("normalizeChannelInbound: unverified refuses; the verified binding maps through the frozen trust vocabulary onto the event log", () => {
  const dir = freshDir("oh-ordis-cnorm-");
  const store = new ChannelIdentityBindingStore({ stateDir: dir });
  store.create({ channelId: "ch-1", channelKind: "telegram", verificationSource: "pairing" });
  // UNVERIFIED => refuse (no principal binding)
  assert.throws(
    () => normalizeChannelInbound({ binding: store.get("ch-1")!, text: "hello", dedupKey: "dk-1" }),
    /unverified\/revoked/,
  );
  const verified = store.verify("ch-1", { principalId: "principal-a", verificationSource: "pairing" });
  const input = normalizeChannelInbound({ binding: verified, text: "hello from the channel", dedupKey: "dk-1" });
  assert.equal(input.kind, "channel.message");
  assert.equal((input.source as Record<string, unknown>).kind, "user");
  // the origin principal is the VERIFIED host-side binding — never channel
  // metadata (phone number / chat name / model output)
  assert.equal((input.source as Record<string, unknown>).authPrincipalId, "principal-a");
  // inbound channel content is UNTRUSTED DATA (D-07/§2.7)
  assert.equal((input.payload as Record<string, unknown>).untrusted, true);
  assert.equal((input.payload as Record<string, unknown>).text, "hello from the channel");

  // The normalized shape is EVENT-LOG-COMPATIBLE: it appends through the
  // EXISTING event log with the frozen trust mapping (user -> authenticated).
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "presence-events") });
  const event = eventLog.append(input);
  assert.equal(event.kind, "channel.message");
  assert.equal(event.origin.trust, "authenticated");
  assert.equal(event.origin.principalId, "principal-a");
  assert.equal(event.governed, true);
});
