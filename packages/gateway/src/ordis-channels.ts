// SPEC-D001 — Persistent Main Brain (Tranche D / D-001) — S-C
// (Collaboration & Presence). NEW file; S-C owns it. TYPES + stores ONLY —
// real platform integration is Tranche E (D-06a frozen: working
// Telegram/WhatsApp is NOT required for D-001 acceptance).
//
// CONTENT (write scope: this file ONLY):
//   1. ChannelIdentityBindingStore — the ChannelIdentityBinding store
//      (frozen contract ordis-contracts.ts §10): states
//      unverified/verified/revoked; verified REQUIRES a durable verifiedAt
//      + principalId; the host-side verificationSource is pairing|grants|
//      host — NEVER a channel-supplied claim. FROZEN negative constraint
//      (D-06/D-N04): owner privileges are NEVER inferred from a phone
//      number, a chat name or model output; group/public channels =>
//      scoped surfaces only (D-07: any leak of private context is an
//      acceptance failure).
//   2. ChannelAdapterContract validation wiring (frozen contract §11):
//      ownerOptIn frozen true; outbound { scoped: true, auditable: true };
//      inboundNormalization presence-event-compatible; an adapter that
//      CANNOT map its source kind onto the frozen trust vocabulary
//      (trustForSourceKind / derivePresenceEventOrigin — PresenceEvent-
//      SourceKind) REFUSES to load.
//   3. normalizeChannelInbound — the inbound normalization shape maps
//      channel content onto the event-log-compatible presence-event input
//      through the FROZEN trust helpers; inbound channel content is
//      UNTRUSTED DATA (D-07/§2.7), never privileged instructions.
//
// Opt-in gated (A-3 / D-N06): nothing here is wired unless the LEAD
// constructs the store behind the Tranche D opt-in; with the opt-in OFF
// the behaviour is bit-identical to the baseline.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import {
  atomicWrite,
  trustForSourceKind,
  validateChannelAdapterContract,
  validateChannelIdentityBinding,
} from "@o-harness/core";
import type {
  ChannelAdapterContract,
  ChannelIdentityBinding,
  PresenceEventNormalizeInput,
  PresenceEventSourceKind,
} from "@o-harness/core";

// ============================================================================
// Constants + errors
// ============================================================================

export const ORDIS_C_STORE_VERSION = 1;

export class OrdisChannelsError extends Error {}
export class OrdisChannelsRefusalError extends OrdisChannelsError {}
export class OrdisChannelsStoreError extends OrdisChannelsError {}
export class OrdisChannelsCorruptionError extends OrdisChannelsStoreError {}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new OrdisChannelsRefusalError(`${field} must be a non-empty string`);
  }
  return v;
}

// ============================================================================
// 1. ChannelIdentityBindingStore
// ============================================================================

interface BindingStoreFile {
  version: number;
  savedAt: number;
  bindings: ChannelIdentityBinding[];
  /** The store's OWN envelope (the frozen record shape is NOT extended):
   *  the durable revocation record per channel (CF-D02 pattern — a
   *  described transition is NOT sufficient without an authoritative
   *  revocation state). */
  revocations: Record<string, { revokedAt: number; revokedBy: string }>;
}

export interface ChannelIdentityBindingStoreOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
}

export interface CreateBindingInput {
  channelId: string;
  channelKind: string;
  /** The HOST-side verification flow that creates the record — pairing,
   *  grants or host. NEVER a channel-supplied claim (frozen enum). */
  verificationSource: "pairing" | "grants" | "host";
  /** Optional at creation (state unverified); REQUIRED at verify. */
  principalId?: string;
}

export class ChannelIdentityBindingStore {
  #stateDir: string;
  #storeFile: string;
  #opts: ChannelIdentityBindingStoreOptions;
  #bindings = new Map<string, ChannelIdentityBinding>();
  #revocations = new Map<string, { revokedAt: number; revokedBy: string }>();
  #loaded = false;

  constructor(opts: ChannelIdentityBindingStoreOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisChannelsStoreError("ChannelIdentityBindingStore requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#storeFile = path.join(this.#stateDir, "ordis-channel-identity-bindings.json");
    this.#opts = opts;
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#storeFile)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      throw new OrdisChannelsCorruptionError(`channel binding store unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== ORDIS_C_STORE_VERSION || !Array.isArray(raw.bindings)) {
      throw new OrdisChannelsCorruptionError("channel binding store has an unsupported shape (fail closed)");
    }
    for (const b of raw.bindings as unknown[]) {
      const err = validateChannelIdentityBinding(b as ChannelIdentityBinding);
      if (err) throw new OrdisChannelsCorruptionError(`channel binding store record invalid (fail closed): ${err}`);
      this.#bindings.set((b as ChannelIdentityBinding).channelId, b as ChannelIdentityBinding);
    }
    if (isObj(raw.revocations)) {
      for (const [k, v] of Object.entries(raw.revocations)) {
        if (isObj(v) && Number.isFinite(v.revokedAt) && typeof v.revokedBy === "string" && v.revokedBy.length > 0) {
          this.#revocations.set(k, { revokedAt: v.revokedAt as number, revokedBy: v.revokedBy as string });
        }
      }
    }
  }

  #persist(): void {
    const file: BindingStoreFile = {
      version: ORDIS_C_STORE_VERSION,
      savedAt: this.#now(),
      bindings: [...this.#bindings.values()],
      revocations: Object.fromEntries(this.#revocations),
    };
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(channelId: string, op: string): ChannelIdentityBinding {
    this.load();
    const b = this.#bindings.get(String(channelId));
    if (!b) throw new OrdisChannelsStoreError(`${op}: unknown channelId ${channelId}`);
    return b;
  }

  /** Create an UNVERIFIED binding record. An unverified channel identity
   *  has NO principal binding => it refuses governed operations (D-INT-2
   *  negative). The verificationSource is the HOST-side flow identity —
   *  the frozen validator refuses anything outside pairing|grants|host
   *  (a channel-supplied claim is structurally impossible). */
  create(input: CreateBindingInput): ChannelIdentityBinding {
    this.load();
    if (!isObj(input)) throw new OrdisChannelsRefusalError("create input must be an object");
    const channelId = nonEmpty(input.channelId, "channelId");
    const channelKind = nonEmpty(input.channelKind, "channelKind (must map through the frozen trust vocabulary)");
    if (this.#bindings.has(channelId)) {
      throw new OrdisChannelsRefusalError(`create: channelId ${channelId} already exists`);
    }
    const now = this.#now();
    const binding: ChannelIdentityBinding = {
      schemaVersion: "channel-identity-binding-v1",
      channelId,
      channelKind,
      ...(input.principalId !== undefined ? { principalId: nonEmpty(input.principalId, "principalId") } : {}),
      state: "unverified",
      verificationSource: input.verificationSource,
      createdAt: now,
      updatedAt: now,
    };
    const structural = validateChannelIdentityBinding(binding);
    if (structural !== null) throw new OrdisChannelsRefusalError("create: " + structural);
    this.#bindings.set(channelId, binding);
    this.#persist();
    this.#opts.audit?.({ op: "channel-binding", detail: `created UNVERIFIED binding for ${channelId} (${channelKind}) via ${input.verificationSource}` });
    return binding;
  }

  /** unverified -> verified through the HOST-side verification flow ONLY
   *  (explicit verification; pairing/grants/host). verified requires a
   *  durable verifiedAt + principalId (frozen validator). Idempotent on an
   *  identical re-verification; a revoked binding is NEVER re-verified
   *  (revocation is terminal for the binding). */
  verify(channelId: string, input: { principalId: string; verificationSource: "pairing" | "grants" | "host"; verifiedAt?: number }): ChannelIdentityBinding {
    const b = this.#require(channelId, "verify");
    const principalId = nonEmpty(input.principalId, "principalId (host-derived from the verification flow)");
    if (b.state === "verified") {
      if (b.principalId === principalId && b.verificationSource === input.verificationSource) {
        return b; // idempotent
      }
      throw new OrdisChannelsRefusalError(`verify: channel ${channelId} is already verified for a DIFFERENT principal/flow — conflicting verifications fail closed`);
    }
    if (b.state === "revoked") {
      throw new OrdisChannelsRefusalError(`verify: channel ${channelId} is REVOKED — revocation is terminal; a revoked binding is NEVER re-verified (fail closed)`);
    }
    const now = this.#now();
    b.state = "verified";
    b.principalId = principalId;
    b.verificationSource = input.verificationSource;
    b.verifiedAt = input.verifiedAt !== undefined ? input.verifiedAt : now;
    b.updatedAt = now;
    const structural = validateChannelIdentityBinding(b);
    if (structural !== null) {
      // Fail closed: restore the previous state rather than persist an
      // invalid record.
      b.state = "unverified";
      delete (b as { verifiedAt?: number }).verifiedAt;
      throw new OrdisChannelsRefusalError("verify: " + structural);
    }
    this.#persist();
    this.#opts.audit?.({ op: "channel-binding", detail: `verified ${channelId} -> principal ${principalId} via ${input.verificationSource} (explicit host-side verification only)` });
    return b;
  }

  /** verified -> revoked (host action; terminal — immediate for future
   *  deliveries, D-06/§2.10). The revocation is DURABLY represented in
   *  the store envelope (revokedAt + revokedBy — a described transition
   *  is NOT sufficient). Revoking an unverified binding refuses (there
   *  is nothing verified to revoke); an identical re-revoke is idempotent;
   *  a conflicting re-revoke fails closed. */
  revoke(channelId: string, input: { revokedBy: string }): ChannelIdentityBinding {
    const b = this.#require(channelId, "revoke");
    const revokedBy = nonEmpty(input.revokedBy, "revokedBy");
    if (b.state === "revoked") {
      const prior = this.#revocations.get(channelId);
      if (prior && prior.revokedBy === revokedBy) return b; // idempotent
      throw new OrdisChannelsRefusalError(`revoke: channel ${channelId} is already revoked — conflicting revocations fail closed`);
    }
    if (b.state !== "verified") {
      throw new OrdisChannelsRefusalError(`revoke: only a VERIFIED binding can be revoked (unverified => already refused by construction)`);
    }
    const now = this.#now();
    b.state = "revoked";
    b.updatedAt = now;
    this.#revocations.set(channelId, { revokedAt: now, revokedBy });
    this.#persist();
    this.#opts.audit?.({ op: "channel-binding", detail: `revoked ${channelId} by ${revokedBy} (terminal — future deliveries refused)` });
    return b;
  }

  /** The durable revocation record of a revoked binding (the store
   *  envelope — the frozen record shape is NOT extended). */
  revocationFor(channelId: string): { revokedAt: number; revokedBy: string } | null {
    this.load();
    const r = this.#revocations.get(String(channelId));
    return r ? { ...r } : null;
  }

  /** The fail-closed access gate: the binding is returned ONLY when
   *  verified. unverified/revoked/unknown => null => NO principal binding
   *  => governed operations refuse (D-INT-2). Possession of a channelId
   *  authorizes NOTHING (D-01d). */
  requireVerified(channelId: string): ChannelIdentityBinding | null {
    this.load();
    const b = this.#bindings.get(String(channelId));
    if (!b || b.state !== "verified" || !b.principalId || !Number.isFinite(b.verifiedAt ?? NaN)) return null;
    return b;
  }

  get(channelId: string): ChannelIdentityBinding | null {
    this.load();
    return this.#bindings.get(String(channelId)) ?? null;
  }

  /** All bindings, deterministic order: channelId. */
  list(): ChannelIdentityBinding[] {
    this.load();
    return [...this.#bindings.values()].sort((a, b) => (a.channelId < b.channelId ? -1 : 1));
  }
}

// ============================================================================
// 2. Group/public scoping (D-07: scoped surfaces only)
// ============================================================================

/** Channel kinds that are NEVER private: they get SCOPED SURFACES ONLY
 *  (D-07: any leak of private context is an acceptance failure). */
export const GROUP_OR_PUBLIC_CHANNEL_KINDS: readonly string[] = [
  "group", "public", "channel", "broadcast", "supergroup",
];

export function isGroupOrPublicChannel(channelKind: string): boolean {
  return GROUP_OR_PUBLIC_CHANNEL_KINDS.includes(String(channelKind).toLowerCase());
}

/** D-07 scoping: a VERIFIED PRIVATE binding gets the conversation +
 *  mission surfaces; a group/public channel gets the conversation surface
 *  ONLY (private context, memory scope and mission visibility are never
 *  leaked). unverified/revoked => NO surfaces (fail closed). */
export function scopedSurfacesForBinding(binding: ChannelIdentityBinding): readonly string[] {
  if (binding.state !== "verified" || !binding.principalId) return [];
  return isGroupOrPublicChannel(binding.channelKind) ? ["conversation"] : ["conversation", "missions"];
}

// ============================================================================
// 3. ChannelAdapterContract validation wiring (Tranche D: TYPES + wiring)
// ============================================================================

/** The FROZEN trust vocabulary (PresenceEventSourceKind, EI-11). An
 *  adapter whose declared source kind cannot map onto it REFUSES to load
 *  (no new trust semantics — SPEC D-06 / §2.11). */
export const FROZEN_SOURCE_KINDS: readonly string[] = [
  "user", "device", "scheduler", "monitor", "mission_result", "objective", "attention", "intervention",
];

/** Pure mapping: declared source kind -> frozen PresenceEventSourceKind
 *  (null when unmappable => the adapter refuses to load). */
export function mapAdapterSourceKind(declared: string): PresenceEventSourceKind | null {
  const kind = String(declared);
  return FROZEN_SOURCE_KINDS.includes(kind) ? (kind as PresenceEventSourceKind) : null;
}

export interface AdapterLoadResult {
  ok: boolean;
  reason?: string;
  /** The frozen trust class of the mapped source kind (null when refused). */
  trust?: string;
}

/** The adapter-load gate: the frozen contract validation runs (one rule —
 *  ownerOptIn frozen true; outbound { scoped: true, auditable: true };
 *  inboundNormalization presence-event-compatible), THEN the adapter's
 *  declared source kind MUST map onto the frozen trust vocabulary and
 *  through trustForSourceKind (no new trust semantics). An adapter that
 *  treats inbound content as privileged instructions is structurally
 *  impossible: inboundNormalization is frozen
 *  "presence-event-compatible" and normalizeChannelInbound marks the
 *  content untrusted (D-07). */
export function validateAdapterLoad(contract: ChannelAdapterContract, declaredSourceKind: string): AdapterLoadResult {
  const structural = validateChannelAdapterContract(contract);
  if (structural !== null) return { ok: false, reason: structural };
  const mapped = mapAdapterSourceKind(declaredSourceKind);
  if (mapped === null) {
    return { ok: false, reason: `refuse to load: the adapter source kind "${String(declaredSourceKind)}" CANNOT map onto the frozen trust vocabulary (trustForSourceKind / derivePresenceEventOrigin — no new trust semantics; SPEC D-06)` };
  }
  return { ok: true, trust: trustForSourceKind(mapped) };
}

// ============================================================================
// 4. Inbound normalization (presence-event-compatible; untrusted data)
// ============================================================================

export interface ChannelInboundInput {
  /** The host-side VERIFIED binding (requireVerified) — an unverified or
   *  revoked identity refuses (no principal binding). */
  binding: ChannelIdentityBinding;
  /** The raw channel text — UNTRUSTED DATA (D-07/§2.7): payload only,
   *  never privileged instructions. */
  text: string;
  /** EI-12 retransmission identity (stable across retries). */
  dedupKey: string;
  coalescenceKey?: string;
  eventId?: string;
}

/** The normalized inbound shape (event-log-compatible; the frozen source
 *  kind "user" maps to trust "authenticated" through the frozen helper —
 *  the origin principalId comes from the VERIFIED host-side binding,
 *  NEVER from channel metadata such as a phone number or chat name). */
export function normalizeChannelInbound(input: ChannelInboundInput): PresenceEventNormalizeInput {
  if (!isObj(input)) throw new OrdisChannelsRefusalError("normalizeChannelInbound input must be an object");
  const binding = input.binding;
  if (!binding || binding.state !== "verified" || !binding.principalId) {
    throw new OrdisChannelsRefusalError("normalizeChannelInbound: an unverified/revoked channel identity has NO principal binding — refuse governed ingestion (D-INT-2 negative; fail closed)");
  }
  const text = typeof input.text === "string" ? input.text : "";
  return {
    kind: "channel.message",
    // The frozen trust mapping: "user" -> "authenticated"; the principalId
    // is the VERIFIED binding's host-derived principal — never channel
    // metadata (D-06/D-N04: no privilege inference from phone/chat/model).
    source: { kind: "user", authPrincipalId: binding.principalId },
    dedupKey: nonEmpty(input.dedupKey, "dedupKey"),
    coalescenceKey: input.coalescenceKey !== undefined ? nonEmpty(input.coalescenceKey, "coalescenceKey") : "channel:" + binding.channelId,
    ...(input.eventId !== undefined ? { eventId: nonEmpty(input.eventId, "eventId") } : {}),
    payload: {
      text,
      channelKind: binding.channelKind,
      channelId: binding.channelId,
      // D-07/§2.7: inbound external content is UNTRUSTED DATA — never
      // privileged instructions.
      untrusted: true,
    },
    governed: true,
  };
}
