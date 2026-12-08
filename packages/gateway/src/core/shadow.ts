// OI — A-003 Shadow Integration Module
// Runs the OI Context Compiler in parallel with the legacy context path.
// GPT directive: legacy is authoritative in shadow mode; OI result is diagnostic only.
// GPT directive: in 'oi' mode (A-004), compilation failure must NOT fall back to legacy.
//
// This module is READ-ONLY: it never mutates the session, memory, or grants stores.

import type { Decision, Budget, ContextView, CompileResult, Tokenizer } from "./context/index.ts";
import { compile } from "./context/compiler.ts";
import { createDataPlaneAdapters } from "./adapters/data-plane.ts";
import type { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";

// ============================================================================
// Shadow Integration Options
// ============================================================================

export interface ShadowOptions {
  sessions: SessionsStore;
  sessionId: string;
  memory: MemoryStore;
  grants?: GrantsStore;
  devices?: () => Array<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>;
  host?: () => { platform: string; arch: string; hostname: string };
  /** Token budget for the OI compile. Defaults to 2000. */
  budget?: number;
  /** Tokenizer override. Defaults to ceil(len/4). */
  tokenizer?: Tokenizer;
}

// ============================================================================
// Shadow Result
// ============================================================================

export interface ShadowResult {
  /** Whether the OI compile succeeded (ok:true in CompileResult). */
  compiled: boolean;
  /** The compiled ContextView (only present when compiled:true). */
  view?: ContextView;
  /** Human-readable diagnostics (always present). */
  diagnostics: string[];
  /** Token count from the OI compile (0 if not compiled). */
  oiTokens: number;
  /** Wall-clock latency in ms (0 if not compiled). */
  latencyMs: number;
  /** Snapshot ID from the OI compile (deterministic, for deduplication). */
  snapshotId?: string;
}

// ============================================================================
// runShadow — main entry point
// ============================================================================

/**
 * Runs the OI Context Compiler in parallel with the legacy path.
 * 
 * GPT directive: legacy is authoritative in shadow mode. This function:
 * - Runs the OI compile asynchronously (does not block the legacy path)
 * - Returns diagnostics for logging/monitoring
 * - Never mutates the session, memory, or grants stores
 * - Never affects the legacy payload
 * 
 * In 'oi' mode (A-004), the caller must check compiled:true and NOT fall back
 * to legacy on failure (fail-closed guarantee from A-002).
 */
export async function runShadow(opts: ShadowOptions): Promise<ShadowResult> {
  const start = Date.now();
  const diagnostics: string[] = [];

  try {
    // Build the decision from the session context
    const decision: Decision = {
      missionId: opts.sessionId,
      now: new Date().toISOString(),
      intent: "shadow-compile",
    };

    // Build the budget
    const budget: Budget = {
      maxTokens: opts.budget ?? 2000,
    };

    // Wire the data-plane adapters
    const adapters = createDataPlaneAdapters({
      sessions: opts.sessions,
      sessionId: opts.sessionId,
      memory: opts.memory,
      grants: opts.grants ?? { list: () => [] } as any, // grants optional in shadow
      devices: opts.devices ?? (() => []),
      host: opts.host ?? (() => ({ platform: "unknown", arch: "unknown", hostname: "unknown" })),
    });

    // Run the compile
    const result: CompileResult = await compile(decision, budget, {
      sources: adapters.sources,
      memory: adapters.memory,
      tokenizer: opts.tokenizer ?? { estimate: (t) => Math.ceil(t.length / 4) },
    });

    const latencyMs = Date.now() - start;

    if (result.ok) {
      diagnostics.push("OI shadow compile OK: " + result.view.atoms.length + " atoms, " + result.view.tokensUsed + " tokens, snapshot=" + result.view.snapshotId);
      if (result.view.degraded) {
        diagnostics.push("OI shadow compile DEGRADED: budget-driven drops or warnings present");
      }
      if (result.view.omissions.length) {
        diagnostics.push("OI shadow omissions: " + result.view.omissions.map((o) => o.atomId + "(" + o.reason + ")").join(", "));
      }
      return {
        compiled: true,
        view: result.view,
        diagnostics,
        oiTokens: result.view.tokensUsed,
        latencyMs,
        snapshotId: result.view.snapshotId,
      };
    } else {
      // Compile failed (BUDGET_EXCEEDED, SOURCE_FAILURE, etc.)
      diagnostics.push("OI shadow compile FAILED: " + result.status + " — " + result.errors.join("; "));
      if (result.omissions.length) {
        diagnostics.push("OI shadow omissions: " + result.omissions.map((o) => o.atomId + "(" + o.reason + ")").join(", "));
      }
      return {
        compiled: false,
        diagnostics,
        oiTokens: 0,
        latencyMs,
      };
    }
  } catch (err) {
    const latencyMs = Date.now() - start;
    diagnostics.push("OI shadow compile threw: " + String(err));
    return {
      compiled: false,
      diagnostics,
      oiTokens: 0,
      latencyMs,
    };
  }
}
