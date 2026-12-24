// ============================================================================
// p17-admin-store.ts — P17-R01 (REV-G-001-62) — the ADMINISTRATIVE
// FOUNDATION: the versioned administration-policy store.
//
// P17-R01 lays the ground the later P17 tranches build on:
//   - R02 (side-effect-free preview), R03 (verified application) and R05
//     (integrated validation) all ride THIS store's version + content hash
//     + compare-and-set (CAS) discipline (BC02 / BC06).
//
// Store discipline (REUSE — the GrantsStore / ordis-identity pattern):
//   - ONE JSON file under the gateway dataDir (<dataDir>/p17/admin-policy.json),
//   - atomic write (tmp + fsync + rename via @o-harness/core atomicWrite),
//   - fail closed on a corrupt / tampered record (the content hash is
//     re-verified on load — a truncated or altered file NEVER loads),
//   - a monotonically increasing `version` (the CAS handle) and a `contentHash`
//     over the canonicalized entries (a preview-identity component, BC02),
//   - compare-and-set apply: applyIfVersion(expectedVersion, ...) REFUSES a
//     stale write (version_conflict) — two concurrent writers can NEVER
//     silently overwrite each other (BC06 / W04).
//
// NO second IAM: this store holds the AUTHORIZATION-PROFILE POLICY RECORDS
// (explicit policy per principal); it NEVER grants a dispatch authority —
// the AUTH-06 dispatch gate + the existing GrantsStore remain the enforcement
// points (the administration service reuses createDispatchGate, never a
// second gate).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
// ============================================================================

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { atomicWrite } from "@o-harness/core";
import type { ChannelPolicy } from "./core/channel-authority-p14.ts";

// ============================================================================
// Canonicalization + content hash (BC02: reuse canonicalization primitives —
// deterministic, key-order-stable, dependency-order-stable).
// ============================================================================

/** Canonical JSON: object keys sorted, undefined members dropped, arrays
 *  preserved in order. Deterministic => the SAME logical document ALWAYS
 *  yields the SAME hash (a preview identity is stable across recomputations
 *  and NEVER depends on insertion order). */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalize(v)).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined) continue;
    parts.push(JSON.stringify(k) + ":" + canonicalize(v));
  }
  return "{" + parts.join(",") + "}";
}

/** sha256 over the canonicalized value (hex). */
export function canonicalHash(value: unknown): string {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

// ============================================================================
// The authorization-profile vocabulary (BC04: the profile is an EXPLICIT
// POLICY label — NEVER an ownership claim, NEVER an autonomous attribute).
// ============================================================================

/** The assignable profiles. "owner" is DELIBERATELY ABSENT: the installation
 *  owner is a VERIFIED HOST-CONFIG fact, never a freely assignable profile
 *  (BC04 central). A proposal naming "owner" is REFUSED by the validation. */
export const P17_PROFILES = ["admin", "operator", "contact", "unknown"] as const;
export type P17Profile = (typeof P17_PROFILES)[number];

/** The RESERVED ownership label — recognized ONLY to REFUSE it (BC04). */
export const P17_RESERVED_OWNER_LABEL = "owner";

/** One administration-policy record. */
export interface P17PolicyEntry {
  /** Stable record id (host-assigned; NEVER derived from message content). */
  readonly id: string;
  /** The canonical principal id (derivePrincipal shape) the record binds. */
  readonly principalId: string;
  /** The EXPLICIT authorization profile (the P17_PROFILES vocabulary). */
  readonly profile: P17Profile;
  /** The explicit channel policy applied to this principal (absent => the
   *  evaluation fails closed — an absent policy NEVER degrades to allow). */
  readonly policy?: ChannelPolicy;
  /** BC05: a TEMPORARY concession expiry (ms epoch). An expired concession
   *  is NEVER active — the evaluation refuses it, also after a restart
   *  (the expiry rides the durable record). */
  readonly expiresAt?: number;
  /** BC05: the record is subordinate to an approval step (a PRESENTATION
   *  state — the execution-side consumption enforcement is DOCUMENTED,
   *  never simulated; the W10 execution-side witness lands in R04/R05). */
  readonly requiresApproval?: boolean;
  /** Presentation metadata (NEVER an authority surface). */
  readonly note?: string;
}

/** The versioned policy document (the authoritative state). */
export interface P17PolicyDocument {
  /** Monotonically increasing version — the CAS handle (BC02/BC06). */
  readonly version: number;
  /** sha256 over the canonicalized entries (the BC02 preview-identity
   *  component; recomputed independently on every load). */
  readonly contentHash: string;
  readonly entries: readonly P17PolicyEntry[];
  /** ms epoch of the last successful write. */
  readonly updatedAt: number;
  /** The runtime-authenticated operator that wrote the document (never a
   *  caller-supplied free string — the gateway resolves it from the auth
   *  context, AUTH-F02 shape). */
  readonly updatedBy: string;
}

/** The initial (empty) document — version 0. */
export function emptyPolicyDocument(): P17PolicyDocument {
  return { version: 0, contentHash: canonicalHash([]), entries: [], updatedAt: 0, updatedBy: "" };
}

// ============================================================================
// The store
// ============================================================================

export interface P17AdminPolicyStoreOptions {
  /** The gateway data directory (host-derived). */
  dataDir: string;
  /** Test seam: clock (default Date.now). */
  now?: () => number;
  /** Test seam: a write-failure injector (the witness for BC06 "error
   *  before write => previous policy preserved" / "write ok but audit
   *  incomplete" uses the audit sink anomaly path, not this hook). */
  writeHook?: (doc: P17PolicyDocument) => void;
}

export type P17ApplyOutcome =
  | { readonly applied: true; readonly document: P17PolicyDocument }
  | { readonly applied: false; readonly reason: string; readonly code: "version_conflict" | "invalid_document" | "store_corrupt" | "write_failed" };

export type P17LoadState = "ok" | "absent" | "corrupt";

export class P17AdminPolicyStore {
  #file: string;
  #now: () => number;
  #writeHook?: (doc: P17PolicyDocument) => void;
  #doc: P17PolicyDocument | null = null;
  #state: P17LoadState = "absent";
  #reason: string | undefined;

  constructor(opts: P17AdminPolicyStoreOptions) {
    mkdirSync(join(opts.dataDir, "p17"), { recursive: true, mode: 0o700 });
    this.#file = join(opts.dataDir, "p17", "admin-policy.json");
    this.#now = opts.now ?? (() => Date.now());
    this.#writeHook = opts.writeHook;
    this.#load();
  }

  #load(): void {
    if (!existsSync(this.#file)) {
      this.#state = "absent";
      this.#doc = null;
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.#file, "utf8")) as P17PolicyDocument;
      if (!raw || typeof raw !== "object" || typeof raw.version !== "number" || !Array.isArray(raw.entries)) {
        this.#state = "corrupt";
        this.#reason = "admin-policy document malformed";
        return;
      }
      // FAIL CLOSED on a tampered record: the content hash is RE-VERIFIED
      // against the entries on every load (BC02/BC06) — a truncated or
      // altered file NEVER loads as authoritative.
      const recomputed = canonicalHash(raw.entries);
      if (recomputed !== raw.contentHash) {
        this.#state = "corrupt";
        this.#reason = "admin-policy content hash mismatch (record altered or truncated)";
        return;
      }
      this.#doc = raw;
      this.#state = "ok";
    } catch {
      this.#state = "corrupt";
      this.#reason = "admin-policy file unreadable";
    }
  }

  /** The load state (fail-closed vocabulary; "corrupt" refuses every op). */
  loadState(): P17LoadState { return this.#state; }
  /** The corrupt reason (observational). */
  corruptReason(): string | undefined { return this.#reason; }
  /** The store file path (observational; the witnesses read it from DISK). */
  filePath(): string { return this.#file; }

  /** The CURRENT authoritative document (BC06: the authoritative re-read
   *  entry point — a lost response is reconciled by re-reading THIS, never
   *  by replaying the write). */
  read(): P17PolicyDocument {
    if (this.#state === "corrupt") throw new Error("admin-policy store CORRUPT (" + (this.#reason ?? "unknown") + ") — fail closed");
    return this.#doc ?? emptyPolicyDocument();
  }

  /** The CAS apply: the write happens ONLY at the expected version. A stale
   *  expectedVersion is REFUSED (version_conflict) — the previous document
   *  stands (BC06: CAS conflict => refusal + a NEW preview required).
   *  The version check + the write are in the SAME synchronous boundary
   *  (Node single-threaded: no interleaving between them). */
  applyIfVersion(expectedVersion: number, entries: readonly P17PolicyEntry[], updatedBy: string): P17ApplyOutcome {
    if (this.#state === "corrupt") return { applied: false, code: "store_corrupt", reason: this.#reason ?? "store corrupt" };
    const current = this.read();
    if (current.version !== expectedVersion) {
      return { applied: false, code: "version_conflict", reason: "expected version " + expectedVersion + " but the store is at version " + current.version + " — stale write REFUSED (BC06: a new preview is required)" };
    }
    const invalid = validateEntries(entries);
    if (invalid !== null) return { applied: false, code: "invalid_document", reason: invalid };
    const next: P17PolicyDocument = {
      version: current.version + 1,
      contentHash: canonicalHash(entries),
      entries: [...entries],
      updatedAt: this.#now(),
      updatedBy,
    };
    try {
      if (this.#writeHook) this.#writeHook(next);
      atomicWrite(this.#file, JSON.stringify(next, null, 2), 0o600);
    } catch (err) {
      // The write failed BEFORE the rename: the previous file stands => the
      // previous policy is PRESERVED (BC06).
      return { applied: false, code: "write_failed", reason: "atomic write failed: " + String(err instanceof Error ? err.message : err) };
    }
    this.#doc = next;
    this.#state = "ok";
    return { applied: true, document: next };
  }

  /** BC05: whether a record is currently ACTIVE (an expired temporary
   *  concession is NEVER active — evaluated from the durable record, so a
   *  restart re-derives the SAME refusal). */
  static isActive(entry: P17PolicyEntry, now: number): boolean {
    return entry.expiresAt === undefined || entry.expiresAt > now;
  }

  /** Find the record for a principal (first match; host-assigned ids). */
  static findByPrincipal(doc: P17PolicyDocument, principalId: string): P17PolicyEntry | undefined {
    return doc.entries.find((e) => e.principalId === principalId);
  }
}

// ============================================================================
// Entry validation (the apply invariants — checked BEFORE any write)
// ============================================================================

export function validateEntries(entries: readonly P17PolicyEntry[]): string | null {
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e || typeof e !== "object") return "entry malformed";
    if (typeof e.id !== "string" || e.id.trim().length === 0) return "entry id missing";
    if (seen.has(e.id)) return "duplicate entry id: " + e.id;
    seen.add(e.id);
    if (typeof e.principalId !== "string" || e.principalId.trim().length === 0) return "entry principalId missing (id " + e.id + ")";
    if (!P17_PROFILES.includes(e.profile)) {
      if (e.profile === P17_RESERVED_OWNER_LABEL) return "profile 'owner' is RESERVED (BC04): the installation owner is a verified host-config fact, NEVER an assignable profile";
      return "entry profile '" + String(e.profile) + "' not in the authorization-profile vocabulary";
    }
    if (e.expiresAt !== undefined && (typeof e.expiresAt !== "number" || !Number.isFinite(e.expiresAt))) return "entry expiresAt malformed (id " + e.id + ")";
  }
  return null;
}
