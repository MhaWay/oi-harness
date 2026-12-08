// OI - core/context: types. RFC-0001 (Context Compilation). No dependency on loop/chat/data-plane.

export type ContextLayer = 0 | 1 | 2; // L0 Foundation | L1 Execution | L2 Knowledge

export type ContextKind =
  | "identity"
  | "grant"
  | "mission"
  | "observation"
  | "memory"
  | "conversation";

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
  | "SOURCE_FAILURE";

export interface Omission {
  atomId: string;
  reason: "budget" | "expired" | "filtered" | "duplicate";
}

export interface ContextView {
  atoms: ContextAtom[];
  text: string;
  status: CompileStatus;
  tokensUsed: number;
  omissions: Omission[]; // CTX-03: every omission declared and classified
  errors: string[]; // CTX-01: never silently drop mandatory content
}

export interface MemoryPort {
  search(query: string, limit?: number): Promise<ContextAtom[]>;
  list(layer: ContextLayer, limit?: number): Promise<ContextAtom[]>;
}

export interface ContextSource {
  id: string;
  collect(decision: Decision): Promise<ContextAtom[]>;
}

export interface Tokenizer {
  estimate(text: string): number;
}
