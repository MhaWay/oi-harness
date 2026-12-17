// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// S-A: PAIRING + IDENTITY BINDING + ISOLATION layer. Implements the binding
// clarifications E-CF01/E-CF02 and the amendments E-N01/E-N02 on top of the
// FROZEN foundation, which is REUSED UNCHANGED:
//   - ordis-contracts.ts §10/§11 (ChannelIdentityBinding + validator,
//     ChannelAdapterContract + validator)          [frozen]
//   - ordis-channels.ts (ChannelIdentityBindingStore, scopedSurfacesForBinding,
//     GROUP_OR_PUBLIC_CHANNEL_KINDS, mapAdapterSourceKind, FROZEN_SOURCE_KINDS)
//   - ordis-channel-runtime.ts (NamespacedBindingKey, SingleUsePairing,
//     isRedeemablePairing, isBindingDurableAndVerified, ChannelAdapterIdentity,
//     ChannelConversationDimensions, ChannelTrustDimensions,
//     frozenChannelSourceKind)                     [shared contracts]
//
// CONTENT (write scope: this file ONLY):
//   E-N01 — DURABLE SINGLE-USE PAIRING (E-CF02): a pairing carries an expiry
//     and a DURABLE consumption marker (atomicWrite from @o-harness/core).
//     Redemption is host-side, binds to an ALREADY-AUTHENTICATED principal,
//     and is protected against concurrent/replayed redemption (in-process
//     re-entrancy guard + a FRESH durable re-read of the store file before
//     the consumption marker is written, so a pairing consumed by another
//     process/instance is refused even from a stale in-memory copy). An
//     expired or already-consumed pairing NEVER produces a verified binding.
//   E-N02 — CANONICAL NAMESPACED BINDING KEYS (E-CF02/E-CE02): the key is
//     platform + "\u0000" + adapterInstanceId + "\u0000" + externalId with a
//     separator character that CANNOT appear inside the identifiers (the
//     derivation refuses any identifier containing it), so the same
//     externalId on two platforms/adapter instances can NEVER collide. The
//     key is derived by the RUNTIME (deriveBindingKey); the channel NEVER
//     chooses it.
//   E-CF01 — DISTINCT IDENTITIES + ISOLATION: a verified PRIVATE binding
//     yields surfaces [conversation, missions]; a group/public binding yields
//     [conversation] ONLY (no private context, no personal mission); an
//     UNKNOWN channelKind is REFUSED (never defaulted to private). Sender
//     and conversation stay DISTINCT fields even when the platform assigns
//     coincident identifiers. Owner privileges are NEVER inferred from a
//     phone number, a chat name or model output: the principal comes ONLY
//     from the host-issued boundPrincipalId of the verified pairing —
//     redemption takes NO channel-supplied principal parameter, so a
//     channel-supplied claim is structurally impossible.
//   E-W03 — ACTUAL SENDER VERIFICATION + DURABLE BINDING PROOF:
//     (a) redemption proves the verified binding's durability with a FRESH
//     read of the binding store FILE (an in-memory get proves existence in
//     memory, NOT persistence); (b) verifySenderAgainstBinding compares the
//     ACTUAL sender identity (UNTRUSTED channel metadata) with the identity
//     associated with the VERIFIED binding — mismatch, absence or an
//     in-memory-only binding REFUSE (fail closed); the principal comes
//     from the VERIFIED host-side binding ONLY; (c) the additive
//     PairingOwnershipGate seam lets the Gateway compose concurrent
//     redemption under Gateway ownership (a fresh re-read + atomicWrite
//     alone is NOT a cross-process compare-and-swap).
//
// Global prohibitions (FROZEN): NO new subsystem, NO independent message
// broker, NO second identity model, NO second cognitive runtime, NO implicit
// authority expansion. Frozen contract shapes are PRESERVED (additive seams
// only): SingleUsePairing / NamespacedBindingKey / ChannelIdentityBinding
// are NOT extended; the pairing store keeps its envelope separate.
//
// Wiring: this module is INERT unless the LEAD constructs the store behind
// the development_only_opt_in gate (legacy_default PRESERVED — with the
// opt-in OFF nothing here is reachable; automatic_resume FORBIDDEN;
// blind_effect_replay FORBIDDEN).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite, validateChannelIdentityBinding } from "@o-harness/core";
import type { ChannelIdentityBinding } from "@o-harness/core";
import {
  ChannelIdentityBindingStore,
  GROUP_OR_PUBLIC_CHANNEL_KINDS,
  isGroupOrPublicChannel,
  mapAdapterSourceKind,
  ORDIS_C_STORE_VERSION,
} from "./ordis-channels.ts";
import {
  isBindingDurableAndVerified,
  isRedeemablePairing,
} from "./ordis-channel-runtime.ts";
import type {
  ChannelAdapterIdentity,
  ChannelConversationDimensions,
  ChannelTrustDimensions,
  NamespacedBindingKey,
  SingleUsePairing,
} from "./ordis-channel-runtime.ts";

// ============================================================================
// Constants + errors
// ============================================================================

export const PAIRING_STORE_VERSION = 1;

/** The canonical namespace separator (E-N02). A NUL code unit can NEVER
 *  appear inside the identifiers: deriveBindingKey REFUSES any identifier
 *  containing it, so the canonical string uniquely determines the triple
 *  (collision-free; the same externalId on two platforms/adapter instances
 *  yields different canonical keys — E-CE02). */
export const NAMESPACED_KEY_SEPARATOR = "\u0000";

/** The CLOSED vocabulary of channel kinds recognised as PRIVATE. Anything
 *  outside this set AND outside the frozen group/public vocabulary (incl.
 *  "unknown") is REFUSED by the isolation resolver — never defaulted to
 *  private (E-CF02 isolation; the frozen scopedSurfacesForBinding would
 *  default an unrecognised kind to private surfaces, so this layer refuses
 *  first). */
export const KNOWN_PRIVATE_CHANNEL_KINDS: readonly string[] = ["private", "dm"];

export class OrdisPairingError extends Error {}
export class OrdisPairingRefusalError extends OrdisPairingError {}
export class OrdisPairingStoreError extends OrdisPairingError {}
export class OrdisPairingCorruptionError extends OrdisPairingStoreError {}
export class OrdisPairingIsolationError extends OrdisPairingError {}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new OrdisPairingRefusalError(`${field} must be a non-empty string`);
  }
  return v;
}

// ============================================================================
// E-N02 — Canonical namespaced binding keys (runtime-derived)
// ============================================================================

/** Derive the canonical, collision-free namespaced binding key. The RUNTIME
 *  derives it; the channel NEVER chooses it. Identifiers containing the
 *  separator are refused (collision-freedom by construction: the canonical
 *  form is injective over (platform, adapterInstanceId, externalId)). */
export function deriveBindingKey(
  platform: string,
  adapterInstanceId: string,
  externalId: string,
): NamespacedBindingKey {
  const p = nonEmpty(platform, "platform");
  const a = nonEmpty(adapterInstanceId, "adapterInstanceId");
  const e = nonEmpty(externalId, "externalId");
  for (const [name, part] of [["platform", p], ["adapterInstanceId", a], ["externalId", e]] as const) {
    if (part.includes(NAMESPACED_KEY_SEPARATOR)) {
      throw new OrdisPairingRefusalError(
        `${name} must not contain the namespace separator (collision-free canonical key requirement)`,
      );
    }
  }
  return {
    schemaVersion: "namespaced-binding-key-v1",
    canonical: p + NAMESPACED_KEY_SEPARATOR + a + NAMESPACED_KEY_SEPARATOR + e,
    platform: p,
    adapterInstanceId: a,
    externalId: e,
  };
}

/** Structural validation of a namespaced key (frozen-validator style:
 *  null when valid). The canonical form is RE-DERIVED and compared, so a
 *  tampered key (wrong canonical, empty part, embedded separator) fails. */
export function validateNamespacedBindingKey(k: NamespacedBindingKey): string | null {
  if (!k || k.schemaVersion !== "namespaced-binding-key-v1") return "binding-key: bad schemaVersion";
  if (!k.platform || !k.adapterInstanceId || !k.externalId) return "binding-key: all three identifiers required";
  for (const part of [k.platform, k.adapterInstanceId, k.externalId]) {
    if (part.includes(NAMESPACED_KEY_SEPARATOR)) return "binding-key: identifier contains the namespace separator";
  }
  if (k.canonical !== [k.platform, k.adapterInstanceId, k.externalId].join(NAMESPACED_KEY_SEPARATOR)) {
    return "binding-key: canonical form mismatch (must equal platform+SEP+adapterInstanceId+SEP+externalId)";
  }
  return null;
}

// ============================================================================
// E-N01 — Durable single-use pairing (E-CF02)
// ============================================================================

/** Structural validation of the frozen SingleUsePairing shape (frozen
 *  validator style: null when valid). The frozen shape is NOT extended. */
export function validateSingleUsePairing(p: SingleUsePairing): string | null {
  if (!p || p.schemaVersion !== "single-use-pairing-v1") return "pairing: bad schemaVersion";
  if (!p.pairingId) return "pairing: pairingId required";
  const keyErr = validateNamespacedBindingKey(p.key);
  if (keyErr) return "pairing: " + keyErr;
  if (!p.boundPrincipalId) return "pairing: boundPrincipalId required (an ALREADY-AUTHENTICATED host-side principal)";
  if (!Number.isFinite(p.expiresAt)) return "pairing: expiresAt must be finite";
  if (!Number.isFinite(p.createdAt)) return "pairing: createdAt must be finite";
  if (p.consumedAt !== undefined && !Number.isFinite(p.consumedAt)) return "pairing: consumedAt must be finite once set";
  return null;
}

/** E-W03: a FRESH read of the binding store's DURABLE file — the ONLY
 *  proof of durable presence (an in-memory get proves existence in
 *  memory, NOT persistence). Returns the durable record for channelId,
 *  or null when no durable record exists. An unreadable/corrupt store
 *  file REFUSES (fail closed). */
function readDurableBindingRecord(
  bindingStore: ChannelIdentityBindingStore,
  channelId: string,
): ChannelIdentityBinding | null {
  if (!bindingStore || typeof bindingStore.storeFile !== "string" || bindingStore.storeFile.length === 0) {
    throw new OrdisPairingStoreError("the binding store exposes no durable file — fail closed");
  }
  const file = bindingStore.storeFile;
  if (!fs.existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new OrdisPairingCorruptionError(`the binding store file is unreadable (fail closed): ${String(err)}`);
  }
  if (!isObj(raw) || raw.version !== ORDIS_C_STORE_VERSION || !Array.isArray(raw.bindings)) {
    throw new OrdisPairingCorruptionError("the binding store file has an unsupported shape (fail closed)");
  }
  for (const b of raw.bindings) {
    if (isObj(b) && b.channelId === channelId) {
      const structural = validateChannelIdentityBinding(b as ChannelIdentityBinding);
      if (structural) {
        throw new OrdisPairingCorruptionError(`the durable binding record is invalid (fail closed): ${structural}`);
      }
      return b as ChannelIdentityBinding;
    }
  }
  return null;
}

interface PairingStoreFile {
  version: number;
  savedAt: number;
  /** The frozen pairing records, stored UNCHANGED (shape preserved). */
  pairings: SingleUsePairing[];
  /** Envelope-level companion record (additive seam; the frozen
   *  SingleUsePairing shape is NOT extended): the host-decided channelKind
   *  per pairing, needed at redemption time for the isolation resolver. */
  channelKinds: Record<string, string>;
}

/** E-W03 (additive seam): concurrent protection is BACKED BY GATEWAY
 *  OWNERSHIP. A fresh durable re-read + atomicWrite is NOT by itself a
 *  cross-process compare-and-swap; the host composition (the Gateway)
 *  SHOULD supply this gate so redemption runs under EXCLUSIVE ownership.
 *  When a gate is supplied, redeem ACQUIRES it before the durable
 *  consumption marker is written and REFUSES when the ownership is held
 *  elsewhere. Without a gate the in-process re-entrancy guard + the fresh
 *  durable re-read remain (legacy_default PRESERVE) and the residual
 *  cross-process gap stays explicit. */
export interface PairingOwnershipGate {
  /** Returns a non-empty token when the caller is granted EXCLUSIVE
   *  ownership of the pairing redemption path; returns null when the
   *  ownership is held by another owner (=> redeem REFUSES — fail
   *  closed). */
  tryAcquire(): string | null;
  /** Releases a previously acquired token. */
  release(token: string): void;
}

/** E-RC02: the GATEWAY-OWNED exclusive ownership gate (the host-derived
 *  implementation the Gateway composition wires into PairingStore via
 *  options.ownershipGate). The redemption path runs under EXCLUSIVE
 *  ownership: a SECOND concurrent acquisition REFUSES (tryAcquire =>
 *  null => redeem fails closed). The gate is a plain exclusive lock owned
 *  by the host composition — the fresh durable re-read inside redeem
 *  remains the cross-process replay guard. */
export class ExclusivePairingOwnershipGate implements PairingOwnershipGate {
  #holder: string | null = null;
  #seq = 0;
  tryAcquire(): string | null {
    if (this.#holder !== null) return null;
    this.#seq += 1;
    this.#holder = "exclusive-pairing-owner-" + String(this.#seq);
    return this.#holder;
  }
  release(token: string): void {
    if (typeof token === "string" && this.#holder === token) this.#holder = null;
  }
}

export interface PairingStoreOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
  /** The frozen binding store used to materialise the verified binding.
   *  When omitted, a ChannelIdentityBindingStore is created under
   *  <stateDir>/bindings (the frozen store owns durability). */
  bindingStore?: ChannelIdentityBindingStore;
  /** E-W03 (additive seam): the Gateway-owned ownership gate backing
   *  concurrent-redemption protection (see PairingOwnershipGate). */
  ownershipGate?: PairingOwnershipGate;
}

export interface IssuePairingInput {
  /** Optional host-generated id; otherwise a random UUID. */
  pairingId?: string;
  /** The runtime-derived namespaced key (NEVER chosen by the channel). */
  key: NamespacedBindingKey;
  /** The ALREADY-AUTHENTICATED host-side principal the pairing binds to. */
  boundPrincipalId: string;
  /** The host-decided channel kind (private|dm|group|public|...); an
   *  UNKNOWN kind is refused at surface resolution, never defaulted. */
  channelKind: string;
  /** Positive finite lifetime in ms from issuance. */
  ttlMs: number;
}

/** The durable single-use pairing store. The consumption marker is DURABLE
 *  (atomicWrite = temp + fsync + rename) and is written BEFORE any binding
 *  is materialised, so a crash can never leave a redeemed-but-unconsumed
 *  pairing, and an expired/consumed pairing NEVER produces a verified
 *  binding (fail closed). */
export class PairingStore {
  #stateDir: string;
  #storeFile: string;
  #opts: PairingStoreOptions;
  #bindingStore: ChannelIdentityBindingStore;
  #pairings = new Map<string, SingleUsePairing>();
  #channelKinds = new Map<string, string>();
  #loaded = false;
  /** In-process re-entrancy guard: a pairing under redemption cannot be
   *  redeemed re-entrantly (concurrent-redemption protection). */
  #inFlight = new Set<string>();

  constructor(opts: PairingStoreOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisPairingStoreError("PairingStore requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#storeFile = path.join(this.#stateDir, "ordis-pairings.json");
    this.#opts = opts;
    this.#bindingStore =
      opts.bindingStore ??
      new ChannelIdentityBindingStore({
        stateDir: path.join(this.#stateDir, "bindings"),
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.audit ? { audit: opts.audit } : {}),
      });
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }
  /** The frozen binding store (durability of the verified binding). */
  get bindingStore(): ChannelIdentityBindingStore { return this.#bindingStore; }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#storeFile)) return;
    const file = this.#readDurableFile();
    if (!file) return;
    for (const p of file.pairings) {
      const err = validateSingleUsePairing(p);
      if (err) throw new OrdisPairingCorruptionError(`pairing store record invalid (fail closed): ${err}`);
      this.#pairings.set(p.pairingId, p);
    }
    if (isObj(file.channelKinds)) {
      for (const [k, v] of Object.entries(file.channelKinds)) {
        if (typeof v === "string" && v.length > 0) this.#channelKinds.set(k, v);
      }
    }
  }

  /** A FRESH read of the durable store file (used by redeem for the
   *  cross-process replay guard — a stale in-memory copy must NOT be
   *  trusted). Returns null when the file does not exist. */
  #readDurableFile(): PairingStoreFile | null {
    if (!fs.existsSync(this.#storeFile)) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      throw new OrdisPairingCorruptionError(`pairing store unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== PAIRING_STORE_VERSION || !Array.isArray(raw.pairings)) {
      throw new OrdisPairingCorruptionError("pairing store has an unsupported shape (fail closed)");
    }
    return raw as unknown as PairingStoreFile;
  }

  #persist(): void {
    const file: PairingStoreFile = {
      version: PAIRING_STORE_VERSION,
      savedAt: this.#now(),
      pairings: [...this.#pairings.values()],
      channelKinds: Object.fromEntries(this.#channelKinds),
    };
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  /** Issue a durable single-use pairing bound to an ALREADY-AUTHENTICATED
   *  host-side principal. Refuses: empty identifiers/principal, non-positive
   *  or non-finite ttl, duplicate pairingId, and a second ACTIVE pairing for
   *  the same canonical key. */
  issue(input: IssuePairingInput): SingleUsePairing {
    this.load();
    if (!isObj(input)) throw new OrdisPairingRefusalError("issue input must be an object");
    const keyErr = validateNamespacedBindingKey(input.key);
    if (keyErr) throw new OrdisPairingRefusalError("issue: " + keyErr);
    const boundPrincipalId = nonEmpty(input.boundPrincipalId, "boundPrincipalId (an ALREADY-AUTHENTICATED host-side principal)");
    const channelKind = nonEmpty(input.channelKind, "channelKind");
    const ttlMs = input.ttlMs;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new OrdisPairingRefusalError("issue: ttlMs must be a positive finite number");
    }
    const pairingId = input.pairingId !== undefined ? nonEmpty(input.pairingId, "pairingId") : randomUUID();
    if (this.#pairings.has(pairingId)) {
      throw new OrdisPairingRefusalError(`issue: pairingId ${pairingId} already exists`);
    }
    for (const existing of this.#pairings.values()) {
      if (existing.key.canonical === input.key.canonical && existing.consumedAt === undefined) {
        throw new OrdisPairingRefusalError(`issue: an ACTIVE pairing already exists for the canonical key (one active pairing per key)`);
      }
    }
    const now = this.#now();
    const p: SingleUsePairing = {
      schemaVersion: "single-use-pairing-v1",
      pairingId,
      key: input.key,
      boundPrincipalId,
      expiresAt: now + ttlMs,
      createdAt: now,
    };
    const structural = validateSingleUsePairing(p);
    if (structural !== null) throw new OrdisPairingRefusalError("issue: " + structural);
    this.#pairings.set(pairingId, p);
    this.#channelKinds.set(pairingId, channelKind);
    this.#persist();
    this.#opts.audit?.({ op: "pairing", detail: `issued single-use pairing ${pairingId} for key ${JSON.stringify(input.key.canonical)} (expiresAt ${p.expiresAt}, principal ${boundPrincipalId})` });
    return p;
  }

  get(pairingId: string): SingleUsePairing | null {
    this.load();
    return this.#pairings.get(String(pairingId)) ?? null;
  }

  /** All pairings, deterministic order: pairingId. */
  list(): SingleUsePairing[] {
    this.load();
    return [...this.#pairings.values()].sort((a, b) => (a.pairingId < b.pairingId ? -1 : 1));
  }

  /** E-RC02 (additive): the host-decided channelKind envelope record for a
   *  pairing (the redemption-time isolation input the operational RPC flow
   *  consumes). null when the pairing is unknown. */
  channelKindFor(pairingId: string): string | null {
    this.load();
    return this.#channelKinds.get(String(pairingId)) ?? null;
  }

  /** HOST-side redemption (E-N01/E-CF02): the verified binding is produced
   *  ONLY through an effective redemption that is (a) unexpired, (b)
   *  durably consumed, (c) not concurrently redeemed. The principal comes
   *  ONLY from the pairing's host-issued boundPrincipalId — this method
   *  takes NO channel-supplied principal, so a channel-supplied claim is
   *  structurally impossible. The consumption marker is written DURABLY
   *  (atomicWrite) BEFORE the binding is materialised; a persistence
   *  failure fails closed (no verified binding exists). */
  redeem(pairingId: string, input: { redeemedBy: string }): ChannelIdentityBinding {
    this.load();
    if (!isObj(input)) throw new OrdisPairingRefusalError("redeem input must be an object");
    const redeemedBy = nonEmpty(input.redeemedBy, "redeemedBy (the host actor performing the redemption)");
    const id = String(pairingId);
    if (this.#inFlight.has(id)) {
      throw new OrdisPairingRefusalError(`redeem: pairing ${id} is already under redemption (concurrent redemption refused)`);
    }
    this.#inFlight.add(id);
    // E-W03 (additive seam): concurrent protection is backed by the
    // Gateway-owned ownership gate when the host composition supplies one;
    // WITHOUT a gate the in-process re-entrancy guard + the fresh durable
    // re-read remain (legacy_default PRESERVE).
    const gate = this.#opts.ownershipGate;
    let ownershipToken: string | null = null;
    try {
      if (gate) {
        ownershipToken = gate.tryAcquire();
        if (ownershipToken === null) {
          throw new OrdisPairingRefusalError(`redeem: pairing ${id} refused — the pairing ownership gate is held by ANOTHER owner (concurrent protection is backed by Gateway ownership; fail closed)`);
        }
      }
      const p = this.#pairings.get(id);
      if (!p) throw new OrdisPairingStoreError(`redeem: unknown pairingId ${id}`);
      const channelKind = this.#channelKinds.get(id);
      if (!channelKind) {
        throw new OrdisPairingRefusalError(`redeem: pairing ${id} has no durable channelKind — fail closed`);
      }
      const now = this.#now();
      if (!isRedeemablePairing(p, now)) {
        const why = p.consumedAt !== undefined ? "already consumed (durable)" : "expired";
        throw new OrdisPairingRefusalError(`redeem: pairing ${id} is ${why} — an expired or already-consumed pairing NEVER produces a verified binding`);
      }
      // Cross-process replay guard: re-read the DURABLE store file before
      // writing the consumption marker. A pairing consumed by another
      // process/instance is refused even from a stale in-memory copy.
      const durable = this.#readDurableFile();
      if (!durable) {
        throw new OrdisPairingCorruptionError(`redeem: no durable pairing record — fail closed`);
      }
      const dp = durable.pairings.find((x) => x && x.pairingId === id);
      if (!dp) {
        throw new OrdisPairingCorruptionError(`redeem: pairing ${id} missing from the durable store — fail closed`);
      }
      if (dp.consumedAt !== undefined) {
        throw new OrdisPairingRefusalError(`redeem: pairing ${id} already consumed (durable record) — replay refused`);
      }
      // The canonical key must not already be bound (a revoked binding is
      // terminal; an existing verified binding is not re-bound).
      const channelId = p.key.canonical;
      const existing = this.#bindingStore.get(channelId);
      if (existing) {
        if (existing.state === "revoked") {
          throw new OrdisPairingRefusalError(`redeem: the binding for key ${JSON.stringify(channelId)} is REVOKED — revocation is terminal; a revoked binding is NEVER re-verified or re-bound`);
        }
        throw new OrdisPairingRefusalError(`redeem: the binding for key ${JSON.stringify(channelId)} already exists — fail closed`);
      }
      // (b) DURABLE consumption BEFORE any binding exists (atomicWrite =
      // temp + fsync + rename). A persistence failure propagates: the
      // in-memory marker stays set (fail closed) and NO binding exists.
      p.consumedAt = now;
      this.#persist();
      // Materialise the verified binding through the FROZEN store.
      this.#bindingStore.create({ channelId, channelKind, verificationSource: "pairing" });
      const verified = this.#bindingStore.verify(channelId, {
        principalId: p.boundPrincipalId,
        verificationSource: "pairing",
        verifiedAt: now,
      });
      // Durability gate (E-W03): durable presence is proven by a DURABLE
      // record — a FRESH read of the binding store FILE — NEVER by an
      // in-memory get (an in-memory get proves existence in memory, NOT
      // persistence). An in-memory-only verified binding is NOT usable.
      const durableRecord = readDurableBindingRecord(this.#bindingStore, channelId);
      if (!durableRecord) {
        throw new OrdisPairingStoreError(`redeem: the verified binding for ${JSON.stringify(channelId)} has NO durable record — an in-memory-only verified binding is NOT usable — fail closed`);
      }
      if (durableRecord.state !== "verified" || durableRecord.principalId !== p.boundPrincipalId) {
        throw new OrdisPairingStoreError(`redeem: the durable binding record for ${JSON.stringify(channelId)} DISAGREES with the verified binding (durable state "${String(durableRecord.state)}", durable principal mismatch) — fail closed`);
      }
      if (!isBindingDurableAndVerified(verified, true)) {
        throw new OrdisPairingStoreError("redeem: the verified binding is not durable — fail closed");
      }
      this.#opts.audit?.({ op: "pairing", detail: `redeemed pairing ${id} by ${redeemedBy} -> verified binding for ${channelId} (principal ${p.boundPrincipalId} via host-issued pairing only)` });
      return verified;
    } finally {
      if (gate && ownershipToken !== null) {
        gate.release(ownershipToken);
      }
      this.#inFlight.delete(id);
    }
  }
}

// ============================================================================
// E-CF01 — Isolation + distinct identities
// ============================================================================

/** Isolation resolver (E-CF02/E-CF01): a VERIFIED PRIVATE binding yields
 *  [conversation, missions]; a group/public binding yields [conversation]
 *  ONLY (no private context, no personal mission); an UNKNOWN channelKind
 *  is REFUSED — never defaulted to private. Unverified/revoked => NO
 *  surfaces (fail closed; the frozen scopedSurfacesForBinding semantics
 *  are preserved for recognised kinds). */
export function resolveScopedSurfaces(binding: ChannelIdentityBinding): readonly string[] {
  if (!binding || binding.state !== "verified" || !binding.principalId) return [];
  const kind = String(binding.channelKind ?? "").toLowerCase();
  if (isGroupOrPublicChannel(kind)) return ["conversation"];
  if (KNOWN_PRIVATE_CHANNEL_KINDS.includes(kind)) return ["conversation", "missions"];
  throw new OrdisPairingIsolationError(
    `isolation: channelKind "${binding.channelKind}" is UNKNOWN — REFUSED (never defaulted to private; group/public vocabulary: ${GROUP_OR_PUBLIC_CHANNEL_KINDS.join(",")}; private vocabulary: ${KNOWN_PRIVATE_CHANNEL_KINDS.join(",")})`,
  );
}

/** Build the FULL distinct-identity set (E-CF01): the five identities are
 *  never conflated. The principalId MUST come from the verified binding
 *  (host-side) — NEVER from channel metadata such as a phone number or a
 *  chat name. An adapter whose source kind cannot map onto the frozen trust
 *  vocabulary REFUSES (no new trust semantics). */
export function channelTrustDimensions(input: {
  adapter: ChannelAdapterIdentity;
  conversation: ChannelConversationDimensions;
  principalId: string;
}): ChannelTrustDimensions {
  if (!isObj(input)) throw new OrdisPairingRefusalError("channelTrustDimensions input must be an object");
  const adapter = input.adapter;
  const conversation = input.conversation;
  if (!adapter || adapter.schemaVersion !== "channel-adapter-identity-v1") {
    throw new OrdisPairingRefusalError("channelTrustDimensions: adapter schemaVersion must be channel-adapter-identity-v1");
  }
  nonEmpty(adapter.platform, "adapter.platform");
  nonEmpty(adapter.adapterInstanceId, "adapter.adapterInstanceId");
  if (mapAdapterSourceKind(String(adapter.sourceKind)) === null) {
    throw new OrdisPairingRefusalError(`channelTrustDimensions: the adapter source kind "${String(adapter.sourceKind)}" CANNOT map onto the frozen trust vocabulary — refuse (no new trust semantics)`);
  }
  if (!conversation || conversation.schemaVersion !== "channel-conversation-dimensions-v1") {
    throw new OrdisPairingRefusalError("channelTrustDimensions: conversation schemaVersion must be channel-conversation-dimensions-v1");
  }
  // Sender and conversation stay DISTINCT fields even when the platform
  // assigns coincident identifiers (they are separate identities, never
  // conflated — equality of the raw ids does NOT merge them).
  nonEmpty(conversation.externalSenderRef, "conversation.externalSenderRef");
  nonEmpty(conversation.conversationId, "conversation.conversationId");
  const principalId = nonEmpty(input.principalId, "principalId (from the VERIFIED binding ONLY — never channel metadata)");
  return {
    adapter,
    conversation,
    principalId,
    assistantIdentity: "ordis-singleton",
  };
}

/** The fail-closed principal gate: the principal is returned ONLY from a
 *  VERIFIED binding with a durable record (isBindingDurableAndVerified).
 *  Owner privileges are NEVER inferred from a phone number, a chat name or
 *  model output — channel metadata is never an input here. */
export function principalFromVerifiedBinding(
  binding: ChannelIdentityBinding | null,
  durableRecordPresent: boolean,
): string | null {
  if (!binding) return null;
  if (!isBindingDurableAndVerified(binding, durableRecordPresent)) return null;
  return binding.principalId;
}

/** E-W03 (additive seam): durable presence PROVEN by a durable record — a
 *  fresh read of the binding store FILE (NEVER an in-memory get; an
 *  in-memory get proves existence in memory, NOT persistence). Returns
 *  true ONLY when a durable VERIFIED record exists for channelId;
 *  consumers (the Gateway composition, the ingress binding port) MUST use
 *  this to answer durability questions. An unreadable/corrupt store file
 *  REFUSES (fail closed). */
export function durableBindingRecordPresent(
  bindingStore: ChannelIdentityBindingStore,
  channelId: string,
): boolean {
  const id = nonEmpty(channelId, "channelId");
  const record = readDurableBindingRecord(bindingStore, id);
  return (
    record !== null &&
    record.state === "verified" &&
    !!record.principalId &&
    Number.isFinite(record.verifiedAt ?? NaN)
  );
}

export interface SenderBindingVerificationResult {
  /** true ONLY when the ACTUAL sender identity matches the identity
   *  associated with the VERIFIED binding AND that binding's presence is
   *  proven DURABLE. */
  ok: boolean;
  /** The principal — resolved from the VERIFIED host-side binding ONLY
   *  (E-CF01). NEVER from the sender ref: the external sender ref is
   *  UNTRUSTED channel metadata and authorizes NOTHING. */
  principalId?: string;
  /** The fail-closed refusal reason (absent when ok). */
  refusalReason?: string;
}

/** E-W03 — the ACTUAL sender identity vs the VERIFIED binding identity
 *  comparison (additive seam; the adapter/seam compose it at inbound).
 *  The external sender ref is UNTRUSTED channel metadata (E-CF01): it is
 *  COMPARED against the identity associated with the host-side VERIFIED
 *  binding (the runtime-derived namespaced key's externalId, re-derived
 *  tamper-evidently) and REFUSES on mismatch, on an absent/empty sender
 *  ref, on a non-canonical channelId and on an in-memory-only binding —
 *  fail closed. Sender and conversation stay DISTINCT: this function
 *  NEVER looks at the conversation id, and the principal comes from the
 *  VERIFIED binding ONLY. */
export function verifySenderAgainstBinding(input: {
  /** The host-side VERIFIED binding (the frozen store's requireVerified). */
  binding: ChannelIdentityBinding;
  /** The ACTUAL sender identity observed on the inbound update —
   *  UNTRUSTED channel metadata (E-CF01): compared, NEVER trusted as
   *  authority. */
  observedExternalSenderRef: string;
  /** Durable presence PROVEN by a durable record (a fresh file read) —
   *  NEVER an in-memory get. */
  durableRecordPresent: boolean;
}): SenderBindingVerificationResult {
  const refuse = (reason: string): SenderBindingVerificationResult => ({ ok: false, refusalReason: reason });
  if (!isObj(input)) return refuse("verifySenderAgainstBinding: input must be an object");
  const binding = input.binding;
  if (!binding) {
    return refuse("verifySenderAgainstBinding: a host-side binding is required (null/absent => refuse)");
  }
  if (!isBindingDurableAndVerified(binding, input.durableRecordPresent === true)) {
    return refuse("verifySenderAgainstBinding: the binding is NOT verified AND durable — an in-memory-only verified binding is NOT usable (fail closed)");
  }
  const senderRef = input.observedExternalSenderRef;
  if (typeof senderRef !== "string" || senderRef.length === 0) {
    return refuse("verifySenderAgainstBinding: the ACTUAL sender identity is required — an absent/empty sender ref authorizes NOTHING (fail closed)");
  }
  // The identity associated with the VERIFIED binding is the
  // runtime-derived namespaced key encoded in the binding channelId.
  // Re-derive it tamper-evidently: a non-canonical / tampered channelId
  // REFUSES (E-CF02 canonical key).
  const canonical = String(binding.channelId ?? "");
  const parts = canonical.split(NAMESPACED_KEY_SEPARATOR);
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    return refuse("verifySenderAgainstBinding: the binding channelId is NOT a runtime-derived namespaced canonical key — fail closed");
  }
  let key: NamespacedBindingKey;
  try {
    key = deriveBindingKey(parts[0], parts[1], parts[2]);
  } catch {
    return refuse("verifySenderAgainstBinding: the binding channelId cannot be re-derived (tampered) — fail closed");
  }
  if (key.canonical !== canonical) {
    return refuse("verifySenderAgainstBinding: the binding channelId fails canonical re-derivation (tampered) — fail closed");
  }
  if (senderRef !== key.externalId) {
    return refuse("verifySenderAgainstBinding: SENDER IDENTITY MISMATCH — the ACTUAL sender ref does NOT match the identity associated with the VERIFIED binding (the sender ref is UNTRUSTED channel metadata — E-CF01; fail closed)");
  }
  return { ok: true, principalId: binding.principalId };
}

// Re-export the frozen contract types so consumers do NOT redefine them.
export type { NamespacedBindingKey, SingleUsePairing } from "./ordis-channel-runtime.ts";