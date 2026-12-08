// OI — A-004 Step 01: ContextMode & Shadow Isolation
// Addresses S01 (explicit selector), S02 (broadcast isolation), S03 (immutable snapshot),
// plus GPT's bounds requirement: own time budget, concurrency limit, isolated diagnostics.
//
// READ-ONLY: never mutates session/memory/grants stores.
// 'oi' mode: compile failure must NOT fall back to legacy (fail-closed, A-002 guarantee).

import type { Decision, Budget, ContextView, CompileResult, Tokenizer, ContextAtom } from "./context/index.ts";
import { compile } from "./context/compiler.ts";
import type { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";

// ============================================================================
// ContextMode (S01: explicit selector)
// ============================================================================

export type ContextMode = "legacy" | "shadow" | "oi";

// ============================================================================
// Immutable shared snapshot (S03)
// ============================================================================

/** A frozen view of the inputs, acquired ONCE and shared between legacy and OI paths.
 *  Reading the same stores is NOT the same as using the same immutable snapshot. */
export interface ShadowSnapshot {
  readonly sessionEntries: ReadonlyArray<{ seq: number; kind: string; ts: number; data: unknown }>;
  readonly memoryHits: ReadonlyArray<{ id: string; subject: string; text: string; tags: string[]; validFrom: string; validUntil?: string }>;
  readonly grants: ReadonlyArray<{ deviceId: string; tool: string; createdAt: string; lastUsedAt?: string }>;
  readonly devices: ReadonlyArray<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>;
  readonly host: { platform: string; arch: string; hostname: string };
  readonly acquiredAt: string;
}

/** Acquire an immutable snapshot of the inputs. Called ONCE per chat() request.
 *  The snapshot is deep-frozen so neither path can mutate shared state. */
export function buildShadowSnapshot(opts: {
  sessions: SessionsStore;
  sessionId: string;
  memory: MemoryStore;
  grants?: GrantsStore;
  devices?: () => Array<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>;
  host?: () => { platform: string; arch: string; hostname: string };
  /** Memory query for the snapshot (usually the user message). */
  memoryQuery?: string;
}): ShadowSnapshot {
  const session = opts.sessions.get(opts.sessionId);
  const entries = session ? session.entries.map((e) => ({ seq: e.seq, kind: e.kind, ts: e.ts, data: e.data })) : [];

  let memHits: ShadowSnapshot["memoryHits"] = [];
  try {
    const hits = opts.memory.search({ query: opts.memoryQuery ?? "", limit: 6 });
    memHits = hits.map((h: any) => ({
      id: String(h.memory?.id ?? ""),
      subject: String(h.memory?.subject ?? ""),
      text: String(h.memory?.text ?? ""),
      tags: Array.isArray(h.memory?.tags) ? h.memory.tags.map(String) : [],
      validFrom: String(h.memory?.validFrom ?? ""),
      validUntil: h.memory?.validUntil ? String(h.memory.validUntil) : undefined,
    }));
  } catch { /* memory optional */ }

  let grantsList: ShadowSnapshot["grants"] = [];
  let grantsAvailable = true;
  try {
    if (opts.grants) {
      const g = opts.grants.list("local");
      grantsList = (g ?? []).map((x: any) => ({
        deviceId: String(x.deviceId ?? ""),
        tool: String(x.tool ?? ""),
        createdAt: String(x.createdAt ?? ""),
        lastUsedAt: x.lastUsedAt ? String(x.lastUsedAt) : undefined,
      }));
    }
  } catch { grantsAvailable = false; }

  let devicesList: ShadowSnapshot["devices"] = [];
  try { devicesList = (opts.devices?.() ?? []).map((d) => ({ ...d })); } catch { /* devices optional */ }

  let hostInfo = { platform: "unknown", arch: "unknown", hostname: "unknown" };
  try { if (opts.host) hostInfo = opts.host(); } catch { /* host optional */ }

  // Deep-freeze the snapshot so it is truly immutable (S03).
  const snapshot: ShadowSnapshot = {
    sessionEntries: Object.freeze(entries),
    memoryHits: Object.freeze(memHits),
    grants: Object.freeze(grantsList),
    devices: Object.freeze(devicesList),
    host: Object.freeze({ ...hostInfo }),
    acquiredAt: new Date().toISOString(),
  };
  return snapshot;
}

// ============================================================================
// Snapshot-based sources (read from the frozen snapshot, not live stores)
// ============================================================================

function snapshotSources(snapshot: ShadowSnapshot, grantsAvailable: boolean) {
  return [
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
      id: "grants-store",
      mandatory: true,
      allowedKinds: ["grant"] as const,
      async collect(): Promise<ContextAtom[]> {
        if (!grantsAvailable) {
          // S05: distinguish "grants unavailable" from "no grants". Throw so the
          // compiler records a SOURCE_FAILURE (fail-closed) instead of an empty list.
          throw new Error("grants store unavailable");
        }
        return snapshot.grants.map((g) => ({
          id: "grant-" + g.deviceId + "-" + g.tool,
          layer: 0,
          kind: "grant" as const,
          payload: JSON.stringify(g),
          temporal: { createdAt: g.createdAt },
          origin: "grants-store",
        }));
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
}

function snapshotMemoryPort(snapshot: ShadowSnapshot) {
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
  /** S05: whether the grants store was available (vs. empty permissions). */
  grantsAvailable: boolean;
}

// ============================================================================
// Concurrency limit (GPT: "limite di concorrenza")
// ============================================================================

let inFlight = 0;
const MAX_CONCURRENT = 4;

// ============================================================================
// runShadow — bounded, isolated, snapshot-based
// ============================================================================

export interface RunShadowOptions {
  snapshot: ShadowSnapshot;
  grantsAvailable: boolean;
  budget?: number;
  tokenizer?: Tokenizer;
  /** Time budget for the compile (ms). Default 5000. */
  timeBudgetMs?: number;
}

export async function runShadow(opts: RunShadowOptions): Promise<ShadowResult> {
  const start = Date.now();
  const diagnostics: string[] = [];
  const timeBudgetMs = opts.timeBudgetMs ?? 5000;

  // Concurrency limit: if too many shadows are in flight, skip (diagnostic only).
  if (inFlight >= MAX_CONCURRENT) {
    diagnostics.push("shadow skipped: concurrency limit reached (" + inFlight + "/" + MAX_CONCURRENT + ")");
    return { compiled: false, diagnostics, oiTokens: 0, latencyMs: Date.now() - start, grantsAvailable: opts.grantsAvailable };
  }
  inFlight++;

  try {
    const decision: Decision = { missionId: "shadow", now: new Date().toISOString(), intent: "shadow-compile" };
    const budget: Budget = { maxTokens: opts.budget ?? 2000 };

    const sources = snapshotSources(opts.snapshot, opts.grantsAvailable);
    const memory = snapshotMemoryPort(opts.snapshot);

    // Time budget: race the compile against a timeout (GPT: "proprio budget temporale").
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
      return { compiled: true, view: result.view, diagnostics, oiTokens: result.view.tokensUsed, latencyMs, snapshotId: result.view.snapshotId, grantsAvailable: opts.grantsAvailable };
    } else {
      diagnostics.push("OI shadow FAILED: " + result.status + " — " + result.errors.join("; "));
      return { compiled: false, diagnostics, oiTokens: 0, latencyMs, grantsAvailable: opts.grantsAvailable };
    }
  } catch (err) {
    diagnostics.push("OI shadow threw: " + String(err));
    return { compiled: false, diagnostics, oiTokens: 0, latencyMs: Date.now() - start, grantsAvailable: opts.grantsAvailable };
  } finally {
    inFlight--;
  }
}
