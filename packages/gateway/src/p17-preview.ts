// ============================================================================
// p17-preview.ts — P17-R02 (REV-G-001-62) — the SIDE-EFFECT-FREE PREVIEW.
//
// The preview is the component the WebUI editor (R04) calls BEFORE the
// confirmation: it simulates a COMPLETE modification observing ZERO
// persistent mutations + ZERO external effects.
//
// DESIGN (BC03 — the effective authority is the WHOLE composition):
//   - the BEFORE state of every representative operation is evaluated over
//     the LIVE authoritative state (the store re-read + the host resolver +
//     the device availability + the AUTH-06 dispatch gate);
//   - the AFTER state is evaluated over an ISOLATED SIMULATED document
//     (the deterministic next-entries computation of the proposal — the
//     SAME function the apply CAS path uses), NEVER over the live store;
//   - both sides reuse the ONE effective-authority classifier
//     (evaluateChannelAction + the expiry + the device availability + the
//     approval flag + the AUTH-06 recheck) — ONE component is NEVER enough;
//   - the FIVE states are distinguished (granted / denied /
//     approval_necessary / authorized_but_unavailable / not_verifiable) and
//     the frozen denial codes are carried VERBATIM.
//
// ZERO MUTATIONS (by construction + observed): the module NEVER calls the
// store apply, NEVER writes the audit sink, NEVER pushes an invalidation
// event, NEVER touches grants / bindings / associations / the device view.
// The R02 witnesses prove it at the enforcement boundary (effect counters,
// disk bytes, mutation observer).
//
// BC02 (the preview identity): the identity components are produced by the
// administration service's OWN preview() recomputation — the SAME identity
// the apply verifies independently. A stale / altered / superseded preview
// => refusal at apply time (a NEW evaluation is required).
//
// NO second IAM / execution kernel / cognitive runtime / message broker /
// PairingStore. FROZEN primitives (derivePrincipal / evaluateChannelAction)
// are REUSED read-only. Node --experimental-strip-types: NO enums, NO
// namespaces, NO constructor parameter properties.
// ============================================================================

import { derivePrincipal } from "./core/channel-authority-p14.ts";
import type { ChannelBinding } from "./core/channel-authority-p14.ts";
import { canonicalHash } from "./p17-admin-store.ts";
import type { P17PolicyDocument } from "./p17-admin-store.ts";
import type {
  P17AdministrationService,
  P17EffectiveAuthority,
  P17PreviewIdentity,
  P17Proposal,
} from "./p17-administration.ts";

// ============================================================================
// The representative operation set (the preview's unit of observation)
// ============================================================================

/** The default representative actions the preview evaluates per binding
 *  (the ABSENT-operations default; an explicit operations list overrides). */
export const P17_DEFAULT_PREVIEW_ACTIONS: readonly string[] = ["chat", "reply", "administration"];

/** ONE representative operation (a binding + an action; the optional
 *  recipients / device / toolDimension dimensions ride the SAME shape the
 *  effective-authority classifier consumes). */
export interface P17PreviewOperation {
  readonly binding: ChannelBinding;
  readonly action: string;
  readonly recipients?: readonly string[];
  readonly device?: string;
  readonly toolDimension?: { readonly deviceId: string; readonly tool: string };
}

/** ONE row of the before/after table (Operazione / Prima / Dopo). */
export interface P17PreviewRow {
  /** The stable operation label (the canonical principal + the action). */
  readonly operation: string;
  /** PRIMA — the effective authority over the LIVE state. */
  readonly before: P17EffectiveAuthority;
  /** DOPO — the effective authority over the ISOLATED simulated document. */
  readonly after: P17EffectiveAuthority;
}

/** The complete simulated modification (the preview result). */
export interface P17PreviewChange {
  /** The preview handle (the apply verifies it by independent
   *  recomputation — BC02). */
  readonly previewId: string;
  /** The preview identity (the verifiable association of the proposal with
   *  the relevant dependencies — BC02). */
  readonly identity: P17PreviewIdentity;
  /** The store version the preview was taken at (the CAS handle). */
  readonly expectedVersion: number;
  /** The version the simulated document WOULD carry (observational — the
   *  apply CAS assigns the REAL one). */
  readonly simulatedVersion: number;
  /** The proposal passed the validation (BC04 owner protections). */
  readonly valid: true;
  /** The before/after table (Operazione / Prima / Dopo). */
  readonly rows: readonly P17PreviewRow[];
}

export type P17PreviewOutcome =
  | { readonly ok: true; readonly value: P17PreviewChange }
  | { readonly ok: false; readonly code: string; readonly reason: string };

// ============================================================================
// The preview engine
// ============================================================================

/** The stable operation label (the canonical principal + the action —
 *  derivePrincipal is the FROZEN canonicalization; NEVER message-derived). */
export function previewOperationLabel(binding: ChannelBinding, action: string): string {
  return derivePrincipal(binding) + " @ " + action;
}

/** The default representative operations: EVERY host-verified binding x the
 *  default action set (the ABSENT-operations default of the RPC). */
export function defaultPreviewOperations(
  bindings: readonly ChannelBinding[],
  actions: readonly string[] = P17_DEFAULT_PREVIEW_ACTIONS,
): P17PreviewOperation[] {
  const out: P17PreviewOperation[] = [];
  for (const binding of bindings) {
    for (const action of actions) {
      out.push({ binding, action });
    }
  }
  return out;
}

export interface P17PreviewChangeInput {
  readonly service: P17AdministrationService;
  readonly proposal: P17Proposal;
  readonly operator: string;
  /** The host-verified bindings the default operation set iterates (the
   *  ABSENT-operations default). */
  readonly bindings: readonly ChannelBinding[];
  /** The explicit representative operations (ABSENT => the default set). */
  readonly operations?: readonly P17PreviewOperation[];
}

/** The side-effect-free preview (R02). ZERO persistent mutations + ZERO
 *  external effects by construction: the store is READ (never applied), the
 *  audit sink is NEVER touched, NO invalidation is pushed, the grants /
 *  bindings / associations / device views are READ-ONLY observations.
 *
 *  BC01-shaped order on the preview surface: operator auth -> validate the
 *  proposal (BC04) -> acquire the current authoritative state -> build the
 *  isolated simulation -> the identity (BC02). Every refusal is EXPLICIT. */
export function previewChange(input: P17PreviewChangeInput): P17PreviewOutcome {
  const { service, proposal, operator } = input;

  // 1. Operator auth (the SAME gate field, re-resolved host-side).
  const auth = service.authorizeOperator(operator);
  if (!auth.ok) return { ok: false, code: auth.code, reason: auth.reason };

  // 3. Acquire the current authoritative state (the store re-read; a
  //    corrupt store fails closed — the preview NEVER substitutes state).
  let doc: P17PolicyDocument;
  try {
    doc = service.currentDocument();
  } catch (err) {
    return { ok: false, code: "store_corrupt", reason: String(err instanceof Error ? err.message : err) };
  }

  // 2. Validate the proposal (BC04 owner protections — the SAME validation
  //    the apply runs; an invalid proposal is refused HERE with its SPECIFIC
  //    code, never silently simulated as applicable).
  const validated = service.validateProposal(proposal, operator, doc);
  if (!validated.ok) return { ok: false, code: validated.code, reason: validated.reason };

  // The preview identity (BC02): the service's OWN recomputation — the
  // identity the apply verifies INDEPENDENTLY at apply time.
  const pv = service.preview(proposal, operator);
  if (!pv.ok) return { ok: false, code: pv.code, reason: pv.reason };

  // The ISOLATED simulated document (the AFTER state rides it — NEVER the
  // live store). The next-entries computation is the SAME deterministic
  // function the apply CAS path uses; the simulated version / content hash
  // are observational (the apply CAS assigns the REAL ones).
  const nextEntries = service.computeNextEntries(doc, proposal);
  const simulatedDoc: P17PolicyDocument = {
    version: doc.version + 1,
    contentHash: canonicalHash(nextEntries),
    entries: nextEntries,
    updatedAt: doc.updatedAt,
    updatedBy: operator,
  };

  // The before/after table: EVERY representative operation, BEFORE over the
  // LIVE state, DOPO over the ISOLATED simulation (BC03: the FIVE states,
  // the frozen denial codes carried verbatim).
  const operations = input.operations ?? defaultPreviewOperations(input.bindings);
  const rows: P17PreviewRow[] = [];
  for (const op of operations) {
    const before = service.effectiveAuthority({
      binding: op.binding,
      action: op.action,
      ...(op.recipients !== undefined ? { recipients: op.recipients } : {}),
      ...(op.device !== undefined ? { device: op.device } : {}),
      ...(op.toolDimension !== undefined ? { toolDimension: op.toolDimension } : {}),
    });
    const after = service.effectiveAuthority({
      binding: op.binding,
      action: op.action,
      ...(op.recipients !== undefined ? { recipients: op.recipients } : {}),
      ...(op.device !== undefined ? { device: op.device } : {}),
      ...(op.toolDimension !== undefined ? { toolDimension: op.toolDimension } : {}),
    }, { doc: simulatedDoc });
    rows.push({ operation: previewOperationLabel(op.binding, op.action), before, after });
  }

  return {
    ok: true,
    value: {
      previewId: pv.value.previewId,
      identity: pv.value.identity,
      expectedVersion: doc.version,
      simulatedVersion: simulatedDoc.version,
      valid: true,
      rows,
    },
  };
}
