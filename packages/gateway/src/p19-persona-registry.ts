// ============================================================================
// p19-persona-registry.ts — P19-A (REV-G-001-73 / REV-G-001-74) —
// IDENTITÀ PERSONALE: the DURABLE registry of the EXPLICIT, REVOCABLE,
// VERIFIABLE associations between the FROZEN per-channel principals.
//
// WHAT THIS IS (contract §1): a durable registry of host-verified records
// that POPULATE the `PrincipalAssociation[]` vector the FROZEN primitives
// ALREADY anticipate (core/channel-authority-p14.ts: PrincipalAssociation,
// resolveAssociatedIdentities, mayShareIdentities, evaluateChannelAction) +
// the administration/revocation surface (the P17 chain discipline:
// proposta -> anteprima -> apply CAS -> invalidation; revoca ESPlicita) +
// the LIVE verification (content hash + correlated audit + independent
// counters at the witness level). It is NOT a second identity model: the
// principals remain the FROZEN per-channel ones; an association is a LINK
// between existing principals, NEVER a fusion.
//
// REGISTRY LOCATION (P19-BC01 — §1.3 / §11.1): the PairingStore reuse
// (option 1, namespaced `persona-association` via deriveBindingKey) was
// APPROVED as FIRST CHOICE, SUBDOTTA alla verifica di compatibilità. The
// verification (empirical, 2026-12-26) showed that cohabiting the
// PairingStore durable file (ordis-pairings.json) ALTERS the pairing
// semantics: PairingStore.#persist() REWRITES the whole file from its
// in-memory maps on EVERY issue/redeem, DESTROYING any
// persona-association record an external module wrote into the same file;
// preserving them would require modifying ordis-pairing.ts's write
// lifecycle — i.e. altering the EXISTING pairing contract, which BC01
// FORBIDS ("il contratto corrente di ordis-pairing.ts resta invariato").
// THEREFORE the ALTERNATIVE (§1.3 option 2) is ADOPTED: an ADDITIVE
// VERSIONED DOCUMENT following the P17AdminPolicyStore discipline (CAS
// versionato + canonicalHash + content hash re-evaluated at load +
// correlated audit). The DEDICATED `persona-association` NAMESPACE is
// PRESERVED: the record keys are derived through the EXISTING
// deriveBindingKey primitive (ordis-pairing.ts — NUL separator, refusal
// on NUL-containing identifiers: collision-free canonical keys, the SAME
// corruption-handling discipline). ordis-pairing.ts is NOT modified.
//
// INVARIANTS (the contract):
//  - ASSOCIAZIONE = VERIFICABILITÀ, NON AUTOTRITÀ: a record makes it
//    VERIFIABLE that two principals belong to the same person; it NEVER
//    grants one principal the other's authority. The effective authority
//    stays the CURRENT binding/device authority (shrink-only
//    intersection). An authority-EXPANDING association is CONTRARY to the
//    contract: a proposal carrying ANY authority content is REFUSED
//    EXPLICITLY (authority_expansion_refused). The "owner" profile stays
//    RESERVED (P17 validateEntries rejects "owner"; associations NEVER
//    carry a profile — MANU's owner authority still derives from the
//    VERIFIED binding only).
//  - NESSUNA TRANSITIVITÀ IMPLICITA (P19-BC02 / W13): the consumed shape
//    is the FROZEN PrincipalAssociation — resolveAssociatedIdentities
//    reports ONLY the DIRECT explicit links; A<->B + B<->C NEVER yields
//    A->C (an A->C access requires an explicitly authorized record).
//  - ABSENCE => NO SHARING (the FROZEN default is UNCHANGED): an absent
//    record / an empty vector => identities NEVER share (not even when
//    textually identical). An UNREADABLE store => an EXPLICIT fail-closed
//    refusal at the administration level; the LIVE seam reader resolves
//    to EMPTY (no sharing — never a silent allow).
//  - REVOCATION IS EXPLICIT + DURABLE (P19-BC15/BC05 discipline): each
//    mutation advances the version (the CAS handle); a revocation is an
//    EXPLICIT RECORD STATE ("revoked"), NEVER a silent deletion; the
//    record is DURATUREVO — after a restart the revocation is STILL in
//    force (no resurrection). Revocation removes the LINK: the principals
//    remain distinct and return to the FROZEN isolation from the NEXT
//    dispatch (LIVE read, never cached).
//  - ASSOCIATIONS are POPULATED from the durable host-verified records
//    ONLY — NEVER from message content or model input.
//
// NO second identity model / NO second cognitive runtime / NO new
// message broker / NO new PairingStore / NO new memory store / NO new
// dependencies / NO implicit authority expansion (Appendice B).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
// ============================================================================

import { existsSync, mkdirSync, readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "@o-harness/core";
import { canonicalHash } from "./p17-admin-store.ts";
import { deriveBindingKey, NAMESPACED_KEY_SEPARATOR } from "./ordis-pairing.ts";
import type { PrincipalAssociation } from "./core/channel-authority-p14.ts";

// ============================================================================
// Constants
// ============================================================================

export const P19_PERSONA_STORE_VERSION = 1;

/** The DEDICATED namespace of the association records (§11.1 BC01:
 *  "Namespace DEDICATO per i record di associazione (mai mescolati ai
 *  binding esistenti)"). The record keys are derived through the EXISTING
 *  deriveBindingKey primitive with this namespace as the platform part. */
export const P19_ASSOC_NAMESPACE = "persona-association";

/** The adapter-instance part of the record keys (the host composition
 *  identity — the records are NEVER keyed by channel-supplied content). */
export const P19_RECORD_ADAPTER_INSTANCE_ID = "p19-persona-registry";

// ============================================================================
// The record vocabulary (the consumed shape is the FROZEN
// PrincipalAssociation; the envelope adds ONLY versioning + revocation
// metadata — NO new shape is consumed by the FROZEN primitives)
// ============================================================================

export const P19_ASSOC_RECORD_STATES = ["active", "revoked"] as const;
export type P19AssocRecordState = (typeof P19_ASSOC_RECORD_STATES)[number];

/** One durable association record. `principal` + `associated` ARE the
 *  FROZEN PrincipalAssociation (the consumed shape — the envelope fields
 *  are NEVER consumed by the FROZEN primitives). */
export interface P19AssociationRecord {
  /** Host-assigned stable record id (NEVER derived from message content). */
  readonly recordId: string;
  /** The canonical namespaced key — derived by deriveBindingKey(P19_ASSOC_NAMESPACE,
   *  P19_RECORD_ADAPTER_INSTANCE_ID, recordId) (collision-free; NUL refused). */
  readonly recordKey: string;
  /** FROZEN PrincipalAssociation.principal — the canonical principal id. */
  readonly principal: string;
  /** FROZEN PrincipalAssociation.associated — the DIRECT explicit links ONLY
   *  (no implicit transitivity: the FROZEN resolveAssociatedIdentities
   *  reports ONLY what this record states). */
  readonly associated: readonly string[];
  /** The per-record version (advanced by EVERY mutation; revocation 1->2). */
  readonly version: number;
  /** "active" | "revoked" — the revocation is an EXPLICIT RECORD STATE,
   *  NEVER a silent deletion (the revoked record is a durable tombstone). */
  readonly state: P19AssocRecordState;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Present when state === "revoked" (the explicit revocation evidence). */
  readonly revokedAt?: number;
  /** Present when state === "revoked" (the host-resolved revoking actor). */
  readonly revokedBy?: string;
  /** The CREDENTIAL-FREE content hash (sha256 over the canonicalized
   *  semantic payload — re-verified at EVERY load: a truncated / altered
   *  record NEVER loads as authoritative). */
  readonly contentHash: string;
}

/** The versioned association document (the authoritative state — the SAME
 *  discipline as the P17AdminPolicyStore document). */
export interface P19PersonaDocument {
  /** The STORE FORMAT version (P19_PERSONA_STORE_VERSION — an unsupported
   *  format fails closed; DISTINCT from the CAS handle below). */
  readonly storeVersion: number;
  /** Monotonically increasing version — the CAS handle. */
  readonly version: number;
  /** sha256 over the canonicalized records (recomputed independently on
   *  EVERY load — a preview-identity / tamper-evidence component). */
  readonly contentHash: string;
  readonly records: readonly P19AssociationRecord[];
  /** ms epoch of the last successful write. */
  readonly updatedAt: number;
  /** The runtime-authenticated operator that wrote the document (host-
   *  resolved — NEVER a caller-supplied free string carrying credentials). */
  readonly updatedBy: string;
}

/** The initial (empty) document — version 0 (ABSENT record => NO sharing:
 *  the FROZEN default is the empty vector). */
export function emptyP19PersonaDocument(): P19PersonaDocument {
  return { storeVersion: P19_PERSONA_STORE_VERSION, version: 0, contentHash: canonicalHash([]), records: [], updatedAt: 0, updatedBy: "" };
}

/** The credential-free record content hash (the semantic payload ONLY —
 *  the timestamps are envelope metadata; the VERSION + the STATE are the
 *  mutable semantic components and ARE covered). */
export function p19RecordContentHash(rec: {
  readonly recordId: string;
  readonly principal: string;
  readonly associated: readonly string[];
  readonly version: number;
  readonly state: string;
}): string {
  return canonicalHash({
    recordId: rec.recordId,
    principal: rec.principal,
    associated: [...rec.associated],
    version: rec.version,
    state: rec.state,
  });
}

// ============================================================================
// Validation (the apply invariants — checked BEFORE any write)
// ============================================================================

/** The CLOSED vocabulary of FORBIDDEN authority keys: an association
 *  record NEVER carries authority content (an authority-EXPANDING
 *  association is CONTRARY to the contract — explicit refusal). The list
 *  covers the P17/FROZEN authority surfaces + the reserved "owner" label. */
export const P19_FORBIDDEN_AUTHORITY_KEYS: readonly string[] = [
  "policy", "profile", "grants", "grant", "authority", "ceiling",
  "privileged", "privilegedActions", "actionWhitelist", "authorizedRecipients",
  "authorizedDevices", "authorizedGroups", "readableMemory", "writableMemory",
  "owner", "role", "elevate", "transfer",
];

function hasNul(value: string): boolean {
  return value.includes(NAMESPACED_KEY_SEPARATOR);
}

/** Validate ONE proposal input (the closed vocabulary + the identity
 *  shape). Returns null when valid, else the explicit refusal reason. */
export function validateP19ProposalInput(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "proposal input must be an object";
  const obj = input as Record<string, unknown>;
  for (const key of P19_FORBIDDEN_AUTHORITY_KEYS) {
    if (key in obj) {
      return "authority_expansion_refused: an association NEVER carries authority content — the key '" + key + "' is FORBIDDEN (association = verificabilità, NON autorità; the 'owner' profile stays RESERVED)";
    }
  }
  if (typeof obj.principal !== "string" || obj.principal.trim().length === 0) return "principal must be a non-empty string";
  if (hasNul(obj.principal)) return "principal must not contain the namespace separator";
  if (!Array.isArray(obj.associated) || obj.associated.length === 0) return "associated must be a non-empty array (an association with NOTHING is not an association)";
  const seen = new Set<string>();
  for (const a of obj.associated) {
    if (typeof a !== "string" || a.trim().length === 0) return "every associated identity must be a non-empty string";
    if (hasNul(a)) return "associated identities must not contain the namespace separator";
    if (a === obj.principal) return "an association must NOT include the principal itself (self-association is meaningless)";
    if (seen.has(a)) return "duplicate associated identity: " + a;
    seen.add(a);
  }
  if (obj.recordId !== undefined && (typeof obj.recordId !== "string" || obj.recordId.trim().length === 0)) {
    return "recordId must be a non-empty string when supplied (host-assigned)";
  }
  if (obj.recordId !== undefined && hasNul(obj.recordId)) return "recordId must not contain the namespace separator";
  return null;
}

/** Validate the FULL record set of a document write (the structural +
 *  corruption-handling invariants). Returns null when valid, else the
 *  explicit refusal reason. */
export function validateP19Records(records: readonly P19AssociationRecord[]): string | null {
  if (!Array.isArray(records)) return "records must be an array";
  const seenIds = new Set<string>();
  const activePrincipals = new Set<string>();
  for (const r of records) {
    if (!r || typeof r !== "object") return "record malformed";
    if (typeof r.recordId !== "string" || r.recordId.trim().length === 0) return "record recordId missing";
    if (seenIds.has(r.recordId)) return "duplicate recordId: " + r.recordId;
    seenIds.add(r.recordId);
    // The canonical key is RE-DERIVED tamper-evidently (the SAME
    // collision-free discipline as the binding keys).
    let key;
    try {
      key = deriveBindingKey(P19_ASSOC_NAMESPACE, P19_RECORD_ADAPTER_INSTANCE_ID, r.recordId);
    } catch {
      return "record recordId cannot be namespaced (record " + r.recordId + ")";
    }
    if (r.recordKey !== key.canonical) return "record recordKey mismatch (record " + r.recordId + " — tampered canonical key)";
    if (typeof r.principal !== "string" || r.principal.trim().length === 0) return "record principal missing (id " + r.recordId + ")";
    if (!Array.isArray(r.associated) || r.associated.length === 0) return "record associated missing/empty (id " + r.recordId + ")";
    const seen = new Set<string>();
    for (const a of r.associated) {
      if (typeof a !== "string" || a.trim().length === 0) return "record associated identity malformed (id " + r.recordId + ")";
      if (a === r.principal) return "record must NOT include the principal itself (id " + r.recordId + ")";
      if (seen.has(a)) return "duplicate associated identity (id " + r.recordId + ")";
      seen.add(a);
    }
    if (!Number.isInteger(r.version) || r.version < 1) return "record version must be a positive integer (id " + r.recordId + ")";
    if (!P19_ASSOC_RECORD_STATES.includes(r.state)) return "record state '" + String(r.state) + "' not in the record-state vocabulary";
    if (!Number.isFinite(r.createdAt) || !Number.isFinite(r.updatedAt)) return "record timestamps malformed (id " + r.recordId + ")";
    if (r.state === "revoked") {
      if (!Number.isFinite(r.revokedAt ?? NaN)) return "a revoked record MUST carry revokedAt (the revocation is an EXPLICIT record — id " + r.recordId + ")";
      if (typeof r.revokedBy !== "string" || r.revokedBy.trim().length === 0) return "a revoked record MUST carry revokedBy (the host-resolved actor — id " + r.recordId + ")";
    } else {
      if (r.revokedAt !== undefined || r.revokedBy !== undefined) return "an active record MUST NOT carry revocation evidence (id " + r.recordId + ")";
    }
    if (r.contentHash !== p19RecordContentHash(r)) return "record content hash mismatch (record " + r.recordId + " — altered or truncated: fail closed)";
    if (r.state === "active") {
      // ONE active association per principal (a revoked record is a durable
      // tombstone; a NEW association is a NEW explicit record — the
      // tombstone trail stays auditable).
      if (activePrincipals.has(r.principal)) return "an ACTIVE association already exists for principal " + r.principal + " (a revoked tombstone may coexist, but TWO active records for the same principal are refused)";
      activePrincipals.add(r.principal);
    }
  }
  return null;
}

// ============================================================================
// The store (the P17AdminPolicyStore discipline: versioned CAS +
// canonicalHash + content hash re-evaluated at load + atomic write)
// ============================================================================

export interface P19PersonaStoreOptions {
  /** The gateway data directory (host-derived). */
  dataDir: string;
  /** Test seam: clock (default Date.now). */
  now?: () => number;
}

export type P19LoadState = "ok" | "absent" | "corrupt";

export type P19ApplyOutcome =
  | { readonly applied: true; readonly document: P19PersonaDocument }
  | { readonly applied: false; readonly reason: string; readonly code: "version_conflict" | "invalid_document" | "store_corrupt" | "write_failed" };

export class P19PersonaAssociationStore {
  #file: string;
  #auditFile: string;
  #now: () => number;
  #doc: P19PersonaDocument | null = null;
  #state: P19LoadState = "absent";
  #reason: string | undefined;

  constructor(opts: P19PersonaStoreOptions) {
    if (!opts || typeof opts.dataDir !== "string" || opts.dataDir.length === 0) {
      throw new Error("P19PersonaAssociationStore requires { dataDir }");
    }
    mkdirSync(join(opts.dataDir, "p19"), { recursive: true, mode: 0o700 });
    this.#file = join(opts.dataDir, "p19", "persona-associations.json");
    this.#auditFile = join(opts.dataDir, "p19", "persona-associations.audit.jsonl");
    this.#now = opts.now ?? (() => Date.now());
    this.#load();
  }

  #load(): void {
    if (!existsSync(this.#file)) {
      this.#state = "absent";
      this.#doc = null;
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.#file, "utf8")) as P19PersonaDocument;
      if (!raw || typeof raw !== "object" || typeof raw.version !== "number" || !Array.isArray(raw.records)) {
        this.#state = "corrupt";
        this.#reason = "persona-association document malformed";
        return;
      }
      if (raw.storeVersion !== P19_PERSONA_STORE_VERSION) {
        this.#state = "corrupt";
        this.#reason = "persona-association store format version " + String(raw.storeVersion) + " unsupported (fail closed)";
        return;
      }
      // FAIL CLOSED on a tampered record: the content hash is RE-VERIFIED
      // against the records on EVERY load (the P17AdminPolicyStore
      // discipline) — a truncated or altered file NEVER loads.
      if (canonicalHash(raw.records) !== raw.contentHash) {
        this.#state = "corrupt";
        this.#reason = "persona-association content hash mismatch (record altered or truncated)";
        return;
      }
      const err = validateP19Records(raw.records);
      if (err !== null) {
        this.#state = "corrupt";
        this.#reason = "persona-association record invalid: " + err;
        return;
      }
      this.#doc = raw;
      this.#state = "ok";
    } catch {
      this.#state = "corrupt";
      this.#reason = "persona-association file unreadable";
    }
  }

  /** The load state (fail-closed vocabulary; "corrupt" refuses every op —
   *  unreadable NEVER degrades to absent/allow). */
  loadState(): P19LoadState { return this.#state; }
  /** The corrupt reason (observational). */
  corruptReason(): string | undefined { return this.#reason; }
  /** The store file path (observational; the witnesses read it from DISK). */
  filePath(): string { return this.#file; }
  /** The correlated audit file path (append-only; observational). */
  auditFilePath(): string { return this.#auditFile; }

  /** The CURRENT authoritative document. A CORRUPT store THROWS (the
   *  administration surface fails closed — an unreadable store is NEVER
   *  treated as absent/empty at the administration level). */
  read(): P19PersonaDocument {
    if (this.#state === "corrupt") {
      throw new Error("persona-association store CORRUPT (" + (this.#reason ?? "unknown") + ") — fail closed");
    }
    return this.#doc ?? emptyP19PersonaDocument();
  }

  /** The CAS apply: the write happens ONLY at the expected version (the
   *  version check + the write are in the SAME synchronous boundary —
   *  Node single-threaded: no interleaving). A stale expectedVersion is
   *  REFUSED (version_conflict — a NEW preview is required). */
  applyIfVersion(expectedVersion: number, records: readonly P19AssociationRecord[], updatedBy: string): P19ApplyOutcome {
    if (this.#state === "corrupt") return { applied: false, code: "store_corrupt", reason: this.#reason ?? "store corrupt" };
    const current = this.read();
    if (current.version !== expectedVersion) {
      return { applied: false, code: "version_conflict", reason: "expected version " + String(expectedVersion) + " but the store is at version " + String(current.version) + " — stale write REFUSED (a NEW preview is required)" };
    }
    const invalid = validateP19Records(records);
    if (invalid !== null) return { applied: false, code: "invalid_document", reason: invalid };
    const next: P19PersonaDocument = {
      storeVersion: P19_PERSONA_STORE_VERSION,
      version: current.version + 1,
      contentHash: canonicalHash(records),
      records: [...records],
      updatedAt: this.#now(),
      updatedBy,
    };
    try {
      atomicWrite(this.#file, JSON.stringify(next, null, 2), 0o600);
    } catch (err) {
      // The write failed BEFORE the rename: the previous file stands =>
      // the previous state is PRESERVED.
      return { applied: false, code: "write_failed", reason: "atomic write failed: " + String(err instanceof Error ? err.message : err) };
    }
    this.#doc = next;
    this.#state = "ok";
    return { applied: true, document: next };
  }

  /** The number of audit lines already recorded (the correlation seq). */
  auditSeq(): number {
    if (!existsSync(this.#auditFile)) return 0;
    try {
      return readFileSync(this.#auditFile, "utf8").split("\n").filter((l) => l.trim().length > 0).length;
    } catch {
      return 0;
    }
  }

  /** Append ONE correlated audit line (append-only; credential-free). */
  appendAudit(line: Record<string, unknown>): void {
    try {
      appendFileSync(this.#auditFile, JSON.stringify(line) + "\n", { mode: 0o600 });
    } catch {
      // The audit append failure is REPORTED by the caller (the
      // auditIncomplete flag) — it is NEVER silent.
      throw new Error("persona-association audit append failed");
    }
  }
}

// ============================================================================
// The correlated audit (the P17 discipline: EVERY mutation is traced in a
// way CORRELATED to the record — credential-free content hash)
// ============================================================================

export const P19_AUDIT_OPS = ["propose", "preview", "apply", "revoke_preview", "revoke_apply", "refusal"] as const;
export type P19AuditOp = (typeof P19_AUDIT_OPS)[number];

export interface P19AuditLine {
  readonly seq: number;
  readonly at: number;
  readonly op: P19AuditOp;
  /** The host-resolved operator (NEVER a credential). */
  readonly actor: string;
  readonly recordId?: string;
  readonly recordKey?: string;
  readonly documentVersion?: number;
  readonly contentHash?: string;
  readonly detail: string;
}

/** The audit sink shape (the SAME discipline as the P17 audit sink — the
 *  gateway composition wires its EXISTING AuditStore; the registry ALSO
 *  writes its OWN append-only correlated JSONL — the durable trail). */
export interface P19AuditSink {
  note(event: string, meta?: Record<string, unknown>): void;
}

// ============================================================================
// The administration surface (the P17 chain discipline: proposta ->
// anteprima -> apply CAS -> invalidation; revoca ESPlicita)
// ============================================================================

export type P19RefusalCode =
  | "invalid_proposal"
  | "authority_expansion_refused"
  | "store_corrupt"
  | "preview_stale"
  | "preview_altered"
  | "version_conflict"
  | "write_failed"
  | "record_not_found"
  | "record_already_revoked"
  | "record_id_exists"
  | "invalid_document";

export type P19Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: P19RefusalCode; readonly reason: string };

/** The proposal input (the host-side explicit association act). The
 *  closed vocabulary REFUSES any authority content (the "owner" profile
 *  stays RESERVED; associations NEVER elevate a P17 profile). */
export interface P19AssociationProposalInput {
  /** Host-assigned stable record id. ABSENT => the service assigns a
   *  durable id at propose time (the handle carries it). */
  readonly recordId?: string;
  /** The canonical principal id (the FROZEN derivePrincipal shape). */
  readonly principal: string;
  /** The DIRECT explicit links (the FROZEN PrincipalAssociation.associated
   *  — no implicit transitivity is ever inferred). */
  readonly associated: readonly string[];
}

/** The validated proposal (the record key is DERIVED — the channel/caller
 *  NEVER chooses it). */
export interface P19AssociationProposal {
  readonly recordId: string;
  readonly principal: string;
  readonly associated: readonly string[];
  readonly recordKey: string;
}

/** The preview (side-effect-free; the CAS handle + the independently
 *  recomputed prospective identity). */
export interface P19AssociationPreview {
  readonly previewId: string;
  readonly kind: "association" | "revocation";
  readonly recordId: string;
  readonly recordKey: string;
  /** The store version the preview was taken at (the CAS handle). */
  readonly expectedVersion: number;
  /** The prospective document content hash — RECOMPUTED INDEPENDENTLY at
   *  apply time (a stale / altered / superseded preview => refusal). */
  readonly prospectiveContentHash: string;
  /** The EXACT prospective record set the preview was taken on (the apply
   *  RE-VALIDATES it structurally + re-computes its hash independently;
   *  the timestamps are envelope metadata — the CAS version check + the
   *  semantic recomputation are the tamper evidence). */
  readonly prospectiveRecords: readonly P19AssociationRecord[];
  readonly prospectiveRecordCount: number;
  readonly operator: string;
  readonly issuedAt: number;
}

export interface P19InvalidationEvent {
  readonly at: number;
  readonly reason: string;
  readonly operator: string;
  readonly recordId?: string;
  readonly documentVersion: number;
}

export interface P19PersonaAdminOptions {
  /** The gateway data directory (host-derived). */
  dataDir: string;
  /** Test seam: clock (default Date.now). */
  now?: () => number;
  /** The host audit sink (observational — the gateway wires its EXISTING
   *  AuditStore; ABSENT => the registry's own correlated JSONL only). */
  auditSink?: P19AuditSink;
}

export interface P19ApplyResult {
  readonly document: P19PersonaDocument;
  /** true when the durable write succeeded but the audit trail is
   *  INCOMPLETE (reported — NEVER silent). */
  readonly auditIncomplete: boolean;
  readonly invalidated: boolean;
}

export class P19PersonaAdministrationService {
  #store: P19PersonaAssociationStore;
  #now: () => number;
  #auditSink?: P19AuditSink;
  #subs = new Set<(ev: P19InvalidationEvent) => void>();
  #previewSeq = 0;

  constructor(opts: P19PersonaAdminOptions) {
    this.#store = new P19PersonaAssociationStore({ dataDir: opts.dataDir, ...(opts.now ? { now: opts.now } : {}) });
    this.#now = opts.now ?? (() => Date.now());
    this.#auditSink = opts.auditSink;
  }

  /** The store (observational — the witnesses read the DISK bytes). */
  store(): P19PersonaAssociationStore { return this.#store; }

  /** Subscribe to the invalidation events (the P17 discipline: the
   *  projections re-resolve after a mutation; the LIVE seam reader is the
   *  enforcement — the invalidation is observational). */
  onInvalidation(cb: (ev: P19InvalidationEvent) => void): () => void {
    this.#subs.add(cb);
    return () => { this.#subs.delete(cb); };
  }

  #audit(op: P19AuditOp, actor: string, detail: string, extra?: { recordId?: string; recordKey?: string; documentVersion?: number; contentHash?: string }): { line: P19AuditLine; incomplete: boolean } {
    const seq = this.#store.auditSeq() + 1;
    const line: P19AuditLine = {
      seq, at: this.#now(), op, actor, detail,
      ...(extra?.recordId !== undefined ? { recordId: extra.recordId } : {}),
      ...(extra?.recordKey !== undefined ? { recordKey: extra.recordKey } : {}),
      ...(extra?.documentVersion !== undefined ? { documentVersion: extra.documentVersion } : {}),
      ...(extra?.contentHash !== undefined ? { contentHash: extra.contentHash } : {}),
    };
    let incomplete = false;
    try {
      this.#store.appendAudit(line as unknown as Record<string, unknown>);
    } catch {
      incomplete = true;
    }
    try {
      this.#auditSink?.note("p19.persona." + op, line as unknown as Record<string, unknown>);
    } catch {
      incomplete = true;
    }
    return { line, incomplete };
  }

  #invalidate(reason: string, operator: string, recordId: string | undefined, documentVersion: number): void {
    const ev: P19InvalidationEvent = { at: this.#now(), reason, operator, documentVersion, ...(recordId !== undefined ? { recordId } : {}) };
    for (const cb of [...this.#subs]) {
      try { cb(ev); } catch { /* observational — a failing subscriber NEVER blocks the mutation */ }
    }
  }

  /** PROPOSTA (side-effect-free validation): the closed vocabulary + the
   *  identity shape + the namespaced key DERIVATION (the runtime derives
   *  the key — the caller NEVER chooses it). An authority-EXPANDING
   *  proposal is REFUSED EXPLICITLY (authority_expansion_refused). */
  propose(input: P19AssociationProposalInput, operator: string): P19Result<P19AssociationProposal> {
    if (typeof operator !== "string" || operator.trim().length === 0) {
      return { ok: false, code: "invalid_proposal", reason: "the operator must be a host-resolved non-empty string (NEVER a credential)" };
    }
    const invalid = validateP19ProposalInput(input);
    if (invalid !== null) {
      const code: P19RefusalCode = invalid.startsWith("authority_expansion_refused") ? "authority_expansion_refused" : "invalid_proposal";
      this.#audit("refusal", operator, invalid, { ...(input?.recordId !== undefined ? { recordId: String(input.recordId) } : {}) });
      return { ok: false, code, reason: invalid };
    }
    const recordId = typeof input.recordId === "string" && input.recordId.trim().length > 0 ? input.recordId.trim() : "p19-assoc-" + randomUUID().slice(0, 12);
    // The record_id collision check (a durable tombstone keeps its id —
    // a NEW association for the same principal is a NEW record id).
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    const doc = this.#store.read();
    if (doc.records.some((r) => r.recordId === recordId)) {
      return { ok: false, code: "record_id_exists", reason: "recordId " + recordId + " already exists (a NEW association needs a NEW host-assigned id)" };
    }
    let key;
    try {
      key = deriveBindingKey(P19_ASSOC_NAMESPACE, P19_RECORD_ADAPTER_INSTANCE_ID, recordId);
    } catch (err) {
      return { ok: false, code: "invalid_proposal", reason: "the recordId cannot be namespaced: " + String(err instanceof Error ? err.message : err) };
    }
    const proposal: P19AssociationProposal = {
      recordId,
      principal: input.principal,
      associated: [...input.associated],
      recordKey: key.canonical,
    };
    this.#audit("propose", operator, "association proposed: principal " + proposal.principal + " -> " + proposal.associated.join(", "), { recordId, recordKey: proposal.recordKey });
    return { ok: true, value: proposal };
  }

  /** ANTEPRIMA (side-effect-free): the prospective document identity
   *  (the CAS handle + the content hash RECOMPUTED INDEPENDENTLY at apply
   *  time). */
  preview(proposal: P19AssociationProposal, operator: string): P19Result<P19AssociationPreview> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    const doc = this.#store.read();
    const now = this.#now();
    const newRecord: P19AssociationRecord = {
      recordId: proposal.recordId,
      recordKey: proposal.recordKey,
      principal: proposal.principal,
      associated: [...proposal.associated],
      version: 1,
      state: "active",
      createdAt: now,
      updatedAt: now,
      contentHash: p19RecordContentHash({ recordId: proposal.recordId, principal: proposal.principal, associated: proposal.associated, version: 1, state: "active" }),
    };
    const prospective = [...doc.records, newRecord];
    const invalid = validateP19Records(prospective);
    if (invalid !== null) {
      this.#audit("refusal", operator, "preview refused: " + invalid, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: "invalid_document", reason: invalid };
    }
    this.#previewSeq += 1;
    const preview: P19AssociationPreview = {
      previewId: "p19-prev-" + String(this.#previewSeq) + "-" + randomUUID().slice(0, 8),
      kind: "association",
      recordId: proposal.recordId,
      recordKey: proposal.recordKey,
      expectedVersion: doc.version,
      prospectiveContentHash: canonicalHash(prospective),
      prospectiveRecords: prospective,
      prospectiveRecordCount: prospective.length,
      operator,
      issuedAt: now,
    };
    this.#audit("preview", operator, "association preview: " + preview.previewId + " at version " + String(doc.version), { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: doc.version, contentHash: preview.prospectiveContentHash });
    return { ok: true, value: preview };
  }

  /** CONFERMA (the CAS apply): the preview correspondence is RECOMPUTED
   *  INDEPENDENTLY (stale / altered / superseded => refusal), then the
   *  CAS write + the correlated audit + the invalidation. */
  apply(proposal: P19AssociationProposal, preview: P19AssociationPreview, operator: string): P19Result<P19ApplyResult> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    if (preview.kind !== "association" || preview.recordId !== proposal.recordId) {
      return { ok: false, code: "preview_altered", reason: "the preview does NOT correspond to the proposal (a NEW preview is required)" };
    }
    // The INDEPENDENT recomputation of the prospective identity: the
    // handle's hash is RE-COMPUTED from the prospective records + the
    // record set is RE-VALIDATED structurally at apply time (a stale /
    // altered / superseded preview => refusal).
    const prospective = preview.prospectiveRecords;
    if (canonicalHash(prospective) !== preview.prospectiveContentHash) {
      return { ok: false, code: "preview_altered", reason: "the prospective content hash was recomputed INDEPENDENTLY and DISAGREES with the preview (the handle was altered — a NEW preview is required)" };
    }
    const invalidAtApply = validateP19Records(prospective);
    if (invalidAtApply !== null) {
      return { ok: false, code: "invalid_document", reason: "the prospective record set is invalid at apply time: " + invalidAtApply };
    }
    const outcome = this.#store.applyIfVersion(preview.expectedVersion, prospective, operator);
    if (!outcome.applied) {
      const code: P19RefusalCode = outcome.code === "version_conflict" ? "version_conflict" : outcome.code === "store_corrupt" ? "store_corrupt" : outcome.code === "write_failed" ? "write_failed" : "invalid_document";
      this.#audit("refusal", operator, "apply refused (" + outcome.code + "): " + outcome.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: preview.expectedVersion });
      return { ok: false, code, reason: outcome.reason };
    }
    const audit = this.#audit("apply", operator, "association applied: record " + proposal.recordId + " (document version " + String(outcome.document.version) + ")", { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: outcome.document.version, contentHash: outcome.document.contentHash });
    this.#invalidate("association-applied", operator, proposal.recordId, outcome.document.version);
    return { ok: true, value: { document: outcome.document, auditIncomplete: audit.incomplete, invalidated: true } };
  }

  /** REVOCA — ANTEPRIMA (side-effect-free): the revocation is an EXPLICIT
   *  record mutation (the record is NEVER silently deleted: it becomes a
   *  durable "revoked" tombstone). */
  previewRevocation(recordId: string, operator: string): P19Result<P19AssociationPreview> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    const doc = this.#store.read();
    const rec = doc.records.find((r) => r.recordId === recordId);
    if (!rec) {
      return { ok: false, code: "record_not_found", reason: "record " + recordId + " NOT FOUND (nothing to revoke)" };
    }
    if (rec.state === "revoked") {
      return { ok: false, code: "record_already_revoked", reason: "record " + recordId + " is ALREADY revoked (a revocation is explicit + terminal; the tombstone stays durable)" };
    }
    const revoked: P19AssociationRecord = {
      ...rec,
      version: rec.version + 1,
      state: "revoked",
      updatedAt: this.#now(),
      revokedAt: this.#now(),
      revokedBy: operator,
      contentHash: p19RecordContentHash({ recordId: rec.recordId, principal: rec.principal, associated: rec.associated, version: rec.version + 1, state: "revoked" }),
    };
    const prospective = doc.records.map((r) => (r.recordId === recordId ? revoked : r));
    const invalid = validateP19Records(prospective);
    if (invalid !== null) {
      this.#audit("refusal", operator, "revocation preview refused: " + invalid, { recordId, recordKey: rec.recordKey });
      return { ok: false, code: "invalid_document", reason: invalid };
    }
    this.#previewSeq += 1;
    const preview: P19AssociationPreview = {
      previewId: "p19-revprev-" + String(this.#previewSeq) + "-" + randomUUID().slice(0, 8),
      kind: "revocation",
      recordId,
      recordKey: rec.recordKey,
      expectedVersion: doc.version,
      prospectiveContentHash: canonicalHash(prospective),
      prospectiveRecords: prospective,
      prospectiveRecordCount: prospective.length,
      operator,
      issuedAt: this.#now(),
    };
    this.#audit("revoke_preview", operator, "revocation preview: " + preview.previewId + " at version " + String(doc.version), { recordId, recordKey: rec.recordKey, documentVersion: doc.version, contentHash: preview.prospectiveContentHash });
    return { ok: true, value: preview };
  }

  /** REVOCA — CONFERMA (the CAS apply): the record becomes a durable
   *  "revoked" tombstone (the LINK is removed: the principals return to
   *  the FROZEN isolation from the NEXT dispatch — the LIVE seam reader
   *  re-reads the durable state; a restart re-derives the SAME revocation:
   *  NO resurrection). */
  applyRevocation(preview: P19AssociationPreview, operator: string): P19Result<P19ApplyResult> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    if (preview.kind !== "revocation") {
      return { ok: false, code: "preview_altered", reason: "the preview is NOT a revocation preview (a NEW preview is required)" };
    }
    const doc = this.#store.read();
    const rec = doc.records.find((r) => r.recordId === preview.recordId);
    if (!rec) {
      return { ok: false, code: "record_not_found", reason: "record " + preview.recordId + " NOT FOUND" };
    }
    if (rec.state === "revoked") {
      return { ok: false, code: "record_already_revoked", reason: "record " + preview.recordId + " is ALREADY revoked" };
    }
    // The INDEPENDENT recomputation + structural re-validation at apply
    // time (the handle's hash is RE-COMPUTED; the record set is
    // RE-VALIDATED — a stale / altered preview => refusal).
    const prospective = preview.prospectiveRecords;
    if (canonicalHash(prospective) !== preview.prospectiveContentHash) {
      return { ok: false, code: "preview_altered", reason: "the prospective content hash was recomputed INDEPENDENTLY and DISAGREES with the revocation preview (the handle was altered — a NEW preview is required)" };
    }
    const invalidAtApply = validateP19Records(prospective);
    if (invalidAtApply !== null) {
      return { ok: false, code: "invalid_document", reason: "the prospective record set is invalid at apply time: " + invalidAtApply };
    }
    if (rec.state === "revoked" || prospective.length !== doc.records.length) {
      return { ok: false, code: "preview_altered", reason: "the revocation preview does NOT correspond to the CURRENT record set (a NEW preview is required)" };
    }
    const outcome = this.#store.applyIfVersion(preview.expectedVersion, prospective, operator);
    if (!outcome.applied) {
      const code: P19RefusalCode = outcome.code === "version_conflict" ? "version_conflict" : outcome.code === "store_corrupt" ? "store_corrupt" : outcome.code === "write_failed" ? "write_failed" : "invalid_document";
      this.#audit("refusal", operator, "revocation apply refused (" + outcome.code + "): " + outcome.reason, { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: doc.version });
      return { ok: false, code, reason: outcome.reason };
    }
    const audit = this.#audit("revoke_apply", operator, "revocation applied: record " + preview.recordId + " is now a durable tombstone (document version " + String(outcome.document.version) + ")", { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: outcome.document.version, contentHash: outcome.document.contentHash });
    this.#invalidate("association-revoked", operator, preview.recordId, outcome.document.version);
    return { ok: true, value: { document: outcome.document, auditIncomplete: audit.incomplete, invalidated: true } };
  }
}

// ============================================================================
// The LIVE seam reader (the composition point of the associations vector —
// the SAME live-read discipline as the P17 seam: EVERY dispatch re-reads
// the durable state through a FRESH store load; NO cache; an UNREADABLE
// store resolves to EMPTY (no sharing — fail closed, NEVER a silent allow))
// ============================================================================

export const P19_ASSOC_RESOLUTION_STATES = ["records", "no_records", "store_unreadable"] as const;
export type P19AssocResolutionState = (typeof P19_ASSOC_RESOLUTION_STATES)[number];

export interface P19AssociationResolution {
  readonly state: P19AssocResolutionState;
  /** The FROZEN PrincipalAssociation vector consumed by the governed seam
   *  (ACTIVE records ONLY — a revoked tombstone NEVER shares). ALWAYS
   *  defined: an unreadable store resolves to EMPTY (no sharing). */
  readonly associations: readonly PrincipalAssociation[];
  /** The document version the resolution observed (observational — the
   *  witness correlates it with the administration apply/revoke result).
   *  -1 when the store was unreadable. */
  readonly version: number;
}

/** The LIVE document reader over a gateway dataDir: EVERY read constructs
 *  a FRESH P19PersonaAssociationStore — the FULL load discipline applies
 *  (the content hash is re-verified; a corrupt file THROWS => the caller
 *  fails closed). The reader NEVER caches: the administration service's
 *  CAS write is observed by the governed path at the NEXT dispatch (a
 *  revocation between turns is honoured — the same live-read discipline as
 *  the P17 seam and AUTH-06). */
export function p19LiveDocumentReader(dataDir: string): () => P19PersonaDocument {
  return () => new P19PersonaAssociationStore({ dataDir }).read();
}

/** The LIVE association resolution (the seam composition input): the
 *  ACTIVE records mapped to the FROZEN PrincipalAssociation shape. An
 *  UNREADABLE store => state "store_unreadable" + EMPTY vector (the
 *  governed path then stands on the FROZEN default: NO sharing — an
 *  explicit fail-closed refusal, NEVER an allow). */
export function p19AssociationResolution(
  readDocument: () => P19PersonaDocument,
): P19AssociationResolution {
  let doc: P19PersonaDocument;
  try {
    doc = readDocument();
  } catch {
    return { state: "store_unreadable", associations: [], version: -1 };
  }
  const active = doc.records.filter((r) => r.state === "active");
  return {
    state: active.length > 0 ? "records" : "no_records",
    associations: active.map((r) => ({ principal: r.principal, associated: [...r.associated] })),
    version: doc.version,
  };
}

/** The LIVE reader the governed seam consumes (the gateway composition
 *  wires THIS — a FRESH full load at EVERY dispatch; NO cache). */
export function p19LiveAssociationReader(dataDir: string): () => P19AssociationResolution {
  return () => p19AssociationResolution(p19LiveDocumentReader(dataDir));
}
