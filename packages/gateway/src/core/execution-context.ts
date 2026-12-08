// OI — A-005 Step 05 Phase 5: shared EXECUTION CONTEXT (GPT architectural fix §4).
//
// GPT mandate (REV-A-005-PHASE-05): "Anziche continuing to add separate checks in
// chat.ts, execution-adapter.ts and gateway.ts, introduce a small SHARED EXECUTION
// CONTEXT. Every new dispatch crosses the same control. Even the fallback, after
// verifying it is semantically safe, must obtain a NEW authorization."
//
// This module is the COMMON CONTROL BOUNDARY between the Cognitive Loop (decision),
// the Execution Adapter (elementary operation resolution), the Guarded Dispatch
// (live authority + cancellation + remaining deadline) and the Transport
// (direct attempt -> outcome -> governed fallback).
//
// It is deliberately SMALL: a principal-bound execution context with a single
// authorize() entry point. It does NOT introduce a new subsystem (no IAM, no new
// config) — it reuses the existing GrantsStore + DispatchGate + transport policy.
//
// Design constraints honoured:
//   - scope_expansion: false (no new features; this is a refactor into a boundary).
//   - new_dependencies: require_justification (none introduced).
//   - nested_legacy_loop: forbidden (this is not a loop).
//   - duplicated_tool_implementation: forbidden (one authorize path).

import type { DispatchTarget } from "./transport.ts";
import type { ActionSemantics, EffectState } from "./loop/types.ts";

/** The authorization decision for a single elementary dispatch. */
export interface AuthorizationDecision {
  readonly authorized: boolean;
  /** Why the dispatch was denied (only when authorized === false). */
  readonly reason?: string;
}

/** The elementary operation a tool call resolves to (AUTH-F01: the ACTUAL
 *  operation, not the tool-name syntax). A composite tool like edit_file
 *  resolves to TWO elementary dispatches (fs.read + fs.write), each guarded. */
export interface ElementaryOp {
  readonly deviceId: string;
  readonly method: string;
}

/** Options for constructing an ExecutionContext. */
export interface ExecutionContextOptions {
  /** AUTH-F02: the RUNTIME-authenticated principal. Absent -> every privileged
   *  dispatch is denied (fail-closed). NO implicit "owner". */
  readonly principalId?: string;
  /** AUTH-07: trusted semantics resolver (device/offered-tool registry), never
   *  the planner. */
  readonly semanticsFor: (name: string) => ActionSemantics;
  /** Live authorization recheck (AUTH-06). Backed by the DispatchGate. */
  readonly authorize: (target: DispatchTarget) => AuthorizationDecision;
  /** Resolve a tool call into the elementary operations it ACTUALLY performs
   *  (AUTH-F01: a composite op is authorized per elementary operation). */
  readonly resolveElementaryOps: (name: string, args: unknown) => ElementaryOp[];
  /** The run identity (mission/bound). */
  readonly runId: string;
  /** Absolute deadline (epoch ms) of the run. */
  readonly deadlineAt: number;
  /** The derived cancellation signal for the current run/step. */
  readonly signal?: AbortSignal;
}

/**
 * The shared execution context. Every dispatch — initial AND fallback — crosses
 * execute(), which (1) checks cancellation, (2) checks the remaining deadline,
 * (3) resolves the elementary operations, (4) authorizes EACH elementary
 * operation against the live authority, then (5) performs the guarded dispatch.
 *
 * GPT: "Ogni nuovo invio attraversa lo stesso controllo. Anche il fallback, dopo
 * aver verificato che sia semanticamente sicuro, deve ottenere una nuova
 * autorizzazione."
 */
export class ExecutionContext {
  readonly #opts: ExecutionContextOptions;

  constructor(opts: ExecutionContextOptions) {
    this.#opts = opts;
  }

  get principalId(): string | undefined { return this.#opts.principalId; }
  get runId(): string { return this.#opts.runId; }
  get deadlineAt(): number { return this.#opts.deadlineAt; }
  get signal(): AbortSignal | undefined { return this.#opts.signal; }

  /** AUTH-F02: the authenticated principal (may be undefined -> fail-closed). */
  principal(): string | undefined { return this.#opts.principalId; }

  /**
   * EXEC-F02b (Phase 5C): DERIVE a per-action context for the CURRENT operation.
   * The cognitive loop hands act() a DERIVED cancellation signal (combined with
   * the run's own abort + the per-operation timeout). The derived context keeps
   * the principal, the live authority and the ABSOLUTE deadline UNCHANGED and
   * swaps in the kernel's actual signal, so cancellation/deadline checks inside
   * the adapter and the transport honour the CURRENT operation's cancellation.
   * "Keeping principal/authority/absolute deadline UNCHANGED" is the contract:
   * a derived context can only tighten cancellation, never widen authority.
   */
  derive(signal?: AbortSignal): ExecutionContext {
    return new ExecutionContext({ ...this.#opts, signal });
  }

  /** Remaining wall-clock budget (ms). Negative when past the deadline. */
  remainingMs(now: number = Date.now()): number { return this.#opts.deadlineAt - now; }

  /** Whether the run has been cancelled. */
  isCancelled(): boolean { return this.#opts.signal?.aborted === true; }

  /** Whether the run is past its deadline. */
  isDeadlinePassed(now: number = Date.now()): boolean { return now >= this.#opts.deadlineAt; }

  /**
   * AUTHORIZE a single elementary dispatch. This is the COMMON CONTROL BOUNDARY:
   * the Cognitive Loop, the Execution Adapter and the Transport fallback ALL
   * route through here. Returns the decision; the caller performs the dispatch
   * only when authorized.
   *
   * Order of checks (fail-closed):
   *   1. cancellation -> denied (an interrupted wait must not start an effect).
   *   2. deadline -> denied (RUN-01: no execution past the budget).
   *   3. principal -> denied when absent (AUTH-F02 fail-closed).
   *   4. live authorization (AUTH-06) on the ACTUAL target.
   */
  authorize(target: DispatchTarget): AuthorizationDecision {
    if (this.isCancelled()) {
      return { authorized: false, reason: "run cancelled before dispatch (interrupted wait; effect not started)" };
    }
    if (this.isDeadlinePassed()) {
      return { authorized: false, reason: "run deadline passed before dispatch" };
    }
    if (!this.#opts.principalId) {
      return { authorized: false, reason: "no authenticated principal bound to the execution context (AUTH-F02)" };
    }
    return this.#opts.authorize(target);
  }

  /**
   * AUTHORIZE the elementary operations of a tool call (AUTH-F01: composite
   * operations are authorized PER elementary operation — a tool that performs
   * fs.read + fs.write must have BOTH guarded, not just the tool name).
   */
  authorizeToolCall(name: string, args: unknown): AuthorizationDecision {
    const ops = this.#opts.resolveElementaryOps(name, args);
    // A tool with no resolvable elementary op is denied (fail-closed).
    if (ops.length === 0) {
      return { authorized: false, reason: "tool '" + name + "' resolves to no elementary operation" };
    }
    for (const op of ops) {
      const d = this.authorize({ deviceId: op.deviceId, operation: op.method });
      if (!d.authorized) return d;
    }
    return { authorized: true };
  }

  /** Resolve the elementary operations of a tool call (trusted resolver). */
  resolveElementaryOps(name: string, args: unknown): ElementaryOp[] {
    return this.#opts.resolveElementaryOps(name, args);
  }

  /** Trusted semantics for a tool (AUTH-07). */
  semanticsFor(name: string): ActionSemantics { return this.#opts.semanticsFor(name); }
}

/**
 * Build an ExecutionContext from a DispatchGate + a trusted elementary-op
 * resolver. This is the factory the Cognitive Loop / ChatRuntime uses.
 */
export function createExecutionContext(
  opts: ExecutionContextOptions,
): ExecutionContext {
  return new ExecutionContext(opts);
}
