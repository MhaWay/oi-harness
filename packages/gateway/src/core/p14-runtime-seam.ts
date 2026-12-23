/**
 * P14-R01 — Opt-in runtime integration seam (glue layer).
 *
 * PURE helpers that wire the P14 primitives into the governed runtime:
 *  - the trusted ActionSemantics of the ExecutionAdapter (AUTH-07) and the
 *    structured outcome (LOOP-F01) feed the R02 recovery taxonomy;
 *  - the R04 channel-authority gate is evaluated for OI dispatches;
 *  - blocked-dispatch records are serialized/normalized for DURABLE
 *    persistence (the block survives a restart; B-003 reconciliation is
 *    routed through the recorded policy).
 *
 * Every helper is deterministic and side-effect-free. The runtime applies
 * them ONLY when the experimental P14 seam is explicitly wired (absent =>
 * production behaviour is byte-identical to the frozen baseline). The
 * frozen contracts A–F, the AUTH-06 dispatch gate and the uncertain_effect
 * guard are NOT altered: the seam is ADDITIVE and presentation/gating-only.
 */

// R08 (BC06): the operation-identity primitives are REUSED from the durable
// foundation (canonicalize: recursive key-order canonicalisation; stableHash:
// the journal's stable digest) — the P14 registry never invents a second
// hashing/serialisation scheme.
import { canonicalize, stableHash } from "@o-harness/core";
import { classifyRecovery, CONSERVATIVE_SEMANTICS } from "./recovery-taxonomy-p14.ts";
import type {
  EffectEvidence,
  ErrorOrigin,
  OperationSemantics,
  RecoveryClassification,
} from "./recovery-taxonomy-p14.ts";
import { evaluateChannelAction } from "./channel-authority-p14.ts";
import type {
  ChannelActionRequest,
  ChannelBinding,
  ChannelDecision,
  ChannelPolicy,
  PrincipalAssociation,
} from "./channel-authority-p14.ts";
import type { ActionSemantics } from "./loop/types.ts";

/**
 * Map the TRUSTED adapter semantics (AUTH-07) into the R02 OperationSemantics
 * dimension. Unknown/absent => CONSERVATIVE_SEMANTICS (never assumed
 * read-only). `read_only` implies idempotent+observable+known ONLY when the
 * trusted source declared it (the adapter's read_only set is trusted
 * metadata, so the mapping is faithful, not assumed).
 */
export function mapActionSemantics(sem: ActionSemantics | undefined): OperationSemantics {
  if (sem === "read_only") return { readOnly: true, idempotent: true, observable: true, known: true };
  if (sem === "idempotent") return { readOnly: false, idempotent: true, observable: true, known: true };
  if (sem === "non_idempotent") return { readOnly: false, idempotent: false, observable: false, known: true };
  return CONSERVATIVE_SEMANTICS;
}

/**
 * Map a structured failure cause into the R02 origin dimension. ORIGIN IS
 * INFORMATIONAL ONLY (R02/BC02): it NEVER determines the effect state — the
 * classification consumes authoritative evidence and trusted semantics, and
 * the origin merely records WHERE the error came from.
 */
export function mapOrigin(cause: string | undefined): ErrorOrigin {
  const c = String(cause ?? "").toLowerCase();
  if (/transport|timeout|network|econnreset|socket|etimedout/.test(c)) return "transport";
  if (/validation|invalid|unknown_tool|malformed|argument/.test(c)) return "validation";
  if (/authorization|denied|authority|policy/.test(c)) return "authorization";
  return "application";
}

/**
 * Map the adapter's structured outcome effectState (LOOP-F01) into an
 * AUTHORITATIVE (observed) EffectEvidence. "unknown" (and absence) yield NO
 * evidence — the taxonomy then falls back to semantics/indeterminate, which
 * is the conservative posture.
 */
export function mapOutcomeEvidence(effectState: string | undefined): EffectEvidence | undefined {
  if (effectState === "not_applied") {
    return { state: "absent", source: "observed", detail: "adapter outcome: effect not applied" };
  }
  if (effectState === "applied") {
    return { state: "applied", source: "observed", detail: "adapter outcome: effect applied" };
  }
  return undefined; // "unknown" / absent => NO authoritative evidence
}

export interface ClassifyToolFailureInput {
  /** The dispatched tool name (full, device-prefixed). */
  readonly tool: string;
  /** Trusted adapter semantics for the operation (AUTH-07). */
  readonly actionSemantics?: ActionSemantics;
  /** Structured failure cause (LOOP-F01). */
  readonly cause?: string;
  /** Structured outcome effectState (LOOP-F01). */
  readonly effectState?: string;
  /** Seam override: trusted per-tool OperationSemantics (registry metadata). */
  readonly semanticsFor?: (tool: string) => OperationSemantics | undefined;
  /** Seam override: authoritative effect evidence (durable record / B-003). */
  readonly effectEvidenceFor?: (ref: string) => EffectEvidence | undefined;
  /** Reference for evidence lookup (e.g. the dispatch/turn identifier). */
  readonly ref?: string;
}

/**
 * Classify a failed dispatch through the R02 taxonomy. Precedence:
 *  1. seam-provided trusted semantics (registry/device metadata) over the
 *     adapter mapping; the adapter mapping over CONSERVATIVE_SEMANTICS;
 *  2. seam-provided authoritative evidence (durable record / B-003
 *     reconciliation) over the adapter-observed outcome evidence.
 * The origin never drives the effect state. PURE: classification only.
 */
export function classifyToolFailure(input: ClassifyToolFailureInput): RecoveryClassification {
  const semantics =
    input.semanticsFor?.(input.tool) ?? mapActionSemantics(input.actionSemantics);
  const evidence =
    input.effectEvidenceFor?.(input.ref ?? "") ?? mapOutcomeEvidence(input.effectState);
  return classifyRecovery({
    semantics,
    origin: mapOrigin(input.cause),
    ...(evidence ? { effectEvidence: evidence } : {}),
  });
}

// ---------- Durable blocked-dispatch records (replay prevention) ----------

/**
 * A blocked-dispatch record: the operation signature whose effect state is
 * UNRESOLVED and whose policy forbids a new mutation. Persisted through the
 * seam's durable persistence when wired, so the block SURVIVES a restart
 * (the reconstruction re-reads the SAME persistent state; the total dispatch
 * count for the operation stays 1).
 */
export interface P14BlockedRecord {
  /** Canonical operation key (R08): "<missionId>|<principalId>|<tool>|<argsDigest>".
   *  The digest is computed over the CANONICAL serialisation of the args
   *  (recursive key sort; undefined skipped) — semantically equivalent args
   *  serialized in a DIFFERENT property order map to the SAME key. */
  readonly operationKey: string;
  /** Explicit mission identity (R08/BC06): a block NEVER crosses missions. */
  readonly missionId: string;
  /** Explicit principal identity (R08/BC06). */
  readonly principalId: string;
  /** Tool name. */
  readonly tool: string;
  /** Canonical args digest (reused primitives: canonicalize + stableHash). */
  readonly argsDigest: string;
  /** The R02 policy that blocked the replay (observe|reconcile|block). */
  readonly policy: string;
  /** The unresolved effect state (absent|applied|partial|indeterminate). */
  readonly effectState: string;
  /** The classification reason (sanitized, governance language). */
  readonly reason: string;
  /** ISO timestamp of the block. */
  readonly blockedAt: string;
}

/**
 * R08 (BC06): the canonical operation identity. REUSES the existing durable
 * primitives — canonicalize (recursive key-order canonicalisation) +
 * stableHash (the journal's stable digest) — so the auxiliary P14 registry
 * identifies the SAME operation across restarts even when semantically
 * equivalent args are serialized in different property order, and so the
 * mission and principal identities are EXPLICIT (a block never crosses a
 * mission or principal boundary).
 *
 * This is an AUXILIARY INDEX ONLY: the authoritative source of an operation's
 * state remains the operation journal (B-003). When the durable boundary is
 * wired, the journal's own dispatch-time refusals (already_registered /
 * unresolved_effect_blocks_dispatch / continuation gate) stand independently
 * of this registry; the registry never replaces them and is never the sole
 * source of an effect decision.
 */
export function canonicalOperationIdentity(input: {
  missionId?: string;
  principalId?: string;
  tool: string;
  args?: unknown;
}): { operationKey: string; argsDigest: string } {
  const argsDigest = stableHash(canonicalize(input.args ?? null));
  const missionId =
    typeof input.missionId === "string" && input.missionId.length > 0 ? input.missionId : "unbound";
  const principalId =
    typeof input.principalId === "string" && input.principalId.length > 0 ? input.principalId : "unbound";
  return {
    operationKey: missionId + "|" + principalId + "|" + input.tool + "|" + argsDigest,
    argsDigest,
  };
}

/** Serialized shape of the durable blocked-record store (versioned). */
export function serializeBlockedRecords(records: Iterable<P14BlockedRecord>): unknown {
  return { version: 2, blocked: [...records].map((r) => ({ ...r })) };
}

/**
 * Normalize a persisted state into the in-memory blocked-record map.
 * Malformed/absent states normalize to an EMPTY map — an unreadable
 * persistence NEVER fabricates blocks and NEVER silently grants a replay
 * beyond what the runtime's own gates allow (the AUTH-06 gate and the
 * uncertain_effect guard stand independently).
 */
export function normalizeBlockedRecords(state: unknown): Map<string, P14BlockedRecord> {
  const out = new Map<string, P14BlockedRecord>();
  if (state && typeof state === "object" && Array.isArray((state as { blocked?: unknown }).blocked)) {
    for (const r of (state as { blocked: unknown[] }).blocked) {
      if (!r || typeof r !== "object") continue;
      const rec = r as Record<string, unknown>;
      if (typeof rec.operationKey === "string" && (rec.operationKey as string).length > 0) {
        // v2 record — EXPLICIT mission/principal/operation identity.
        out.set(rec.operationKey, {
          operationKey: rec.operationKey,
          missionId: String(rec.missionId ?? "unbound"),
          principalId: String(rec.principalId ?? "unbound"),
          tool: String(rec.tool ?? ""),
          argsDigest: String(rec.argsDigest ?? ""),
          policy: String(rec.policy ?? "observe"),
          effectState: String(rec.effectState ?? "indeterminate"),
          reason: String(rec.reason ?? ""),
          blockedAt: String(rec.blockedAt ?? ""),
        });
      } else if (typeof rec.sig === "string" && (rec.sig as string).length > 0) {
        // v1 LEGACY record (pre-R08): "<tool>|<raw-args-json>". It stays
        // READABLE (fail-visible, never fail-blind) but it LACKS the explicit
        // mission/principal identity and its args serialization is NOT
        // canonical — the key is preserved verbatim and the journal remains
        // the authoritative source of the operation's effect state.
        out.set(rec.sig, {
          operationKey: rec.sig,
          missionId: "unbound-legacy",
          principalId: "unbound-legacy",
          tool: String(rec.sig.split("|")[0] ?? ""),
          argsDigest: "",
          policy: String(rec.policy ?? "observe"),
          effectState: String(rec.effectState ?? "indeterminate"),
          reason: String(rec.reason ?? ""),
          blockedAt: String(rec.blockedAt ?? ""),
        });
      }
    }
  }
  return out;
}

// ---------- Channel-authority gating wrapper ----------

/**
 * Evaluate the R04 channel-authority gate for an OI dispatch. The gate is
 * ADDITIVE: it never relaxes the AUTH-06 dispatch gate (which rechecks the
 * live authorization at dispatch time regardless). Fail-closed: an absent /
 * unreadable policy refuses EXPLICITLY (policy_unavailable); privileged
 * actions require an explicit applicable policy; groups must be explicitly
 * authorized. PURE: evaluation only.
 */
export function gateChannelDispatch(
  input: {
    readonly binding: ChannelBinding;
    readonly action: string;
    readonly recipients?: readonly string[];
    readonly device?: string;
    readonly memoryNamespace?: string;
    readonly memoryWrite?: boolean;
    /** R09 (BC07): the TRUSTED action contract (capability registry). */
    readonly actionContract?: {
      readonly requiresRecipient?: boolean;
      readonly actionClass?: "communication" | "memory_read" | "memory_write" | "other";
    };
  },
  policy: ChannelPolicy | undefined,
  associations?: readonly PrincipalAssociation[],
): ChannelDecision {
  const req: ChannelActionRequest = {
    binding: input.binding,
    action: input.action,
    ...(input.recipients ? { recipients: input.recipients } : {}),
    ...(input.device ? { device: input.device } : {}),
    ...(input.memoryNamespace ? { memoryNamespace: input.memoryNamespace } : {}),
    ...(input.memoryWrite !== undefined ? { memoryWrite: input.memoryWrite } : {}),
    ...(input.actionContract ? { actionContract: input.actionContract } : {}),
  };
  return evaluateChannelAction(req, policy, associations);
}