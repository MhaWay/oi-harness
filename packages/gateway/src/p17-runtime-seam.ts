// ============================================================================
// p17-runtime-seam.ts — P17-R06 (REV-G-001-63, tranche 6) — the POLICY ->
// RUNTIME INTEGRATION SEAM (P17-BC07).
//
// OBJECTIVE: a policy saved through P17 administration becomes the ACTUAL
// authority consumed by the NORMAL governed ChatRuntime path — NOT a parallel
// administrative registry. This module is the ADDITIVE, OPT-IN bridge:
//
//   - the governed dispatch path (chat.ts #runOiCognitiveLoop act()) already
//     evaluates the channel seam's policy through the FROZEN
//     evaluateChannelAction via gateChannelDispatch, and the AUTH-06
//     dispatch gate (createDispatchGate over the EXISTING GrantsStore)
//     stands UNCHANGED in front of it;
//   - this seam supplies that channel policy as a LIVE view of the SAME
//     authoritative P17 state the administration service writes through the
//     CAS (the versioned document under <dataDir>/p17/admin-policy.json):
//     EVERY dispatch re-reads the authoritative file through a FRESH
//     P17AdminPolicyStore load (the full store discipline: the content hash
//     is re-verified; a corrupt / unreadable state => the view resolves to
//     ABSENT => the frozen fail-closed refusal — absence NEVER degrades to
//     allow);
//   - an EXPIRED temporary concession (BC05) resolves to ABSENT as well:
//     the refusal is re-derived from the DURABLE record after a restart.
//
// SEAM PATTERN (the P14/P15/R15-R23 discipline):
//   - OPT-IN: the module is imported by NOTHING in the production stack
//     (the gateway wires no experimentalP14 channel seam; grep-verified).
//     ABSENT => the governed baseline is byte-identical (the runtime never
//     consults this module).
//   - PRESENT => additive (the channel gate the governed path ALREADY
//     evaluates simply now consumes the P17-saved policy), reversible
//     (removing the wiring restores the baseline), fail-closed (an absent /
//     unreadable / expired state => an EXPLICIT refusal, never an allow).
//
// NO second IAM / NO new effect kernel: derivePrincipal (FROZEN), the
// frozen channel-authority evaluation (consumed by the EXISTING governed
// dispatch path), createDispatchGate AUTH-06 + the GrantsStore (untouched)
// and the P17AdminPolicyStore (the authoritative state) are REUSED.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
// ============================================================================

import { derivePrincipal } from "./core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy, PrincipalAssociation } from "./core/channel-authority-p14.ts";
import { P17AdminPolicyStore } from "./p17-admin-store.ts";
import type { P17PolicyDocument } from "./p17-admin-store.ts";

// ============================================================================
// The live document reader (the authoritative state, re-read on EVERY call)
// ============================================================================

/** The LIVE document reader over a gateway dataDir: EVERY read constructs a
 *  FRESH P17AdminPolicyStore — the FULL load discipline applies (the content
 *  hash is re-verified against the entries; a truncated / altered / corrupt
 *  file THROWS => the caller fails closed). The reader NEVER caches: the
 *  administration service's CAS write is observed by the governed path at
 *  the NEXT dispatch (a revocation between turns is honoured — the same
 *  live-read discipline as AUTH-06 and the P15-A memory gate). */
export function p17LiveDocumentReader(dataDir: string): () => P17PolicyDocument {
  return () => new P17AdminPolicyStore({ dataDir }).read();
}

// ============================================================================
// The resolution (the SAME record semantics as the administration service)
// ============================================================================

/** The observational resolution state (witness evidence: WHY the view
 *  resolved to a policy or to ABSENT). */
export const P17_SEAM_RESOLUTION_STATES = [
  "policy",
  "no_record",
  "expired",
  "no_policy_field",
  "store_unreadable",
] as const;
export type P17SeamResolutionState = (typeof P17_SEAM_RESOLUTION_STATES)[number];

export interface P17SeamResolution {
  readonly state: P17SeamResolutionState;
  readonly principalId: string;
  /** The resolved policy (ABSENT => the frozen fail-closed refusal path). */
  readonly policy: ChannelPolicy | undefined;
  /** The document version the resolution observed (observational — the
   *  witness correlates it with the administration apply/revoke result). */
  readonly version: number;
}

/** Resolve the CURRENT authoritative policy for a host-verified binding over
 *  the LIVE document reader. The SAME record semantics as the administration
 *  service's effective-authority classification: the EXPLICIT per-principal
 *  record is the policy source; an ABSENT record / an ABSENT policy field /
 *  an EXPIRED concession / an UNREADABLE store ALL resolve to ABSENT (the
 *  frozen evaluateChannelAction then refuses EXPLICITLY — fail closed). */
export function p17GovernedResolution(
  readDocument: () => P17PolicyDocument,
  binding: ChannelBinding,
  now: () => number = () => Date.now(),
): P17SeamResolution {
  const principalId = derivePrincipal(binding);
  let doc: P17PolicyDocument;
  try {
    doc = readDocument();
  } catch {
    // UNREADABLE / CORRUPT authoritative state => ABSENT (fail closed; the
    // governed path refuses EXPLICITLY — never a silent allow).
    return { state: "store_unreadable", principalId, policy: undefined, version: -1 };
  }
  const record = P17AdminPolicyStore.findByPrincipal(doc, principalId);
  if (record === undefined) {
    return { state: "no_record", principalId, policy: undefined, version: doc.version };
  }
  // BC05: an EXPIRED temporary concession is NEVER active — the refusal is
  // re-derived from the DURABLE record (a restart re-derives it).
  if (!P17AdminPolicyStore.isActive(record, now())) {
    return { state: "expired", principalId, policy: undefined, version: doc.version };
  }
  if (record.policy === undefined) {
    return { state: "no_policy_field", principalId, policy: undefined, version: doc.version };
  }
  return { state: "policy", principalId, policy: record.policy, version: doc.version };
}

/** The CURRENT authoritative policy for a binding (the convenience view the
 *  seam's live `policy` getter consumes). ABSENT => the frozen fail-closed
 *  refusal (policy_unavailable) — absence NEVER degrades to allow. */
export function p17GovernedPolicyFor(
  readDocument: () => P17PolicyDocument,
  binding: ChannelBinding,
  now?: () => number,
): ChannelPolicy | undefined {
  return p17GovernedResolution(readDocument, binding, now).policy;
}

// ============================================================================
// The governed channel seam (the wiring the governed path ALREADY consumes)
// ============================================================================

/** The trusted action contracts (the SAME shape the governed path's channel
 *  seam consumes — host-provided, NEVER message-derived). */
export interface P17SeamActionContract {
  readonly requiresRecipient?: boolean;
  readonly actionClass?: "communication" | "memory_read" | "memory_write" | "other";
  readonly memoryNamespace?: string;
}

export interface P17RuntimeSeamOptions {
  /** The LIVE document reader (p17LiveDocumentReader over the administration
   *  gateway's dataDir — the SAME authoritative state the administration
   *  service writes through the CAS). */
  readonly readDocument: () => P17PolicyDocument;
  /** The host-verified binding of the governed interlocutor (the channel
   *  adapter builds it from transport/authentication metadata — NEVER from
   *  message content). */
  readonly binding: ChannelBinding;
  /** Explicit host-verified principal associations (frozen vocabulary). */
  readonly associations?: readonly PrincipalAssociation[];
  /** The trusted action contracts (capability registry) — optional. */
  readonly actionContracts?: Readonly<Record<string, P17SeamActionContract>>;
  /** The session's durable memory namespace — optional (ABSENT => the
   *  governed memory acquisition stays fail-closed: ZERO acquisition). */
  readonly memoryNamespace?: string;
  /** The governed memory-read action gate (R20 discipline) — optional. */
  readonly memoryReadAction?: string;
}

/** The governed channel seam (structurally the shape the governed dispatch
 *  path consumes): the `policy` field is a LIVE getter — EVERY dispatch
 *  re-resolves the authoritative P17 state (a grant / a revocation between
 *  turns is honoured at the NEXT dispatch, never cached). */
export interface P17GovernedChannelSeam {
  readonly binding: ChannelBinding;
  readonly policy: ChannelPolicy | undefined;
  readonly associations?: readonly PrincipalAssociation[];
  readonly actionContracts?: Readonly<Record<string, P17SeamActionContract>>;
  readonly memoryNamespace?: string;
  readonly memoryAuthority?: { readonly readAction: string };
}

/** Build the governed channel seam over the P17 authoritative state.
 *  OPT-IN: the production gateway wires NO experimentalP14 channel seam —
 *  ABSENT wiring => the governed baseline is byte-identical. */
export function p17GovernedChannelSeam(opts: P17RuntimeSeamOptions): P17GovernedChannelSeam {
  const seam: {
    binding: ChannelBinding;
    associations?: readonly PrincipalAssociation[];
    actionContracts?: Readonly<Record<string, P17SeamActionContract>>;
    memoryNamespace?: string;
    memoryAuthority?: { readAction: string };
    get policy(): ChannelPolicy | undefined;
  } = {
    binding: opts.binding,
    ...(opts.associations !== undefined ? { associations: opts.associations } : {}),
    ...(opts.actionContracts !== undefined ? { actionContracts: opts.actionContracts } : {}),
    ...(opts.memoryNamespace !== undefined ? { memoryNamespace: opts.memoryNamespace } : {}),
    ...(opts.memoryReadAction !== undefined ? { memoryAuthority: { readAction: opts.memoryReadAction } } : {}),
    get policy(): ChannelPolicy | undefined {
      // LIVE: re-resolved at EVERY evaluation (no cache — the same
      // discipline as AUTH-06 and the P15-A memory gate).
      return p17GovernedPolicyFor(opts.readDocument, opts.binding);
    },
  };
  return seam;
}
