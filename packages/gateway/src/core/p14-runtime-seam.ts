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
  /** Operation signature: "<tool>|<canonical-args-json>". */
  readonly sig: string;
  /** The R02 policy that blocked the replay (observe|reconcile|block). */
  readonly policy: string;
  /** The unresolved effect state (absent|applied|partial|indeterminate). */
  readonly effectState: string;
  /** The classification reason (sanitized, governance language). */
  readonly reason: string;
  /** ISO timestamp of the block. */
  readonly blockedAt: string;
}

/** Serialized shape of the durable blocked-record store (versioned). */
export function serializeBlockedRecords(records: Iterable<P14BlockedRecord>): unknown {
  return { version: 1, blocked: [...records].map((r) => ({ ...r })) };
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
      if (r && typeof r === "object" && typeof (r as { sig?: unknown }).sig === "string") {
        const rec = r as Record<string, unknown>;
        out.set(rec.sig as string, {
          sig: rec.sig as string,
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
  };
  return evaluateChannelAction(req, policy, associations);
}