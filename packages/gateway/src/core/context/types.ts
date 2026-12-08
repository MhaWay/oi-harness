// OI - core/context: types. RFC-0001 (Context Compilation). No dependency on loop/chat/data-plane.
// A-002: discriminated CompileResult, classified omissions, privileged kinds, trusted atom construction.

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
  origin: string; // opaque source id (CTX-02: every atom traceable to a source)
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
  | "UNTRUSTED_ATOM";

// CTX-03: every omission declared and classified. "untrusted" and "source_failure"
// are new in A-002 to classify why content never reached the view.
export type OmissionReason =
  | "budget"
  | "expired"
  | "filtered"
  | "duplicate"
  | "untrusted"
  | "source_failure";

export interface Omission {
  atomId: string;
  reason: OmissionReason;
}

// The OK-case view. Status/errors live on the discriminated CompileResult, not here,
// so a consumer can never accidentally read a failed view as if it were usable.
export interface ContextView {
  atoms: ContextAtom[];
  text: string;
  tokensUsed: number;
  omissions: Omission[]; // CTX-03: every omission declared and classified
}

// A-002: discriminated result. The loop (and every consumer) branches on `ok`;
// a failed compile carries NO usable view. This is the "discriminated ContextView
// results" required change from REV-A-001-01.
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

export interface ContextSource {
  id: string;
  // A source may declare that it is the sole provider of mandatory content.
  // If it fails while requiredKinds are in play, the compile fails closed.
  mandatory?: boolean;
  collect(decision: Decision): Promise<ContextAtom[]>;
}

export interface Tokenizer {
  estimate(text: string): number;
};
