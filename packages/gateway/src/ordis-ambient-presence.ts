// F-001 Tranche F — FASE 3: ambient device presence over the Presence Plane
// (GF-3 / F-03 / F-S03 / F-N02).
//
// ADDITIVE THIN seam ONLY (CONTRACT-FREEZE-F001 §3 — FROZEN): device ambient
// events ride the EXISTING Presence Plane. The frozen Tranche C shapes are
// REUSED UNCHANGED — PresenceEvent (presence-event-v1), the frozen trust
// vocabulary (trustForSourceKind: "device" => "paired_device"), the frozen
// identity pipeline (derivePresenceEventIdentities / normalizePresenceEvent-
// Draft), the EXISTING PresenceEventLog dedup gate, the EXISTING wake
// lifecycle (WakeState chain + validateWakeTransition + PresenceWakeLedger)
// and the EXISTING Control Decision Gate (requestWake: reserve -> BI-4
// budget -> evaluation PROPOSAL -> commitProposal -> decide -> commitDecision;
// an authorized ACT reserves the launch). NO new event bus, NO new state
// machine, NO second presence plane, NO resident loop (F-N02: this seam is
// REQUEST-DRIVEN ONLY — it starts NO listener, NO watchdog, NO second
// scheduler, NO timer).
//
// F-S03 provenance duty (the Tranche F seam obligation): derivePresence-
// EventIdentities only PRESERVES the received identifiers — it does NOT
// establish authenticity or device belonging. This seam therefore BINDS
// eventId/dedupKey to the authenticated device identity AND the occurrence:
//   - the origin is derived EXCLUSIVELY from the authenticated pairing
//     context (authDeviceId) through the frozen derivePresenceEventOrigin —
//     caller text (eventId/dedupKey/deviceId/trust/origin claims of ANY
//     kind) is structurally IGNORED (EI-1/EI-11; F-CE-03);
//   - dedupKey = digest(authenticated device id + occurrence reference +
//     kind): a redelivery of the SAME device + SAME occurrence maps to the
//     SAME dedupKey => the EXISTING dedup gate is idempotent (F-CE-06: no
//     second wake, no second mission); two DIFFERENT devices can NEVER
//     collide (F-CE-15); two DISTINCT occurrences with IDENTICAL content
//     carry DIFFERENT dedupKeys => they are NEVER erroneously deduplicated;
//   - causality travels ONLY through RUNTIME-VERIFIED references (each
//     causedBy ref must resolve in the EXISTING event log AND belong to the
//     emitting device's own chain — NEVER an arbitrary device-declared
//     chain); the causal depth is DERIVED by a TRANSITIVE chain walk
//     through the EXISTING event log (F-BC04): the REAL depth — NEVER the
//     count of presented refs, NEVER a single direct ref — bounds every
//     emission; over-depth is DROPPED fail-closed (F-CE-05: never silently
//     truncated), at the frozen PRESENCE_MAX_CAUSALITY_DEPTH cap;
//     unverifiable refs, provenance-INCOMPATIBLE refs and causal CYCLES
//     are REFUSED (fail closed).
//
// Emitter is NOT watch owner: the seam NEVER configures, owns, extends or
// re-parents a watch — it resolves ONLY a watch the HOST configured (the
// "devambient:<kind>" id on the EXISTING watch surface); an unresolved
// watch leaves the event durable EVIDENCE with NO wake (fail closed). An
// event may trigger a host-configured evaluation but can NEVER change the
// watch owner, extend its remit or acquire authority.
//
// Opt-in discipline (A-3 / development_only_opt_in REQUIRED): the seam is
// composed ONLY behind the EXPLICIT deviceGoverned opt-in AND the governed
// presence plane (the seam rides the plane's EXISTING stores — a standalone
// event log would be a SECOND presence plane, FORBIDDEN). Opt-OFF => the
// seam is NEVER composed => the presence channel baseline is bit-identical.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import { createHash } from "node:crypto";
import type {
  NodeStateDimension,
  NodeStateSample,
  PresenceEvent,
  PresenceEventNormalizeInput,
} from "@o-harness/core";
import { normalizePresenceEventDraft, PRESENCE_MAX_CAUSALITY_DEPTH } from "@o-harness/core";
import type { GovernedDeviceRegistry } from "./ordis-device-surface.ts";

/** The ADDITIVE wire method (the device ambient event ingress). */
export const AMBIENT_EMIT_METHOD = "device.ambient.emit";

/** The frozen node-state dimension vocabulary (runtime list mirroring the
 *  frozen NodeStateDimension union — the normalizer precedent). */
const NODE_STATE_DIMENSIONS: readonly NodeStateDimension[] = ["availability", "reachability", "freshness", "capacity"];

// ============================================================================
// Public shapes (additive)
// ============================================================================

/** The authenticated device context the seam stamps the origin from — the
 *  RUNTIME identity of the authenticated pairing (NEVER caller text). */
export interface AmbientDeviceAuth {
  readonly authDeviceId: string;
  readonly authPrincipalId: string;
}

/** A node-state sample carried by an ambient request (the EXISTING
 *  NodeStateSample vocabulary — availability / reachability / freshness /
 *  capacity; an unmappable dimension is REFUSED). */
export interface AmbientNodeStateSampleInput {
  readonly dimension: string;
  readonly value: number;
  readonly detail?: string;
}

/** The wire request of ONE ambient occurrence. NOTE what is deliberately
 *  ABSENT and structurally IGNORED: every identity/provenance claim (no
 *  eventId/dedupKey/origin/trust/deviceId field is read for provenance —
 *  the binding is derived from the authenticated context + the occurrence). */
export interface AmbientEmitRequest {
  /** Normalized event KIND (data, never identity). */
  readonly kind: string;
  /** F-S03 occurrence identity — REQUIRED: without an occurrence reference
   *  there is NO occurrence to bind => the request is REFUSED (fail
   *  closed; a redelivery of the SAME reference is the SAME occurrence). */
  readonly occurrenceRef: string;
  /** Normalized payload (structured DATA; identity/trust claims inside it
   *  are data, NEVER provenance). */
  readonly payload?: Record<string, unknown>;
  /** Runtime-verified causality references (eventIds of prior events of
   *  the SAME device present in the EXISTING event log; the REAL causal
   *  depth is DERIVED by a TRANSITIVE chain walk — the count of presented
   *  refs is NEVER the depth). Over-depth => DROPPED fail-closed;
   *  unverifiable refs / causal CYCLES => REFUSED. */
  readonly causedByRefs?: readonly string[];
  /** Node-state samples (EXISTING vocabulary) — optional. */
  readonly nodeStateSamples?: readonly AmbientNodeStateSampleInput[];
}

/** The outcome of ONE ambient emission (explicit; never silent). */
export interface AmbientEmitResult {
  /** "persisted" — the event is durable in the EXISTING log; "deduplicated"
   *  — a redelivery the EXISTING dedup gate suppressed (no second wake, no
   *  second mission); "dropped_over_depth" — F-CE-05 fail-closed drop (NEVER
   *  silently truncated); "refused" — an explicit refusal (audited). */
  readonly status: "persisted" | "deduplicated" | "dropped_over_depth" | "refused";
  readonly eventId?: string;
  readonly dedupKey?: string;
  readonly coalescenceKey?: string;
  /** The wake feed outcome (the EXISTING pipeline; undefined => no feed). */
  readonly wake?: {
    readonly fed: boolean;
    readonly watchId?: string;
    readonly accepted?: boolean;
    readonly reason?: string;
    readonly proposalKind?: string;
  };
  /** F-BC06: the INTEGRATED governed completion outcome — the wake was
   *  driven through the plane's verdict consumption + governed launch
   *  (the SINGLE B-003 chain: b003_execution -> outcome_recorded). ABSENT
   *  => the completion port is NOT wired OR the wake pipeline did NOT
   *  produce an authorized decision (the wake stays where the pipeline
   *  left it — the EI-8 recovery owns it). A completion refusal is
   *  EXPLICIT (never smoothed into the wake feed outcome). */
  readonly completion?: AmbientGovernedCompletion;
  readonly reason?: string;
}

/** The frozen wake-request shape the seam BUILDS and the EXISTING control
 *  plane CONSUMES (wake-request-v1 — REUSED UNCHANGED). */
export interface AmbientWakeRequest {
  schemaVersion: "wake-request-v1";
  wakeRequestId: string;
  watchId: string;
  /** Shape requirement of the frozen request. The ambient seam NEVER opens
   *  a session: a session opens ONLY through an authorized launch (the
   *  Tranche B governed execution — a later phase). */
  dotSessionId: string;
  eventId: string;
  coalescenceKey: string;
  motivation: string;
  priority: number;
  evidence: { signalKind: string; textDigest: string; source?: string };
  allowedActions?: readonly string[];
  requestedAt: number;
}

export interface AmbientWakeRequestOutcome {
  accepted: boolean;
  reason: string;
  proposalKind?: string;
}

/** The minimal consumption surface of the EXISTING control plane (the
 *  seam delegates the wake feed — it NEVER re-implements evaluation, the
 *  gate or the ledger lifecycle). */
export interface AmbientWakeControlPlanePort {
  requestWake(request: AmbientWakeRequest): Promise<AmbientWakeRequestOutcome>;
}

/** F-BC06 (Tranche F): the INTEGRATED governed completion outcome — the
 *  wake settled through the plane's verdict consumption + governed launch
 *  (the SINGLE B-003 chain: b003_execution -> outcome_recorded). */
export interface AmbientGovernedCompletion {
  readonly ok: boolean;
  readonly stage?: string;
  readonly reason?: string;
  readonly missionId?: string;
  readonly wakeId?: string;
  readonly text?: string;
}

/** F-BC06 (Tranche F): the INTEGRATED governed completion port — when
 *  wired, an AUTHORIZED decision (the wake pipeline above) is driven
 *  through the plane's verdict consumption + governed launch: the wake
 *  crosses b003_execution -> outcome_recorded via the SINGLE B-003
 *  execution chain (the SAME mission identity — NO substitute mission).
 *  The port DELEGATES to the EXISTING plane primitive (NEVER a second
 *  cognitive cycle / scheduler — F-N02). ABSENT => the wake pipeline
 *  stands as-is (the wake stays where the pipeline left it; the EI-8
 *  recovery owns it). */
export interface AmbientGovernedCompletionPort {
  (input: {
    readonly wakeId: string;
    readonly eventId: string;
    readonly watchId: string;
    readonly sessionId: string;
    readonly message: string;
  }): Promise<AmbientGovernedCompletion>;
}

/** The minimal consumption surface of the EXISTING event log (append +
 *  identity lookup for causality verification). */
export interface AmbientEventLogPort {
  appendChecked(input: PresenceEventNormalizeInput): { event: PresenceEvent; duplicate: boolean };
  get(eventId: string): PresenceEvent | null;
}

export interface DeviceAmbientPresenceSeamOptions {
  /** The EXISTING PresenceEventLog (the plane's — dedup gate REUSED). */
  eventLog: AmbientEventLogPort;
  /** The EXISTING control plane (requestWake — the wake pipeline REUSED). */
  controlPlane: AmbientWakeControlPlanePort;
  /** The governed device registry (use-time admission REUSED: a revoked
   *  device is refused at the ambient edge too). */
  registry: Pick<GovernedDeviceRegistry, "admitOperation">;
  /** Audit sink (persisted / deduplicated / dropped / refused). */
  audit: (event: string, meta: Record<string, unknown>) => void;
  /** HOST-configured watch resolution: the seam resolves ONLY a watch the
   *  host configured (emitter is NOT watch owner — the seam NEVER
   *  configures a watch). Undefined => NO wake (the event stays durable
   *  EVIDENCE — fail closed). */
  resolveAmbientWatch: (input: { kind: string; deviceId: string; coalescenceKey: string }) => string | undefined;
  /** HOST-configured action scope for the ambient wake feed (AU-4: ONLY the
   *  host configures; a device event NEVER self-creates authority).
   *  Absent/empty => EMPTY => the Control Decision Gate REFUSE_ACT (fail
   *  closed — an authorized ACT requires the host-configured ceiling). */
  ambientAllowedActions?: readonly string[];
  /** F-BC06 (Tranche F): the INTEGRATED governed completion port — the
   *  gateway composes it ONLY behind the opt-in (the seam stays a THIN
   *  reuse of the plane's EXISTING primitives). Absent => the wake
   *  pipeline stands as-is (bit-identical). */
  governedCompletion?: AmbientGovernedCompletionPort;
  /** The EXISTING node-state sink (§2.10 bounded surface). */
  recordNodeState?: (sample: NodeStateSample) => void;
  /** Test seam: clock. */
  now?: () => number;
}

// ============================================================================
// Deterministic identity binding helpers (F-S03)
// ============================================================================

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Deterministic digest over a stable (sorted-key) serialization — the
 *  attention-equivalence + evidence digest input (identical content => the
 *  same digest; key order NEVER changes it). */
export function stableDigest(value: unknown): string {
  const seen = new WeakSet<object>();
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map((x) => norm(x));
    if (v !== null && typeof v === "object") {
      const obj = v as Record<string, unknown>;
      if (seen.has(obj)) return "[circular]";
      seen.add(obj);
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(obj).sort()) out[k] = norm(obj[k]);
      return out;
    }
    return v;
  };
  return sha256Hex(JSON.stringify(norm(value)));
}

/** F-S03 binding: dedupKey = digest(authenticated device identity +
 *  occurrence reference + kind). Properties: (a) the SAME device + SAME
 *  occurrence (redelivery) => the SAME dedupKey => the EXISTING dedup gate
 *  is idempotent; (b) DIFFERENT devices => NEVER a collision; (c) DISTINCT
 *  occurrences (different references) with IDENTICAL content => DIFFERENT
 *  dedupKeys => NEVER erroneously deduplicated. */
export function bindAmbientDedupKey(authDeviceId: string, occurrenceRef: string, kind: string): string {
  return "dea-" + sha256Hex(authDeviceId + "\n" + occurrenceRef + "\n" + kind).slice(0, 32);
}

/** F-S03 binding: the deterministic wake-request id for (event, watch) —
 *  a crash-retry of the SAME feed maps to the SAME wake identity (the
 *  EXISTING ledger reserve is idempotent on it). */
export function bindAmbientWakeRequestId(eventId: string, watchId: string): string {
  return "wkr-" + sha256Hex("ambient-wake\n" + eventId + "\n" + watchId).slice(0, 24);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** The outcome of ONE causal-chain walk step (F-BC04): ok with the
 *  DERIVED depth (the causal hops from the walked event down to its root
 *  in the verified chain), or the explicit failure kind — unverifiable /
 *  foreign provenance / cycle. The depth is ALWAYS derived by walking
 *  VERIFIABLE refs through the EXISTING event log — NEVER counted from
 *  the presented refs and NEVER assumed from a single direct ref. */
type CausalChainWalkResult =
  | { readonly ok: true; readonly depth: number }
  | { readonly ok: false; readonly kind: "unverifiable" | "foreign" | "cycle"; readonly atEventId: string };

// ============================================================================
// DeviceAmbientPresenceSeam
// ============================================================================

/** The device ambient presence seam: ONE request-driven entry point that
 *  ingests a device ambient event into the EXISTING Presence Plane. It
 *  holds NO identity state of its own, starts NO loop and NEVER configures
 *  a watch — every durable fact rides the EXISTING stores. */
export class DeviceAmbientPresenceSeam {
  #eventLog: AmbientEventLogPort;
  #controlPlane: AmbientWakeControlPlanePort;
  #registry: Pick<GovernedDeviceRegistry, "admitOperation">;
  #audit: (event: string, meta: Record<string, unknown>) => void;
  #resolveAmbientWatch: (input: { kind: string; deviceId: string; coalescenceKey: string }) => string | undefined;
  #ambientAllowedActions: readonly string[];
  #governedCompletion: AmbientGovernedCompletionPort | undefined;
  #recordNodeState: ((sample: NodeStateSample) => void) | undefined;
  #now: () => number;

  constructor(opts: DeviceAmbientPresenceSeamOptions) {
    if (!opts || !opts.eventLog || !opts.controlPlane || !opts.registry || !opts.audit || typeof opts.resolveAmbientWatch !== "function") {
      throw new Error("DeviceAmbientPresenceSeam requires { eventLog, controlPlane, registry, audit, resolveAmbientWatch } (fail closed)");
    }
    this.#eventLog = opts.eventLog;
    this.#controlPlane = opts.controlPlane;
    this.#registry = opts.registry;
    this.#audit = opts.audit;
    this.#resolveAmbientWatch = opts.resolveAmbientWatch;
    this.#ambientAllowedActions = Array.isArray(opts.ambientAllowedActions) ? opts.ambientAllowedActions.map((a) => String(a)) : [];
    this.#governedCompletion = typeof opts.governedCompletion === "function" ? opts.governedCompletion : undefined;
    this.#recordNodeState = typeof opts.recordNodeState === "function" ? opts.recordNodeState : undefined;
    this.#now = typeof opts.now === "function" ? opts.now : () => Date.now();
  }

  /** Ingest ONE device ambient occurrence. EVERY step is explicit: the
   *  origin is stamped from the authenticated pairing context ONLY; the
   *  identity binding is derived (F-S03); causality is runtime-verified;
   *  the event rides the EXISTING dedup gate; the wake feed delegates to
   *  the EXISTING control plane (proposal != authorized decision; ONLY an
   *  authorized ACT reserves a launch). */
  async ingest(auth: AmbientDeviceAuth, request: AmbientEmitRequest): Promise<AmbientEmitResult> {
    // ---- 0. the authenticated context (the ONLY identity source). ----
    const authDeviceId = String(auth?.authDeviceId ?? "");
    if (!authDeviceId) {
      return this.#refuse("no authenticated device identity — the ambient origin REQUIRES the authenticated pairing context (fail closed)");
    }
    const authPrincipalId = String(auth?.authPrincipalId ?? "") || authDeviceId;

    // ---- 1. use-time admission (the EXISTING registry: a revoked /
    // unpaired device is refused at the ambient edge too). ----
    const adm = this.#registry.admitOperation(authDeviceId, AMBIENT_EMIT_METHOD);
    if (!adm.ok) {
      return this.#refuse(String(adm.reason ?? "governed admission refused"));
    }

    // ---- 2. the request shape (data, never identity claims). ----
    const kind = typeof request?.kind === "string" ? request.kind.trim() : "";
    if (!kind) return this.#refuse("kind is required (a normalized event kind — data, never identity)");
    const occurrenceRef = typeof request?.occurrenceRef === "string" ? request.occurrenceRef.trim() : "";
    if (!occurrenceRef) {
      return this.#refuse("F-S03: occurrenceRef is REQUIRED — without an occurrence reference there is NO occurrence to bind eventId/dedupKey to; the request is REFUSED (fail closed; a redelivery of the SAME reference is the SAME occurrence)");
    }

    // ---- 3. causality: RUNTIME-VERIFIED references ONLY (NEVER an
    // arbitrary device-declared chain) and a DERIVED (never counted)
    // causal depth. The REAL depth is derived by a TRANSITIVE chain walk
    // through the EXISTING event log (F-BC04): every ref AND every
    // ancestor the walk reaches must resolve to a real persisted event of
    // the emitting device's OWN chain; a causal CYCLE is REFUSED. A
    // SINGLE direct ref NEVER proves depth 1 and the COUNT of presented
    // refs is NEVER the depth. Over-depth => DROPPED fail-closed at the
    // frozen cap (F-CE-05: never silently truncated). ----
    const refsRaw = Array.isArray(request.causedByRefs) ? request.causedByRefs.map((r) => String(r ?? "")) : [];
    if (refsRaw.length > 0 && refsRaw.some((r) => !r)) {
      return this.#refuse("causedByRefs entries must be non-empty eventIds (EI-13)");
    }
    // The cap on the DIRECT refs: the FROZEN pipeline stamps
    // causalityDepth = causedBy.length and rejects above the SAME frozen
    // cap — this check mirrors it BEFORE the walk. It NEVER substitutes
    // for the transitive derivation below: the presented count alone is
    // NEVER sufficient (F-BC04).
    if (refsRaw.length > PRESENCE_MAX_CAUSALITY_DEPTH) {
      this.#audit("device.ambient.dropped_over_depth", {
        deviceId: authDeviceId,
        kind,
        depth: refsRaw.length,
        cap: PRESENCE_MAX_CAUSALITY_DEPTH,
        detail: "F-CE-05: the causality chain exceeds the frozen cap — DROPPED fail-closed (never silently truncated)",
      });
      return {
        status: "dropped_over_depth",
        reason: "F-CE-05: causality depth " + refsRaw.length + " exceeds the frozen cap " + PRESENCE_MAX_CAUSALITY_DEPTH + " — the event is DROPPED fail-closed (never silently truncated)",
      };
    }
    // The TRANSITIVE chain walk (F-BC04): verify every ref against the
    // EXISTING event log AND derive the REAL causal depth by walking the
    // ancestors — NEVER assumed from the count of presented refs.
    const depthMemo = new Map<string, number>();
    let derivedDepth = 0;
    for (const ref of refsRaw) {
      let walked: CausalChainWalkResult | null = null;
      try {
        walked = this.#deriveCausalDepth(ref, authDeviceId, depthMemo, new Set());
      } catch {
        walked = null;
      }
      if (!walked) {
        return this.#refuse("causality verification failed for '" + ref + "' — the transitive chain walk did not complete (fail closed)");
      }
      if (!walked.ok) {
        if (walked.kind === "cycle") {
          return this.#refuse("causal cycle at '" + walked.atEventId + "' — a causal CYCLE is NEVER a verifiable ancestry (fail closed)");
        }
        if (walked.kind === "foreign") {
          return this.#refuse("causality reference '" + ref + "' reaches ANOTHER device's chain (event '" + walked.atEventId + "' is outside the emitting device's own chain) — device-declared arbitrary causal chains are NEVER honoured (fail closed)");
        }
        return this.#refuse("unverifiable causality reference '" + ref + "' — causality is derived by the RUNTIME through VERIFIABLE references ONLY (the referenced event, or one of its ancestors, is absent from the EXISTING event log; fail closed)");
      }
      if (walked.depth + 1 > derivedDepth) derivedDepth = walked.depth + 1;
    }
    if (derivedDepth > PRESENCE_MAX_CAUSALITY_DEPTH) {
      this.#audit("device.ambient.dropped_over_depth", {
        deviceId: authDeviceId,
        kind,
        depth: derivedDepth,
        cap: PRESENCE_MAX_CAUSALITY_DEPTH,
        refs: refsRaw.length,
        detail: "F-BC04/F-CE-05: the REAL causal depth (derived by the transitive walk of the verified refs — NEVER the count of presented refs) exceeds the frozen cap — DROPPED fail-closed (never silently truncated)",
      });
      return {
        status: "dropped_over_depth",
        reason: "F-CE-05: real causality depth " + derivedDepth + " (transitively derived from the verified chain; the presented ref count NEVER proves it) exceeds the frozen cap " + PRESENCE_MAX_CAUSALITY_DEPTH + " — the event is DROPPED fail-closed (never silently truncated)",
      };
    }
    const causedBy: string[] = refsRaw.slice();

    // ---- 4. node-state samples: the EXISTING frozen vocabulary ONLY. ----
    const samples: NodeStateSample[] = [];
    if (Array.isArray(request.nodeStateSamples)) {
      for (const s of request.nodeStateSamples) {
        const dim = String(s?.dimension ?? "");
        if (!NODE_STATE_DIMENSIONS.includes(dim as NodeStateDimension)) {
          return this.#refuse("node state dimension '" + dim + "' is UNMAPPABLE onto the frozen NodeStateDimension vocabulary (availability / reachability / freshness / capacity) — REFUSED (F-03)");
        }
        const value = Number(s?.value);
        if (!Number.isFinite(value)) {
          return this.#refuse("node state sample value must be a finite number (REFUSED)");
        }
        samples.push({
          schemaVersion: "node-state-v1",
          dimension: dim as NodeStateDimension,
          value,
          ...(typeof s?.detail === "string" && s.detail ? { detail: s.detail } : {}),
          sampledAt: this.#now(),
        });
      }
    }

    // ---- 5. the F-S03 identity binding (device identity + occurrence). ----
    const dedupKey = bindAmbientDedupKey(authDeviceId, occurrenceRef, kind);
    // The DEVICE CONTENT digest (attention-equivalence + evidence): the
    // provenance block below must NEVER perturb it.
    const contentDigest = stableDigest(isPlainObject(request.payload) ? request.payload : {});
    const payload: Record<string, unknown> = {
      ...(isPlainObject(request.payload) ? { ...request.payload } : {}),
      // Runtime-stamped provenance evidence (a DATA copy of the authenticated
      // identity — the AUTHORITATIVE origin stays on the event itself).
      ambientProvenance: { ingress: AMBIENT_EMIT_METHOD, deviceId: authDeviceId, occurrenceRef },
      ...(samples.length > 0 ? { nodeStateSamples: samples } : {}),
    };
    // Attention-equivalence identity (EI-12): content-derived — identical
    // content coalesces for ATTENTION but the dedup identity above keeps
    // DISTINCT occurrences distinct.
    const coalescenceKey = "dea-att-" + contentDigest.slice(0, 24);

    // ---- 6. normalization through the FROZEN pipeline ONLY (the origin is
    // derived from the authenticated context; caller text is structurally
    // absent from this input — F-CE-03). ----
    const input: PresenceEventNormalizeInput = {
      kind,
      source: { kind: "device", authDeviceId, authPrincipalId },
      dedupKey,
      coalescenceKey,
      ...(causedBy.length > 0 ? { causedBy } : {}),
      // Runtime-determined (EI-13): a device-originated event is NOT
      // OI-generated.
      oiGenerated: false,
      payload,
      // TS-9 governed routing persisted on the event (non-downgrade).
      governed: true,
    };
    let normalized;
    try {
      normalized = normalizePresenceEventDraft(input);
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err);
      if (/depth/i.test(msg)) {
        return { status: "dropped_over_depth", reason: "F-CE-05: causality depth exceeded the frozen cap — DROPPED fail-closed (never silently truncated): " + msg };
      }
      return this.#refuse("normalization refused (fail closed): " + msg);
    }

    // ---- 7. ingestion through the EXISTING dedup gate (a redelivery is
    // idempotent — NO second wake, NO second mission: F-CE-06). ----
    let appended: { event: PresenceEvent; duplicate: boolean };
    try {
      appended = this.#eventLog.appendChecked(input);
    } catch (err) {
      return this.#refuse("the EXISTING event log refused the append (fail closed): " + String(err instanceof Error ? err.message : err));
    }
    const event = appended.event;
    if (appended.duplicate) {
      this.#audit("device.ambient.deduplicated", {
        deviceId: authDeviceId,
        kind,
        eventId: event.eventId,
        dedupKey: event.dedupKey,
        detail: "F-CE-06: the redelivery maps to the SAME dedupKey — the EXISTING dedup gate suppressed it (no second wake, no second mission)",
      });
      return {
        status: "deduplicated",
        eventId: event.eventId,
        dedupKey: event.dedupKey,
        coalescenceKey: event.coalescenceKey,
        wake: { fed: false, reason: "redelivery: the EXISTING dedup gate suppressed the second wake/mission (F-CE-06)" },
      };
    }

    // ---- 8. node-state sink: the EXISTING bounded §2.10 surface. ----
    for (const sample of samples) {
      if (!this.#recordNodeState) continue;
      try {
        this.#recordNodeState(sample);
      } catch {
        /* observability only — never fatal to the lifecycle */
      }
    }

    // ---- 9. the wake feed — the EXISTING pipeline ONLY (reserve -> BI-4
    // budget -> evaluation PROPOSAL -> commitProposal -> the Control
    // Decision Gate -> commitDecision; ONLY an authorized ACT reserves a
    // launch). The seam DELEGATES — it NEVER re-implements the lifecycle.
    // Emitter is NOT watch owner: the watch is HOST-configured ONLY. ----
    let watchId: string | undefined;
    try {
      watchId = this.#resolveAmbientWatch({ kind, deviceId: authDeviceId, coalescenceKey: event.coalescenceKey });
    } catch {
      watchId = undefined;
    }
    if (!watchId) {
      this.#audit("device.ambient.persisted_no_watch", {
        deviceId: authDeviceId,
        kind,
        eventId: event.eventId,
        detail: "NO host-configured ambient watch — the event is durable EVIDENCE with NO wake (fail closed; the seam NEVER configures a watch)",
      });
      return {
        status: "persisted",
        eventId: event.eventId,
        dedupKey: event.dedupKey,
        coalescenceKey: event.coalescenceKey,
        wake: { fed: false, reason: "no host-configured ambient watch — the event is durable EVIDENCE; NO evaluation is triggered (fail closed)" },
      };
    }
    const wakeRequest: AmbientWakeRequest = {
      schemaVersion: "wake-request-v1",
      wakeRequestId: bindAmbientWakeRequestId(event.eventId, watchId),
      watchId,
      dotSessionId: "ambient-presence",
      eventId: event.eventId,
      coalescenceKey: event.coalescenceKey,
      motivation: "device ambient event " + kind + " from paired device " + authDeviceId + " (occurrence " + occurrenceRef + ")",
      priority: 5,
      evidence: { signalKind: event.kind, textDigest: contentDigest.slice(0, 24), source: "device-ambient:" + authDeviceId },
      // HOST-configured action scope ONLY (AU-4): a device event NEVER
      // self-creates authority; absent/empty => the gate REFUSE_ACT.
      allowedActions: this.#ambientAllowedActions,
      requestedAt: this.#now(),
    };
    let outcome: AmbientWakeRequestOutcome;
    try {
      outcome = await this.#controlPlane.requestWake(wakeRequest);
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err);
      this.#audit("device.ambient.wake_feed_failed", { deviceId: authDeviceId, kind, eventId: event.eventId, watchId, error: msg });
      return {
        status: "persisted",
        eventId: event.eventId,
        dedupKey: event.dedupKey,
        coalescenceKey: event.coalescenceKey,
        wake: { fed: true, watchId, accepted: false, reason: "the EXISTING wake pipeline failed closed: " + msg },
      };
    }
    this.#audit("device.ambient.persisted_wake_fed", {
      deviceId: authDeviceId,
      kind,
      eventId: event.eventId,
      dedupKey: event.dedupKey,
      watchId,
      accepted: outcome.accepted,
      proposalKind: outcome.proposalKind ?? null,
      reason: outcome.reason ?? null,
    });
    // ---- 10. F-BC06 (Tranche F): the INTEGRATED governed completion. ----
    // The wake pipeline above reserved the launch; the seam now drives the
    // SAME wake (the SAME deterministic identity — NO substitute mission)
    // through the plane's verdict consumption + governed launch: the event
    // crosses b003_execution -> outcome_recorded via the SINGLE B-003
    // execution chain. The completion failure is EXPLICIT (audited +
    // reported; NEVER smoothed into the wake feed outcome). The port is
    // the plane's EXISTING primitive (NO second cognitive cycle; the seam
    // stays request-driven — F-N02).
    let completion: AmbientGovernedCompletion | undefined;
    if (outcome.accepted && this.#governedCompletion) {
      try {
        completion = await this.#governedCompletion({
          wakeId: wakeRequest.wakeRequestId,
          eventId: event.eventId,
          watchId,
          sessionId: "ambient-presence",
          message: wakeRequest.motivation,
        });
        this.#audit("device.ambient.governed_completion", {
          deviceId: authDeviceId,
          kind,
          eventId: event.eventId,
          watchId,
          wakeId: wakeRequest.wakeRequestId,
          ok: completion.ok,
          stage: completion.stage ?? null,
          missionId: completion.missionId ?? null,
          reason: completion.reason ?? null,
        });
      } catch (err) {
        // A completion failure is EXPLICIT (fail closed): the wake stays
        // where the pipeline left it; the EI-8 recovery owns it. The
        // refusal is NEVER smoothed into the wake feed outcome.
        completion = {
          ok: false,
          stage: "completion_exception",
          reason: "the governed completion failed: " + String(err instanceof Error ? err.message : err),
        };
        this.#audit("device.ambient.governed_completion_failed", {
          deviceId: authDeviceId,
          kind,
          eventId: event.eventId,
          watchId,
          wakeId: wakeRequest.wakeRequestId,
          error: String(err instanceof Error ? err.message : err),
        });
      }
    }
    return {
      status: "persisted",
      eventId: event.eventId,
      dedupKey: event.dedupKey,
      coalescenceKey: event.coalescenceKey,
      wake: { fed: true, watchId, accepted: outcome.accepted, reason: outcome.reason, ...(outcome.proposalKind !== undefined ? { proposalKind: outcome.proposalKind } : {}) },
      ...(completion ? { completion } : {}),
    };
  }

  /** F-BC04: the TRANSITIVE causal-chain walk — the depth DERIVATION.
   *  Resolves the walked eventId in the EXISTING event log and walks its
   *  causedBy ancestors, deriving the chain depth (causal hops down to
   *  the root) while verifying EVERY hop, fail closed:
   *   - a ref that does NOT resolve to a real persisted event is
   *     UNVERIFIABLE;
   *   - an event outside the authenticated device's OWN chain is
   *     provenance-INCOMPATIBLE;
   *   - a causal CYCLE is REFUSED.
   *  Memoized per request (each event is walked once); cycle detection
   *  is path-based. The walk NEVER assumes depth: a SINGLE direct ref
   *  to a deep event yields its REAL (deep) depth. */
  #deriveCausalDepth(
    eventId: string,
    authDeviceId: string,
    memo: Map<string, number>,
    path: Set<string>,
  ): CausalChainWalkResult {
    const memoized = memo.get(eventId);
    if (memoized !== undefined) return { ok: true, depth: memoized };
    if (path.has(eventId)) return { ok: false, kind: "cycle", atEventId: eventId };
    let ev: PresenceEvent | null = null;
    try {
      ev = this.#eventLog.get(eventId);
    } catch {
      ev = null;
    }
    if (!ev) return { ok: false, kind: "unverifiable", atEventId: eventId };
    if (ev.origin?.deviceId !== authDeviceId) return { ok: false, kind: "foreign", atEventId: eventId };
    path.add(eventId);
    let depth = 0;
    const ancestors = Array.isArray(ev.causedBy) ? ev.causedBy : [];
    for (const anc of ancestors) {
      const ancId = String(anc ?? "");
      if (!ancId) return { ok: false, kind: "unverifiable", atEventId: eventId };
      const sub = this.#deriveCausalDepth(ancId, authDeviceId, memo, path);
      if (!sub.ok) return sub;
      if (sub.depth + 1 > depth) depth = sub.depth + 1;
    }
    path.delete(eventId);
    memo.set(eventId, depth);
    return { ok: true, depth };
  }

  #refuse(reason: string): AmbientEmitResult {
    this.#audit("device.ambient.refused", { reason });
    return { status: "refused", reason };
  }
}