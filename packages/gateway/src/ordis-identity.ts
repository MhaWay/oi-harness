// ============================================================================
// ordis-identity.ts — Tranche D (D-001) Persistent Main Brain "Ordis" —
// S-A (Identity & Supervision).
//
// LEAD-contract STORE implementations for the three identity contracts of
// packages/core/src/ordis-contracts.ts (FROZEN, LEAD-owned — imported, NEVER
// modified):
//   1. AssistantIdentity          (SPEC D-01a; CF-D02)
//   2. PrincipalContextBinding    (SPEC D-01b; CF-D02)
//   3. GovernedAgentBinding        (SPEC D-01b/c; D-N07/D-N12)
//
// Dispositions (REUSE-AUDIT-D001 rev01):
//   - SessionsStore kind "core"  -> REUSE_AS_IS (the identity anchor; the
//     per-principal core context sessions reuse the same store).
//   - jsonfile atomicWrite       -> REUSE_AS_IS (tmp + fsync + rename).
//   - PresenceAuthorityBinding AU-4..AU-6 discipline -> REUSE_AS_IS (the
//     principal is DERIVED from the runtime AuthCtx, NEVER a caller-supplied
//     string; NO second IAM — grants/pairing patterns are reused, the stores
//     here bind identities, they NEVER grant authority).
//
// Frozen discipline honored here:
//   - Fail closed everywhere: an absent / corrupt identity record, an
//     unbound principal, an orphaned principal or an unbound agent REFUSES
//     the governed path; NOTHING is auto-created from a caller string.
//   - Revocation is durable (state + revokedAt + revokedBy) and TERMINAL for
//     future deliveries (CF-D02); a revoked binding is NEVER silently re-bound.
//   - Terminal governed-agent states are EVIDENCE-DERIVED (journal /
//     contributions), never from a request alone (SPEC D-05a), and terminal
//     states are irreversible (non-downgrade, D-N07).
//   - The authority ceiling of a governed agent is the ORIGINAL AU-5
//     intersection inputs, recorded for audit + revalidation; revalidation
//     can only RESTRICT (no authority growth, D-N02 / CF-D01).
//   - Side effects are confined to jsonfile I/O (atomicWrite) + the optional
//     audit sink; NO new subsystem, NO new dependency, NO second IAM.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties. Pure types + stores.
// ============================================================================

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  atomicWrite,
  isPrincipalBindingRevoked,
  validateAssistantIdentity,
  validateGovernedAgentBinding,
  validatePrincipalContextBinding,
} from "@o-harness/core";
import type {
  AssistantIdentity,
  GovernedAgentBinding,
  GovernedAgentState,
  GovernedAgentTerminal,
  PrincipalContextBinding,
  PrincipalScopedSurface,
  SessionsStore,
} from "@o-harness/core";

// ============================================================================
// Shared sink / result shapes
// ============================================================================

/** Structured audit sink (audit.ts AuditStore-compatible; D-09: every
 *  supervision/identity action is structured-audited). */
export interface OrdisAuditSink {
  note(event: string, meta?: Record<string, unknown>): void;
}

type Result<T> = { ok: true; value: T } | { ok: false; reason: string };

/** The D-01a load states. ONLY "ok" authorizes governed operations;
 *  "absent" / "corrupt" / "anchor-missing" all FAIL CLOSED. */
export type OrdisIdentityStatus = "ok" | "absent" | "corrupt" | "anchor-missing";

export interface OrdisIdentityRead {
  status: OrdisIdentityStatus;
  identity?: AssistantIdentity;
  reason?: string;
}

// ============================================================================
// 1. AssistantIdentityStore — the persistent identity of Ordis (D-01a;
//    CF-D02: coreSessionId is the identity ANCHOR only)
// ============================================================================

export interface AssistantIdentityStoreOptions {
  /** Gateway data directory (host-derived). */
  dataDir: string;
  /** The EXISTING SessionsStore — the anchor MUST be a kind "core" session
   *  (REUSE_AS_IS; SPEC §1.1/§2.1 D-01a). */
  sessions: SessionsStore;
  /** Structured audit sink (optional; AuditStore-compatible). */
  audit?: OrdisAuditSink;
  /** Test seam: clock. */
  now?: () => number;
}

/** Logical singleton: ONE identity per gateway instance. The record is
 *  immutable after creation (only the host-driven creation writes it);
 *  per-principal isolation lives in PrincipalContextBinding (§2). */
export class AssistantIdentityStore {
  #file: string;
  #sessions: SessionsStore;
  #audit?: OrdisAuditSink;
  #now: () => number;
  #loaded = false;
  #status: OrdisIdentityStatus = "absent";
  #identity: AssistantIdentity | null = null;
  #reason: string | undefined;
  #auditedStatus: OrdisIdentityStatus | null = null;

  constructor(opts: AssistantIdentityStoreOptions) {
    mkdirSync(join(opts.dataDir, "ordis"), { recursive: true, mode: 0o700 });
    this.#file = join(opts.dataDir, "ordis", "assistant-identity.json");
    this.#sessions = opts.sessions;
    this.#audit = opts.audit;
    this.#now = opts.now ?? (() => Date.now());
  }

  #auditStatus(status: OrdisIdentityStatus, reason?: string): void {
    // Audit on status TRANSITIONS only (no audit spam on repeated reads).
    if (this.#auditedStatus === status) return;
    this.#auditedStatus = status;
    if (status === "corrupt" || status === "anchor-missing") {
      this.#audit?.note("ordis.identity." + status, { reason });
    }
  }

  /** Load at gateway start (idempotent; re-reads the durable file).
   *  - absent  => the governed delegation path FAILS CLOSED; the identity is
   *               NEVER auto-created from a caller string (SPEC §2.1 recovery).
   *  - corrupt => refusal + audit (fail closed; never auto-repaired).
   *  - the anchor session MUST exist in the SessionsStore with kind "core"
   *    (D-01a); a missing / wrong-kind anchor => "anchor-missing" (fail closed). */
  load(): OrdisIdentityRead {
    this.#loaded = true;
    if (!existsSync(this.#file)) {
      this.#status = "absent";
      this.#identity = null;
      this.#reason = undefined;
      this.#auditStatus("absent");
      return { status: "absent" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.#file, "utf-8"));
    } catch (err) {
      return this.#failCorrupt("identity file unreadable: " + String((err as Error)?.message ?? err));
    }
    const candidate = parsed as AssistantIdentity;
    const invalid = validateAssistantIdentity(candidate);
    if (invalid) return this.#failCorrupt("identity record invalid: " + invalid);
    const session = this.#sessions.get(candidate.coreSessionId);
    if (!session) {
      return this.#failAnchorMissing(
        "the anchor session " + candidate.coreSessionId + " does NOT exist in the SessionsStore (D-01a)",
      );
    }
    if (session.kind !== "core") {
      return this.#failAnchorMissing(
        "the anchor session " + candidate.coreSessionId + " is kind '" + String(session.kind) + "', NOT 'core' (D-01a)",
      );
    }
    this.#status = "ok";
    this.#identity = candidate;
    this.#reason = undefined;
    this.#auditStatus("ok");
    return { status: "ok", identity: candidate };
  }

  #failCorrupt(reason: string): OrdisIdentityRead {
    this.#status = "corrupt";
    this.#identity = null;
    this.#reason = reason;
    this.#auditStatus("corrupt", reason);
    return { status: "corrupt", reason };
  }

  #failAnchorMissing(reason: string): OrdisIdentityRead {
    this.#status = "anchor-missing";
    this.#identity = null;
    this.#reason = reason;
    this.#auditStatus("anchor-missing", reason);
    return { status: "anchor-missing", reason };
  }

  /** Current status (loads on first use). */
  status(): OrdisIdentityRead {
    if (!this.#loaded) return this.load();
    return {
      status: this.#status,
      ...(this.#identity ? { identity: this.#identity } : {}),
      ...(this.#reason ? { reason: this.#reason } : {}),
    };
  }

  /** The persisted identity, or null when the store is NOT "ok" (fail closed). */
  getIdentity(): AssistantIdentity | null {
    const state = this.status();
    return state.status === "ok" ? state.identity ?? null : null;
  }

  /** HOST-DRIVEN creation ONLY (the gateway wires this from the host startup
   *  flow / explicit host action — NEVER from a caller-supplied string).
   *  Singleton: creation succeeds ONLY while the record is "absent"; an
   *  existing / corrupt / anchor-missing store refuses (no auto-repair). */
  createIdentity(input: {
    assistantId: string;
    coreSessionId: string;
  }): Result<AssistantIdentity> {
    const state = this.load();
    if (state.status !== "absent") {
      const reason =
        state.status === "ok"
          ? "identity already exists (logical singleton: ONE identity per gateway instance)"
          : "identity store is '" + state.status + "' — creation refused (fail closed; never auto-repaired)" +
            (state.reason ? " (" + state.reason + ")" : "");
      this.#audit?.note("ordis.identity.create.refused", { reason });
      return { ok: false, reason };
    }
    const assistantId = String(input.assistantId ?? "").trim();
    const coreSessionId = String(input.coreSessionId ?? "").trim();
    if (!assistantId) return { ok: false, reason: "identity: assistantId required (host-provided — NEVER a caller string)" };
    if (!coreSessionId) return { ok: false, reason: "identity: coreSessionId required (the anchor session)" };
    const session = this.#sessions.get(coreSessionId);
    if (!session) return { ok: false, reason: "identity: the anchor session MUST exist in the SessionsStore (D-01a)" };
    if (session.kind !== "core") {
      return { ok: false, reason: "identity: the anchor session MUST be kind 'core' (D-01a), got '" + String(session.kind) + "'" };
    }
    const now = this.#now();
    const identity: AssistantIdentity = {
      schemaVersion: "ordis-assistant-identity-v1",
      assistantId,
      coreSessionId,
      createdAt: now,
      updatedAt: now,
    };
    const invalid = validateAssistantIdentity(identity);
    if (invalid) return { ok: false, reason: "identity: " + invalid };
    atomicWrite(this.#file, JSON.stringify(identity), 0o600);
    this.#status = "ok";
    this.#identity = identity;
    this.#reason = undefined;
    this.#auditedStatus = "ok";
    this.#audit?.note("ordis.identity.created", { assistantId, coreSessionId });
    return { ok: true, value: identity };
  }

  /** D-01a refusal: ANY assistantId NOT matching the persisted record is
   *  REFUSED; an absent / corrupt / anchor-missing identity refuses EVERY
   *  candidate (the governed delegation path fails closed). Returns the
   *  refusal reason, or null when the candidate matches. */
  verifyAssistantId(candidate: string): string | null {
    const state = this.status();
    if (state.status !== "ok" || !state.identity) {
      return (
        "identity: the assistant identity is '" + state.status + "' — governed operations fail closed" +
        (state.reason ? " (" + state.reason + ")" : "")
      );
    }
    if (!candidate || candidate !== state.identity.assistantId) {
      return "identity: assistantId '" + String(candidate) + "' does NOT match the persisted identity — refuse";
    }
    return null;
  }
}

// ============================================================================
// 2. PrincipalContextBindingStore — per-principal isolated core context
//    (SPEC D-01b; CF-D02 PRINCIPAL_CONTEXT_ISOLATION)
// ====================================================================================

/** P15-B (REV-G-001-53): the INTERNAL composite-map-key separator of the
 *  scoped bindings — the SAME canonical-separator discipline as the frozen
 *  NAMESPACED_KEY_SEPARATOR of ordis-pairing.ts: a NUL code unit can NEVER
 *  appear inside a host-derived principalId (bindScoped refuses one), so
 *  the composite map key is unambiguous (collision-free by construction).
 *  The separator NEVER rides the persisted record: the record carries
 *  principalId + conversationScopeKey as DISTINCT fields. */
const SCOPED_MAP_SEPARATOR = "\u0000";

/** D-N12: the isolated surfaces (BEFORE model-context data acquisition). */
export const PRINCIPAL_SCOPED_SURFACES: readonly PrincipalScopedSurface[] = [
  "conversation", "memory", "missions", "events", "results", "broadcasts", "cli", "gui",
];

export interface PrincipalContextBindingStoreOptions {
  dataDir: string;
  /** The EXISTING SessionsStore — the per-principal core context sessions. */
  sessions: SessionsStore;
  /** The assistant identity store: a binding REQUIRES a live identity
   *  (fail closed when absent / corrupt / anchor-missing). */
  identity: AssistantIdentityStore;
  /** Structured audit sink (optional). */
  audit?: OrdisAuditSink;
  /** Test seam: clock. */
  now?: () => number;
  /** AU-4..AU-6 extension (host wiring): whether the runtime can STILL
   *  resolve this principal (AuthCtx). A principal that is no longer
   *  resolvable has an INACCESSIBLE context (fail closed) — it is NEVER
   *  silently re-bound (SPEC §2.2 recovery). */
  isPrincipalResolvable?: (principalId: string) => boolean;
}

export interface PrincipalBindInput {
  /** HOST-DERIVED from the runtime AuthCtx — NEVER a caller-supplied string
   *  (the AU-4..AU-6 discipline of PresenceAuthorityBinding extends here). */
  principalId: string;
  /** CF-D02: the B-003 technical principal vs the logical owner distinction
   *  (C-001 discipline) is preserved here. */
  ownerRef: { technicalPrincipalId: string; logicalOwner: string };
  /** CF-D02: THIS principal's OWN core context session (kind "core") —
   *  distinct from the identity anchor AND from every other principal's
   *  context; NEVER a shared cognitive session. */
  coreContextSessionId: string;
  /** Defaults to the full D-N12 surface enumeration. */
  scopedSurfaces?: readonly PrincipalScopedSurface[];
  /** Optional host-provided stable binding id (a random one is generated). */
  bindingId?: string;
}

// ============================================================================
// P15-B (REV-G-001-53) — CONVERSATION-SCOPED bindings (ADDITIVE, opt-in,
// backward-compatible). The SAME store / the SAME atomic file / the SAME
// frozen validators: a scoped record is a PrincipalContextBinding record
// carrying the OPTIONAL conversationScopeKey marker. The frozen contract
// (packages/core/src/ordis-contracts.ts — LEAD-owned; imported, NEVER
// modified) is NOT extended: validatePrincipalContextBinding does not
// consult unknown fields, and LEGACY records WITHOUT the marker load
// UNCHANGED (existing per-principal bindings remain valid; the store still
// fails closed on ANY corrupt record).
// ============================================================================

/** A scoped binding record: the frozen PrincipalContextBinding shape PLUS
 *  the OPTIONAL store-level scope marker (ABSENT => a legacy per-principal
 *  record — the pre-P15-B shape, byte-identical). */
export interface ScopedPrincipalContextBinding extends PrincipalContextBinding {
  /** The DERIVED conversation-scope key (canonical, restart-stable,
   *  collision-free — deriveConversationScopeKey in ordis-integration.ts
   *  builds it from the FROZEN channel-authority primitives). ABSENT =>
   *  the record is a legacy per-principal binding. */
  conversationScopeKey?: string;
}

/** The bind input of a CONVERSATION-SCOPED binding: PrincipalBindInput
 *  PLUS the required derived scope key (the key is DERIVED host-side from
 *  the host-verified binding perimeter — NEVER a caller free string). */
export interface PrincipalScopedBindInput extends PrincipalBindInput {
  /** The derived conversation-scope key (required, non-empty). */
  conversationScopeKey: string;
}

/** The binding records are stored as a JSON array in ONE atomic file; a
 *  corrupt record fails the WHOLE store closed (fail-closed discipline). */
export class PrincipalContextBindingStore {
  #file: string;
  #sessions: SessionsStore;
  #identity: AssistantIdentityStore;
  #audit?: OrdisAuditSink;
  #now: () => number;
  #isPrincipalResolvable?: (principalId: string) => boolean;
  #bindings = new Map<string, PrincipalContextBinding>();
  /** P15-B (REV-G-001-53): the CONVERSATION-SCOPED records (ADDITIVE):
   *  keyed by the composite (principalId + SCOPED_MAP_SEPARATOR +
   *  conversationScopeKey). Legacy records keep the pre-P15-B map. */
  #scopedBindings = new Map<string, PrincipalContextBinding>();
  #loadError: string | undefined;

  constructor(opts: PrincipalContextBindingStoreOptions) {
    mkdirSync(join(opts.dataDir, "ordis"), { recursive: true, mode: 0o700 });
    this.#file = join(opts.dataDir, "ordis", "principal-context-bindings.json");
    this.#sessions = opts.sessions;
    this.#identity = opts.identity;
    this.#audit = opts.audit;
    this.#now = opts.now ?? (() => Date.now());
    this.#isPrincipalResolvable = opts.isPrincipalResolvable;
    this.#reload();
  }

  #reload(): void {
    this.#bindings.clear();
    this.#loadError = undefined;
    if (!existsSync(this.#file)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.#file, "utf-8"));
    } catch (err) {
      this.#loadError = "binding store unreadable: " + String((err as Error)?.message ?? err);
      this.#audit?.note("ordis.binding.store.corrupt", { reason: this.#loadError });
      return;
    }
    if (!Array.isArray(parsed)) {
      this.#loadError = "binding store must carry an array of bindings";
      this.#audit?.note("ordis.binding.store.corrupt", { reason: this.#loadError });
      return;
    }
    for (const item of parsed) {
      const invalid = validatePrincipalContextBinding(item as PrincipalContextBinding);
      if (invalid) {
        this.#loadError = "corrupt binding record: " + invalid;
        this.#audit?.note("ordis.binding.store.corrupt", { reason: this.#loadError });
        return;
      }
      const b = item as ScopedPrincipalContextBinding;
      // P15-B (REV-G-001-53): the ADDITIVE scope-marker dispatch. Marker
      // ABSENT => the legacy per-principal record (the pre-P15-B load
      // behaviour, byte-identical). Marker PRESENT => a conversation-scoped
      // record: it must be a non-empty string and the (principalId, scope)
      // pair must be UNIQUE — anything else fails the WHOLE store closed
      // (the SAME fail-closed discipline as every corrupt record).
      const marker = (item as Record<string, unknown>).conversationScopeKey;
      if (marker === undefined) {
        this.#bindings.set(b.principalId, b);
        continue;
      }
      if (typeof marker !== "string" || marker.length === 0) {
        this.#loadError = "corrupt binding record: conversationScopeKey must be a non-empty string when present (P15-B; fail closed)";
        this.#audit?.note("ordis.binding.store.corrupt", { reason: this.#loadError });
        return;
      }
      const scopedKey = b.principalId + SCOPED_MAP_SEPARATOR + marker;
      if (this.#scopedBindings.has(scopedKey)) {
        this.#loadError = "corrupt binding store: duplicate scoped binding for principal '" + b.principalId + "' / conversation scope (P15-B; fail closed)";
        this.#audit?.note("ordis.binding.store.corrupt", { reason: this.#loadError });
        return;
      }
      this.#scopedBindings.set(scopedKey, b);
    }
  }

  #persist(): void {
    // P15-B (REV-G-001-53): the SAME atomic file carries BOTH record kinds
    // (legacy records first — a legacy-only store persists the byte-identical
    // array of the pre-P15-B behaviour; the scoped records append).
    atomicWrite(this.#file, JSON.stringify([...this.#bindings.values(), ...this.#scopedBindings.values()]), 0o600);
  }

  /** Bind a principal to its OWN isolated core context. Refusals (fail
   *  closed): no live assistant identity; host-derived principalId absent;
   *  ownerRef incomplete; the context session missing / not kind "core" /
   *  equal to the identity anchor (CF-D02) / already used by another
   *  principal (D-CE-4 isolation); the principal already carries a binding
   *  (revocation is TERMINAL — no silent re-bind). */
  bind(input: PrincipalBindInput): Result<PrincipalContextBinding> {
    if (this.#loadError) return { ok: false, reason: "binding store: " + this.#loadError + " (fail closed)" };
    const identity = this.#identity.getIdentity();
    if (!identity) {
      const state = this.#identity.status();
      return {
        ok: false,
        reason: "binding: the assistant identity is '" + state.status + "' — governed binding fails closed (never auto-created)",
      };
    }
    const principalId = String(input.principalId ?? "").trim();
    if (!principalId) {
      return { ok: false, reason: "binding: principalId required — HOST-DERIVED from the runtime AuthCtx, NEVER a caller-supplied string" };
    }
    if (this.#bindings.has(principalId)) {
      return {
        ok: false,
        reason:
          "binding: principal '" + principalId + "' already carries a binding — revocation is TERMINAL (CF-D02); re-binding is refused (no silent re-bind)",
      };
    }
    const technicalPrincipalId = String(input.ownerRef?.technicalPrincipalId ?? "").trim();
    const logicalOwner = String(input.ownerRef?.logicalOwner ?? "").trim();
    if (!technicalPrincipalId || !logicalOwner) {
      return { ok: false, reason: "binding: ownerRef required (technicalPrincipalId + logicalOwner — CF-D02 / B-003 distinction)" };
    }
    const contextSessionId = String(input.coreContextSessionId ?? "").trim();
    if (!contextSessionId) return { ok: false, reason: "binding: coreContextSessionId required (CF-D02: per-principal, never shared)" };
    const session = this.#sessions.get(contextSessionId);
    if (!session) {
      return { ok: false, reason: "binding: the core context session '" + contextSessionId + "' does NOT exist (fail closed)" };
    }
    if (session.kind !== "core") {
      return { ok: false, reason: "binding: the core context session must be kind 'core', got '" + String(session.kind) + "'" };
    }
    if (contextSessionId === identity.coreSessionId) {
      return {
        ok: false,
        reason:
          "binding: CF-D02 — the identity coreSessionId is the ANCHOR only, NEVER the shared cognitive session; the principal needs its OWN core context session",
      };
    }
    for (const other of this.#bindings.values()) {
      if (other.coreContextSessionId === contextSessionId) {
        return {
          ok: false,
          reason: "binding: the core context session '" + contextSessionId + "' is ALREADY used by principal '" + other.principalId + "' — contexts are per-principal isolated (D-CE-4)",
        };
      }
    }
    const surfaces = input.scopedSurfaces ?? PRINCIPAL_SCOPED_SURFACES;
    if (!Array.isArray(surfaces) || surfaces.length === 0) {
      return { ok: false, reason: "binding: scopedSurfaces must be non-empty (D-N12)" };
    }
    for (const s of surfaces) {
      if (!PRINCIPAL_SCOPED_SURFACES.includes(s)) {
        return { ok: false, reason: "binding: scopedSurfaces entry '" + String(s) + "' is outside the frozen vocabulary" };
      }
    }
    const now = this.#now();
    const binding: PrincipalContextBinding = {
      schemaVersion: "principal-context-binding-v1",
      bindingId: String(input.bindingId ?? "").trim() || randomUUID(),
      assistantId: identity.assistantId,
      principalId,
      ownerRef: { technicalPrincipalId, logicalOwner },
      coreContextSessionId: contextSessionId,
      scopedSurfaces: [...surfaces],
      createdAt: now,
      updatedAt: now,
    };
    const invalid = validatePrincipalContextBinding(binding);
    if (invalid) return { ok: false, reason: "binding: " + invalid };
    this.#bindings.set(principalId, binding);
    this.#persist();
    this.#audit?.note("ordis.binding.bound", { principalId, assistantId: identity.assistantId, coreContextSessionId: contextSessionId });
    return { ok: true, value: binding };
  }

  /** The binding of a principal (host-derived lookup), or null. */
  getBinding(principalId: string): PrincipalContextBinding | null {
    if (this.#loadError) return null;
    return this.#bindings.get(String(principalId ?? "").trim()) ?? null;
  }

  /** All bindings (internal surface — the SUPERVISION API scopes reads per
   *  principal; this list is NEVER exposed to a caller as a cross-principal
   *  view). */
  listBindings(): readonly PrincipalContextBinding[] {
    if (this.#loadError) return [];
    return [...this.#bindings.values()];
  }

  /** HOST action ONLY: revoke a binding. The revocation is durably recorded
   *  (state + revokedAt + revokedBy — a described transition is NOT
   *  sufficient, CF-D02) and TERMINAL for future deliveries. Revoking an
   *  already-revoked or unknown binding is refused. */
  revoke(
    principalId: string,
    revocation: { revokedBy: string; authorityRef?: string },
  ): Result<PrincipalContextBinding> {
    if (this.#loadError) return { ok: false, reason: "binding store: " + this.#loadError + " (fail closed)" };
    const pid = String(principalId ?? "").trim();
    const b = this.#bindings.get(pid);
    if (!b) return { ok: false, reason: "binding: unknown principal '" + pid + "' — nothing to revoke" };
    if (isPrincipalBindingRevoked(b)) {
      return { ok: false, reason: "binding: the revocation is TERMINAL (CF-D04/D-05c) — a revoked binding is never re-activated" };
    }
    const revokedBy = String(revocation?.revokedBy ?? "").trim();
    if (!revokedBy) return { ok: false, reason: "binding: revocation requires the revokedBy identity (durable record)" };
    const revoked: PrincipalContextBinding = {
      ...b,
      revocation: {
        revokedAt: this.#now(),
        revokedBy,
        ...(String(revocation?.authorityRef ?? "").trim() ? { authorityRef: String(revocation.authorityRef).trim() } : {}),
      },
      updatedAt: this.#now(),
    };
    const invalid = validatePrincipalContextBinding(revoked);
    if (invalid) return { ok: false, reason: "binding: " + invalid };
    this.#bindings.set(pid, revoked);
    this.#persist();
    this.#audit?.note("ordis.binding.revoked", { principalId: pid, revokedBy });
    return { ok: true, value: revoked };
  }

  /** The governed-operations gate (D-INT-2 / D-N12): ONLY a principal with
   *  an ACTIVE (bound, non-revoked, resolvable) context binding passes.
   *  Unbound / revoked / orphaned principals are REFUSED — fail closed. */
  assertActive(principalId: string): Result<PrincipalContextBinding> {
    if (this.#loadError) return { ok: false, reason: "binding store: " + this.#loadError + " (fail closed)" };
    const pid = String(principalId ?? "").trim();
    if (!pid) return { ok: false, reason: "binding: the caller principal is required (host-derived)" };
    if (this.#isPrincipalResolvable && !this.#isPrincipalResolvable(pid)) {
      return {
        ok: false,
        reason:
          "binding: principal '" + pid + "' is NO LONGER resolvable by the runtime — its context is INACCESSIBLE (fail closed; never silently re-bound)",
      };
    }
    const b = this.#bindings.get(pid);
    if (!b) {
      return {
        ok: false,
        reason: "binding: principal '" + pid + "' has NO context binding — governed operations refused (D-INT-2/D-N12)",
      };
    }
    if (isPrincipalBindingRevoked(b)) {
      return {
        ok: false,
        reason:
          "binding: revoked at " + String(b.revocation?.revokedAt) + " by '" + String(b.revocation?.revokedBy) +
          "' — revocation is TERMINAL for future deliveries (CF-D02)",
      };
    }
    return { ok: true, value: b };
  }

  // ==========================================================================
  // P15-B (REV-G-001-53) — CONVERSATION-SCOPED bindings (ADDITIVE methods).
  // The SAME store, the SAME atomic file, the SAME frozen validators. The
  // legacy methods above are UNCHANGED (a legacy-only store behaves
  // byte-identically); the scoped methods are reachable ONLY through the
  // opt-in seam (the production gateway wires NO seam).
  // ==========================================================================

  /** The internal composite map key (principalId + separator + scopeKey).
   *  A NUL-containing principalId or an EMPTY scopeKey is REFUSED
   *  (collision-freedom by construction — the SAME discipline as the
   *  frozen deriveBindingKey of ordis-pairing.ts). */
  #scopedMapKey(principalId: string, scopeKey: string): string | null {
    const pid = String(principalId ?? "").trim();
    const scope = String(scopeKey ?? "");
    if (!pid || pid.includes(SCOPED_MAP_SEPARATOR)) return null;
    if (!scope) return null;
    return pid + SCOPED_MAP_SEPARATOR + scope;
  }

  /** Bind a CONVERSATION-SCOPED core context (P15-B). The SAME refusals as
   *  bind() (fail closed) PLUS: the derived scope key is required; the
   *  (principal, scope) pair is unique — a REVOKED scoped binding is
   *  TERMINAL (never silently re-bound); the context session is unique
   *  across BOTH the legacy AND the scoped records (D-CE-4). */
  bindScoped(input: PrincipalScopedBindInput): Result<PrincipalContextBinding> {
    if (this.#loadError) return { ok: false, reason: "binding store: " + this.#loadError + " (fail closed)" };
    const identity = this.#identity.getIdentity();
    if (!identity) {
      const state = this.#identity.status();
      return {
        ok: false,
        reason: "binding: the assistant identity is '" + state.status + "' — governed binding fails closed (never auto-created)",
      };
    }
    const principalId = String(input.principalId ?? "").trim();
    if (!principalId) {
      return { ok: false, reason: "binding: principalId required — HOST-DERIVED from the runtime AuthCtx, NEVER a caller-supplied string" };
    }
    if (principalId.includes(SCOPED_MAP_SEPARATOR)) {
      return { ok: false, reason: "binding: principalId must not contain the namespace separator (collision-free composite key requirement; P15-B)" };
    }
    const scopeKey = String(input.conversationScopeKey ?? "");
    if (!scopeKey) {
      return { ok: false, reason: "binding: the conversation scope key is required (P15-B: DERIVED host-side from the host-verified binding perimeter — never a caller free string)" };
    }
    const mapKey = this.#scopedMapKey(principalId, scopeKey);
    if (mapKey === null) return { ok: false, reason: "binding: the conversation scope is invalid (empty) — REFUSE (fail closed; P15-B)" };
    if (this.#scopedBindings.has(mapKey)) {
      return {
        ok: false,
        reason:
          "binding: principal '" + principalId + "' already carries a binding for this conversation scope — revocation is TERMINAL (CF-D02); re-binding is refused (no silent re-bind; P15-B)",
      };
    }
    const technicalPrincipalId = String(input.ownerRef?.technicalPrincipalId ?? "").trim();
    const logicalOwner = String(input.ownerRef?.logicalOwner ?? "").trim();
    if (!technicalPrincipalId || !logicalOwner) {
      return { ok: false, reason: "binding: ownerRef required (technicalPrincipalId + logicalOwner — CF-D02 / B-003 distinction)" };
    }
    const contextSessionId = String(input.coreContextSessionId ?? "").trim();
    if (!contextSessionId) return { ok: false, reason: "binding: coreContextSessionId required (CF-D02: per-scope, never shared)" };
    const session = this.#sessions.get(contextSessionId);
    if (!session) {
      return { ok: false, reason: "binding: the core context session '" + contextSessionId + "' does NOT exist (fail closed)" };
    }
    if (session.kind !== "core") {
      return { ok: false, reason: "binding: the core context session must be kind 'core', got '" + String(session.kind) + "'" };
    }
    if (contextSessionId === identity.coreSessionId) {
      return {
        ok: false,
        reason:
          "binding: CF-D02 — the identity coreSessionId is the ANCHOR only, NEVER the shared cognitive session; the scope needs its OWN core context session (P15-B)",
      };
    }
    // D-CE-4: the context session is unique across BOTH record kinds —
    // a scoped scope can NEVER claim a session another binding already
    // uses, and vice versa (the derived scope governs; an externally
    // supplied, incompatible session id is REFUSED).
    for (const other of this.#bindings.values()) {
      if (other.coreContextSessionId === contextSessionId) {
        return {
          ok: false,
          reason: "binding: the core context session '" + contextSessionId + "' is ALREADY used by principal '" + other.principalId + "' — contexts are isolated (D-CE-4; P15-B)",
        };
      }
    }
    for (const other of this.#scopedBindings.values()) {
      if (other.coreContextSessionId === contextSessionId) {
        return {
          ok: false,
          reason: "binding: the core context session '" + contextSessionId + "' is ALREADY used by principal '" + other.principalId + "' — contexts are isolated (D-CE-4; P15-B)",
        };
      }
    }
    const surfaces = input.scopedSurfaces ?? PRINCIPAL_SCOPED_SURFACES;
    if (!Array.isArray(surfaces) || surfaces.length === 0) {
      return { ok: false, reason: "binding: scopedSurfaces must be non-empty (D-N12)" };
    }
    for (const s of surfaces) {
      if (!PRINCIPAL_SCOPED_SURFACES.includes(s)) {
        return { ok: false, reason: "binding: scopedSurfaces entry '" + String(s) + "' is outside the frozen vocabulary" };
      }
    }
    const now = this.#now();
    const binding: ScopedPrincipalContextBinding = {
      schemaVersion: "principal-context-binding-v1",
      bindingId: String(input.bindingId ?? "").trim() || randomUUID(),
      assistantId: identity.assistantId,
      principalId,
      ownerRef: { technicalPrincipalId, logicalOwner },
      coreContextSessionId: contextSessionId,
      scopedSurfaces: [...surfaces],
      conversationScopeKey: scopeKey,
      createdAt: now,
      updatedAt: now,
    };
    const invalid = validatePrincipalContextBinding(binding);
    if (invalid) return { ok: false, reason: "binding: " + invalid };
    this.#scopedBindings.set(mapKey, binding);
    this.#persist();
    this.#audit?.note("ordis.binding.bound_scoped", { principalId, conversationScopeKey: scopeKey, assistantId: identity.assistantId, coreContextSessionId: contextSessionId });
    return { ok: true, value: binding };
  }

  /** The scoped binding of a (principal, scope) pair (host-derived lookup),
   *  or null. */
  getScopedBinding(principalId: string, scopeKey: string): PrincipalContextBinding | null {
    if (this.#loadError) return null;
    const mapKey = this.#scopedMapKey(principalId, scopeKey);
    if (mapKey === null) return null;
    return this.#scopedBindings.get(mapKey) ?? null;
  }

  /** All scoped bindings (internal surface — the SAME per-principal scoping
   *  discipline as listBindings; this list is NEVER exposed to a caller as
   *  a cross-principal view). */
  listScopedBindings(): readonly PrincipalContextBinding[] {
    if (this.#loadError) return [];
    return [...this.#scopedBindings.values()];
  }

  /** HOST action ONLY: revoke a CONVERSATION-SCOPED binding (P15-B). The
   *  revocation is durably recorded (state + revokedAt + revokedBy — a
   *  described transition is NOT sufficient, CF-D02) and TERMINAL for
   *  future deliveries. Revoking an already-revoked or unknown scoped
   *  binding is refused. */
  revokeScoped(
    principalId: string,
    scopeKey: string,
    revocation: { revokedBy: string; authorityRef?: string },
  ): Result<PrincipalContextBinding> {
    if (this.#loadError) return { ok: false, reason: "binding store: " + this.#loadError + " (fail closed)" };
    const mapKey = this.#scopedMapKey(principalId, scopeKey);
    if (mapKey === null) return { ok: false, reason: "binding: the principal/scope lookup is invalid — nothing to revoke" };
    const b = this.#scopedBindings.get(mapKey);
    if (!b) return { ok: false, reason: "binding: unknown scoped binding — nothing to revoke" };
    if (isPrincipalBindingRevoked(b)) {
      return { ok: false, reason: "binding: the revocation is TERMINAL (CF-D04/D-05c) — a revoked binding is never re-activated" };
    }
    const revokedBy = String(revocation?.revokedBy ?? "").trim();
    if (!revokedBy) return { ok: false, reason: "binding: revocation requires the revokedBy identity (durable record)" };
    const revoked: ScopedPrincipalContextBinding = {
      ...b,
      revocation: {
        revokedAt: this.#now(),
        revokedBy,
        ...(String(revocation?.authorityRef ?? "").trim() ? { authorityRef: String(revocation.authorityRef).trim() } : {}),
      },
      updatedAt: this.#now(),
    };
    const invalid = validatePrincipalContextBinding(revoked);
    if (invalid) return { ok: false, reason: "binding: " + invalid };
    this.#scopedBindings.set(mapKey, revoked);
    this.#persist();
    this.#audit?.note("ordis.binding.revoked_scoped", { principalId: String(principalId ?? "").trim(), revokedBy });
    return { ok: true, value: revoked };
  }

  /** The governed-operations gate of a CONVERSATION-SCOPED context (P15-B;
   *  D-INT-2 / D-N12 extended): ONLY a (principal, scope) pair with an
   *  ACTIVE scoped binding passes. Unbound / revoked / orphaned => REFUSED
   *  (fail closed). CONSERVATIVE cross-path discipline: a principal whose
   *  LEGACY binding is REVOKED is TERMINAL on EVERY path (a revoked
   *  principal is never silently re-bound, CF-D02). */
  assertActiveScoped(principalId: string, scopeKey: string): Result<PrincipalContextBinding> {
    if (this.#loadError) return { ok: false, reason: "binding store: " + this.#loadError + " (fail closed)" };
    const pid = String(principalId ?? "").trim();
    if (!pid) return { ok: false, reason: "binding: the caller principal is required (host-derived)" };
    if (this.#isPrincipalResolvable && !this.#isPrincipalResolvable(pid)) {
      return {
        ok: false,
        reason:
          "binding: principal '" + pid + "' is NO LONGER resolvable by the runtime — its context is INACCESSIBLE (fail closed; never silently re-bound)",
      };
    }
    const mapKey = this.#scopedMapKey(pid, scopeKey);
    if (mapKey === null) return { ok: false, reason: "binding: the conversation scope is required/invalid (fail closed; P15-B)" };
    // Conservative cross-path discipline: the legacy record of the SAME
    // principal, when REVOKED, is TERMINAL on every path.
    const legacy = this.#bindings.get(pid);
    if (legacy && isPrincipalBindingRevoked(legacy)) {
      return {
        ok: false,
        reason:
          "binding: revoked at " + String(legacy.revocation?.revokedAt) + " by '" + String(legacy.revocation?.revokedBy) +
          "' — revocation is TERMINAL for future deliveries on EVERY path (CF-D02)",
      };
    }
    const b = this.#scopedBindings.get(mapKey);
    if (!b) {
      return {
        ok: false,
        reason: "binding: principal '" + pid + "' has NO context binding for this conversation scope — governed operations refused (D-INT-2/D-N12; P15-B)",
      };
    }
    if (isPrincipalBindingRevoked(b)) {
      return {
        ok: false,
        reason:
          "binding: revoked at " + String(b.revocation?.revokedAt) + " by '" + String(b.revocation?.revokedBy) +
          "' — revocation is TERMINAL for future deliveries (CF-D02; P15-B)",
      };
    }
    return { ok: true, value: b };
  }
}

// ============================================================================
// 3. GovernedAgentBindingStore — agent ↔ owner ↔ session ↔ policy
//    (SPEC D-01b/c; D-N07 non-downgrade; D-N12; CF-D01 ceiling conservation)
// ============================================================================

export interface GovernedAgentBindInput {
  /** The AgentRuntime agent identity (REUSE_AS_IS). */
  agentId: string;
  /** HOST-DERIVED (runtime AuthCtx) — NEVER a model/caller string. */
  ownerPrincipalId: string;
  /** Reuses the AgentRuntime per-worker Minion session (REUSE_AS_IS); the
   *  session MUST exist in the SessionsStore (fail closed when absent). */
  sessionId: string;
  /** The ORIGINAL AU-5 intersection inputs (PresenceAuthorityBinding
   *  discipline extends here) — recorded for audit + revalidation; the
   *  child authority is NEVER above this ceiling (D-N02). */
  authorityCeiling: readonly string[];
  /** Optional objective binding (policy). */
  objectiveId?: string;
  /** Initial mission references (usually empty at bind time). */
  missionRefs?: readonly string[];
}

/** The frozen governed state transition (bound -> delegating -> terminal).
 *  A terminal transition REQUIRES durable EVIDENCE (journal / contributions)
 *  — D-05a: terminal states are evidence-derived, NEVER from a request
 *  alone. The evidence itself rides the audit trail (the frozen record
 *  schema carries NO evidence field — it is LEAD-owned). */
export type GovernedAgentTransition =
  | { to: "delegating" }
  | {
      to: "terminal";
      terminalState: GovernedAgentTerminal;
      evidence: { source: "journal" | "contributions"; ref: string; observedAt: number };
    };

const GOVERNED_AGENT_TERMINALS: readonly GovernedAgentTerminal[] = [
  "done", "error", "killed", "cancelled_confirmed",
];

export interface GovernedAgentBindingStoreOptions {
  dataDir: string;
  /** The EXISTING SessionsStore — the Minion sessions are REUSED. */
  sessions: SessionsStore;
  /** Structured audit sink (optional). */
  audit?: OrdisAuditSink;
  /** Test seam: clock. */
  now?: () => number;
  /** Owner-binding check (the LEAD wires it from
   *  PrincipalContextBindingStore.assertActive): the owner principal MUST
   *  carry an ACTIVE context binding (returns the refusal reason, or null). */
  ownerBindingCheck?: (principalId: string) => string | null;
}

export class GovernedAgentBindingStore {
  #file: string;
  #sessions: SessionsStore;
  #audit?: OrdisAuditSink;
  #now: () => number;
  #ownerBindingCheck?: (principalId: string) => string | null;
  #bindings = new Map<string, GovernedAgentBinding>();
  #loadError: string | undefined;

  constructor(opts: GovernedAgentBindingStoreOptions) {
    mkdirSync(join(opts.dataDir, "ordis"), { recursive: true, mode: 0o700 });
    this.#file = join(opts.dataDir, "ordis", "governed-agent-bindings.json");
    this.#sessions = opts.sessions;
    this.#audit = opts.audit;
    this.#now = opts.now ?? (() => Date.now());
    this.#ownerBindingCheck = opts.ownerBindingCheck;
    this.#reload();
  }

  #reload(): void {
    this.#bindings.clear();
    this.#loadError = undefined;
    if (!existsSync(this.#file)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.#file, "utf-8"));
    } catch (err) {
      this.#loadError = "agent-binding store unreadable: " + String((err as Error)?.message ?? err);
      this.#audit?.note("ordis.agent-binding.store.corrupt", { reason: this.#loadError });
      return;
    }
    if (!Array.isArray(parsed)) {
      this.#loadError = "agent-binding store must carry an array";
      this.#audit?.note("ordis.agent-binding.store.corrupt", { reason: this.#loadError });
      return;
    }
    for (const item of parsed) {
      const invalid = validateGovernedAgentBinding(item as GovernedAgentBinding);
      if (invalid) {
        this.#loadError = "corrupt governed-agent-binding record: " + invalid;
        this.#audit?.note("ordis.agent-binding.store.corrupt", { reason: this.#loadError });
        return;
      }
      const b = item as GovernedAgentBinding;
      this.#bindings.set(b.agentId, b);
    }
  }

  #persist(): void {
    atomicWrite(this.#file, JSON.stringify([...this.#bindings.values()]), 0o600);
  }

  getBinding(agentId: string): GovernedAgentBinding | null {
    if (this.#loadError) return null;
    return this.#bindings.get(String(agentId ?? "").trim()) ?? null;
  }

  listBindings(): readonly GovernedAgentBinding[] {
    if (this.#loadError) return [];
    return [...this.#bindings.values()];
  }

  /** Bind a governed agent. Refusals (fail closed): store corrupt; duplicate
   *  agentId; missing ids; the Minion session NOT existing (the AgentRuntime
   *  session is REUSED, never invented); the owner principal WITHOUT an
   *  active context binding. The policy is frozen
   *  { governed: true, nonDowngrade: true } and the ORIGINAL authority
   *  ceiling is recorded (CF-D01 conservation). */
  bind(input: GovernedAgentBindInput): Result<GovernedAgentBinding> {
    if (this.#loadError) return { ok: false, reason: "agent-binding store: " + this.#loadError + " (fail closed)" };
    const agentId = String(input.agentId ?? "").trim();
    if (!agentId) return { ok: false, reason: "agent-binding: agentId required" };
    if (this.#bindings.has(agentId)) {
      return { ok: false, reason: "agent-binding: agent '" + agentId + "' is already bound (one binding per agent)" };
    }
    const ownerPrincipalId = String(input.ownerPrincipalId ?? "").trim();
    if (!ownerPrincipalId) {
      return { ok: false, reason: "agent-binding: ownerPrincipalId required (HOST-DERIVED — never a model/caller string)" };
    }
    if (this.#ownerBindingCheck) {
      const ownerRefusal = this.#ownerBindingCheck(ownerPrincipalId);
      if (ownerRefusal) return { ok: false, reason: "agent-binding: the owner principal lacks an active context binding — " + ownerRefusal };
    }
    const sessionId = String(input.sessionId ?? "").trim();
    if (!sessionId) return { ok: false, reason: "agent-binding: sessionId required (the AgentRuntime Minion session — REUSE_AS_IS)" };
    if (!this.#sessions.get(sessionId)) {
      return { ok: false, reason: "agent-binding: the Minion session '" + sessionId + "' does NOT exist (fail closed; the session is reused, never invented)" };
    }
    if (!Array.isArray(input.authorityCeiling)) {
      return { ok: false, reason: "agent-binding: authorityCeiling required (the ORIGINAL AU-5 intersection inputs — CF-D01)" };
    }
    const missionRefs: string[] = [];
    for (const r of input.missionRefs ?? []) {
      const ref = String(r ?? "").trim();
      if (!ref) return { ok: false, reason: "agent-binding: missionRefs entries must be non-empty canonical mission ids" };
      if (missionRefs.includes(ref)) return { ok: false, reason: "agent-binding: duplicate missionRef '" + ref + "'" };
      missionRefs.push(ref);
    }
    const now = this.#now();
    const binding: GovernedAgentBinding = {
      schemaVersion: "governed-agent-binding-v1",
      agentId,
      ownerPrincipalId,
      sessionId,
      policy: {
        ...(String(input.objectiveId ?? "").trim() ? { objectiveId: String(input.objectiveId).trim() } : {}),
        governed: true,
        nonDowngrade: true,
      },
      missionRefs,
      authorityCeiling: [...input.authorityCeiling],
      state: "bound",
      createdAt: now,
      updatedAt: now,
    };
    const invalid = validateGovernedAgentBinding(binding);
    if (invalid) return { ok: false, reason: "agent-binding: " + invalid };
    this.#bindings.set(agentId, binding);
    this.#persist();
    this.#audit?.note("ordis.agent-binding.bound", { agentId, ownerPrincipalId, sessionId });
    return { ok: true, value: binding };
  }

  /** The frozen transition bound -> delegating -> terminal (SPEC §2.3).
   *  A terminal transition REQUIRES the evidence record (D-05a: journal /
   *  contributions — NEVER a request alone); the evidence rides the audit
   *  trail (the frozen record schema carries no evidence field). Terminal
   *  states are IRREVERSIBLE (non-downgrade, D-N07); backward transitions
   *  and bound -> terminal directly are refused. */
  setState(agentId: string, transition: GovernedAgentTransition): Result<GovernedAgentBinding> {
    if (this.#loadError) return { ok: false, reason: "agent-binding store: " + this.#loadError + " (fail closed)" };
    const id = String(agentId ?? "").trim();
    const b = this.#bindings.get(id);
    if (!b) return { ok: false, reason: "agent-binding: unknown agent '" + id + "'" };
    if (b.state === "terminal") {
      return { ok: false, reason: "agent-binding: the terminal state is irreversible (non-downgrade, D-N07)" };
    }
    if (transition.to === "delegating") {
      if (b.state !== "bound") {
        return { ok: false, reason: "agent-binding: transition '" + b.state + " -> delegating' is NOT allowed (bound -> delegating -> terminal)" };
      }
      const next: GovernedAgentBinding = { ...b, state: "delegating" as GovernedAgentState, updatedAt: this.#now() };
      const invalid = validateGovernedAgentBinding(next);
      if (invalid) return { ok: false, reason: "agent-binding: " + invalid };
      this.#bindings.set(id, next);
      this.#persist();
      this.#audit?.note("ordis.agent-binding.delegating", { agentId: id });
      return { ok: true, value: next };
    }
    // terminal transition — EVIDENCE-DERIVED ONLY (D-05a)
    if (b.state !== "delegating") {
      return {
        ok: false,
        reason:
          "agent-binding: transition '" + b.state + " -> terminal' is refused — the frozen path is bound -> delegating -> terminal (a terminal state is NEVER derived from a request alone, D-05a)",
      };
    }
    if (!GOVERNED_AGENT_TERMINALS.includes(transition.terminalState)) {
      return { ok: false, reason: "agent-binding: terminalState outside the frozen vocabulary (done|error|killed|cancelled_confirmed)" };
    }
    const ev = transition.evidence;
    if (!ev || !["journal", "contributions"].includes(ev.source) || !String(ev.ref ?? "").trim() || !Number.isFinite(ev.observedAt)) {
      return {
        ok: false,
        reason:
          "agent-binding: a terminal state REQUIRES durable EVIDENCE { source: journal|contributions, ref, observedAt } — D-05a (refused: no evidence, no terminal state)",
      };
    }
    const next: GovernedAgentBinding = {
      ...b,
      state: "terminal" as GovernedAgentState,
      terminalState: transition.terminalState,
      updatedAt: this.#now(),
    };
    const invalid = validateGovernedAgentBinding(next);
    if (invalid) return { ok: false, reason: "agent-binding: " + invalid };
    this.#bindings.set(id, next);
    this.#persist();
    this.#audit?.note("ordis.agent-binding.terminal", {
      agentId: id,
      terminalState: transition.terminalState,
      evidenceSource: ev.source,
      evidenceRef: String(ev.ref).trim(),
      evidenceObservedAt: ev.observedAt,
    });
    return { ok: true, value: next };
  }

  /** Record a mission reference on a NON-terminal binding (deduplicated).
   *  Terminal bindings never accept new mission refs. */
  addMissionRef(agentId: string, missionId: string): Result<GovernedAgentBinding> {
    if (this.#loadError) return { ok: false, reason: "agent-binding store: " + this.#loadError + " (fail closed)" };
    const id = String(agentId ?? "").trim();
    const b = this.#bindings.get(id);
    if (!b) return { ok: false, reason: "agent-binding: unknown agent '" + id + "'" };
    if (b.state === "terminal") {
      return { ok: false, reason: "agent-binding: a terminal binding NEVER accepts new mission refs" };
    }
    const ref = String(missionId ?? "").trim();
    if (!ref) return { ok: false, reason: "agent-binding: missionId required (canonical mission identity)" };
    if (b.missionRefs.includes(ref)) {
      return { ok: false, reason: "agent-binding: missionRef '" + ref + "' is already recorded (dedup — canonical identities)" };
    }
    const next: GovernedAgentBinding = { ...b, missionRefs: [...b.missionRefs, ref], updatedAt: this.#now() };
    const invalid = validateGovernedAgentBinding(next);
    if (invalid) return { ok: false, reason: "agent-binding: " + invalid };
    this.#bindings.set(id, next);
    this.#persist();
    this.#audit?.note("ordis.agent-binding.mission-ref", { agentId: id, missionId: ref });
    return { ok: true, value: next };
  }

  /** Revalidation (D-N02 / CF-D01 no-growth): the ORIGINAL authority ceiling
   *  must be CONTAINED in the current authority — revalidation can only
   *  RESTRICT (mirrors validateReAdmission). Returns the refusal reason, or
   *  null when the ceiling holds. */
  verifyCeiling(agentId: string, currentAuthority: readonly string[]): string | null {
    const b = this.getBinding(agentId);
    if (!b) return "agent-binding: unbound agent '" + String(agentId) + "' — refuse (no legacy fallback, D-N07)";
    if (!Array.isArray(currentAuthority)) return "agent-binding: currentAuthority must be an array (fail closed)";
    const current = new Set(currentAuthority);
    for (const c of b.authorityCeiling) {
      if (!current.has(c)) {
        return "agent-binding: the ORIGINAL authority ceiling is NOT contained in the current authority — refuse (no authority growth, D-N02)";
      }
    }
    return null;
  }

  /** D-01d: possession of an agentId authorizes NOTHING — access requires
   *  the owner-scope verification against the HOST-DERIVED caller principal.
   *  Returns the refusal reason, or null when in scope. */
  assertOwnerScope(agentId: string, callerPrincipalId: string): string | null {
    const b = this.getBinding(agentId);
    if (!b) return "agent-binding: unknown agent '" + String(agentId) + "' — refuse (fail closed)";
    const caller = String(callerPrincipalId ?? "").trim();
    if (!caller) return "scope: the caller principal is required (host-derived)";
    if (b.ownerPrincipalId !== caller) {
      return "scope: the caller is NOT the owner principal of this agent — refuse (possession authorizes nothing; D-01d/D-CE-4)";
    }
    return null;
  }

  /** Governed-mode gate: an UNBOUND agent is REFUSED (no legacy spawn
   *  fallback — D-N07 / b3-6_minion_path_excluded discipline). */
  assertGoverned(agentId: string): Result<GovernedAgentBinding> {
    if (this.#loadError) {
      return { ok: false, reason: "agent-binding store: " + this.#loadError + " (fail closed)" };
    }
    const b = this.getBinding(agentId);
    if (!b) {
      return {
        ok: false,
        reason:
          "agent-binding: agent '" + String(agentId) + "' is UNBOUND in governed mode — refused (no legacy fallback, D-N07)",
      };
    }
    return { ok: true, value: b };
  }
}

// ============================================================================
// D-W04 (persisted non-downgrade): READ-ONLY persisted recognition for the
// LEGACY boundary
// ============================================================================

/** The state of the persisted governed recognition. "absent" => no governed
 *  registry exists (the legacy baseline is untouched); "ok" => the registry
 *  was read and validated; "corrupt" => the registry exists but CANNOT be
 *  trusted — the legacy boundary FAILS CLOSED (an unreadable governed
 *  registry can never certify any id as non-governed). */
export type PersistedGovernedRecognitionState = "ok" | "absent" | "corrupt";

export interface PersistedGovernedRecognition {
  state: PersistedGovernedRecognitionState;
  /** The persisted governed agent ids. EMPTY unless state === "ok". */
  ids: ReadonlySet<string>;
  reason?: string;
}

/** READ-ONLY recognition of the persisted governed-agent registry for the
 *  legacy boundary (D-W04 persisted non-downgrade). The legacy surface
 *  (agents.spawn / agents.list / agents.get / agents.kill and the
 *  AgentRuntime recovery path) must RECOGNIZE governed Ordis entities EVEN
 *  WHEN the D-001 opt-in is OFF: a governed record persisted during a prior
 *  opt-ON period is NEVER downgraded into a plain legacy minion.
 *
 *  Side-effect discipline: this function NEVER writes, NEVER creates
 *  directories and NEVER audits — it is a pure read (the recognition runs
 *  on the LEGACY path, which must stay bit-identical when no governed
 *  registry exists). `dataDir` is the SAME directory GovernedAgentBindingStore
 *  takes: the registry file lives at
 *  <dataDir>/ordis/governed-agent-bindings.json and the record validation
 *  is the SAME frozen contract validator (validateGovernedAgentBinding). */
export function readPersistedGovernedAgentRegistry(dataDir: string): PersistedGovernedRecognition {
  const file = join(String(dataDir ?? ""), "ordis", "governed-agent-bindings.json");
  if (!existsSync(file)) return { state: "absent", ids: new Set() };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"));
  } catch (err) {
    return { state: "corrupt", ids: new Set(), reason: "governed registry unreadable: " + String((err as Error)?.message ?? err) };
  }
  if (!Array.isArray(parsed)) {
    return { state: "corrupt", ids: new Set(), reason: "governed registry must carry an array" };
  }
  const ids = new Set<string>();
  for (const item of parsed) {
    const invalid = validateGovernedAgentBinding(item as GovernedAgentBinding);
    if (invalid) {
      return { state: "corrupt", ids: new Set(), reason: "corrupt governed-agent-binding record: " + invalid };
    }
    ids.add((item as GovernedAgentBinding).agentId);
  }
  return { state: "ok", ids };
}// ============================================================================
// D-W04-R (SESSION_AND_CONTEXT_ISOLATION, P0): READ-ONLY persisted
// recognition of GOVERNED SESSION ids for the legacy boundary
// ============================================================================

/** The state of the persisted governed-SESSION recognition — the SAME
 *  vocabulary as PersistedGovernedRecognition: "absent" => no governed
 *  record exists (the legacy baseline is untouched); "ok" => the records
 *  were read and validated; "corrupt" => a governed record EXISTS but
 *  CANNOT be trusted — the legacy boundary FAILS CLOSED (an unreadable
 *  governed record can never certify any session as non-governed). */
export interface PersistedGovernedSessionRecognition {
  state: PersistedGovernedRecognitionState;
  /** The persisted governed session ids (the Minion worker sessions + the
   *  per-principal core context sessions). EMPTY unless state === "ok". */
  sessionIds: ReadonlySet<string>;
  reason?: string;
}

/** READ-ONLY recognition of the persisted governed SESSION records for the
 *  legacy boundary (D-W04-R — the session-surface extension of the D-W04
 *  persisted non-downgrade discipline; it mirrors
 *  readPersistedGovernedAgentRegistry exactly). TWO EXISTING persisted
 *  records are consulted — NO new store, NO new write path: the SAME
 *  files GovernedAgentBindingStore / PrincipalContextBindingStore already
 *  persist atomically:
 *    1. <dataDir>/ordis/governed-agent-bindings.json — every governed
 *       agent binding carries its OWN sessionId (the frozen
 *       GovernedAgentBinding contract, D-01b/c: "Reuses the AgentRuntime
 *       per-worker session (REUSE_AS_IS)");
 *    2. <dataDir>/ordis/principal-context-bindings.json — every principal
 *       context binding carries its OWN coreContextSessionId (CF-D02).
 *  The legacy session surfaces (sessions.get/list/archive/create/append/
 *  delete/rename/export/pin/search), the chat context surfaces and the
 *  event distribution must RECOGNIZE governed sessions EVEN WHEN the
 *  D-001 opt-in is OFF: a governed session persisted during a prior
 *  opt-ON period is NEVER downgraded into a plain legacy session
 *  (persisted non-downgrade).
 *
 *  Side-effect discipline: this function NEVER writes, NEVER creates
 *  directories and NEVER audits — it is a pure read (with no governed
 *  records the legacy behaviour is bit-identical). Record validation is
 *  the SAME frozen contract validators
 *  (validateGovernedAgentBinding / validatePrincipalContextBinding).
 *  `dataDir` is the SAME directory readPersistedGovernedAgentRegistry
 *  takes (the registry files live at <dataDir>/ordis/*.json). */
export function readPersistedGovernedSessionRegistry(dataDir: string): PersistedGovernedSessionRecognition {
  const base = join(String(dataDir ?? ""), "ordis");
  const agentFile = join(base, "governed-agent-bindings.json");
  const principalFile = join(base, "principal-context-bindings.json");
  const sessionIds = new Set<string>();
  let seen = false;
  for (const file of [agentFile, principalFile]) {
    if (!existsSync(file)) continue;
    seen = true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf-8"));
    } catch (err) {
      return { state: "corrupt", sessionIds: new Set(), reason: "governed record unreadable: " + String((err as Error)?.message ?? err) };
    }
    if (!Array.isArray(parsed)) {
      return { state: "corrupt", sessionIds: new Set(), reason: "governed record must carry an array" };
    }
    if (file === agentFile) {
      for (const item of parsed) {
        const invalid = validateGovernedAgentBinding(item as GovernedAgentBinding);
        if (invalid) {
          return { state: "corrupt", sessionIds: new Set(), reason: "corrupt governed-agent-binding record: " + invalid };
        }
        sessionIds.add((item as GovernedAgentBinding).sessionId);
      }
    } else {
      for (const item of parsed) {
        const invalid = validatePrincipalContextBinding(item as PrincipalContextBinding);
        if (invalid) {
          return { state: "corrupt", sessionIds: new Set(), reason: "corrupt principal-context-binding record: " + invalid };
        }
        sessionIds.add((item as PrincipalContextBinding).coreContextSessionId);
      }
    }
  }
  if (!seen) return { state: "absent", sessionIds: new Set() };
  return { state: "ok", sessionIds };
}