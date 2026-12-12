// SPEC-C001 — Presence Runtime (Tranche C / C-001) — S-A (Durable Stores).
//
// PresenceNormalizer (EI-6): the normalizer/validator that unifies the
// divergent channel shapes (chat.send, device up/down, monitor, scheduler,
// initiative.emit, voice relay) into the frozen PresenceEvent record, using
// ONLY the frozen pure helpers:
//   - derivePresenceEventOrigin    (EI-1/EI-11: origin derived from the
//     authenticated AuthCtx or the runtime service identity — NEVER from
//     caller-supplied text)
//   - derivePresenceEventIdentities (EI-12: eventId / dedupKey /
//     coalescenceKey triple)
//   - stampPresenceEventCausality  (EI-13/EI-14: runtime-stamped causality;
//     caller-claimed depth is structurally ignored; over-depth is fail-closed
//     — the event is dropped, never silently truncated)
//   - validatePresenceEvent        (structural validation, one rule)
//
// TWO surfaces (both owned by S-A):
//   - normalizePresenceEvent(input): PresenceEvent — the PURE function S-D /
//     S-B / S-C import. Returns a full PresenceEvent; seq / recordedAt are
//     PLACEHOLDERS (seq: 0) — PresenceEventLog.append re-runs this pipeline
//     and assigns the AUTHORITATIVE seq/recordedAt (one rule).
//   - PresenceNormalizer — the channel-unifying class (EI-6 channel
//     vocabulary), used by the gateway wiring.
//
// NO TRUST IN CALLER TEXT: no origin/trust/principalId/causalityDepth field
// is accepted from the caller; the only identity inputs are the runtime
// AuthCtx fields (authPrincipalId / authDeviceId) and the runtime service
// identity (serviceId). Unauthenticated ingestion of a privileged source
// class (user / device) is FAIL CLOSED.
//
// Opt-in gated (A-3): constructed/called only behind the opt-in.
// Sibling-only: never writes into any existing store.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as crypto from "node:crypto";
import type {
  PresenceEvent,
  PresenceEventOrigin,
  PresenceEventOriginInput,
  PresenceEventSourceKind,
} from "./presence-contracts.ts";
import {
  derivePresenceEventIdentities,
  derivePresenceEventOrigin,
  stampPresenceEventCausality,
  validatePresenceEvent,
} from "./presence-contracts.ts";

// ============================================================================
// Errors + limits
// ============================================================================

export class PresenceNormalizationError extends Error {}

/** EI-14(a): max causedBy entries per event (the depth cap itself is the
 *  frozen PRESENCE_MAX_CAUSALITY_DEPTH, enforced by the frozen helper). */
export const PRESENCE_MAX_CAUSED_BY = 8;

/** The frozen source-class union (re-declared as a runtime list for
 *  validation; the TYPE stays frozen in presence-contracts.ts). */
const SOURCE_KINDS: readonly PresenceEventSourceKind[] = [
  "user",
  "device",
  "scheduler",
  "monitor",
  "mission_result",
  "objective",
  "attention",
  "intervention",
];

/** EI-6 channel vocabulary: the divergent producer channels unified here. */
export type PresenceChannel =
  | "chat.send"
  | "device.up"
  | "device.down"
  | "monitor"
  | "scheduler.tick"
  | "initiative.emit"
  | "mission.result"
  | "voice.relay"
  | "attention"
  | "intervention";

/** EI-11 source-class table mapping (channel -> source class). A channel is
 *  a PRODUCER shape, never a trust claim: trust is derived by the frozen
 *  helper from the source class + the runtime identity inputs. */
const CHANNEL_SOURCE_KINDS: Readonly<Record<PresenceChannel, PresenceEventSourceKind>> = {
  "chat.send": "user",
  "device.up": "device",
  "device.down": "device",
  monitor: "monitor",
  "scheduler.tick": "scheduler",
  "initiative.emit": "attention",
  "mission.result": "mission_result",
  "voice.relay": "user",
  attention: "attention",
  intervention: "intervention",
};

// ============================================================================
// Input / output shapes (shared with PresenceEventLog.append)
// ============================================================================

/** Normalization input — what S-D / S-B / S-C pass to normalizePresenceEvent
 *  and to PresenceEventLog.append. NOTE what is deliberately ABSENT: no
 *  origin, no trust, no principalId, no causalityDepth, no caller-claimed
 *  oiGenerated override — those are runtime-stamped (EI-13) and
 *  structurally cannot be forged through this interface (extra fields a
 *  caller adds are ignored, never merged). */
export interface PresenceEventNormalizeInput {
  /** Normalized event kind (e.g. "chat.message", "device.online"). */
  kind: string;
  /** EI-1/EI-11 origin input: the AUTHENTICATED AuthCtx fields or the
   *  runtime service identity. The frozen derivePresenceEventOrigin turns
   *  this into the trusted origin; caller text can never replace it. */
  source: PresenceEventOriginInput;
  /** EI-12 OCCURRENCE identity. OPTIONAL: when absent it is derived
   *  deterministically from (dedupKey, kind, coalescenceKey), so a
   *  retransmission of the same occurrence maps to the SAME eventId. */
  eventId?: string;
  /** EI-12 RETRANSMISSION identity (dedup key). */
  dedupKey: string;
  /** EI-12 ATTENTION-EQUIVALENCE identity. */
  coalescenceKey: string;
  /** Normalized payload (structured; free of identity/trust claims). */
  payload?: Record<string, unknown>;
  /** Causal ancestry (eventIds). Runtime-computed depth; over-depth THROWS
   *  fail-closed (the event is dropped, never truncated). */
  causedBy?: readonly string[];
  /** RUNTIME-determined (NOT caller-claimed): true when OI generated this
   *  event. The frozen helper stamps it. */
  oiGenerated?: boolean;
  /** TS-9 governed routing flag, persisted on the event; non-downgrade
   *  (enforced by the log). Defaults to false. */
  governed?: boolean;
  /** EI-16: mission ids this event references BY VALUE (retained across
   *  compaction when unresolved contributions reference them). */
  missionRefs?: readonly string[];
}

/** The normalized draft (everything except seq / recordedAt, which the
 *  PresenceEventLog assigns). Conforms to the frozen PresenceEvent shape. */
export interface NormalizedPresenceEventDraft {
  schemaVersion: "presence-event-v1";
  eventId: string;
  kind: string;
  origin: PresenceEventOrigin;
  causedBy: readonly string[];
  causalityDepth: number;
  dedupKey: string;
  coalescenceKey: string;
  oiGenerated: boolean;
  payload: Readonly<Record<string, unknown>>;
  governed: boolean;
}

// ============================================================================
// Deterministic occurrence-id derivation (EI-12)
// ============================================================================

/** Deterministic occurrence identity when the caller does not supply one:
 *  sha256 over the (dedupKey, kind, coalescenceKey) triple. Same inputs =>
 *  same eventId across restarts (retransmission maps to the SAME occurrence). */
export function deriveOccurrenceEventId(p: { dedupKey: string; kind: string; coalescenceKey: string }): string {
  const digest = crypto.createHash("sha256").update(JSON.stringify([p.dedupKey, p.kind, p.coalescenceKey]), "utf8").digest("hex");
  return "evt-" + digest.slice(0, 24);
}


// ============================================================================
// normalizePresenceEvent — the pure frozen-helper pipeline (S-D surface)
// ============================================================================

/** Normalize ONE event through the frozen helpers ONLY. Fail-closed on every
 *  ambiguity: missing identity, unauthenticated privileged ingress,
 *  over-depth causality — all THROW (the event is dropped, never silently
 *  truncated or trusted).
 *
 *  Returns a full PresenceEvent whose seq is the placeholder 0 and
 *  recordedAt is Date.now(): PresenceEventLog.append re-runs this pipeline
 *  and assigns the AUTHORITATIVE seq/recordedAt (the log is the single seq
 *  authority). Caller-supplied causality claims are ignored: the depth is
 *  ALWAYS recomputed from causedBy by the frozen stampPresenceEventCausality. */
export function normalizePresenceEvent(input: PresenceEventNormalizeInput): PresenceEvent {
  const draft = normalizePresenceEventDraft(input);
  return { ...draft, seq: 0, recordedAt: Date.now() };
}

/** The same pipeline returning the seq/recordedAt-free draft (used by
 *  PresenceEventLog.append, which stamps the authoritative values). */
export function normalizePresenceEventDraft(input: PresenceEventNormalizeInput): NormalizedPresenceEventDraft {
  if (!input || typeof input !== "object") throw new PresenceNormalizationError("normalize: input required");

  const kind = nonEmpty(String((input as any).kind ?? ""), "kind");

  // EI-12: the identity triple (frozen coercion; empty keys rejected).
  const dedupKey = nonEmpty(String((input as any).dedupKey ?? ""), "dedupKey");
  const coalescenceKey = nonEmpty(String((input as any).coalescenceKey ?? ""), "coalescenceKey");
  const identities = derivePresenceEventIdentities({ eventId: "", dedupKey, coalescenceKey });
  const eventId =
    (input as any).eventId !== undefined && String((input as any).eventId).length > 0
      ? String((input as any).eventId)
      : deriveOccurrenceEventId({ dedupKey: identities.dedupKey, kind, coalescenceKey: identities.coalescenceKey });

  // EI-1/EI-11: the source input must be the frozen shape; the origin is
  // derived ONLY from the AuthCtx / runtime service identity fields inside
  // it. NO caller-text substitution happens anywhere in this pipeline.
  const sourceRaw = (input as any).source;
  if (!sourceRaw || typeof sourceRaw !== "object") {
    throw new PresenceNormalizationError("normalize: source (PresenceEventOriginInput: kind + runtime identity fields) required (EI-1/EI-11)");
  }
  const sourceKind = String((sourceRaw as any).kind ?? "");
  if (!SOURCE_KINDS.includes(sourceKind as PresenceEventSourceKind)) {
    throw new PresenceNormalizationError(`normalize: source.kind ${sourceKind || "<empty>"} is not a frozen source class (EI-11 fail-closed)`);
  }
  const origin = derivePresenceEventOrigin({
    authPrincipalId: (sourceRaw as any).authPrincipalId !== undefined ? String((sourceRaw as any).authPrincipalId) : undefined,
    authDeviceId: (sourceRaw as any).authDeviceId !== undefined ? String((sourceRaw as any).authDeviceId) : undefined,
    serviceId: (sourceRaw as any).serviceId !== undefined ? String((sourceRaw as any).serviceId) : undefined,
    kind: sourceKind as PresenceEventSourceKind,
  });
  // EI-1: unauthenticated ingestion of a PRIVILEGED source class (user /
  // device) is fail-closed — an empty derived principalId means there was
  // no AuthCtx; the event is rejected, never ingested as privileged.
  if ((origin.trust === "authenticated" || origin.trust === "paired_device") && !origin.principalId) {
    throw new PresenceNormalizationError(`normalize: unauthenticated ${origin.trust} ingress refused (EI-1 fail-closed)`);
  }
  // Internal producers without a registry-issued serviceId stay
  // `runtime:unknown` (the frozen helper's fail-closed default) — never
  // privileged.

  // EI-13/EI-14: causality stamped by the RUNTIME from the actual producer
  // chain. A caller-claimed causalityDepth is structurally absent from the
  // input; the depth is ALWAYS recomputed from causedBy. Over-depth THROWS
  // (dropped, never truncated).
  const causedByRaw = Array.isArray((input as any).causedBy) ? ((input as any).causedBy as unknown[]).map((c) => String(c)) : [];
  if (causedByRaw.length > PRESENCE_MAX_CAUSED_BY) {
    throw new PresenceNormalizationError(`normalize: causedBy exceeds ${PRESENCE_MAX_CAUSED_BY} entries (EI-14a)`);
  }
  for (const c of causedByRaw) {
    if (!c) throw new PresenceNormalizationError("normalize: causedBy entries must be non-empty eventIds (EI-13)");
  }
  const stamped = stampPresenceEventCausality({
    causedBy: causedByRaw,
    oiGenerated: (input as any).oiGenerated === true,
  });
  if (stamped.rejected) {
    throw new PresenceNormalizationError(`normalize: causality depth exceeded (EI-13/EI-14 fail-closed; the event is dropped, never truncated)`);
  }

  // Payload: structured, copied (no identity/trust claims are read from it).
  const payloadRaw = (input as any).payload;
  const payload: Record<string, unknown> =
    payloadRaw !== null && typeof payloadRaw === "object" && !Array.isArray(payloadRaw)
      ? { ...(payloadRaw as Record<string, unknown>) }
      : {};

  const draft: NormalizedPresenceEventDraft = {
    schemaVersion: "presence-event-v1",
    eventId,
    kind,
    origin,
    causedBy: stamped.causedBy,
    causalityDepth: stamped.causalityDepth,
    dedupKey: identities.dedupKey,
    coalescenceKey: identities.coalescenceKey,
    oiGenerated: stamped.oiGenerated,
    payload,
    governed: (input as any).governed === true,
  };

  // ONE structural rule (the frozen validator). The seq placeholder keeps
  // the SAME frozen rule runnable pre-append and at the log.
  const structuralError = validatePresenceEvent({ ...draft, seq: 0, recordedAt: 0 });
  if (structuralError !== null) {
    throw new PresenceNormalizationError(`normalize: structural validation failed: ${structuralError}`);
  }
  return draft;
}

// ============================================================================
// PresenceNormalizer — the EI-6 channel-unifying class
// ============================================================================

export interface PresenceNormalizerOptions {
  /** Restrict the accepted channels (fail-closed allowlist). */
  allowedChannels?: readonly string[];
  /** Audit sink (normalized / rejected). */
  audit?: (decision: { op: string; detail: string }) => void;
}

/** Channel-shape input for the class surface (EI-6): the channel maps to
 *  the frozen source class; everything else matches the pure pipeline. */
export interface ChannelNormalizeInput {
  channel: PresenceChannel | string;
  kind: string;
  identity?: { eventId?: string; dedupKey: string; coalescenceKey: string };
  eventId?: string;
  dedupKey?: string;
  coalescenceKey?: string;
  payload?: Record<string, unknown>;
  causedBy?: readonly string[];
  authPrincipalId?: string;
  authDeviceId?: string;
  serviceId?: string;
  oiGenerated?: boolean;
  governed?: boolean;
}

export class PresenceNormalizer {
  #opts: PresenceNormalizerOptions;

  constructor(opts: PresenceNormalizerOptions = {}) {
    this.#opts = opts;
  }

  /** EI-6: unify one channel shape into the normalized draft by mapping the
   *  channel to its frozen source class and running the SAME pure pipeline
   *  (normalizePresenceEventDraft). Fail-closed on unknown channels. */
  normalize(input: ChannelNormalizeInput): NormalizedPresenceEventDraft {
    if (!input || typeof input !== "object") throw new PresenceNormalizationError("normalize: input required");
    const channel = String(input.channel ?? "");
    // EI-6: unknown channels are rejected fail-closed (no implicit mapping).
    if (!(channel in CHANNEL_SOURCE_KINDS)) {
      this.#audit("rejected", `unknown channel ${channel || "<empty>"}`);
      throw new PresenceNormalizationError(`normalize: unknown channel ${channel || "<empty>"} (EI-6 fail-closed)`);
    }
    if (this.#opts.allowedChannels && !this.#opts.allowedChannels.includes(channel)) {
      this.#audit("rejected", `channel ${channel} not in the allowlist`);
      throw new PresenceNormalizationError(`normalize: channel ${channel} is not allowed (allowlist)`);
    }
    const sourceKind = CHANNEL_SOURCE_KINDS[channel as PresenceChannel];
    const identity = input.identity ?? {};
    const eventId = input.eventId !== undefined ? String(input.eventId) : identity.eventId !== undefined ? String(identity.eventId) : undefined;
    const dedupKey = String(input.dedupKey ?? identity.dedupKey ?? "");
    const coalescenceKey = String(input.coalescenceKey ?? identity.coalescenceKey ?? "");
    const draft = normalizePresenceEventDraft({
      kind: String(input.kind ?? ""),
      source: {
        kind: sourceKind,
        ...(input.authPrincipalId !== undefined ? { authPrincipalId: String(input.authPrincipalId) } : {}),
        ...(input.authDeviceId !== undefined ? { authDeviceId: String(input.authDeviceId) } : {}),
        ...(input.serviceId !== undefined ? { serviceId: String(input.serviceId) } : {}),
      },
      ...(eventId !== undefined && eventId.length > 0 ? { eventId } : {}),
      dedupKey,
      coalescenceKey,
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      ...(input.causedBy !== undefined ? { causedBy: input.causedBy } : {}),
      oiGenerated: input.oiGenerated === true,
      governed: input.governed === true,
    });
    this.#audit("normalized", `channel=${channel} source=${sourceKind} trust=${draft.origin.trust} eventId=${draft.eventId} depth=${draft.causalityDepth}`);
    return draft;
  }

  /** Pure channel -> source-class lookup (for the S-B/S-C wiring
   *  documentation; unknown channels map to undefined, never a default). */
  static sourceKindForChannel(channel: string): PresenceEventSourceKind | undefined {
    return CHANNEL_SOURCE_KINDS[channel as PresenceChannel];
  }

  #audit(op: string, detail: string): void {
    this.#opts.audit?.({ op, detail });
  }
}

function nonEmpty(v: string, field: string): string {
  if (!v) throw new PresenceNormalizationError(`normalize: ${field} must be a non-empty string`);
  return v;
}
