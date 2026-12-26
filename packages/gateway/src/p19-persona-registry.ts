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
// P19-R02 (REV-G-001-76 authorized rework, tranches R01+R02 — findings
// BC07 + BC08): the administration surface integrates the CURRENT P17
// administrative authority (the `authority` option — the gateway wires
// the hooks to the host authentication; within the WIRED gate every ABSENT
// hook FAILS CLOSED; a FRESH check runs immediately before persistence, so
// a DURABLE administrative revocation is honoured — a revoked operator can
// NEVER administer P19) and the P17 PREVIEW discipline (the operator-
// authority snapshot hash rides the preview; the BACKEND issuance registry
// previewId -> issuedAt is the authoritative record of the issued previews;
// apply / applyRevocation INDEPENDENTLY RECOMPUTE the prospective set from
// the ORIGINAL proposal + the CURRENT authoritative state — the client-
// carried preview fields are NEVER the source of the write; the optional
// previewValidityMs temporal gate fails closed on a malformed value). The
// store / CAS / tombstone / audit / invalidation discipline is UNCHANGED.
//
// P19-R07 (verdict REV-G-001-77, tranche R07 — finding BC08 refinement):
// (1) the preview temporal validity is FINITE — when `previewValidityMs`
// is ABSENT the constructor uses the SERVER-DEFINED DEFAULT
// (P19_DEFAULT_PREVIEW_VALIDITY_MS) so the wired profile NEVER stands on
// an unbounded "no expiry" configuration (a present-but-MALFORMED value
// keeps failing closed); (2) the preview identity EXPLICITLY comprehends
// the SIX elements the external direction listed — (a) the operator +
// its authority (operator / operatorAuthorityHash), (b) the requested
// operation (kind), (c) the Principal AND binding concerned (principal /
// associatedIdentities / recordId / recordKey), (d) the document version
// (expectedVersion), (e) the proposal content (prospectiveRecords /
// prospectiveContentHash), (f) the relevant AUTHORITATIVE dependencies
// (operatorAuthorityHash + expectedVersion + authoritativeStateHash —
// the P17-policy dependency is bound transitively through the
// effective-identities getter re-resolved at EVERY recomputation) — and
// the apply-time INDEPENDENT recomputation RE-DERIVES the SAME elements
// from the ORIGINAL proposal + the CURRENT authoritative state; (3) a
// SUCCESSFULLY applied preview is INVALIDATED (its previewId is deleted
// from the issuance registry BEFORE returning — it can NEVER be reused);
// (4) the issuance registry is BOUNDED
// (P19_ISSUED_PREVIEW_MAX_ENTRIES — the oldest entry is evicted, which
// is SAFE: an evicted previewId is simply not found at apply — fail
// closed); (5) the registry is IN-MEMORY by design: after a restart it
// is EMPTY and every preview issued BEFORE the restart is REFUSED (the
// registry is NEVER made durable — that would resurrect pre-restart
// previews, which is forbidden).
//
// P19-R09 (verdetto REV-G-001-78, tranche R09 — reperto BC12 "Identità
// dell'anteprima emessa"): the issuance registry CONSERVES SERVER-SIDE
// the FULL SEVEN-ELEMENT identity of EVERY issued preview
// (P19IssuedPreviewRecord): (1) the previewId; (2) il timestamp di
// emissione (the AUTHORITATIVE host clock); (3) l'identità canonica della
// proposta (recordId / recordKey / principal / associated — canonicalHash);
// (4) operatore e autorità corrente (operator / operatorAuthorityHash);
// (5) versione e dipendenze autorevoli (expectedVersion /
// authoritativeStateHash); (6) il tipo di Operazione (kind); (7)
// l'identità del risultato prospettico (the semantic hash of the
// independently reconstructed prospective record set). The conservation is
// INDEPENDENT of whatever content the client carries back: apply() /
// applyRevocation() compare the client-carried preview against the
// CONSERVED record element-by-element AND RE-DERIVE the authoritative
// dependencies against the CURRENT state — any mismatch is an explicit
// refusal (preview_altered / preview_stale). The SAME discipline rides the
// REVOCATION path (revocation previews carry the SAME verifiable
// identity). The existing bounds stand UNCHANGED: the 256-entry cap with
// oldest-first eviction, the FINITE expiry
// (P19_DEFAULT_PREVIEW_VALIDITY_MS), the consumption-after-success (the
// previewId is deleted from the registry on success), the
// invalidation-at-restart.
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

/** P19-R07 (BC08 refinement — verdict REV-G-001-77): the FINITE
 *  SERVER-DEFINED DEFAULT preview duration (ms). In the adoptable
 *  governed profile the temporal validity of a preview is NEVER
 *  unbounded: when the `previewValidityMs` option is ABSENT the
 *  constructor uses THIS finite default (300_000 ms = 5 minutes) so
 *  `#previewValidityMs` is ALWAYS a finite positive integer in the
 *  wired profile — the "ABSENT => no expiry" configuration NEVER
 *  stands. A present-but-MALFORMED value keeps failing closed
 *  (preview_validity_misconfigured — the R02 discipline UNCHANGED). The
 *  default is HARMLESS for the gate-ABSENT baseline witnesses (they
 *  preview -> apply synchronously within milliseconds — verified). */
export const P19_DEFAULT_PREVIEW_VALIDITY_MS = 300_000;

/** P19-R07 (BC08 refinement): the BOUND of the BACKEND issuance
 *  registry. `#issuedPreviews` is an IN-MEMORY Map (deliberately NOT
 *  durable — a preview issued BEFORE a process/Gateway RESTART is
 *  REFUSED at apply because the registry is EMPTY and is NEVER
 *  resurrected). To prevent unbounded growth the registry is capped at
 *  THIS MANY live entries: when an insert would exceed the cap the
 *  OLDEST entry (by issuedAt — ties broken by insertion order) is
 *  EVICTED. Eviction is SAFE: an evicted previewId is simply NOT FOUND
 *  at apply => the explicit refusal (preview_not_verifiable) — fail
 *  closed. */
export const P19_ISSUED_PREVIEW_MAX_ENTRIES = 256;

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

  /** P19-R04 (BC10 — REV-G-001-76): the FRESH DISK read + parse +
   *  validate discipline — ONE shared implementation used by BOTH
   *  #load() (the construction-time load) AND applyIfVersion() (the
   *  pre-write re-read): the CAS check is ALWAYS against the CURRENT
   *  persisted state, NEVER against a stale in-memory cache. Returns the
   *  OBSERVED state WITHOUT mutating the instance cache. */
  #readDisk(): { state: P19LoadState; doc: P19PersonaDocument | null; reason: string | undefined } {
    if (!existsSync(this.#file)) {
      return { state: "absent", doc: null, reason: undefined };
    }
    try {
      const raw = JSON.parse(readFileSync(this.#file, "utf8")) as P19PersonaDocument;
      if (!raw || typeof raw !== "object" || typeof raw.version !== "number" || !Array.isArray(raw.records)) {
        return { state: "corrupt", doc: null, reason: "persona-association document malformed" };
      }
      if (raw.storeVersion !== P19_PERSONA_STORE_VERSION) {
        return { state: "corrupt", doc: null, reason: "persona-association store format version " + String(raw.storeVersion) + " unsupported (fail closed)" };
      }
      // FAIL CLOSED on a tampered record: the content hash is RE-VERIFIED
      // against the records on EVERY read (the P17AdminPolicyStore
      // discipline) — a truncated or altered file NEVER loads.
      if (canonicalHash(raw.records) !== raw.contentHash) {
        return { state: "corrupt", doc: null, reason: "persona-association content hash mismatch (record altered or truncated)" };
      }
      const err = validateP19Records(raw.records);
      if (err !== null) {
        return { state: "corrupt", doc: null, reason: "persona-association record invalid: " + err };
      }
      return { state: "ok", doc: raw, reason: undefined };
    } catch {
      return { state: "corrupt", doc: null, reason: "persona-association file unreadable" };
    }
  }

  #load(): void {
    const observed = this.#readDisk();
    this.#state = observed.state;
    this.#reason = observed.reason;
    this.#doc = observed.doc;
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
   *  REFUSED (version_conflict — a NEW preview is required).
   *
   *  P19-R04 (BC10 — REV-G-001-76): COHERENCE OF THE CAS CHECK. The
   *  version check RE-READS the file FRESH from disk through the SAME
   *  #readDisk() discipline used by the construction-time load — it is
   *  NEVER the in-memory cached document. OWNERSHIP MODEL: the
   *  administration service is the SINGLE OWNER of a given dataDir (the
   *  Gateway constructs ONE per dataDir); WITHIN a process the
   *  synchronous check+write boundary keeps the CAS atomic (Node
   *  single-threaded). The FRESH re-read is the COHERENCE GUARANTEE
   *  among concurrent administrative instances over the SAME dataDir: a
   *  second instance whose cache is stale observes the first instance's
   *  write AT its version check => version_conflict, and the LOST
   *  UPDATE never lands. */
  applyIfVersion(expectedVersion: number, records: readonly P19AssociationRecord[], updatedBy: string): P19ApplyOutcome {
    if (this.#state === "corrupt") return { applied: false, code: "store_corrupt", reason: this.#reason ?? "store corrupt" };
    // BC10: the FRESH re-read (the SAME read/parse/validate discipline as
    // the construction-time load — ONE shared implementation, NO
    // divergent logic). A file corrupted EXTERNALLY after construction is
    // ALSO discovered HERE (fail closed — store_corrupt, NEVER a silent
    // allow).
    const observed = this.#readDisk();
    if (observed.state === "corrupt") {
      this.#state = "corrupt";
      this.#reason = observed.reason;
      return { applied: false, code: "store_corrupt", reason: observed.reason ?? "store corrupt" };
    }
    const current = observed.doc ?? emptyP19PersonaDocument();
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
// P19-R02 (BC07 — REV-G-001-76): the HOST AUTHORITY SOURCE (the authority
// gate). The GATEWAY wires the hooks to the CURRENT P17 administrative
// authority: the operator is DERIVED FROM / VERIFIED AGAINST host
// authentication (NEVER an arbitrary client-supplied string) and the
// BINDINGS that are the object of the association are HOST-VERIFIED. The
// registry DEFINES the option and CALLS it at EVERY administration act
// (propose / preview / apply / previewRevocation / applyRevocation) with a
// FRESH check immediately before persistence — a DURABLE administrative
// revocation is honoured (the authority source re-resolves at EVERY call:
// a revoked operator can NEVER administer P19).
//
// ENFORCEMENT SEMANTICS (the GATE):
//  - the gate WIRED (the `authority` option PRESENT): EVERY hook ABSENT
//    FAILS CLOSED for the administration acts (the explicit refusal codes
//    operator_unauthenticated / administration_not_authorized /
//    binding_not_verified — NEVER a silent allow); a hook that THROWS
//    fails closed too.
//  - the gate ABSENT (the `authority` option undefined): the P19-A
//    baseline stands byte-identically (the FROZEN P19-A witnesses ride
//    it — the "gate ABSENT" composition the directive preserves). The
//    PRODUCTION composition (the gateway) WIRES the gate: an unwired
//    gateway is a MISCONFIGURATION the wiring tranche must not ship.
// ============================================================================

/** P19-R02 (BC07): the decision of an authority hook (the SAME shape the
 *  P17 authority entries use: ok => the act may proceed; NOT ok => the
 *  explicit refusal — the hook NEVER silently degrades). */
export type P19AuthorityDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly reason: string };

/** P19-R02 (BC07): the HOST AUTHORITY SOURCE. The hooks receive ONLY the
 *  host-resolved values the service derived (the operator / the principal
 *  / the associated identities of the proposal) — NEVER a credential and
 *  NEVER an arbitrary client-chosen handle. */
export interface P19AuthoritySource {
  /** The operator authorization (host authentication): the operator HOLDS
   *  the administrative authority. The gateway wires it to the CURRENT P17
   *  authority (the host-authorized identity set — the DURABLE revocation
   *  is respected by the authority source: a revoked operator can NEVER
   *  administer P19). */
  authorizeOperator?: (operator: string) => P19AuthorityDecision;
  /** The BINDING verification: the proposal's principal AND every
   *  associated identity are HOST-VERIFIED principals (NEVER arbitrary
   *  values). */
  authorizeBinding?: (principal: string, associated: readonly string[]) => P19AuthorityDecision;
  /** The effective host-authorized identity set (the authority snapshot
   *  input — the preview identity's operatorAuthorityHash re-resolves it
   *  at EVERY recomputation, so an authority change between preview and
   *  apply => preview_stale). ABSENT => the snapshot covers the operator
   *  id ONLY. */
  effectiveIdentities?: () => readonly string[];
}

// ============================================================================
// The administration surface (the P17 chain discipline: proposta ->
// anteprima -> apply CAS -> invalidation; revoca ESPlicita)
// ====================================================================

export type P19RefusalCode =
  | "invalid_proposal"
  | "authority_expansion_refused"
  | "store_corrupt"
  | "preview_stale"
  | "preview_altered"
  // P19-R02 (BC08 — REV-G-001-76): the preview TEMPORAL VALIDITY + the
  // BACKEND issuance registry (the P17-R08 discipline): an EXPIRED preview
  // (the MAXIMUM PREVIEW DURATION elapsed over the AUTHORITATIVE host
  // clock), a preview the BACKEND NEVER issued / a future-dated one, and a
  // present-but-MALFORMED previewValidityMs (fail closed — NEVER silently
  // dropped to "no validity").
  | "preview_expired"
  | "preview_not_verifiable"
  | "preview_validity_misconfigured"
  // P19-R02 (BC07 — REV-G-001-76): the EFFECTIVE administrative authority
  // — the operator must be DERIVED FROM / VERIFIED AGAINST host
  // authentication and the BINDINGS that are the object of the association
  // must be HOST-VERIFIED (NEVER arbitrary client-supplied values).
  | "operator_unauthenticated"
  | "administration_not_authorized"
  | "binding_not_verified"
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
 *  recomputed prospective identity).
 *
 *  P19-R07 (BC08 refinement — verdict REV-G-001-77): the preview
 *  identity EXPLICITLY COMPREHENDS the SIX elements below (each field's
 *  role is documented inline); the apply-time INDEPENDENT recomputation
 *  RE-DERIVES the SAME six elements from the ORIGINAL proposal + the
 *  CURRENT authoritative state — ANY change between preview and apply
 *  => refusal. */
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
  /** P19-R02 (BC08): the operator-authority snapshot hash (the P17
   *  #recomputeIdentity discipline: canonicalHash({ operator,
   *  gateIdentities })). The apply-time recomputation RE-RESOLVES it from
   *  the CURRENT authority source, so an authority change between preview
   *  and apply => preview_stale. The client can NEVER re-stamp it: the
   *  issuance registry binds previewId -> issuedAt over the AUTHORITATIVE
   *  host clock. */
  readonly operatorAuthorityHash: string;
  /** P19-R07 (BC08 refinement — element (c): the Principal AND binding
   *  concerned): the PRINCIPAL the operation concerns (association: the
   *  proposal's principal; revocation: the target record's principal).
   *  RE-DERIVED at apply from the ORIGINAL proposal / the CURRENT
   *  authoritative record — a mismatch => refusal (preview_altered). */
  readonly principal: string;
  /** P19-R07 (BC08 refinement — element (c)): the ASSOCIATED identities
   *  the operation concerns (association: the proposal's associated
   *  identities; revocation: the target record's associated
   *  identities). RE-VERIFIED at apply — a mismatch => refusal
   *  (preview_altered). */
  readonly associatedIdentities: readonly string[];
  /** P19-R07 (BC08 refinement — element (f): the relevant AUTHORITATIVE
   *  DEPENDENCIES): the registry document content hash at issuance (the
   *  authoritative state the preview was taken on — DISTINCT from the
   *  version handle `expectedVersion` and from the operator-authority
   *  snapshot `operatorAuthorityHash`). RE-RESOLVED at apply from the
   *  CURRENT document — a mismatch => refusal (preview_stale). */
  readonly authoritativeStateHash: string;
}

/** P19-R09 (BC12 — verdetto REV-G-001-78): the CONSERVED identity of the
 *  ISSUED preview ("Identità dell'anteprima emessa"). The backend
 *  CONSERVES these SEVEN elements SERVER-SIDE at issuance (in the
 *  IN-MEMORY bounded issuance registry — the SAME registry that already
 *  carried previewId -> issuedAt), INDEPENDENT of whatever content the
 *  client carries back at apply / applyRevocation:
 *   (1) previewId; (2) il timestamp di emissione; (3) l'identità canonica
 *   della proposta; (4) operatore e autorità corrente; (5) versione e
 *   dipendenze autorevoli; (6) il tipo di Operazione; (7) l'identità del
 *   risultato prospettico.
 *  The record is built EXCLUSIVELY from server-side values at issuance
 *  (the ORIGINAL proposal / the CURRENT target record, the CURRENT
 *  document, the re-resolved authority snapshot) — the client can NEVER
 *  write it. At apply / applyRevocation the client-carried preview is
 *  compared against it element-by-element AND the authoritative
 *  dependencies are RE-DERIVED against the CURRENT state: any mismatch is
 *  an explicit refusal (preview_altered / preview_stale). The SAME
 *  discipline rides BOTH issuance sites (association + revocation). */
export interface P19IssuedPreviewRecord {
  /** (1) the preview id (the issuance-registry key). */
  readonly previewId: string;
  /** (2) the issuance timestamp (the AUTHORITATIVE host clock — the
   *  validity can NEVER be extended by re-stamping). */
  readonly issuedAt: number;
  /** (6) the operation type ("association" | "revocation"). */
  readonly kind: "association" | "revocation";
  /** (3) the canonical identity of the proposal: canonicalHash over
   *  { recordId, recordKey, principal, associated } — RE-DERIVED at apply
   *  from the ORIGINAL proposal (association path) / the CURRENT target
   *  record (revocation path). */
  readonly proposalIdentityHash: string;
  /** (4) the operator + its current authority at issuance (the operator
   *  is host-resolved; the snapshot hash re-resolves the effective set). */
  readonly operator: string;
  readonly operatorAuthorityHash: string;
  /** (5) the authoritative version + dependencies at issuance (the CAS
   *  handle + the registry document content hash). */
  readonly expectedVersion: number;
  readonly authoritativeStateHash: string;
  /** (7) the identity of the prospective outcome: the SEMANTIC hash of
   *  the independently reconstructed prospective record set (timestamps
   *  are envelope metadata — the semantic content is the identity). */
  readonly prospectiveIdentityHash: string;
}

/** P19-R09 (BC12): the canonical identity hash of a proposal / of the
 *  revocation target — element (3) of the conserved seven-element issued-
 *  preview identity. The SAME canonicalization rides BOTH paths (the
 *  association proposal / the current target record). */
export function p19ProposalIdentityHash(input: {
  readonly recordId: string;
  readonly recordKey: string;
  readonly principal: string;
  readonly associated: readonly string[];
}): string {
  return canonicalHash({
    recordId: input.recordId,
    recordKey: input.recordKey,
    principal: input.principal,
    associated: [...input.associated],
  });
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
  /** P19-R02 (BC07): the HOST AUTHORITY SOURCE (the authority gate — the
   *  gateway wires it to the CURRENT P17 administrative authority). See
   *  the enforcement semantics above: within the WIRED gate every ABSENT
   *  hook FAILS CLOSED for the administration acts; the gate ABSENT stands
   *  the P19-A baseline byte-identically. */
  authority?: P19AuthoritySource;
  /** P19-R02 (BC08) / P19-R07 (BC08 refinement — verdict
   *  REV-G-001-77): the MAXIMUM PREVIEW DURATION (ms) — the BACKEND-
   *  VERIFIED temporal validity of the preview over the AUTHORITATIVE host
   *  clock (this.#now — NEVER a client-supplied value). PRESENT (a
   *  positive integer) => an EXPIRED preview is REFUSED (preview_expired)
   *  and a future-dated one is REFUSED (preview_not_verifiable). ABSENT =>
   *  the FINITE SERVER-DEFINED DEFAULT stands (P19_DEFAULT_PREVIEW_
   *  VALIDITY_MS — in the adoptable governed profile the temporal
   *  validity is ALWAYS finite; the "no expiry" configuration NEVER
   *  stands). A present-but-MALFORMED value FAILS CLOSED
   *  (preview_validity_misconfigured — it is NEVER silently dropped to
   *  "no validity"). The issuance registry + the independent
   *  recomputation + the operator-authority binding ALWAYS apply (BC08). */
  previewValidityMs?: number;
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
  // P19-R02 (BC07): the HOST AUTHORITY SOURCE (the authority gate — the
  // gateway wires it to the CURRENT P17 administrative authority; ABSENT
  // => the P19-A baseline stands byte-identically).
  #authority: P19AuthoritySource | undefined;
  // P19-R02 (BC08) / P19-R07 (BC08 refinement): the temporal-validity
  // configuration — ALWAYS a finite positive integer in the wired
  // profile (the server-defined default P19_DEFAULT_PREVIEW_VALIDITY_MS
  // when the option is ABSENT; the "undefined => no expiry"
  // configuration NEVER stands), the fail-closed malformed-configuration
  // diagnostic (the ONLY path that leaves the validity unset), and the
  // BOUNDED BACKEND issuance registry (previewId -> the CONSERVED
  // SEVEN-ELEMENT issued-preview identity — P19IssuedPreviewRecord: the
  // authoritative record of the previews THIS service issued, capped at
  // P19_ISSUED_PREVIEW_MAX_ENTRIES live entries with oldest-first
  // eviction; the temporal input is NEVER the client-carried value, so
  // the client can NEVER extend the validity autonomously, and the
  // conserved identity is INDEPENDENT of whatever content the client
  // carries back — P19-R09 BC12).
  #previewValidityMs: number | undefined;
  #validityConfigError: string | undefined;
  #issuedPreviews: Map<string, P19IssuedPreviewRecord> = new Map();

  constructor(opts: P19PersonaAdminOptions) {
    this.#store = new P19PersonaAssociationStore({ dataDir: opts.dataDir, ...(opts.now ? { now: opts.now } : {}) });
    this.#now = opts.now ?? (() => Date.now());
    this.#auditSink = opts.auditSink;
    this.#authority = opts.authority;
    // P19-R02 (BC08) / P19-R07 (BC08 refinement): a present-but-
    // MALFORMED previewValidityMs FAILS CLOSED (every preview issuance /
    // verification refuses with preview_validity_misconfigured — a
    // malformed security configuration is NEVER silently dropped to "no
    // validity"). ABSENT => the FINITE SERVER-DEFINED DEFAULT stands (in
    // the adoptable governed profile the temporal validity is ALWAYS
    // finite — the "no expiry" configuration NEVER stands).
    if (opts.previewValidityMs !== undefined) {
      const v = opts.previewValidityMs;
      if (typeof v === "number" && Number.isInteger(v) && v > 0) {
        this.#previewValidityMs = v;
      } else {
        this.#validityConfigError = "previewValidityMs must be a positive integer number of milliseconds (got " + String(v) + ")";
      }
    } else {
      this.#previewValidityMs = P19_DEFAULT_PREVIEW_VALIDITY_MS;
    }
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

  // ------------------------------------------------------------------
  // P19-R02 (BC07 / BC08 — REV-G-001-76): the authority + preview-
  // integrity internals. The FRESH authority check runs at EVERY
  // administration act AND immediately before persistence (inside apply /
  // applyRevocation — a revocation between preview and apply is honoured);
  // the preview identity is INDEPENDENTLY RECOMPUTED from the ORIGINAL
  // proposal + the CURRENT authoritative state (the client-carried preview
  // fields are NEVER the source of the write).
  // ------------------------------------------------------------------

  /** The FRESH operator authorization (BC07). The authority gate WIRED =>
   *  the hook decides (a hook ABSENT FAILS CLOSED — the administration act
   *  is NEVER performed on an unverified operator; a throwing hook fails
   *  closed). The gate ABSENT => the P19-A baseline stands. */
  #authorizeOperator(operator: string): { ok: true } | { ok: false; code: P19RefusalCode; reason: string } {
    if (typeof operator !== "string" || operator.trim().length === 0) {
      return { ok: false, code: "operator_unauthenticated", reason: "the operator must be a host-resolved non-empty string (NEVER a credential)" };
    }
    const src = this.#authority;
    if (src === undefined) return { ok: true }; // the gate ABSENT: the P19-A baseline stands
    if (typeof src.authorizeOperator !== "function") {
      return { ok: false, code: "administration_not_authorized", reason: "the authority source does NOT configure the operator authorization hook — FAIL CLOSED (the administration act is NEVER performed on an unverified operator)" };
    }
    let decision: P19AuthorityDecision;
    try {
      decision = src.authorizeOperator(operator);
    } catch (err) {
      return { ok: false, code: "administration_not_authorized", reason: "the operator authorization hook THREW (" + String(err instanceof Error ? err.message : err) + ") — FAIL CLOSED" };
    }
    if (!decision || decision.ok !== true) {
      return { ok: false, code: "administration_not_authorized", reason: "the operator does NOT hold the administrative authority: " + String(decision?.reason ?? "the authority hook refused") };
    }
    return { ok: true };
  }

  /** The FRESH binding verification (BC07): the proposal's principal +
   *  associated identities are HOST-VERIFIED principals (NEVER arbitrary
   *  values). The gate WIRED => the hook decides (a hook ABSENT FAILS
   *  CLOSED); the gate ABSENT => the P19-A baseline stands. */
  #authorizeBinding(principal: string, associated: readonly string[]): { ok: true } | { ok: false; code: P19RefusalCode; reason: string } {
    const src = this.#authority;
    if (src === undefined) return { ok: true }; // the gate ABSENT: the P19-A baseline stands
    if (typeof src.authorizeBinding !== "function") {
      return { ok: false, code: "binding_not_verified", reason: "the authority source does NOT configure the binding verification hook — FAIL CLOSED (an association is NEVER built on unverified principals)" };
    }
    let decision: P19AuthorityDecision;
    try {
      decision = src.authorizeBinding(principal, associated);
    } catch (err) {
      return { ok: false, code: "binding_not_verified", reason: "the binding verification hook THREW (" + String(err instanceof Error ? err.message : err) + ") — FAIL CLOSED" };
    }
    if (!decision || decision.ok !== true) {
      return { ok: false, code: "binding_not_verified", reason: "the binding is NOT host-verified: " + String(decision?.reason ?? "the verification hook refused") };
    }
    return { ok: true };
  }

  /** The operator-authority snapshot (BC08 — the P17 #recomputeIdentity
   *  discipline): canonicalHash({ operator, gateIdentities }) — the
   *  effective set is RE-RESOLVED through the authority source's getter at
   *  EVERY recomputation (a revocation / authority change between preview
   *  and apply changes the hash => preview_stale). A throwing getter
   *  FAILS CLOSED. */
  #authoritySnapshot(operator: string): { ok: true; hash: string } | { ok: false; reason: string } {
    const identities = this.#authority?.effectiveIdentities;
    let gateIdentities: readonly string[] = [];
    if (typeof identities === "function") {
      try {
        gateIdentities = [...identities()].sort();
      } catch (err) {
        return { ok: false, reason: "the effective-identities getter THREW (" + String(err instanceof Error ? err.message : err) + ") — FAIL CLOSED" };
      }
    }
    return { ok: true, hash: canonicalHash({ operator, gateIdentities }) };
  }

  /** The semantic record-set hash (BC08): the INDEPENDENT recomputation
   *  compares the SEMANTIC content ONLY (recordId / recordKey / principal
   *  / associated / version / state / the revoking actor — the timestamps
   *  are envelope metadata, the FROZEN P19-A discipline). */
  #semanticSetHash(records: readonly P19AssociationRecord[]): string {
    return canonicalHash(records.map((r) => canonicalHash({
      recordId: r.recordId,
      recordKey: r.recordKey,
      principal: r.principal,
      associated: [...r.associated],
      version: r.version,
      state: r.state,
      revokedBy: r.state === "revoked" ? r.revokedBy ?? "" : "",
    })));
  }

  /** P19-R07 (BC08 refinement): the BOUNDED issuance-registry insert —
   *  the registry NEVER grows unboundedly: when the insert would exceed
   *  P19_ISSUED_PREVIEW_MAX_ENTRIES the OLDEST entry (by issuedAt — ties
   *  broken by insertion order) is EVICTED. Eviction is SAFE: an evicted
   *  previewId is simply NOT FOUND at apply => the explicit refusal
   *  (preview_not_verifiable) — fail closed. */
  #recordIssuedPreview(record: P19IssuedPreviewRecord): void {
    this.#issuedPreviews.set(record.previewId, record);
    if (this.#issuedPreviews.size > P19_ISSUED_PREVIEW_MAX_ENTRIES) {
      let oldestId: string | undefined;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [id, rec] of this.#issuedPreviews) {
        if (rec.issuedAt < oldestAt) { oldestAt = rec.issuedAt; oldestId = id; }
      }
      if (oldestId !== undefined) this.#issuedPreviews.delete(oldestId);
    }
  }

  /** P19-R07 (observational): the number of LIVE issuance-registry
   *  entries (bounded by P19_ISSUED_PREVIEW_MAX_ENTRIES). */
  issuedPreviewCount(): number { return this.#issuedPreviews.size; }

  /** P19-R09 (BC12 — observational): the CONSERVED seven-element identity
   *  record of an issued preview (the witnesses read the SERVER-SIDE
   *  conserved identity — INDEPENDENT of the client-carried preview
   *  content). ABSENT => the preview was NEVER issued / was consumed /
   *  was evicted (fail closed at apply). */
  issuedPreviewRecord(previewId: string): P19IssuedPreviewRecord | undefined {
    return this.#issuedPreviews.get(previewId);
  }

  /** P19-R02 (BC08): the issuance-registry + temporal-validity verification
   *  (the P17 verifyPreview discipline). The registry lookup + the
   *  issuedAt match ALWAYS apply (an unissued / forged handle =>
   *  preview_not_verifiable; a client-re-stamped issuedAt =>
   *  preview_altered). The MAXIMUM PREVIEW DURATION is verified by the
   *  BACKEND over the AUTHORITATIVE host clock (this.#now — NEVER a
   *  client-supplied value) ONLY when the validity is CONFIGURED (the
   *  temporal seam is opt-in); a MALFORMED configuration fails closed
   *  (preview_validity_misconfigured). */
  #verifyIssuedPreview(preview: P19AssociationPreview): { ok: true; issued: P19IssuedPreviewRecord } | { ok: false; code: P19RefusalCode; reason: string } {
    if (this.#validityConfigError !== undefined) {
      return { ok: false, code: "preview_validity_misconfigured", reason: "the preview temporal validity is MISCONFIGURED: " + this.#validityConfigError + " (fail closed — a malformed configuration NEVER degrades to \"no validity\")" };
    }
    // P19-R09 (BC12): the registry lookup returns the CONSERVED
    // SEVEN-ELEMENT identity record of the issued preview (the SAME
    // lookup discipline — an unissued / forged / consumed / evicted id
    // is NOT FOUND => fail closed).
    const issued = this.#issuedPreviews.get(preview.previewId);
    const issuedAt = issued?.issuedAt;
    if (issued === undefined || issuedAt === undefined) {
      return { ok: false, code: "preview_not_verifiable", reason: "the preview was NEVER issued by this backend (an unissued / forged handle — the identity is NOT verifiable): a NEW evaluation is required" };
    }
    if (preview.issuedAt !== issuedAt) {
      return { ok: false, code: "preview_altered", reason: "the preview was re-stamped by the client (the issuedAt does not match the BACKEND issuance record — the validity can NEVER be extended autonomously): a NEW evaluation is required" };
    }
    if (this.#previewValidityMs !== undefined) {
      const now = this.#now();
      if (issuedAt > now) {
        return { ok: false, code: "preview_not_verifiable", reason: "the preview issuance date is INCONSISTENT (the backend issuance record postdates the host clock now — a future-dated preview is NOT verifiable): a NEW evaluation is required" };
      }
      if (now - issuedAt > this.#previewValidityMs) {
        return { ok: false, code: "preview_expired", reason: "the MAXIMUM PREVIEW DURATION (" + String(this.#previewValidityMs) + " ms) elapsed between the backend issuance (" + String(issuedAt) + ") and the confirmation (" + String(now) + ") over the AUTHORITATIVE host clock — the preview EXPIRED: a NEW evaluation is required" };
      }
    }
    return { ok: true, issued };
  }

  /** P19-R09 (BC12 — "Identità dell'anteprima emessa"): the SEVEN-ELEMENT
   *  CONSERVED-IDENTITY verification — the SERVER-SIDE conserved record of
   *  the issued preview is compared against the client-carried preview
   *  INDEPENDENT of whatever content the client returns:
   *   - (6) the operation type (kind);
   *   - (3) the canonical identity of the proposal (RE-DERIVED at the call
   *     site from the ORIGINAL proposal / the CURRENT target record);
   *   - (4) the operator (the apply-time operator must BE the issuing
   *     operator conserved in the record);
   *   - (5) the authoritative version + dependencies (the client-carried
   *     expectedVersion / authoritativeStateHash must match the CONSERVED
   *     values — the staleness against the CURRENT state is RE-DERIVED at
   *     the call sites => preview_stale);
   *   - (7) the identity of the prospective outcome is compared at the
   *     call sites AFTER the independent reconstruction (the semantic
   *     hash of the reconstructed prospective set must match the
   *     CONSERVED prospectiveIdentityHash).
   *  Element (2) — the issuance timestamp — is verified by
   *  #verifyIssuedPreview (the re-stamp refusal); element (1) — the
   *  previewId — is the registry key itself (an unissued / forged /
   *  consumed / evicted id is NOT FOUND => preview_not_verifiable). A
   *  mismatch on ANY element is an explicit refusal (preview_altered). */
  #verifyConservedIdentity(
    preview: P19AssociationPreview,
    issued: P19IssuedPreviewRecord,
    operator: string,
    recomputedProposalIdentityHash: string,
  ): { ok: true } | { ok: false; code: P19RefusalCode; reason: string } {
    // (6) the operation type:
    if (issued.kind !== preview.kind) {
      return { ok: false, code: "preview_altered", reason: "the preview kind does NOT match the CONSERVED issuance record (element (6) — the operation type; a client cannot re-purpose an issued preview across operation types): a NEW preview is required" };
    }
    // (3) the canonical identity of the proposal:
    if (issued.proposalIdentityHash !== recomputedProposalIdentityHash) {
      return { ok: false, code: "preview_altered", reason: "the proposal identity RE-DERIVED at apply does NOT match the CONSERVED issuance record (element (3) — the canonical identity of the proposal; a swapped / forged proposal is REFUSED): a NEW preview is required" };
    }
    // (4) the operator:
    if (issued.operator !== operator) {
      return { ok: false, code: "preview_altered", reason: "the operator does NOT match the CONSERVED issuance record (element (4) — the operator that issued the preview; a preview can NEVER be re-presented by a DIFFERENT operator): a NEW preview is required" };
    }
    // (5) the authoritative version + dependencies (client-carried values
    // vs. the CONSERVED record — the client can NEVER re-stamp the handle):
    if (preview.expectedVersion !== issued.expectedVersion || preview.authoritativeStateHash !== issued.authoritativeStateHash) {
      return { ok: false, code: "preview_altered", reason: "the preview version / authoritative-dependency values do NOT match the CONSERVED issuance record (element (5) — the client can NEVER re-stamp the CAS handle or the authoritative state the preview depended on): a NEW preview is required" };
    }
    return { ok: true };
  }

  /** P19-R02 (BC08): the INDEPENDENT reconstruction of the prospective
   *  association set from the ORIGINAL proposal + the CURRENT authoritative
   *  document (the client-carried preview fields are NEVER trusted). The
   *  record key is RE-DERIVED tamper-evidently; a record id that already
   *  exists in the document (the document moved since the preview) =>
   *  preview_stale. */
  #reconstructAssociationProspective(proposal: P19AssociationProposal): { ok: true; value: { prospective: P19AssociationRecord[]; semanticHash: string } } | { ok: false; code: P19RefusalCode; reason: string } {
    const doc = this.#store.read();
    if (doc.records.some((r) => r.recordId === proposal.recordId)) {
      return { ok: false, code: "preview_stale", reason: "the record id " + proposal.recordId + " already exists in the CURRENT document (the document moved between preview and apply — a NEW preview is required)" };
    }
    let key;
    try {
      key = deriveBindingKey(P19_ASSOC_NAMESPACE, P19_RECORD_ADAPTER_INSTANCE_ID, proposal.recordId);
    } catch (err) {
      return { ok: false, code: "invalid_proposal", reason: "the recordId cannot be namespaced: " + String(err instanceof Error ? err.message : err) };
    }
    if (key.canonical !== proposal.recordKey) {
      return { ok: false, code: "preview_altered", reason: "the proposal recordKey was RE-DERIVED tamper-evidently and DISAGREES with the proposal (a NEW proposal is required)" };
    }
    const now = this.#now();
    const newRecord: P19AssociationRecord = {
      recordId: proposal.recordId,
      recordKey: key.canonical,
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
      return { ok: false, code: "invalid_document", reason: "the reconstructed prospective record set is invalid at apply time: " + invalid };
    }
    return { ok: true, value: { prospective, semanticHash: this.#semanticSetHash(prospective) } };
  }

  /** P19-R02 (BC08): the INDEPENDENT reconstruction of the prospective
   *  revocation set from the CURRENT authoritative document (the target
   *  record becomes a durable tombstone; EVERY unrelated record is
   *  PRESERVED BY REFERENCE — byte-for-byte identity, NEVER a rebuild). */
  #reconstructRevocationProspective(recordId: string, operator: string): { ok: true; value: { prospective: P19AssociationRecord[]; semanticHash: string } } | { ok: false; code: P19RefusalCode; reason: string } {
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
      return { ok: false, code: "invalid_document", reason: "the reconstructed prospective record set is invalid at apply time: " + invalid };
    }
    return { ok: true, value: { prospective, semanticHash: this.#semanticSetHash(prospective) } };
  }

  /** PROPOSTA (side-effect-free validation): the closed vocabulary + the
   *  identity shape + the namespaced key DERIVATION (the runtime derives
   *  the key — the caller NEVER chooses it). An authority-EXPANDING
   *  proposal is REFUSED EXPLICITLY (authority_expansion_refused).
   *  P19-R02 (BC07): the operator is VERIFIED AGAINST the host authority
   *  source AND the proposal's bindings are VERIFIED as host-verified
   *  principals (the authority gate WIRED => fail closed on any ABSENT /
   *  refusing / throwing hook; the gate ABSENT => the P19-A baseline). */
  propose(input: P19AssociationProposalInput, operator: string): P19Result<P19AssociationProposal> {
    const auth = this.#authorizeOperator(operator);
    if (!auth.ok) {
      this.#audit("refusal", typeof operator === "string" ? operator : "", "propose refused: " + auth.reason);
      return { ok: false, code: auth.code, reason: auth.reason };
    }
    const invalid = validateP19ProposalInput(input);
    if (invalid !== null) {
      const code: P19RefusalCode = invalid.startsWith("authority_expansion_refused") ? "authority_expansion_refused" : "invalid_proposal";
      this.#audit("refusal", operator, invalid, { ...(input?.recordId !== undefined ? { recordId: String(input.recordId) } : {}) });
      return { ok: false, code, reason: invalid };
    }
    // P19-R02 (BC07): the BINDINGS that are the object of the association
    // are VERIFIED (host-verified principals, NEVER arbitrary values).
    const binding = this.#authorizeBinding(input.principal, input.associated);
    if (!binding.ok) {
      this.#audit("refusal", operator, "propose refused: " + binding.reason);
      return { ok: false, code: binding.code, reason: binding.reason };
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
   *  time). P19-R02 (BC08): the issuance is RECORDED in the BACKEND
   *  issuance registry (previewId -> issuedAt — the authoritative record
   *  verifyPreview consults; the client can NEVER extend the validity by
   *  re-stamping issuedAt / recomputing the handle hash) and the preview
   *  carries the operator-authority snapshot hash. P19-R02 (BC07): the
   *  FRESH operator authorization runs at issuance too. */
  preview(proposal: P19AssociationProposal, operator: string): P19Result<P19AssociationPreview> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    // P19-R02 (BC08): a present-but-MALFORMED previewValidityMs FAILS
    // CLOSED at ISSUANCE too (the SAME discipline as the P17
    // #recomputeIdentity — a malformed security configuration is NEVER
    // silently dropped to "no validity").
    if (this.#validityConfigError !== undefined) {
      return { ok: false, code: "preview_validity_misconfigured", reason: "the preview temporal validity is MISCONFIGURED: " + this.#validityConfigError + " (fail closed — a malformed configuration NEVER degrades to \"no validity\")" };
    }
    // P19-R02 (BC07): the FRESH operator authorization (the gate WIRED =>
    // fail closed on any ABSENT / refusing / throwing hook).
    const auth = this.#authorizeOperator(operator);
    if (!auth.ok) {
      this.#audit("refusal", operator, "preview refused: " + auth.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: auth.code, reason: auth.reason };
    }
    // P19-R02 (BC08): the prospective set is RECONSTRUCTED INDEPENDENTLY
    // (the record key is RE-DERIVED tamper-evidently; the structural
    // validation rides the reconstruction).
    const reconstructed = this.#reconstructAssociationProspective(proposal);
    if (!reconstructed.ok) {
      this.#audit("refusal", operator, "preview refused: " + reconstructed.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: reconstructed.code, reason: reconstructed.reason };
    }
    const prospective = reconstructed.value.prospective;
    // P19-R02 (BC08): the operator-authority snapshot (the P17
    // #recomputeIdentity discipline — the effective set is RE-RESOLVED
    // through the authority source at EVERY recomputation).
    const snapshot = this.#authoritySnapshot(operator);
    if (!snapshot.ok) {
      this.#audit("refusal", operator, "preview refused: " + snapshot.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: "administration_not_authorized", reason: snapshot.reason };
    }
    const doc = this.#store.read();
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
      issuedAt: this.#now(),
      operatorAuthorityHash: snapshot.hash,
      // P19-R07 (BC08 refinement): element (c) — the Principal + the
      // associated identities the operation concerns — and element (f) —
      // the authoritative registry state the preview was taken on (the
      // document content hash at issuance).
      principal: proposal.principal,
      associatedIdentities: [...proposal.associated],
      authoritativeStateHash: doc.contentHash,
    };
    // The BACKEND issuance registry (the authoritative record of the
    // previews THIS service issued — ALWAYS, not only under the temporal
    // seam: BC08; BOUNDED with oldest-first eviction: P19-R07). P19-R09
    // (BC12): the registry CONSERVES THE FULL SEVEN-ELEMENT identity of
    // the issued preview SERVER-SIDE (built EXCLUSIVELY from server-side
    // values — the ORIGINAL proposal, the CURRENT document, the
    // re-resolved authority snapshot, the independently reconstructed
    // prospective set): the verification at apply is INDEPENDENT of
    // whatever content the client carries back.
    this.#recordIssuedPreview({
      previewId: preview.previewId,
      issuedAt: preview.issuedAt,
      kind: preview.kind,
      proposalIdentityHash: p19ProposalIdentityHash(proposal),
      operator,
      operatorAuthorityHash: snapshot.hash,
      expectedVersion: doc.version,
      authoritativeStateHash: doc.contentHash,
      prospectiveIdentityHash: this.#semanticSetHash(prospective),
    });
    this.#audit("preview", operator, "association preview: " + preview.previewId + " at version " + String(doc.version), { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: doc.version, contentHash: preview.prospectiveContentHash });
    return { ok: true, value: preview };
  }

  /** CONFERMA (the CAS apply): the preview correspondence is RECOMPUTED
   *  INDEPENDENTLY from the ORIGINAL proposal + the CURRENT authoritative
   *  state (stale / altered / superseded / unissued / expired => refusal),
   *  the FRESH authority + binding checks run immediately before
   *  persistence (P19-R02 BC07), then the CAS write + the correlated audit
   *  + the invalidation. The WRITTEN record set is the INDEPENDENTLY
   *  RECONSTRUCTED one — NEVER the client-carried preview fields. */
  apply(proposal: P19AssociationProposal, preview: P19AssociationPreview, operator: string): P19Result<P19ApplyResult> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    if (preview.kind !== "association" || preview.recordId !== proposal.recordId) {
      return { ok: false, code: "preview_altered", reason: "the preview does NOT correspond to the proposal (a NEW preview is required)" };
    }
    // P19-R07 (BC08 refinement): element (c) of the preview identity —
    // the Principal + the binding concerned — is RE-DERIVED from the
    // ORIGINAL proposal and COMPARED with the preview (a client-swapped
    // principal / associated identities => refusal; a preview carrying
    // an EMPTY / missing identity vector NEVER matches a non-empty
    // proposal — fail closed).
    if (preview.principal !== proposal.principal || canonicalHash(preview.associatedIdentities ?? []) !== canonicalHash(proposal.associated)) {
      this.#audit("refusal", operator, "apply refused: the preview identity does NOT bind the proposal's principal / associated identities", { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: "preview_altered", reason: "the preview identity does NOT COMPREHEND the proposal's principal + associated identities (element (c) of the six-element preview identity — a NEW preview is required)" };
    }
    // P19-R02 (BC07): the FRESH operator authorization (re-reviewed HERE —
    // the same boundary as the write; a revocation between preview and
    // apply is honoured).
    const auth = this.#authorizeOperator(operator);
    if (!auth.ok) {
      this.#audit("refusal", operator, "apply refused: " + auth.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: auth.code, reason: auth.reason };
    }
    // P19-R02 (BC08): the issuance-registry + temporal-validity
    // verification (the preview WAS issued by this backend; the issuedAt
    // was NOT re-stamped; the MAXIMUM PREVIEW DURATION stands over the
    // AUTHORITATIVE host clock).
    const issued = this.#verifyIssuedPreview(preview);
    if (!issued.ok) {
      this.#audit("refusal", operator, "apply refused: " + issued.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: issued.code, reason: issued.reason };
    }
    // P19-R09 (BC12): the SEVEN-ELEMENT CONSERVED identity — the client-
    // carried preview is compared against the SERVER-SIDE conserved
    // issuance record INDEPENDENT of its content (elements (3) (4) (5)
    // (6); element (2) rode #verifyIssuedPreview, element (7) is compared
    // after the independent reconstruction below):
    const conserved = this.#verifyConservedIdentity(preview, issued.issued, operator, p19ProposalIdentityHash(proposal));
    if (!conserved.ok) {
      this.#audit("refusal", operator, "apply refused: " + conserved.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: conserved.code, reason: conserved.reason };
    }
    // P19-R02 (BC08): the operator-authority snapshot is RE-RESOLVED from
    // the CURRENT authority source and COMPARED with the preview (an
    // authority change between preview and apply => preview_stale — the
    // P17 verifyPreview discipline; the client can NEVER re-stamp the
    // snapshot: it is recomputed host-side at EVERY call).
    const snapshot = this.#authoritySnapshot(operator);
    if (!snapshot.ok) {
      this.#audit("refusal", operator, "apply refused: " + snapshot.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: "administration_not_authorized", reason: snapshot.reason };
    }
    if (snapshot.hash !== preview.operatorAuthorityHash) {
      this.#audit("refusal", operator, "apply refused: the operator authority changed between preview and apply", { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: "preview_stale", reason: "the operator authority changed between preview and apply — a NEW evaluation is required (the authority snapshot is RE-RESOLVED host-side at EVERY call)" };
    }
    // P19-R09 (BC12): element (4) — the operator authority CONSERVED in
    // the issuance record — is ALSO compared against the re-resolved
    // snapshot (the conservation is INDEPENDENT of the client-carried
    // preview field).
    if (snapshot.hash !== issued.issued.operatorAuthorityHash) {
      this.#audit("refusal", operator, "apply refused: the operator authority moved between preview and apply (conserved issuance record)", { recordId: proposal.recordId, recordKey: proposal.recordKey });
      return { ok: false, code: "preview_stale", reason: "the operator authority changed between preview and apply — a NEW evaluation is required (element (4) of the conserved seven-element issued-preview identity)" };
    }
    // The handle's INTERNAL consistency (the prospective content hash is
    // RE-COMPUTED from the client-carried record set — an altered handle
    // is refused BEFORE any independent comparison).
    const prospectiveGiven = preview.prospectiveRecords;
    if (canonicalHash(prospectiveGiven) !== preview.prospectiveContentHash) {
      return { ok: false, code: "preview_altered", reason: "the prospective content hash was recomputed INDEPENDENTLY and DISAGREES with the preview (the handle was altered — a NEW preview is required)" };
    }
    // P19-R02 (BC08): the INDEPENDENT recomputation of the prospective set
    // from the ORIGINAL proposal + the CURRENT authoritative document (the
    // client-carried preview fields are NEVER trusted): the document
    // version moved => preview_stale; the reconstructed semantic content
    // DISAGREES with the preview => preview_altered.
    const doc = this.#store.read();
    if (preview.expectedVersion !== doc.version) {
      return { ok: false, code: "preview_stale", reason: "the document version moved between preview (" + String(preview.expectedVersion) + ") and apply (" + String(doc.version) + ") — a NEW preview is required" };
    }
    // P19-R07 (BC08 refinement): element (f) — the AUTHORITATIVE
    // DEPENDENCY (the registry document content hash at issuance) is
    // RE-RESOLVED from the CURRENT document and COMPARED with the
    // preview (a moved authoritative state => preview_stale — belt-and-
    // suspenders on top of the version check: under the CAS discipline
    // an equal version implies an equal content hash).
    if (preview.authoritativeStateHash !== doc.contentHash) {
      this.#audit("refusal", operator, "apply refused: the authoritative registry state moved between preview and apply", { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: doc.version });
      return { ok: false, code: "preview_stale", reason: "the authoritative registry state the preview depended on moved between preview and apply — a NEW preview is required (element (f) of the six-element preview identity)" };
    }
    // P19-R09 (BC12): element (5) — the CONSERVED authoritative
    // dependencies — are ALSO RE-DERIVED against the CURRENT document
    // (the conservation is INDEPENDENT of the client-carried values).
    if (issued.issued.authoritativeStateHash !== doc.contentHash || issued.issued.expectedVersion !== doc.version) {
      this.#audit("refusal", operator, "apply refused: the conserved authoritative dependencies moved between preview and apply", { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: doc.version });
      return { ok: false, code: "preview_stale", reason: "the authoritative version / dependencies CONSERVED in the issuance record moved between preview and apply — a NEW preview is required (element (5) of the conserved seven-element issued-preview identity)" };
    }
    const reconstructed = this.#reconstructAssociationProspective(proposal);
    if (!reconstructed.ok) {
      this.#audit("refusal", operator, "apply refused: " + reconstructed.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: doc.version });
      return { ok: false, code: reconstructed.code, reason: reconstructed.reason };
    }
    const prospective = reconstructed.value.prospective;
    if (reconstructed.value.semanticHash !== this.#semanticSetHash(prospectiveGiven)) {
      return { ok: false, code: "preview_altered", reason: "the prospective set was RECONSTRUCTED INDEPENDENTLY from the ORIGINAL proposal and DISAGREES with the preview (the handle content was altered — a NEW preview is required)" };
    }
    // P19-R09 (BC12): element (7) — the identity of the prospective
    // outcome CONSERVED in the issuance record — is compared against the
    // INDEPENDENTLY reconstructed prospective set (the conservation is
    // INDEPENDENT of the client-carried preview content).
    if (reconstructed.value.semanticHash !== issued.issued.prospectiveIdentityHash) {
      return { ok: false, code: "preview_altered", reason: "the independently reconstructed prospective outcome does NOT match the CONSERVED issuance-record identity (element (7) — the identity of the prospective outcome; a NEW preview is required)" };
    }
    // P19-R02 (BC07): the FRESH binding verification IMMEDIATELY before
    // persistence (the bindings are host-verified principals, NEVER
    // arbitrary values; a verification change between preview and apply
    // is honoured).
    const binding = this.#authorizeBinding(proposal.principal, proposal.associated);
    if (!binding.ok) {
      this.#audit("refusal", operator, "apply refused: " + binding.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: doc.version });
      return { ok: false, code: binding.code, reason: binding.reason };
    }
    // P19-R02 (BC07): the operator authorization is RE-REVIEWED one last
    // time immediately before persistence (the SAME P17 discipline: the
    // re-review and the write share the SAME synchronous boundary).
    const reauth = this.#authorizeOperator(operator);
    if (!reauth.ok) {
      this.#audit("refusal", operator, "apply refused: " + reauth.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: doc.version });
      return { ok: false, code: reauth.code, reason: reauth.reason };
    }
    const outcome = this.#store.applyIfVersion(preview.expectedVersion, prospective, operator);
    if (!outcome.applied) {
      const code: P19RefusalCode = outcome.code === "version_conflict" ? "version_conflict" : outcome.code === "store_corrupt" ? "store_corrupt" : outcome.code === "write_failed" ? "write_failed" : "invalid_document";
      this.#audit("refusal", operator, "apply refused (" + outcome.code + "): " + outcome.reason, { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: preview.expectedVersion });
      return { ok: false, code, reason: outcome.reason };
    }
    // P19-R07 (BC08 refinement): the preview is INVALIDATED after a
    // SUCCESSFUL apply — its previewId is DELETED from the issuance
    // registry BEFORE returning: a SECOND apply with the SAME (now
    // invalidated) preview is REFUSED (the previewId is NOT FOUND =>
    // preview_not_verifiable — the preview can NEVER be reused).
    this.#issuedPreviews.delete(preview.previewId);
    const audit = this.#audit("apply", operator, "association applied: record " + proposal.recordId + " (document version " + String(outcome.document.version) + ")", { recordId: proposal.recordId, recordKey: proposal.recordKey, documentVersion: outcome.document.version, contentHash: outcome.document.contentHash });
    this.#invalidate("association-applied", operator, proposal.recordId, outcome.document.version);
    return { ok: true, value: { document: outcome.document, auditIncomplete: audit.incomplete, invalidated: true } };
  }

  /** REVOCA — ANTEPRIMA (side-effect-free): the revocation is an EXPLICIT
   *  record mutation (the record is NEVER silently deleted: it becomes a
   *  durable "revoked" tombstone). P19-R02 (BC07): the FRESH operator
   *  authorization runs at issuance. P19-R02 (BC08): the prospective set
   *  is RECONSTRUCTED INDEPENDENTLY, the preview carries the
   *  operator-authority snapshot hash, and the issuance is RECORDED in the
   *  BACKEND issuance registry (the SAME discipline as the association
   *  path — the revocation path rides it identically). */
  previewRevocation(recordId: string, operator: string): P19Result<P19AssociationPreview> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    // P19-R02 (BC08): a present-but-MALFORMED previewValidityMs FAILS
    // CLOSED at ISSUANCE too (the SAME discipline as the association path).
    if (this.#validityConfigError !== undefined) {
      return { ok: false, code: "preview_validity_misconfigured", reason: "the preview temporal validity is MISCONFIGURED: " + this.#validityConfigError + " (fail closed — a malformed configuration NEVER degrades to \"no validity\")" };
    }
    // P19-R02 (BC07): the FRESH operator authorization (the gate WIRED =>
    // fail closed on any ABSENT / refusing / throwing hook).
    const auth = this.#authorizeOperator(operator);
    if (!auth.ok) {
      this.#audit("refusal", operator, "revocation preview refused: " + auth.reason, { recordId });
      return { ok: false, code: auth.code, reason: auth.reason };
    }
    const doc = this.#store.read();
    const rec = doc.records.find((r) => r.recordId === recordId);
    if (!rec) {
      return { ok: false, code: "record_not_found", reason: "record " + recordId + " NOT FOUND (nothing to revoke)" };
    }
    if (rec.state === "revoked") {
      return { ok: false, code: "record_already_revoked", reason: "record " + recordId + " is ALREADY revoked (a revocation is explicit + terminal; the tombstone stays durable)" };
    }
    // P19-R02 (BC08): the prospective set is RECONSTRUCTED INDEPENDENTLY
    // (every unrelated record is PRESERVED BY REFERENCE).
    const reconstructed = this.#reconstructRevocationProspective(recordId, operator);
    if (!reconstructed.ok) {
      this.#audit("refusal", operator, "revocation preview refused: " + reconstructed.reason, { recordId, recordKey: rec.recordKey });
      return { ok: false, code: reconstructed.code, reason: reconstructed.reason };
    }
    const prospective = reconstructed.value.prospective;
    // P19-R02 (BC08): the operator-authority snapshot (the P17
    // #recomputeIdentity discipline).
    const snapshot = this.#authoritySnapshot(operator);
    if (!snapshot.ok) {
      this.#audit("refusal", operator, "revocation preview refused: " + snapshot.reason, { recordId, recordKey: rec.recordKey });
      return { ok: false, code: "administration_not_authorized", reason: snapshot.reason };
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
      operatorAuthorityHash: snapshot.hash,
      // P19-R07 (BC08 refinement): element (c) — the target record's
      // principal + associated identities — and element (f) — the
      // authoritative registry state the preview was taken on (the
      // document content hash at issuance). The SAME discipline as the
      // association path.
      principal: rec.principal,
      associatedIdentities: [...rec.associated],
      authoritativeStateHash: doc.contentHash,
    };
    // The BACKEND issuance registry (ALWAYS — BC08; BOUNDED with
    // oldest-first eviction: P19-R07). P19-R09 (BC12): the SAME
    // SEVEN-ELEMENT identity is CONSERVED SERVER-SIDE on the REVOCATION
    // path (the canonical identity of the proposal is the CURRENT target
    // record's identity) — the revocation previews carry the SAME
    // verifiable identity.
    this.#recordIssuedPreview({
      previewId: preview.previewId,
      issuedAt: preview.issuedAt,
      kind: preview.kind,
      proposalIdentityHash: p19ProposalIdentityHash({ recordId: rec.recordId, recordKey: rec.recordKey, principal: rec.principal, associated: rec.associated }),
      operator,
      operatorAuthorityHash: snapshot.hash,
      expectedVersion: doc.version,
      authoritativeStateHash: doc.contentHash,
      prospectiveIdentityHash: this.#semanticSetHash(prospective),
    });
    this.#audit("revoke_preview", operator, "revocation preview: " + preview.previewId + " at version " + String(doc.version), { recordId, recordKey: rec.recordKey, documentVersion: doc.version, contentHash: preview.prospectiveContentHash });
    return { ok: true, value: preview };
  }

  /** REVOCA — CONFERMA (the CAS apply): the record becomes a durable
   *  "revoked" tombstone (the LINK is removed: the principals return to
   *  the FROZEN isolation from the NEXT dispatch — the LIVE seam reader
   *  re-reads the durable state; a restart re-derives the SAME revocation:
   *  NO resurrection). P19-R02 (BC07/BC08): the SAME preview discipline
   *  rides the revocation path identically — the preview correspondence is
   *  RECOMPUTED INDEPENDENTLY from the CURRENT authoritative state, the
   *  issuance registry + the temporal validity are verified, the FRESH
   *  authority + binding checks run immediately before persistence, and
   *  the WRITTEN record set is the INDEPENDENTLY RECONSTRUCTED one. */
  applyRevocation(preview: P19AssociationPreview, operator: string): P19Result<P19ApplyResult> {
    if (this.#store.loadState() === "corrupt") {
      return { ok: false, code: "store_corrupt", reason: this.#store.corruptReason() ?? "store corrupt" };
    }
    if (preview.kind !== "revocation") {
      return { ok: false, code: "preview_altered", reason: "the preview is NOT a revocation preview (a NEW preview is required)" };
    }
    // P19-R02 (BC07): the FRESH operator authorization (a revocation
    // between preview and apply is honoured — the DURABLE revocation is
    // respected by the authority source).
    const auth = this.#authorizeOperator(operator);
    if (!auth.ok) {
      this.#audit("refusal", operator, "revocation apply refused: " + auth.reason, { recordId: preview.recordId });
      return { ok: false, code: auth.code, reason: auth.reason };
    }
    // P19-R02 (BC08): the issuance-registry + temporal-validity
    // verification (the SAME discipline as the association path).
    const issued = this.#verifyIssuedPreview(preview);
    if (!issued.ok) {
      this.#audit("refusal", operator, "revocation apply refused: " + issued.reason, { recordId: preview.recordId });
      return { ok: false, code: issued.code, reason: issued.reason };
    }
    // P19-R02 (BC08): the operator-authority snapshot is RE-RESOLVED from
    // the CURRENT authority source and COMPARED with the preview (the SAME
    // discipline as the association path — the revocation path rides it
    // identically).
    const snapshot = this.#authoritySnapshot(operator);
    if (!snapshot.ok) {
      this.#audit("refusal", operator, "revocation apply refused: " + snapshot.reason, { recordId: preview.recordId });
      return { ok: false, code: "administration_not_authorized", reason: snapshot.reason };
    }
    if (snapshot.hash !== preview.operatorAuthorityHash) {
      this.#audit("refusal", operator, "revocation apply refused: the operator authority changed between preview and apply", { recordId: preview.recordId });
      return { ok: false, code: "preview_stale", reason: "the operator authority changed between preview and apply — a NEW evaluation is required (the authority snapshot is RE-RESOLVED host-side at EVERY call)" };
    }
    // P19-R09 (BC12): element (4) — the operator authority CONSERVED in
    // the issuance record — is ALSO compared against the re-resolved
    // snapshot (the revocation path rides the SAME discipline identically).
    if (snapshot.hash !== issued.issued.operatorAuthorityHash) {
      this.#audit("refusal", operator, "revocation apply refused: the operator authority moved between preview and apply (conserved issuance record)", { recordId: preview.recordId });
      return { ok: false, code: "preview_stale", reason: "the operator authority changed between preview and apply — a NEW evaluation is required (element (4) of the conserved seven-element issued-preview identity)" };
    }
    // The handle's INTERNAL consistency (an altered handle is refused
    // BEFORE any independent comparison).
    const prospectiveGiven = preview.prospectiveRecords;
    if (canonicalHash(prospectiveGiven) !== preview.prospectiveContentHash) {
      return { ok: false, code: "preview_altered", reason: "the prospective content hash was recomputed INDEPENDENTLY and DISAGREES with the revocation preview (the handle was altered — a NEW preview is required)" };
    }
    const doc = this.#store.read();
    if (preview.expectedVersion !== doc.version) {
      return { ok: false, code: "preview_stale", reason: "the document version moved between preview (" + String(preview.expectedVersion) + ") and apply (" + String(doc.version) + ") — a NEW preview is required" };
    }
    const rec = doc.records.find((r) => r.recordId === preview.recordId);
    if (!rec) {
      return { ok: false, code: "record_not_found", reason: "record " + preview.recordId + " NOT FOUND" };
    }
    if (rec.state === "revoked") {
      return { ok: false, code: "record_already_revoked", reason: "record " + preview.recordId + " is ALREADY revoked" };
    }
    // P19-R07 (BC08 refinement): element (c) of the preview identity —
    // the target record's principal + associated identities — is
    // RE-DERIVED from the CURRENT authoritative record and COMPARED with
    // the preview (a mismatch => refusal). The SAME discipline as the
    // association path.
    if (preview.principal !== rec.principal || canonicalHash(preview.associatedIdentities ?? []) !== canonicalHash(rec.associated)) {
      this.#audit("refusal", operator, "revocation apply refused: the preview identity does NOT bind the target record's principal / associated identities", { recordId: preview.recordId, recordKey: rec.recordKey });
      return { ok: false, code: "preview_altered", reason: "the preview identity does NOT COMPREHEND the target record's principal + associated identities (element (c) of the six-element preview identity — a NEW preview is required)" };
    }
    // P19-R09 (BC12): the SEVEN-ELEMENT CONSERVED identity — the
    // client-carried revocation preview is compared against the SERVER-
    // SIDE conserved issuance record INDEPENDENT of its content (the
    // canonical identity of the proposal is RE-DERIVED from the CURRENT
    // target record). The revocation path carries the SAME verifiable
    // identity (parity with the association path).
    const conserved = this.#verifyConservedIdentity(preview, issued.issued, operator, p19ProposalIdentityHash({ recordId: rec.recordId, recordKey: rec.recordKey, principal: rec.principal, associated: rec.associated }));
    if (!conserved.ok) {
      this.#audit("refusal", operator, "revocation apply refused: " + conserved.reason, { recordId: preview.recordId, recordKey: rec.recordKey });
      return { ok: false, code: conserved.code, reason: conserved.reason };
    }
    // P19-R07 (BC08 refinement): element (f) — the AUTHORITATIVE
    // DEPENDENCY (the registry document content hash at issuance) is
    // RE-RESOLVED from the CURRENT document and COMPARED (the SAME
    // discipline as the association path).
    if (preview.authoritativeStateHash !== doc.contentHash) {
      this.#audit("refusal", operator, "revocation apply refused: the authoritative registry state moved between preview and apply", { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: doc.version });
      return { ok: false, code: "preview_stale", reason: "the authoritative registry state the preview depended on moved between preview and apply — a NEW preview is required (element (f) of the six-element preview identity)" };
    }
    // P19-R09 (BC12): element (5) — the CONSERVED authoritative
    // dependencies — are ALSO RE-DERIVED against the CURRENT document
    // (the SAME discipline as the association path).
    if (issued.issued.authoritativeStateHash !== doc.contentHash || issued.issued.expectedVersion !== doc.version) {
      this.#audit("refusal", operator, "revocation apply refused: the conserved authoritative dependencies moved between preview and apply", { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: doc.version });
      return { ok: false, code: "preview_stale", reason: "the authoritative version / dependencies CONSERVED in the issuance record moved between preview and apply — a NEW preview is required (element (5) of the conserved seven-element issued-preview identity)" };
    }
    // P19-R02 (BC08): the INDEPENDENT reconstruction from the CURRENT
    // authoritative document (the client-carried preview fields are NEVER
    // trusted).
    const reconstructed = this.#reconstructRevocationProspective(preview.recordId, operator);
    if (!reconstructed.ok) {
      this.#audit("refusal", operator, "revocation apply refused: " + reconstructed.reason, { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: doc.version });
      return { ok: false, code: reconstructed.code, reason: reconstructed.reason };
    }
    const prospective = reconstructed.value.prospective;
    if (reconstructed.value.semanticHash !== this.#semanticSetHash(prospectiveGiven)) {
      return { ok: false, code: "preview_altered", reason: "the prospective set was RECONSTRUCTED INDEPENDENTLY from the CURRENT record set and DISAGREES with the revocation preview (the handle content was altered — a NEW preview is required)" };
    }
    // P19-R09 (BC12): element (7) — the identity of the prospective
    // outcome CONSERVED in the issuance record — is compared against the
    // INDEPENDENTLY reconstructed prospective set (the SAME discipline as
    // the association path).
    if (reconstructed.value.semanticHash !== issued.issued.prospectiveIdentityHash) {
      return { ok: false, code: "preview_altered", reason: "the independently reconstructed prospective outcome does NOT match the CONSERVED issuance-record identity (element (7) — the identity of the prospective outcome; a NEW preview is required)" };
    }
    // The unrelated records are PRESERVED (byte-for-byte identity — the
    // reconstruction maps by reference; an altered preview can NEVER drop
    // or mutate an unrelated record).
    for (const current of doc.records) {
      if (current.recordId === preview.recordId) continue;
      const kept = prospective.find((r) => r.recordId === current.recordId);
      if (kept !== current) {
        return { ok: false, code: "preview_altered", reason: "an UNRELATED record was altered by the revocation preview (the record set does NOT preserve the unrelated records — a NEW preview is required)" };
      }
    }
    // P19-R02 (BC07): the FRESH binding verification IMMEDIATELY before
    // persistence (the target record's bindings are re-verified as
    // host-verified principals).
    const binding = this.#authorizeBinding(rec.principal, rec.associated);
    if (!binding.ok) {
      this.#audit("refusal", operator, "revocation apply refused: " + binding.reason, { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: doc.version });
      return { ok: false, code: binding.code, reason: binding.reason };
    }
    // P19-R02 (BC07): the operator authorization is RE-REVIEWED one last
    // time immediately before persistence (the SAME synchronous boundary).
    const reauth = this.#authorizeOperator(operator);
    if (!reauth.ok) {
      this.#audit("refusal", operator, "revocation apply refused: " + reauth.reason, { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: doc.version });
      return { ok: false, code: reauth.code, reason: reauth.reason };
    }
    const outcome = this.#store.applyIfVersion(preview.expectedVersion, prospective, operator);
    if (!outcome.applied) {
      const code: P19RefusalCode = outcome.code === "version_conflict" ? "version_conflict" : outcome.code === "store_corrupt" ? "store_corrupt" : outcome.code === "write_failed" ? "write_failed" : "invalid_document";
      this.#audit("refusal", operator, "revocation apply refused (" + outcome.code + "): " + outcome.reason, { recordId: preview.recordId, recordKey: rec.recordKey, documentVersion: doc.version });
      return { ok: false, code, reason: outcome.reason };
    }
    // P19-R07 (BC08 refinement): the revocation preview is INVALIDATED
    // after a SUCCESSFUL apply — its previewId is DELETED from the
    // issuance registry BEFORE returning (the SAME discipline as the
    // association path — the preview can NEVER be reused).
    this.#issuedPreviews.delete(preview.previewId);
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
