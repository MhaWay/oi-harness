// OI - core/context: types. RFC-0001 (Context Compilation). No dependency on loop/chat/data-plane.
// A-002 rev-03: P0 fixes from REV-A-002-02 — origin attributed at collection (trusted source
// config), single budget loop, effectState defaults to unknown, bounded operations, and the
// P1 set: ContextView degraded indication + snapshot id, exact stagnation, layer-first priority.

export type ContextLayer = 0 | 1 | 2; // L0 Foundation | L1 Execution | L2 Knowledge

export type ContextKind =
  | "identity"
  | "grant"
  | "mission"
  | "observation"
  | "memory"
  | "conversation";

// CTX-04: kinds that confer authority or identity. These may ONLY be minted by an
// authorized origin (see atom-factory.ts). The context itself can never confer a
// new authorization: a privileged atom arriving from an unauthorized origin is a
// trust violation and fails the compile closed.
export const PRIVILEGED_KINDS: readonly ContextKind[] = ["grant", "identity"];

export function isPrivilegedKind(kind: ContextKind): boolean {
  return PRIVILEGED_KINDS.includes(kind);
}

export interface ContextAtom {
  id: string;
  layer: ContextLayer;
  kind: ContextKind;
  payload: unknown; // opaque to the compiler; rendered by the render module
  temporal: {
    createdAt: string; // ISO-8601
    expiresAt?: string; // ISO-8601; absent = never expires
    lastUsedAt?: string; // ISO-8601; absent = never used
  };
  origin: string; // source id attributed AT COLLECTION TIME by the compiler (CTX-02)
}

export interface Decision {
  missionId?: string;
  now: string; // ISO-8601
  intent?: string; // free-form; used only for L2 ranking hints
  requiredKinds?: ContextKind[]; // kinds that MUST be present in any view
}

export interface Budget {
  maxTokens: number; // hard ceiling for the compiled view
  mandatoryFloorTokens?: number; // floor that must be reserved for mandatory content
}

export type CompileStatus =
  | "OK"
  | "BUDGET_EXCEEDED"
  | "MISSING_REQUIRED_KIND"
  | "INVALID_BUDGET"
  | "SOURCE_FAILURE"
  | "UNTRUSTED_ATOM"
  | "UNAUTHORIZED_KIND"
  | "ID_COLLISION";

// CTX-03: every omission declared and classified.
export type OmissionReason =
  | "budget"
  | "expired"
  | "filtered"
  | "duplicate"
  | "untrusted"
  | "source_failure"
  | "unauthorized_kind"
  | "id_collision";

export interface Omission {
  atomId: string;
  reason: OmissionReason;
  detail?: string;
}

// The OK-case view. Status/errors live on the discriminated CompileResult, not here,
// so a consumer can never accidentally read a failed view as if it were usable.
// P1: degraded flags that the view is not a clean full-fidelity compile (e.g. an optional
// source failed); snapshotId is a deterministic id for cache/staleness detection.
export interface ContextView {
  atoms: ContextAtom[];
  text: string;
  tokensUsed: number;
  omissions: Omission[]; // CTX-03: every omission declared and classified
  warnings: string[]; // non-fatal issues (e.g. optional source failures)
  degraded: boolean; // P1: explicit degradation indication
  snapshotId: string; // P1: deterministic snapshot id
}

// A-002: discriminated result. The loop (and every consumer) branches on `ok`;
// a failed compile carries NO usable view.
export type CompileResult =
  | { ok: true; status: "OK"; view: ContextView }
  | {
      ok: false;
      status: Exclude<CompileStatus, "OK">;
      errors: string[];
      omissions: Omission[];
    };

export interface MemoryPort {
  search(query: string, limit?: number): Promise<ContextAtom[]>;
  list(layer: ContextLayer, limit?: number): Promise<ContextAtom[]>;
}

// P0-01: ContextSource carries allowedKinds in the trusted composition-root config.
// The compiler validates atom.kind against this list, NOT against the atom's self-declared
// origin. A source whose allowedKinds excludes a kind can never produce that kind, and the
// compiler attributes origin = source.id at collection time so provenance is not forgeable.
export interface ContextSource {
  id: string;
  // A source may declare that it is the sole provider of mandatory content.
  // If it fails while requiredKinds are in play, the compile fails closed.
  mandatory?: boolean;
  // P0-01: trusted configuration of which kinds this source is allowed to produce.
  allowedKinds: readonly ContextKind[];
  collect(decision: Decision): Promise<ContextAtom[]>;
}

export interface Tokenizer {
  estimate(text: string): number;
}
