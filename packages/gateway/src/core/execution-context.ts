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

/**
 * Invocation-bound authorization (GPT Phase 5H mandate, REV-A-005-PHASE-05G).
 *
 * A SINGLE approval (ToolBroker remember=false) must authorize ONLY the specific
 * invocation it was granted for — NOT a standing (deviceId, tool) pair that any
 * concurrent mission could reuse. The authorization is carried by the derived
 * ExecutionContext (NOT by the GrantsStore), so it is bound to:
 *   - the exact invocation (invocationId),
 *   - the mission/run (runId),
 *   - the authenticated principal (principalId),
 *   - the exact target device (deviceId) and capability (capability),
 *   - the exact arguments (argsFingerprint),
 *   - a bounded lifetime (expiresAt).
 *
 * It permits a safe fallback of the SAME invocation, but never a new invocation.
 * It is NOT constructible by the planner and does NOT modify the GrantsStore.
 * The field set is indicative (GPT: "La firma è indicativa, non un contratto
 * obbligatorio"); the binding contract is that the authorization is bound to the
 * invocation and validated at dispatch time.
 */
export interface InvocationAuthorization {
  readonly invocationId: string;
  readonly runId: string;
  readonly principalId: string;
  readonly deviceId: string;
  readonly capability: string;
  readonly argsFingerprint: string;
  readonly expiresAt: number;
  /** INV-AUTH-03 (indicative signature): the authorization SOURCE. */
  readonly source?: "standing_grant" | "trusted_device" | "single_approval";
  /**
   * INV-AUTH-03: live validation of the authorization SOURCE, evaluated at
   * dispatch time (e.g. the LIVE device-trust policy for trusted_device).
   * A failing liveCheck DENIES the dispatch — the bound authorization never
   * outranks a revocation of its source. Optional: sources whose validation
   * is inherently point-in-time (single_approval) need no liveCheck.
   */
  readonly liveCheck?: () => AuthorizationDecision;
}

/**
 * INV-AUTH-02 (REV-A-005-PHASE-05I Q2): the invocation COMPLETION invalidates
 * the associated authorization — success, terminal failure, uncertain effect
 * with forbidden fallback, cancellation and deadline alike. The mark lives on
 * the auth OBJECT itself (shared by reference), so a REPLAY with a fresh
 * context carrying the same (completed) authorization is also denied. The
 * authorization survives the INTERNAL attempts of the invocation boundary
 * (direct -> governed fallback, TR-05) but never its conclusion. Consumed
 * authorizations are never reused.
 */
const consumedInvocations = new WeakSet<InvocationAuthorization>();

/** Mark an invocation-bound authorization CONSUMED (the invocation concluded). */
export function markInvocationAuthorizationConsumed(auth: InvocationAuthorization): void {
  consumedInvocations.add(auth);
}

/**
 * REV-A-005-PHASE-05I (single execution owner): the invocation boundary
 * accepts ONE execution at a time per authorization object. A SECOND concurrent
 * entry — which could otherwise produce a second operation while the first is
 * still valid — is rejected. Transport attempts stay INTERNAL to the boundary;
 * this guard only serializes ENTERING it. No new subsystem: an in-process
 * in-flight set keyed on the auth object, exactly like the consumed mark.
 */
const inFlightInvocations = new WeakSet<InvocationAuthorization>();

/**
 * Claim the SINGLE execution slot of an invocation-bound authorization.
 * Returns false when the authorization already owns a concurrent execution
 * (the caller MUST deny the second entry).
 */
export function beginInvocationExecution(auth: InvocationAuthorization): boolean {
  if (inFlightInvocations.has(auth)) return false;
  inFlightInvocations.add(auth);
  return true;
}

/** Release the execution slot when the invocation boundary concludes. */
export function endInvocationExecution(auth: InvocationAuthorization): void {
  inFlightInvocations.delete(auth);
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
  /**
   * The invocation identity (Phase 5H). When present, the ToolBroker binds an
   * invocation-bound authorization to THIS invocationId. A derived context keeps
   * the invocationId UNCHANGED (a derivation can only tighten, never re-identify).
   */
  readonly invocationId?: string;
  /** Absolute deadline (epoch ms) of the run. */
  readonly deadlineAt: number;
  /** The derived cancellation signal for the current run/step. */
  readonly signal?: AbortSignal;
  /**
   * Invocation-bound authorization (Phase 5H). When present, the transport
   * honors it for the EXACT invocation it was bound to (same invocationId,
   * runId, principalId, deviceId, capability, argsFingerprint, unexpired),
   * allowing a safe fallback of THAT invocation without touching the GrantsStore.
   * Built by the ToolBroker; never by the planner.
   */
  readonly invocationAuthorization?: InvocationAuthorization;
  /**
   * Scope-eligibility check (Phase 5H, GPT five-fold separation). Returns whether
   * the principal is CURRENTLY scope-eligible to request (deviceId, capability),
   * INDEPENDENT of whether a standing grant exists. Used by the ToolBroker at
   * approval time to revalidate the ceiling WITHOUT consulting grants (which
   * would reject an approval meant to CREATE a grant) and by authorizeInvocation
   * to revalidate the LIVE ceiling before the send. REV-A-005-PHASE-05I: for the
   * OI approval path a MISSING resolver FAILS CLOSED (every OI source requires a
   * live ceiling); for the dispatch path the check applies whenever a resolver is
   * wired.
   */
  readonly scopeEligibilityFor?: (deviceId: string, capability: string) => { eligible: boolean; reason?: string };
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

  /** The invocation identity (Phase 5H), if bound. */
  get invocationId(): string | undefined { return this.#opts.invocationId; }
  get deadlineAt(): number { return this.#opts.deadlineAt; }
  get signal(): AbortSignal | undefined { return this.#opts.signal; }

  /** The invocation-bound authorization carried by this context (Phase 5H), if any. */
  get invocationAuthorization(): InvocationAuthorization | undefined { return this.#opts.invocationAuthorization; }

  /**
   * The binding contract of an invocation-bound authorization (#authorizationBinds
   * — matching is a COMPONENT of the decision, not a decision itself: per
   * REV-A-005-PHASE-05I Q4 it is kept PRIVATE and reachable ONLY through
   * authorizeInvocation, so no caller can take a matching shortcut around the
   * lifecycle checks). ALL of:
   *   - same deviceId and capability,
   *   - same argsFingerprint (REV-A-005-PHASE-05I: a fingerprint FAILURE is an
   *     EXPLICIT, DETERMINISTIC DENY of the fingerprint-bound authorization
   *     path — a null fingerprint NEVER matches; no probabilistic sentinel),
   *   - same principal and run,
   *   - same invocationId (INV-AUTH-02: identity belongs to ONE logical
   *     operation — two invocations with identical args are NOT the same),
   *   - unexpired lifetime,
   *   - NOT already consumed (INV-AUTH-02: COMPLETION invalidates — success,
   *     terminal failure, cancellation and deadline alike).
   */
  #authorizationBinds(
    a: InvocationAuthorization | undefined,
    deviceId: string,
    capability: string,
    argsFingerprint: string | null,
    now: number,
  ): boolean {
    if (!a) return false;
    if (argsFingerprint === null) return false; // fingerprint failure -> explicit deterministic deny of this path
    if (a.deviceId !== deviceId) return false;
    if (a.capability !== capability) return false;
    if (a.argsFingerprint !== argsFingerprint) return false;
    if (a.principalId !== this.#opts.principalId) return false;
    if (a.runId !== this.#opts.runId) return false;
    if (a.invocationId !== this.#opts.invocationId) return false;
    if (now >= a.expiresAt) return false;
    if (consumedInvocations.has(a)) return false;
    return true;
  }

  /**
   * AUTHORIZATION DECISION POINT (INV-AUTH-01): the SINGLE place where a
   * dispatch — initial OR fallback — is authorized. One decision, one order:
   *   1. run cancelled -> DENY (an interrupted wait must not start an effect),
   *   2. run deadline passed -> DENY (RUN-01),
   *   3. no authenticated principal -> DENY (AUTH-F02),
   *   4. the LIVE SCOPE CEILING is revalidated BEFORE the send
   *      (REV-A-005-PHASE-05I: checking scope at approval time does NOT
   *      replace revalidating it at dispatch time — when a scope-eligibility
   *      resolver is wired, a revoked scope DENIES),
   *   5. a bound invocation authorization that BINDS to this exact dispatch
   *      (identity, args, target, lifetime, unconsumed) authorizes THIS
   *      invocation, and its authorization SOURCE is revalidated live
   *      (INV-AUTH-03: a revocation of the source DENIES). A null
   *      argsFingerprint NEVER matches (explicit deterministic deny),
   *   6. otherwise the live authority (grants/gate) decides.
   * Callers MUST NOT take alternative matching shortcuts that skip steps
   * 1–4: a transport fallback of the same invocation keeps the original
   * identity and re-crosses THIS decision point, nothing else.
   */
  authorizeInvocation(
    deviceId: string,
    operation: string,
    argsFingerprint: string | null,
    capability?: string,
  ): AuthorizationDecision {
    if (this.isCancelled()) {
      return { authorized: false, reason: "run cancelled before dispatch (interrupted wait; effect not started)" };
    }
    if (this.isDeadlinePassed()) {
      return { authorized: false, reason: "run deadline passed before dispatch" };
    }
    if (!this.#opts.principalId) {
      return { authorized: false, reason: "no authenticated principal bound to the execution context (AUTH-F02)" };
    }
    const a = this.#opts.invocationAuthorization;
    const cap = capability ?? operation;
    // REV-A-005-PHASE-05I: LIVE scope revalidation before the send. Approval-
    // time scope checks do not survive the wait: the ceiling can be revoked
    // while the ASK was pending. When a resolver is wired, an ineligible
    // principal is denied HERE too (every authorization source included).
    const scope = this.#opts.scopeEligibilityFor?.(deviceId, cap);
    if (scope && !scope.eligible) {
      return { authorized: false, reason: "scope eligibility revoked before dispatch (INV-AUTH-03 live scope revalidation): " + (scope.reason ?? "principal no longer scope-eligible") };
    }
    if (this.#authorizationBinds(a, deviceId, cap, argsFingerprint, Date.now())) {
      const live = a?.liveCheck?.();
      if (live && !live.authorized) return live; // INV-AUTH-03: source revoked -> DENY
      return { authorized: true };
    }
    return this.#opts.authorize({ deviceId, operation, capability });
  }

  /**
   * Derive a context that carries an invocation-bound authorization (Phase 5H).
   * The derived context keeps principal, live authority and the ABSOLUTE deadline
   * UNCHANGED and adds the bound authorization, so the transport honors it for
   * THIS invocation only. A derived context can only tighten (add a bound
   * authorization), never widen authority.
   */
  withInvocationAuthorization(auth: InvocationAuthorization): ExecutionContext {
    return new ExecutionContext({ ...this.#opts, invocationAuthorization: auth });
  }

  /**
   * Derive a context that carries an invocation identity (Phase 5H). Keeps
   * principal, live authority, absolute deadline and any existing invocation
   * authorization UNCHANGED and sets the invocationId, so the ToolBroker /
   * transport can bind an invocation-bound authorization to THIS invocation.
   */
  withInvocationId(invocationId: string): ExecutionContext {
    return new ExecutionContext({ ...this.#opts, invocationId });
  }

  /**
   * Scope-eligibility revalidation (Phase 5H). Returns whether the principal is
   * CURRENTLY scope-eligible to request (deviceId, capability), independent of
   * standing grants. Returns undefined when no scope-eligibility resolver is
   * wired (the caller then skips the revalidation).
   */
  scopeEligibilityFor(deviceId: string, capability: string): { eligible: boolean; reason?: string } | undefined {
    return this.#opts.scopeEligibilityFor?.(deviceId, capability);
  }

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
