// WC06 — Governed configuration apply: preview, consent, persistence.
//
// Reuses the P17 disciplines (side-effect-free preview identity, CAS version
// check, authority re-review at apply time) for the configuration domain. NO
// second implementation: canonicalHash is reused from p17-admin-store, the
// authority ceiling from config-tools (WC05). The persistence seam is
// INJECTED — the real config-store wiring is a later integration concern, and
// an ABSENT seam makes the apply preview-only (fail-closed: it never persists
// without an explicit seam).
//
// Flow: propose (WC05) -> previewGovernedApply (side-effect-free) -> user
// consent -> confirmAndApply (authority re-review -> independent identity
// recomputation -> CAS -> persist -> verify). A completed configuration is
// reported ONLY after the persisted state is read back and verified.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import { canonicalHash } from "./p17-admin-store.ts";
import {
  computeAuthorityCeiling,
  type ConfigOp,
  type AuthorityCeilingInput,
  type ConfigProposal,
} from "./config-tools.ts";

/** Module version. */
export const WC06_VERSION = 1;

/** The current configuration state (versioned for the CAS). The apply always
 *  re-reads this — it NEVER trusts the preview's snapshot. */
export interface ConfigState {
  version: number;
  appliedOps: ConfigOp[]; // the operations currently in effect
}

/** The persistence seam: applies operations to the config store under CAS.
 *  ABSENT => preview-only (fail-closed). This module never writes to disk
 *  itself; the integration injects the real store. */
export type PersistFn = (
  ops: readonly ConfigOp[],
  expectedVersion: number,
) => { ok: true; version: number } | { ok: false; code: string; reason: string };

/** The context the governed apply operates over. */
export interface ConfigApplyContext {
  /** Read the current authoritative configuration state. */
  readState: () => ConfigState;
  /** The authority ceiling inputs (re-evaluated at apply time). */
  ceiling: AuthorityCeilingInput;
  /** The persistence seam (ABSENT => preview-only, fail-closed). */
  persist?: PersistFn;
  /** UI-BC05 (REV-G-001-94): the REAL local-device capability list. The
   *  folder-authorization preview lists ONLY faculties this installation
   *  actually supports and enforces (fail-closed when ABSENT). */
  localCapabilities?: () => string[];
}

/** The governed preview token (mirrors the P17 previewId + expectedVersion). */
export interface GovernedPreview {
  previewId: string;
  identityHash: string; // canonical hash of (ops + ceiling + version)
  expectedVersion: number; // the CAS handle
  effects: string[]; // what the proposal would change
  wouldDeny: Array<{ op: ConfigOp; code: string; reason: string }>; // refused at apply time
}

export type PreviewOutcome =
  | { ok: true; preview: GovernedPreview }
  | { ok: false; code: string; reason: string };

export type ApplyOutcome =
  | { ok: true; state: ConfigState; verified: true }
  | { ok: false; code: string; reason: string };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Stable user-facing effects description (the same wording family as the
 *  WC05 preview). Pure; no side effects. */
function describeEffects(ops: readonly ConfigOp[]): string[] {
  const effects: string[] = [];
  for (const op of ops) {
    if (op.kind === "enable_capability") effects.push(`Abilita la funzionalità: ${op.target}.`);
    else if (op.kind === "disable_capability") effects.push(`Disabilita la funzionalità: ${op.target}.`);
    else if (op.kind === "select_model") effects.push(`Seleziona il modello: ${op.target}.`);
    else if (op.kind === "set_working_directory") effects.push(`Imposta la cartella di lavoro: ${op.target}.`);
    if (op.requiresConsent === true) effects.push("Richiede conferma esplicita prima dell'applicazione.");
  }
  if (effects.length === 0) effects.push("Nessuna modifica consentita: tutte le operazioni richieste sono state rifiutate.");
  return effects;
}

/** The canonical preview identity (ops + ceiling + version). Sets are
 *  serialised to sorted arrays so the hash is deterministic and stable. This
 *  is the P17 BC02 identity: the apply recomputes it INDEPENDENTLY. */
function computeIdentity(ctx: ConfigApplyContext, ops: readonly ConfigOp[], version: number): string {
  const opsSnapshot = ops.map((op) => ({
    kind: op.kind,
    target: op.target,
    requiresPermissions: op.requiresPermissions ? [...op.requiresPermissions].sort() : undefined,
    requiresConsent: op.requiresConsent === true,
  }));
  const ceilingSnapshot = {
    operatorAuthorityKinds: [...ctx.ceiling.operatorAuthorityKinds].sort(),
    grantedPermissions: [...ctx.ceiling.grantedPermissions].sort(),
    sessionAllowedKinds: [...ctx.ceiling.sessionAllowedKinds].sort(),
  };
  return canonicalHash({ ops: opsSnapshot, ceiling: ceilingSnapshot, version });
}

// ---------------------------------------------------------------------------
// The governed preview (side-effect-free — P17 R02 discipline)
// ---------------------------------------------------------------------------

/** ZERO mutations: reads the state, computes the identity and the would-be
 *  denials, writes nothing. A corrupt/unreadable state fails closed. */
export function previewGovernedApply(
  ctx: ConfigApplyContext,
  proposal: ConfigProposal,
): PreviewOutcome {
  let state: ConfigState;
  try {
    state = ctx.readState();
  } catch (err) {
    return { ok: false, code: "state_unreadable", reason: String(err instanceof Error ? err.message : err) };
  }
  const decision = computeAuthorityCeiling(proposal.ops, ctx.ceiling);
  const identityHash = computeIdentity(ctx, proposal.ops, state.version);
  const preview: Record<string, unknown> = {
    previewId: `wc06-preview-${identityHash.slice(0, 16)}`,
    identityHash,
    expectedVersion: state.version,
    effects: describeEffects(proposal.ops),
    wouldDeny: decision.denied.map((d) => ({ op: d.op, code: d.code, reason: d.reason })),
  };
  // UI-BC05: the folder-authorization preview carries ONLY the faculties this
  // installation really supports and enforces (scoped fs read/write). Absent
  // capability list or missing faculty => NO line (fail-closed, never
  // fabricated).
  if (proposal.ops.some((o) => o.kind === "set_working_directory")) {
    const caps = ctx.localCapabilities ? ctx.localCapabilities() : [];
    const faculties: Array<{ id: string; verified: boolean }> = [];
    if (caps.includes("fs.read")) faculties.push({ id: "read", verified: true });
    if (caps.includes("fs.write")) faculties.push({ id: "write", verified: true });
    if (faculties.length > 0) preview.faculties = faculties;
  }
  return { ok: true, preview };
}

// ---------------------------------------------------------------------------
// The governed apply (P17 R03 discipline)
// ---------------------------------------------------------------------------

/** authority re-review -> independent identity recomputation -> CAS ->
 *  persist -> verify. Every refusal is explicit; `verified` is returned ONLY
 *  after the persisted state is read back and matches the apply result. */
export function confirmAndApply(
  ctx: ConfigApplyContext,
  proposal: ConfigProposal,
  preview: GovernedPreview,
): ApplyOutcome {
  // 1. Authority re-review (the ceiling may have changed since the preview).
  const decision = computeAuthorityCeiling(proposal.ops, ctx.ceiling);
  if (decision.denied.length > 0) {
    return { ok: false, code: "authority_lost", reason: `autorità rivalutata: ${decision.denied[0].reason}` };
  }
  // 2. Independent identity recomputation + CAS (P17 BC02 / store CAS). A
  //    changed ceiling, version or ops => the preview is stale => a NEW
  //    evaluation is required (never a blind apply).
  let state: ConfigState;
  try {
    state = ctx.readState();
  } catch (err) {
    return { ok: false, code: "state_unreadable", reason: String(err instanceof Error ? err.message : err) };
  }
  const recomputed = computeIdentity(ctx, proposal.ops, state.version);
  if (recomputed !== preview.identityHash || state.version !== preview.expectedVersion) {
    return {
      ok: false,
      code: "preview_stale",
      reason: "la preview non coincide più con lo stato corrente; è richiesta una nuova valutazione.",
    };
  }
  // 3. Persist through the seam. ABSENT => fail-closed (never persist implicitly).
  if (!ctx.persist) {
    return {
      ok: false,
      code: "no_persistence",
      reason: "nessun percorso di persistenza disponibile; la configurazione non è stata applicata.",
    };
  }
  const result = ctx.persist(proposal.ops, state.version);
  if (!result.ok) {
    return { ok: false, code: result.code, reason: result.reason };
  }
  // 4. Verify: read back the persisted state. "Configurazione completata" is
  //    reported ONLY after the real state is verified.
  const verified = ctx.readState();
  if (verified.version !== result.version) {
    return { ok: false, code: "verify_failed", reason: "lo stato persistito non coincide con il risultato dell'applicazione." };
  }
  return { ok: true, state: verified, verified: true };
}
