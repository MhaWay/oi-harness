// OI — ALPHA-GOV-ISO-01 / ISO-BC11 + ISO-BC13: ONE COMMON governed memory
// VISIBILITY decision. Every path that acquires or writes governed memory
// under a runtime-resolved scope reuses THIS single function:
//   - chat.ts governed subject recall (ISO-BC09),
//   - shadow.ts OI authoritative snapshot acquisition (ISO-BC11),
//   - execution-adapter.ts governed memory tools (ISO-BC13).
// NO divergent copies: the uniformity requirement is structural — one
// decision, three call sites.
//
// Seam pattern (MANDATORY): `scopingEnabled` must be EXACTLY true. ABSENT /
// false => the function returns undefined => each call site omits the
// `visibility` dimension entirely => the pre-fix baseline stands VERBATIM
// (byte-identical, reversible). PRESENT => additive, fail-closed: the read
// allow list admits ONLY (a) the runtime principal's PERSONAL scope (and
// only when the principal id is concrete) and (b) THIS session's private
// scope when the session id is concrete; an absent/empty sessionId NEVER
// widens into other sessions' private scopes. The principal/session inputs
// are RUNTIME-derived by every call site (the real auth context / the
// runtime-resolved session) — a caller or model string grants NOTHING; this
// function only FILTERS, it never authorizes by itself.

import type { MemoryVisibility } from "@o-harness/core";

/** The common governed memory visibility decision. */
export interface GovernedMemoryVisibilityDecision {
  /** The read allow list handed to MemoryStore.search / MemoryStore.list
   *  (`visibility.allow`). A record is admitted iff its visibility.kind is
   *  listed AND (for session) its id matches; records with INDETERMINATE
   *  visibility are NEVER admitted (the historical escape hatch is the
   *  explicit administrative path, ISO-BC04). */
  readonly allow: ReadonlyArray<{ kind: MemoryVisibility["kind"]; id?: string }>;
  /** The write scope for records produced under this decision: a
   *  conversation-private (session) visibility scope when the runtime
   *  resolved a CONCRETE session id (the ISO-BC01 default). ABSENT when no
   *  concrete session id exists => the record carries NO visibility
   *  (indeterminate) => seam-filtered recall NEVER surfaces it
   *  (fail-closed: a missing sessionId NEVER silently widens scope). */
  readonly writeScope?: MemoryVisibility;
}

/** The ONE COMMON governed memory visibility decision. Returns undefined
 *  when the seam is NOT enabled (the caller then omits the visibility
 *  dimension => byte-identical baseline). */
export function decideGovernedMemoryVisibility(input: {
  /** The seam gate: ONLY the exact value true enables the decision. */
  scopingEnabled: boolean;
  /** The RUNTIME-resolved principal id (every call site derives it from the
   *  real auth context; an EMPTY id never grants a personal scope). */
  principalId?: string;
  /** The RUNTIME-resolved session id (concrete => this session's private
   *  scope is admitted; absent/empty => NO session scope, never widened). */
  sessionId?: string;
}): GovernedMemoryVisibilityDecision | undefined {
  if (input.scopingEnabled !== true) return undefined; // seam ABSENT => baseline VERBATIM
  const allow: Array<{ kind: MemoryVisibility["kind"]; id?: string }> = [];
  const pid = typeof input.principalId === "string" ? input.principalId.trim() : "";
  if (pid.length > 0) allow.push({ kind: "personal", id: pid });
  const sid = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sid.length > 0) allow.push({ kind: "session", id: sid });
  return {
    allow,
    ...(sid.length > 0 ? { writeScope: { kind: "session", id: sid } as MemoryVisibility } : {}),
  };
}
