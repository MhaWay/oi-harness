// WC05 — Governed configuration tools and the authority ceiling (ALPHA-WC05).
//
// The model guides the interaction; the backend keeps the authority. Every
// configuration change the wizard proposes goes through a CLOSED set of
// operations, an authority ceiling, and a proposal that is NEVER applied here —
// application happens only through the governed path after explicit user
// confirmation (WC06). There is deliberately NO generic set_setting and NO new
// IAM: the existing AUTH-06 dispatch gate and grants remain fundamental, and
// this module only adds an explicit restriction on the KIND of operations the
// configuration session may perform (REV-G-001-81 ALPHA-WC02).
//
// Authority ceiling = intersection of:
//   (1) the operator's current authority,
//   (2) permissions already granted,
//   (3) the operations the configuration session is allowed,
//   (4) the explicitly requested operation, ± any required consent.
// Fail-closed: an operation that is not explicitly allowed in every source is
// denied. The hard-forbidden kinds below can never be requested, regardless of
// the other sources.
//
// Seam: this module is standalone and additive. The read-only tools reuse the
// WC01 capability registry; nothing here touches the Gateway baseline.

import {
  describeCapability,
  checkAvailability,
  getSetupStatus,
  type CapabilityRegistry,
} from "./capability-registry.ts";

/** Module version. */
export const WC05_VERSION = 1;

/** The CLOSED set of configuration operation kinds the session may propose.
 *  A generic "set any internal config key" operation deliberately does not
 *  exist (REV-G-001-81: EVITARE un set_setting generico). */
export type ConfigOpKind =
  | "enable_capability"
  | "disable_capability"
  | "select_model"
  | "set_working_directory";

/** Operation kinds the configuration session can NEVER perform, no matter what
 *  the other authority sources say (REV-G-001-81 ALPHA-WC02 forbidden list). */
export const FORBIDDEN_OP_KINDS: readonly string[] = [
  "shell",
  "read_credentials",
  "elevate_owner",
  "modify_session_restrictions",
  "disable_audit",
  "grant_admin_permission",
  "install_software",
  "pair_device",
];

/** A single proposed configuration operation. */
export interface ConfigOp {
  kind: ConfigOpKind;
  target: string; // capability id / model id / directory path
  requiresPermissions?: string[]; // permission ids that must already be granted
  requiresConsent?: boolean; // explicit user consent needed before any apply
}

/** The authority sources intersected to compute the ceiling. */
export interface AuthorityCeilingInput {
  /** Operation kinds the operator's current authority permits. */
  operatorAuthorityKinds: ReadonlySet<string>;
  /** Permission ids already granted (never granted by this session). */
  grantedPermissions: ReadonlySet<string>;
  /** Operation kinds the configuration session is allowed to propose. */
  sessionAllowedKinds: ReadonlySet<string>;
}

/** Why an operation was denied (fail-closed reason codes). */
export type DenialCode =
  | "forbidden_op"
  | "operator_authority"
  | "session_config"
  | "missing_permission"
  | "unknown_op_kind";

/** The outcome of running a set of operations through the ceiling. */
export interface AuthorityDecision {
  allowed: ConfigOp[];
  denied: Array<{ op: ConfigOp; code: DenialCode; reason: string }>;
  requiresConsent: ConfigOp[];
}

/** The closed set of operation kinds (mirror of ConfigOpKind, for runtime
 *  validation of untrusted input). */
const KNOWN_OP_KINDS: readonly string[] = [
  "enable_capability",
  "disable_capability",
  "select_model",
  "set_working_directory",
];

/** Run a set of requested operations through the authority ceiling.
 *  Fail-closed: an operation is allowed only if its kind is not forbidden, is
 *  in the closed set, is present in the operator's authority, is present in the
 *  session-allowed kinds, and every required permission is already granted.
 *  Forbidden kinds are refused no matter what the other sources say. This
 *  function never applies anything — it only decides what may be proposed. */
export function computeAuthorityCeiling(
  ops: readonly ConfigOp[],
  input: AuthorityCeilingInput,
): AuthorityDecision {
  const allowed: ConfigOp[] = [];
  const denied: Array<{ op: ConfigOp; code: DenialCode; reason: string }> = [];
  const requiresConsent: ConfigOp[] = [];

  for (const op of ops) {
    // Hard-forbidden kinds are refused unconditionally.
    if (FORBIDDEN_OP_KINDS.includes(op.kind)) {
      denied.push({ op, code: "forbidden_op", reason: "operazione vietata alla sessione di configurazione." });
      continue;
    }
    // The kind must belong to the closed set.
    if (!KNOWN_OP_KINDS.includes(op.kind)) {
      denied.push({ op, code: "unknown_op_kind", reason: "tipo di operazione non riconosciuto." });
      continue;
    }
    // Intersection source (1): the operator's current authority.
    if (!input.operatorAuthorityKinds.has(op.kind)) {
      denied.push({ op, code: "operator_authority", reason: "l'autorità corrente dell'operatore non consente questa operazione." });
      continue;
    }
    // Intersection source (3): the operations the session is allowed.
    if (!input.sessionAllowedKinds.has(op.kind)) {
      denied.push({ op, code: "session_config", reason: "la configurazione della sessione non ammette questo tipo di operazione." });
      continue;
    }
    // Intersection source (2): permissions already granted (never by this session).
    const needed = op.requiresPermissions ?? [];
    const missing = needed.filter((p) => !input.grantedPermissions.has(p));
    if (missing.length > 0) {
      denied.push({ op, code: "missing_permission", reason: "richiede autorizzazioni non ancora concesse: " + missing.join(", ") + "." });
      continue;
    }
    // Allowed through every source.
    allowed.push(op);
    if (op.requiresConsent === true) requiresConsent.push(op);
  }

  return { allowed, denied, requiresConsent };
}

/** Proposal lifecycle state. A proposal is NEVER applied by this module;
 *  confirmation and persistence belong to the governed path (WC06). */
export type ProposalStatus = "proposed" | "previewed" | "confirmed" | "discarded";

/** A configuration proposal: a governed record of the allowed operations. */
export interface ConfigProposal {
  id: string;
  ops: ConfigOp[]; // only the operations that passed the ceiling
  status: ProposalStatus;
  createdAt: number;
  updatedAt: number;
  decision: AuthorityDecision; // the ceiling decision at proposal time
}

/** In-memory proposal store implementing the governed proposal lifecycle.
 *  Discarding a proposal leaves the existing configuration untouched (the
 *  proposal was never applied), preserving any prior configuration. */
export class ConfigProposalStore {
  #proposals = new Map<string, ConfigProposal>();
  #counter = 0;
  #now: () => number;

  constructor(now: () => number = () => 0) {
    this.#now = now;
  }

  /** Create a proposal from operations that passed the ceiling. Only allowed
   *  operations are recorded; denied ones stay denied (fail-closed). */
  create(ops: readonly ConfigOp[], decision: AuthorityDecision): ConfigProposal {
    this.#counter += 1;
    const id = `cfgprop-${this.#counter}`;
    const t = this.#now();
    const proposal: ConfigProposal = {
      id,
      ops: decision.allowed.map((op) => ({ ...op })),
      status: "proposed",
      createdAt: t,
      updatedAt: t,
      decision,
    };
    this.#proposals.set(id, proposal);
    return { ...proposal, ops: proposal.ops.map((op) => ({ ...op })) };
  }

  /** Read a proposal (a fresh copy; external mutation cannot reach the store). */
  get(id: string): ConfigProposal | undefined {
    const p = this.#proposals.get(id);
    return p ? { ...p, ops: p.ops.map((op) => ({ ...op })) } : undefined;
  }

  /** Move a proposal to a new status. Fail-closed on an unknown id. */
  setStatus(id: string, status: ProposalStatus): ConfigProposal | undefined {
    const p = this.#proposals.get(id);
    if (!p) return undefined;
    p.status = status;
    p.updatedAt = this.#now();
    return { ...p, ops: p.ops.map((op) => ({ ...op })) };
  }

  /** Snapshot of all proposals (fresh copies). */
  list(): ConfigProposal[] {
    return [...this.#proposals.values()].map((p) => ({ ...p, ops: p.ops.map((op) => ({ ...op })) }));
  }
}

/** The context a configuration tool operates over: the WC01 registry (read),
 *  the authority ceiling inputs, and the proposal store. */
export interface ConfigToolContext {
  registry: CapabilityRegistry;
  ceiling: AuthorityCeilingInput;
  store: ConfigProposalStore;
  /** WC16 (REV-G-001-89): reads the AUTHORITATIVE governed record (applied
   *  ops) for the setup-status RECALL surface. ABSENT => applied
   *  configuration is not reported (fail-closed: never a fabricated recall). */
  applied?: () => { version: number; appliedOps: readonly { kind: string; target: string }[] } | null;
}

/** Uniform tool result: either data or a fail-closed refusal. */
export type ToolResult = { ok: true; data: unknown } | { ok: false; code: string; reason: string };

/** Parse untrusted tool args into operations. Permissive on the kind (the
 *  authority ceiling is what refuses forbidden/unknown kinds), strict on shape.
 *  Returns null when the argument is not a usable operation list. */
function parseOps(value: unknown): ConfigOp[] | null {
  if (!Array.isArray(value)) return null;
  const ops: ConfigOp[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const o = item as Record<string, unknown>;
    const kind = typeof o.kind === "string" ? o.kind : "";
    const target = typeof o.target === "string" ? o.target : "";
    if (!kind || !target) return null;
    const op: ConfigOp = { kind: kind as ConfigOpKind, target };
    if (Array.isArray(o.requiresPermissions)) {
      op.requiresPermissions = o.requiresPermissions.filter((p): p is string => typeof p === "string");
    }
    if (typeof o.requiresConsent === "boolean") op.requiresConsent = o.requiresConsent;
    ops.push(op);
  }
  return ops;
}

/** User-facing description of what a proposal would change (preview). */
function describeEffects(proposal: ConfigProposal): string[] {
  const effects: string[] = [];
  for (const op of proposal.ops) {
    if (op.kind === "enable_capability") effects.push(`Abilita la funzionalità: ${op.target}.`);
    else if (op.kind === "disable_capability") effects.push(`Disabilita la funzionalità: ${op.target}.`);
    else if (op.kind === "select_model") effects.push(`Seleziona il modello: ${op.target}.`);
    else if (op.kind === "set_working_directory") effects.push(`Imposta la cartella di lavoro: ${op.target}.`);
    if (op.requiresConsent === true) effects.push("Richiede conferma esplicita prima dell'applicazione.");
  }
  if (effects.length === 0) {
    effects.push("Nessuna modifica consentita: tutte le operazioni richieste sono state rifiutate.");
  }
  return effects;
}

/** The seven governed configuration tools (REV-G-001-81 ALPHA-WC02). The model
 *  calls them by name; mutation tools pass through the authority ceiling and
 *  create a proposal that is NEVER applied here. Read-only tools reuse the WC01
 *  registry. An unknown tool name is refused (fail-closed). */
export function dispatchConfigTool(
  ctx: ConfigToolContext,
  tool: string,
  args: Record<string, unknown> = {},
): ToolResult {
  switch (tool) {
    case "describe_capability": {
      const id = typeof args.id === "string" ? args.id : "";
      const cap = id ? describeCapability(ctx.registry, id) : undefined;
      if (!cap) return { ok: false, code: "not_found", reason: "capacità inesistente: " + (id || "(vuoto)") };
      return { ok: true, data: cap };
    }
    case "check_availability": {
      const id = typeof args.id === "string" ? args.id : "";
      if (!id) return { ok: false, code: "bad_args", reason: "id capacità mancante." };
      return { ok: true, data: checkAvailability(ctx.registry, id) };
    }
    case "get_setup_status": {
      // WC16 (REV-G-001-89): the RECALL surface — the AUTHORITATIVE governed
      // record (applied ops: working directory, model selection, capability
      // toggles) is reported ALONGSIDE the capability state, so
      // "quali autorizzazioni ti ho concesso?" is answered from REAL state.
      // ABSENT/unreadable => appliedConfiguration: null (never fabricated).
      const base = getSetupStatus(ctx.registry);
      let appliedConfiguration: { version: number; ops: Array<{ kind: string; target: string }> } | null = null;
      if (ctx.applied) {
        try {
          const st = ctx.applied();
          if (st && Array.isArray(st.appliedOps)) {
            appliedConfiguration = {
              version: st.version,
              ops: st.appliedOps.map((op) => ({ kind: String(op.kind), target: String(op.target) })),
            };
          }
        } catch { appliedConfiguration = null; }
      }
      return { ok: true, data: { ...base, appliedConfiguration } };
    }
    case "propose_configuration": {
      const ops = parseOps(args.ops);
      if (!ops) return { ok: false, code: "bad_ops", reason: "operazioni non valide." };
      const decision = computeAuthorityCeiling(ops, ctx.ceiling);
      const proposal = ctx.store.create(ops, decision);
      return { ok: true, data: { proposal, decision } };
    }
    case "preview_configuration": {
      const id = typeof args.id === "string" ? args.id : "";
      const existing = ctx.store.get(id);
      if (!existing) return { ok: false, code: "not_found", reason: "proposta inesistente: " + (id || "(vuoto)") };
      const updated = ctx.store.setStatus(id, "previewed");
      return { ok: true, data: { proposal: updated, effects: describeEffects(updated!) } };
    }
    case "discard_proposal": {
      const id = typeof args.id === "string" ? args.id : "";
      const existing = ctx.store.get(id);
      if (!existing) return { ok: false, code: "not_found", reason: "proposta inesistente: " + (id || "(vuoto)") };
      const updated = ctx.store.setStatus(id, "discarded");
      // Discarding never touches the existing configuration (it was never applied).
      return { ok: true, data: { proposal: updated, applied: false } };
    }
    case "verify_configuration": {
      // Final verification reads the authoritative state (WC01); it applies
      // nothing. The governed apply + real-state verification is WC06/WC07.
      return { ok: true, data: getSetupStatus(ctx.registry) };
    }
    default:
      return { ok: false, code: "unknown_tool", reason: "tool sconosciuto: " + tool };
  }
}
