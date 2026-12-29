// OI — A-004 Step 02: Shadow Integration with Authority
// Carries forward from step 01: S01 (explicit selector), S02 (broadcast isolation),
// S03 (immutable snapshot), S05 (grants unavailable != empty).
// Step 02 adds: AUTH-01..08 (authority integration), F01 (deep freeze),
// F02 (single atomic grants acquisition), F03 (concurrency lifetime),
// F04 (reject 'oi' mode before provider calls).
//
// READ-ONLY: never mutates session/memory/grants stores.
// 'oi' mode: compile failure must NOT fall back to legacy (fail-closed, A-002 guarantee).

import type { Decision, Budget, ContextView, CompileResult, Tokenizer, ContextAtom } from "./context/index.ts";
import { compile } from "./context/compiler.ts";
import type { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import type { AuthoritySnapshot } from "./authority.ts";
import { acquireAuthority, identitySource, grantsSource } from "./authority.ts";
import { decideGovernedMemoryVisibility } from "./memory-visibility.ts";

// ============================================================================
// ContextMode (S01: explicit selector)
// ============================================================================

export type ContextMode = "legacy" | "shadow" | "oi";

// ============================================================================
// Deep-freeze utility (F01: recursive, not shallow)
// ============================================================================

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== "object") return obj;
  // structuredClone already creates a deep copy; we freeze it recursively
  Object.freeze(obj);
  const props = Object.getOwnPropertyNames(obj) as Array<keyof T>;
  for (const key of props) {
    const val = obj[key];
    if (val !== null && typeof val === "object" && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

// ============================================================================
// Immutable shared snapshot (S03 + F01: deep-frozen)
// ============================================================================

/** A frozen view of the inputs, acquired ONCE and shared between legacy and OI paths.
 *  F01: deep-frozen via structuredClone + recursive freeze.
 *  F02: authority acquired atomically in a single read. */
export interface ShadowSnapshot {
  readonly sessionEntries: ReadonlyArray<{ seq: number; kind: string; ts: number; data: unknown }>;
  readonly memoryHits: ReadonlyArray<{ id: string; subject: string; text: string; tags: string[]; validFrom: string; validUntil?: string }>;
  readonly authority: AuthoritySnapshot;
  readonly devices: ReadonlyArray<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>;
  readonly host: { platform: string; arch: string; hostname: string };
  readonly acquiredAt: string;
}

/** Acquire an immutable snapshot of the inputs. Called ONCE per chat() request.
 *  F01: deep-frozen so neither path can mutate shared state.
 *  F02: authority acquired atomically (single read, no double-read race). */
export function buildShadowSnapshot(opts: {
  sessions: SessionsStore;
  sessionId: string;
  memory: MemoryStore;
  grants?: GrantsStore;
  devices?: () => Array<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>;
  host?: () => { platform: string; arch: string; hostname: string };
  /** Memory query for the snapshot (usually the user message). */
  memoryQuery?: string;
  /** Principal identifier for the authority snapshot. */
  principalId?: string;
  /** D-RG02: the governed flag (the invocation's OWN resolved context --
   *  NEVER inferred from a principalId string alone). */
  governed?: boolean;
  /** R23 (REV-G-001-49): conversation-scoped acquisition subject, resolved by
   *  the caller from the FULL host-verified binding via evaluateChannelAction +
   *  memoryScopeKey (the governed OI path with the channel seam wired). When
   *  PRESENT the snapshot acquires ONLY within this subject; an explicit EMPTY
   *  subject (gate absent / namespace absent / policy denial) acquires NOTHING
   *  (fail-closed, R20 discipline). When ABSENT the D-RG02 principal-scoped
   *  acquisition is UNCHANGED (bit-equivalent baseline). */
  memorySubject?: string;
  /** ALPHA-GOV-ISO-01 / ISO-BC11 (ADDITIVE, reversible): the governed memory
   *  VISIBILITY seam. ONLY the exact value true enables the visibility
   *  dimension on the snapshot's memory acquisition, through the ONE COMMON
   *  decision shared with chat.ts BC09 and execution-adapter.ts BC13
   *  (core/memory-visibility.ts — no divergent copies). ABSENT => the
   *  pre-fix subject-only acquisition stands VERBATIM (byte-identical
   *  baseline). The principal/session inputs are the RUNTIME-derived values
   *  above; a caller string grants NOTHING. */
  memoryVisibilityScoping?: boolean;
}): ShadowSnapshot {
  const session = opts.sessions.get(opts.sessionId);
  const entries = session ? session.entries.map((e) => ({ seq: e.seq, kind: e.kind, ts: e.ts, data: e.data })) : [];

  let memHits: ShadowSnapshot["memoryHits"] = [];
  try {
    // R23 (REV-G-001-49): CONVERSATION-SCOPED acquisition takes precedence when
    // the caller resolved a subject from the FULL host-verified binding (the
    // governed OI path with the channel seam wired). An explicit EMPTY subject
    // (gate absent / namespace absent / policy denial) acquires NOTHING
    // (fail-closed, R20 discipline) -- NEVER a fallback to the principal scope or
    // the global pool; the record stays valid in the store, only the acquisition
    // is denied.
    // D-FCL-02 / D-RG02 baseline (memorySubject ABSENT): acquisition is SCOPED to
    // the invocation's runtime-authenticated principal (subject "principal:<id>")
    // whenever the principal IS bound -- a governed conversation NEVER acquires
    // another principal's memory. With no principal bound the acquisition is
    // unchanged (the unauthenticated dispatch gate fails CLOSED before any
    // inference regardless); the legacy (non-governed) snapshot is UNCHANGED.
    // ISO-BC11: the SAME COMMON governed memory VISIBILITY decision as
    // chat.ts BC09 and execution-adapter BC13 (core/memory-visibility.ts —
    // one decision, no divergent copies). Seam ABSENT => undefined => the
    // acquisition stands VERBATIM (byte-identical baseline). The governed-but-
    // no-principal branch above still acquires NOTHING (fail-closed) and an
    // explicit EMPTY subject still acquires NOTHING (R20 discipline).
    const vis = decideGovernedMemoryVisibility({
      scopingEnabled: opts.memoryVisibilityScoping === true,
      principalId: typeof opts.principalId === "string" ? opts.principalId : undefined,
      sessionId: opts.sessionId,
    });
    const visArg = vis ? { visibility: { allow: vis.allow } } : {};
    let hits: Array<any>;
    if (opts.governed === true && typeof opts.memorySubject === "string") {
      const subj = opts.memorySubject.trim();
      hits = subj.length > 0 ? opts.memory.search({ query: opts.memoryQuery ?? "", limit: 6, subject: subj, ...visArg }) : [];
    } else {
      const scopedPid = typeof opts.principalId === "string" ? opts.principalId.trim() : "";
      const governedNoPrincipal = opts.governed === true && !scopedPid;
      hits = governedNoPrincipal ? [] : opts.memory.search({ query: opts.memoryQuery ?? "", limit: 6, ...(scopedPid ? { subject: "principal:" + scopedPid } : {}), ...visArg });
    }
    memHits = hits.map((h: any) => ({
      id: String(h.memory?.id ?? ""),
      subject: String(h.memory?.subject ?? ""),
      text: String(h.memory?.text ?? ""),
      tags: Array.isArray(h.memory?.tags) ? h.memory.tags.map(String) : [],
      validFrom: String(h.memory?.validFrom ?? ""),
      validUntil: h.memory?.validUntil ? String(h.memory.validUntil) : undefined,
    }));
  } catch { /* memory optional */ }

  // F02: single atomic acquisition of the authority snapshot.
  // No double-read race: the availability AND content come from one call.
  const authority = acquireAuthority({
    grants: opts.grants,
    host: opts.host,
    principalId: opts.principalId,
  });

  let devicesList: ShadowSnapshot["devices"] = [];
  try { devicesList = (opts.devices?.() ?? []).map((d) => ({ ...d })); } catch { /* devices optional */ }

  let hostInfo = { platform: "unknown", arch: "unknown", hostname: "unknown" };
  try { if (opts.host) hostInfo = opts.host(); } catch { /* host optional */ }

  // F01: deep-freeze the entire snapshot via structuredClone + recursive freeze.
  // structuredClone creates a deep copy (no shared references to live stores),
  // then deepFreeze makes it truly immutable.
  const rawSnapshot: ShadowSnapshot = {
    sessionEntries: entries,
    memoryHits: memHits,
    authority,
    devices: devicesList,
    host: hostInfo,
    acquiredAt: new Date().toISOString(),
  };
  // structuredClone for deep copy, then deepFreeze for immutability
  const cloned = structuredClone(rawSnapshot);
  return deepFreeze(cloned);
}

// ============================================================================
// Snapshot-based sources (read from the frozen snapshot, not live stores)
// ============================================================================

export function snapshotSources(snapshot: ShadowSnapshot) {
  // Use the authority module's sources (AUTH-01..04) instead of the old
  // inline grants source. These read from the frozen authority snapshot.
  const sources: any[] = [
    identitySource(snapshot.authority),
    grantsSource(snapshot.authority),
    {
      id: "session-history",
      mandatory: false,
      allowedKinds: ["conversation", "mission"] as const,
      async collect(): Promise<ContextAtom[]> {
        const atoms: ContextAtom[] = [];
        for (const e of snapshot.sessionEntries) {
          if (e.kind === "summary") {
            atoms.push({ id: "summary-" + e.seq, layer: 1, kind: "mission", payload: String((e.data as any)?.text ?? ""), temporal: { createdAt: new Date(e.ts).toISOString() }, origin: "session-history" });
          } else if (e.kind === "chat") {
            const d = e.data as any;
            atoms.push({ id: "chat-" + e.seq, layer: 2, kind: "conversation", payload: JSON.stringify({ role: d?.role, text: String(d?.text ?? "").slice(0, 4000) }), temporal: { createdAt: new Date(e.ts).toISOString() }, origin: "session-history" });
          }
        }
        return atoms;
      },
    },
    {
      id: "device-environment",
      mandatory: false,
      allowedKinds: ["observation"] as const,
      async collect(): Promise<ContextAtom[]> {
        const atoms: ContextAtom[] = [];
        atoms.push({ id: "env-host", layer: 1, kind: "observation", payload: JSON.stringify(snapshot.host), temporal: { createdAt: snapshot.acquiredAt }, origin: "device-environment" });
        for (const d of snapshot.devices.filter((x) => x.status !== "offline")) {
          atoms.push({ id: "env-device-" + d.id, layer: 1, kind: "observation", payload: JSON.stringify({ id: d.id, name: d.name, kind: d.kind, capabilities: d.capabilities ?? [] }), temporal: { createdAt: snapshot.acquiredAt }, origin: "device-environment" });
        }
        return atoms;
      },
    },
  ];
  return sources;
}

export function snapshotMemoryPort(snapshot: ShadowSnapshot) {
  return {
    async search(query: string, limit?: number): Promise<ContextAtom[]> {
      const q = query.toLowerCase();
      const matched = snapshot.memoryHits.filter((m) => !q || m.text.toLowerCase().includes(q) || m.subject.toLowerCase().includes(q));
      return matched.slice(0, limit ?? 6).map((m) => ({ id: "mem-" + m.id, layer: 2, kind: "memory" as const, payload: JSON.stringify(m), temporal: { createdAt: m.validFrom, expiresAt: m.validUntil }, origin: "memory-store" }));
    },
    async list(_layer: number, limit?: number): Promise<ContextAtom[]> {
      return snapshot.memoryHits.slice(0, limit ?? 10).map((m) => ({ id: "mem-" + m.id, layer: 2, kind: "memory" as const, payload: JSON.stringify(m), temporal: { createdAt: m.validFrom, expiresAt: m.validUntil }, origin: "memory-store" }));
    },
  };
}

// ============================================================================
// Shadow result
// ============================================================================

export interface ShadowResult {
  compiled: boolean;
  view?: ContextView;
  diagnostics: string[];
  oiTokens: number;
  latencyMs: number;
  snapshotId?: string;
  /** S05 + AUTH-04: whether the authority was available (vs. unavailable). */
  authorityAvailable: boolean;
  /** F03: whether the compile actually completed (vs. was skipped due to concurrency). */
  compileCompleted: boolean;
}

// ============================================================================
// Concurrency limit ("limite di concorrenza")
// F03: slots track ACTUAL compilation lifetime, not just the runShadow call.
// ============================================================================

let inFlight = 0;
const MAX_CONCURRENT = 4;

// ============================================================================
// runShadow — bounded, isolated, snapshot-based
// ============================================================================

export interface RunShadowOptions {
  snapshot: ShadowSnapshot;
  /** @deprecated Use snapshot.authority.status instead. Kept for backward compat. */
  grantsAvailable?: boolean;
  budget?: number;
  tokenizer?: Tokenizer;
  /** Time budget for the compile (ms). Default 5000. */
  timeBudgetMs?: number;
}

export async function runShadow(opts: RunShadowOptions): Promise<ShadowResult> {
  const start = Date.now();
  const diagnostics: string[] = [];
  const timeBudgetMs = opts.timeBudgetMs ?? 5000;

  // Determine authority availability from the snapshot (AUTH-04).
  // Backward compat: if grantsAvailable is explicitly passed, use it.
  const authorityAvailable = opts.grantsAvailable !== undefined
    ? opts.grantsAvailable
    : opts.snapshot.authority.status === "available";

  // Concurrency limit: if too many shadows are in flight, skip (diagnostic only).
  if (inFlight >= MAX_CONCURRENT) {
    diagnostics.push("shadow skipped: concurrency limit reached (" + inFlight + "/" + MAX_CONCURRENT + ")");
    return { compiled: false, diagnostics, oiTokens: 0, latencyMs: Date.now() - start, authorityAvailable, compileCompleted: false };
  }
  inFlight++;
  // AUTH-F05: slot bookkeeping. The slot is released ONLY when the underlying
  // compile Promise settles (handedOff). A logical timeout return does NOT
  // release it — the work may still be running, and freeing the slot then
  // would let timeout succession push real overlap past MAX_CONCURRENT.
  let released = false;
  let handedOff = false;
  const releaseSlot = () => { if (!released) { released = true; inFlight--; } };

  try {
    const decision: Decision = { missionId: "shadow", now: new Date().toISOString(), intent: "shadow-compile" };
    const budget: Budget = { maxTokens: opts.budget ?? 2000 };

    const sources = snapshotSources(opts.snapshot);
    const memory = snapshotMemoryPort(opts.snapshot);

    // Time budget: race the compile against a timeout ("proprio budget temporale").
    // NOTE: timer created FIRST so the race array never references it before init (TDZ-safe).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("shadow time budget exceeded (" + timeBudgetMs + "ms)")), timeBudgetMs);
    });
    const compilePromise = compile(decision, budget, {
      sources,
      memory,
      tokenizer: opts.tokenizer ?? { estimate: (t) => Math.ceil(t.length / 4) },
    });

    // AUTH-F05: the slot is now owned by the compile's settlement — even when
    // the race above is already lost to the timeout, the slot stays held
    // until the orphaned compile finishes. Successive timeouts cannot free
    // slots (and cannot bypass the concurrency limit) while work still runs.
    handedOff = true;
    compilePromise.then(releaseSlot, releaseSlot);

    let result: CompileResult;
    try {
      result = await Promise.race([compilePromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    const latencyMs = Date.now() - start;

    if (result.ok) {
      diagnostics.push("OI shadow OK: " + result.view.atoms.length + " atoms, " + result.view.tokensUsed + " tokens, snapshot=" + result.view.snapshotId);
      if (result.view.degraded) diagnostics.push("OI shadow DEGRADED");
      if (result.view.omissions.length) diagnostics.push("omissions: " + result.view.omissions.map((o) => o.atomId + "(" + o.reason + ")").join(", "));
      return { compiled: true, view: result.view, diagnostics, oiTokens: result.view.tokensUsed, latencyMs, snapshotId: result.view.snapshotId, authorityAvailable, compileCompleted: true };
    } else {
      diagnostics.push("OI shadow FAILED: " + result.status + " — " + result.errors.join("; "));
      return { compiled: false, diagnostics, oiTokens: 0, latencyMs, authorityAvailable, compileCompleted: true };
    }
  } catch (err) {
    diagnostics.push("OI shadow threw: " + String(err));
    if (handedOff && !released) {
      diagnostics.push("AUTH-F05: slot held — the underlying compile has NOT settled (logical timeout ≠ finished work)");
    }
    return { compiled: false, diagnostics, oiTokens: 0, latencyMs: Date.now() - start, authorityAvailable, compileCompleted: false };
  } finally {
    // F03 + AUTH-F05: if the compile was never reached (synchronous failure
    // before the handoff), release immediately. Otherwise the settlement
    // handler attached above owns the release.
    if (!handedOff) releaseSlot();
  }
}

/**
 * F04: Reject 'oi' mode before any provider calls.
 * In step 02, 'oi' mode is NOT yet authorized for production use.
 * This function must be called at the TOP of chat() before any provider
 * interaction, and must throw an explicit error if contextMode === "oi".
 */
export function assertOiModeNotActive(mode: ContextMode): void {
  if (mode === "oi") {
    throw new Error(
      "OI 'oi' context mode is not yet active. " +
      "A-004 step 02: authority integration is in progress. " +
      "Use 'legacy' or 'shadow' mode. " +
      "'oi' mode will be authorized in a later step (step 04+)."
    );
  }
}
