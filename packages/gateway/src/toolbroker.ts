// Tool broker: devices (e.g. a phone) offer tools; the gateway enforces explicit authorization.
// Uncalled tools raise a pending approval ("tools.ask"); standing grants skip the prompt.
// A profile-trusted device (DeviceProfiles.trusted, optional allow whitelist) auto-approves:
// the user already granted that device at setup time, so no per-call prompt fires.
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { GrantsStore } from "@o-harness/core";
import type { ExecutionContext, InvocationAuthorization } from "./core/execution-context.ts";

/** Stable fingerprint of the invocation arguments (Phase 5H). Two invocations
 *  with identical arguments produce the same fingerprint; the invocation-bound
 *  authorization matches on it so a single approval cannot be replayed for a
 *  DIFFERENT set of arguments. REV-A-005-PHASE-05I: a fingerprint FAILURE is
 *  an EXPLICIT, DETERMINISTIC DENY — the method returns null and NO
 *  fingerprint-bound authorization is ever created for an unfingerprintable
 *  invocation (no probabilistic sentinel in a security decision). */
function argsFingerprint(args: unknown): string | null {
  try { return createHash("sha256").update(JSON.stringify(args ?? null)).digest("hex").slice(0, 16); }
  catch { return null; }
}

export interface OfferedTool { name: string; description?: string; parameters?: Record<string, unknown> }
export interface ToolAsk { id: string; deviceId: string; tool: string; args: unknown; requester: string; createdAt: number }
export interface ToolBrokerOpts { trustedOk?: (deviceId: string, tool: string) => boolean }

interface Ask { id: string; deviceId: string; tool: string; args: unknown; resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout; ask: ToolAsk; ctx?: import("./core/execution-context.ts").ExecutionContext; invocationId: string; argsFingerprint: string | null }

export class ToolBroker {
  #tools = new Map<string, OfferedTool[]>();
  #asks = new Map<string, Ask>();
  #grants: GrantsStore;
  #invoke: (deviceId: string, tool: string, args: unknown, ctx?: import("../src/core/execution-context.ts").ExecutionContext) => Promise<unknown>;
  #broadcast: (topic: string, data: unknown) => void;
  #trustedOk: (deviceId: string, tool: string) => boolean;
  constructor(grants: GrantsStore, invoke: (deviceId: string, tool: string, args: unknown, ctx?: import("./core/execution-context.ts").ExecutionContext) => Promise<unknown>, broadcast: (topic: string, data: unknown) => void, opts: ToolBrokerOpts = {}) {
    this.#grants = grants; this.#invoke = invoke; this.#broadcast = broadcast;
    this.#trustedOk = opts.trustedOk ?? (() => false);
  }

  /**
   * Phase 5H: build a derived ExecutionContext carrying an
   * InvocationAuthorization bound to THIS specific invocation
   * (deviceId/capability/argsFingerprint/principalId/runId), WITHOUT
   * touching the persistent GrantsStore. Used by the trust path so the
   * transport authorizes the invocation instead of demanding a standing
   * grant. Returns the original ctx when there is nothing to bind to.
   */
  #bindInvocation(ctx: import("./core/execution-context.ts").ExecutionContext | undefined, deviceId: string, tool: string, args: unknown): import("./core/execution-context.ts").ExecutionContext | undefined {
    if (!ctx) return ctx;
    // INV-AUTH-02: the invocation identity is BOUND back to the derived
    // context — the auth and the ctx must carry the SAME invocationId (the
    // matcher compares the two; a derived context may not re-identify).
    const invocationId = ctx.invocationId ?? randomUUID();
    // REV-A-005-PHASE-05I: an UNFINGERPRINTABLE invocation is denied
    // EXPLICITLY and DETERMINISTICALLY — NO fingerprint-bound authorization is
    // created (no probabilistic sentinel). The invocation stays authorized
    // ONLY through the live authority (standing grant), so a trust/single-
    // approval invocation that cannot be fingerprinted never dispatches.
    const fingerprint = argsFingerprint({ tool, args });
    if (fingerprint === null) {
      return ctx.withInvocationId(invocationId);
    }
    // INV-AUTH-03: the bounded lifetime (60s default) is CAPPED by the run's
    // absolute deadline — the authorization can never outlive the mission.
    const expiresAt = Math.min(Date.now() + 60_000, ctx.deadlineAt);
    // REV-A-005-PHASE-05I note B (Q1 immutability): the authorization object is
    // FROZEN at construction — a derived context shares the SAME identity object
    // and no consumer can mutate or reconstruct it to dodge consumption.
    const invocationAuth: InvocationAuthorization = Object.freeze({
      invocationId,
      runId: ctx.runId,
      principalId: ctx.principalId ?? "",
      deviceId,
      capability: tool,
      argsFingerprint: fingerprint,
      expiresAt,
      source: "trusted_device",
      // INV-AUTH-03: the trusted-device source is revalidated LIVE at dispatch
      // (the trust policy may have been revoked while the invocation was in
      // flight). A revocation DENIES.
      liveCheck: () => this.#trustedOk(deviceId, tool)
        ? { authorized: true }
        : { authorized: false, reason: "device trust revoked before dispatch (INV-AUTH-03 live source validation)" },
    });
    return ctx.withInvocationId(invocationId).withInvocationAuthorization(invocationAuth);
  }

  offer(deviceId: string, tools: OfferedTool[]) {
    this.#tools.set(deviceId, tools);
    this.#broadcast("device.tools", { deviceId, tools });
  }
  forget(deviceId: string) { this.#tools.delete(deviceId); }
  list(deviceId?: string) {
    const out: Record<string, OfferedTool[]> = {};
    for (const [dev, tools] of this.#tools) if (!deviceId || dev === deviceId) out[dev] = tools;
    return out;
  }
  has(deviceId: string, tool: string) { return (this.#tools.get(deviceId) ?? []).some((t) => t.name === tool); }
  pending(): ToolAsk[] { return [...this.#asks.values()].map((a) => a.ask); }
  grantsFor(deviceId?: string) { return this.#grants.list(deviceId); }
  revoke(deviceId: string, tool: string) { return this.#grants.revoke(deviceId, tool); }

  async call(deviceId: string, tool: string, args: unknown, requester = "cli", timeoutMs = 300_000, ctx?: import("./core/execution-context.ts").ExecutionContext): Promise<unknown> {
    if (!this.has(deviceId, tool)) throw new Error("device " + deviceId + " offers no tool '" + tool + "'");
    if (this.#grants.check(deviceId, tool)) {
      this.#grants.touch(deviceId, tool);
      return await this.#invoke(deviceId, tool, args, ctx);
    }
    if (this.#trustedOk(deviceId, tool)) {
      // Phase 5H: the TRUST path must also carry an invocation-bound
      // authorization on the derived ExecutionContext, so the transport
      // (which re-checks the capability at send time) authorizes THIS
      // invocation rather than demanding a standing grant the trust path
      // intentionally bypasses. NO GrantsStore mutation.
      return await this.#invoke(deviceId, tool, args, this.#bindInvocation(ctx, deviceId, tool, args));
    }
    // EXEC-F02c (Phase 5C): even when an INTERMEDIATE approval is required, the
    // execution context is preserved so the eventual invoke keeps principal,
    // cancellation, deadline and the live-authority recheck. The Ask carries
    // the ctx; respond() replays the invoke with it.
    return await new Promise((resolve, reject) => {
      const id = randomUUID().slice(0, 8);
      const ask: ToolAsk = { id, deviceId, tool, args, requester, createdAt: Date.now() };
      const timer = setTimeout(() => {
        this.#asks.delete(id);
        reject(new Error("tool approval timed out (" + timeoutMs + "ms): " + tool));
      }, timeoutMs);
      this.#asks.set(id, { id, deviceId, tool, args, resolve, reject, timer, ask, ctx, invocationId: ctx?.invocationId ?? randomUUID(), argsFingerprint: argsFingerprint(args) });
      this.#broadcast("tools.ask", ask);
    });
  }

  respond(id: string, approved: boolean, remember: boolean, ctx: { admin?: boolean; deviceId?: string }): boolean {
    const a = this.#asks.get(id);
    if (!a) return false;
    if (!ctx.admin && ctx.deviceId !== a.deviceId) throw new Error("only the device owner or an admin can respond");
    this.#asks.delete(id);
    clearTimeout(a.timer);
    if (approved) {
      // Phase 5H (GPT REV-A-005-PHASE-05G): a DELAYED approval must verify the
      // mission is STILL ACTIVE before producing effects. We check cancellation
      // and deadline (the mission's own lifecycle). We do NOT re-check grants via
      // ctx.authorize here: the approval flow exists precisely because there is
      // NO standing grant yet — the approval IS the authorization. (GPT: "Do NOT
      // use grant verification to determine whether it is allowed to create that
      // grant through a valid approval.")
      if (a.ctx) {
        if (a.ctx.isCancelled()) {
          a.reject(new Error("tool approval stale: mission cancelled before approval '" + a.tool + "'"));
          return true;
        }
        if (a.ctx.isDeadlinePassed()) {
          a.reject(new Error("tool approval stale: mission deadline passed before approval '" + a.tool + "'"));
          return true;
        }
      }
      // Phase 5H (GPT): SCOPE ELIGIBILITY is revalidated LIVE at approval time
      // (the principal could have lost scopes while waiting), but via the CEILING
      // ONLY — NOT via ctx.authorize (which also checks grant existence and would
      // reject an approval meant to CREATE a grant). GPT's five-fold separation:
      //   - Scope eligibility: can the principal request this op? (ceiling)
      //   - Standing authorization: does a valid grant already exist? (grants)
      //   - Approval: does the owner authorize THIS invocation? (this method)
      //   - Remember: does the owner authorize FUTURE invocations? (grant)
      //   - Dispatch: are all applicable conditions still satisfied? (transport)
      // REV-A-005-PHASE-05I (GPT Q3): the scope eligibility is required for
      // EVERY OI authorization source — remember=true, remember=false and the
      // trust path alike. An OI approval whose execution context carries NO
      // scope-eligibility resolver FAILS CLOSED: the ceiling cannot be
      // revalidated, so the approval cannot be proven (an incomplete fixture /
      // wiring is a fixture problem, never a security exception). The ctx-less
      // (explicitly identified legacy/admin) response path is UNAFFECTED.
      if (a.ctx) {
        const ceiling = a.ctx.scopeEligibilityFor ? a.ctx.scopeEligibilityFor(a.deviceId, a.tool) : undefined;
        if (ceiling === undefined) {
          a.reject(new Error("tool approval rejected: no scope-eligibility resolver wired on the execution context; every OI approval fails closed without a live ceiling (REV-A-005-PHASE-05I) for '" + a.tool + "' on " + a.deviceId));
          return true;
        }
        if (!ceiling.eligible) {
          a.reject(new Error("tool approval stale: principal '" + (a.ctx.principalId ?? "unknown") + "' is no longer scope-eligible for '" + a.tool + "' on " + a.deviceId + " (ceiling revalidated at approval time; approval rejected)"));
          return true;
        }
      }
      // Build the invocation-bound authorization carried by the DERIVED context
      // (Phase 5H). For remember=false this is the ONLY authorization the
      // invocation gets — it is bound to THIS invocation (invocationId, runId,
      // principalId, deviceId, capability, argsFingerprint, expiresAt) and is
      // NOT written to the GrantsStore. For remember=true a permanent grant is
      // ALSO created, but the invocation still carries the bound authorization.
      const principalId = a.ctx?.principalId ?? "unauthenticated";
      const runId = a.ctx?.runId ?? "no-run";
      // Phase 5H: the invocation identity is the ctx's invocationId when the ctx
      // already carries one (an OI invocation), else a fresh id generated here.
      const invocationId = a.ctx?.invocationId ?? a.invocationId;
      // Phase 5H: the argsFingerprint must match what the transport computes for
      // the params it actually sends. The ToolBroker sends {tool, args} to
      // #callDevice, so we fingerprint {tool, args} (NOT just args) to keep the
      // broker and the transport in agreement on the SAME fingerprint.
      // REV-A-005-PHASE-05I: an UNFINGERPRINTABLE invocation gets NO bound
      // authorization (explicit deterministic deny of the fingerprint-bound
      // path) — a remember=true approval still creates the standing grant
      // through the ordinary grant path; the invocation itself is then
      // governed by the live authority only.
      const transportParamsFingerprint = argsFingerprint({ tool: a.tool, args: a.args });
      // REV-A-005-PHASE-05I note B (Q1 immutability): FROZEN at construction. A
      // serialization failure (fingerprint null) does NOT create ANY bound
      // authorization, and the remember=true standing grant below is created
      // ONLY after the invocation has been validated (mission lifecycle +
      // scope-eligibility revalidation above have passed) — a fingerprint
      // failure can never create a permanent grant BEFORE validation.
      const invocationAuth: InvocationAuthorization | null = transportParamsFingerprint === null ? null : Object.freeze({
        invocationId,
        runId,
        principalId,
        deviceId: a.deviceId,
        capability: a.tool,
        argsFingerprint: transportParamsFingerprint,
        // INV-AUTH-03: bounded lifetime (60s default) CAPPED by the run's
        // absolute deadline, and the single-approval source is limited to
        // THIS invocation (no standing grant is created here).
        expiresAt: a.ctx?.deadlineAt ? Math.min(Date.now() + 60_000, a.ctx.deadlineAt) : Date.now() + 60_000,
        source: "single_approval",
      } as InvocationAuthorization);
      // Derive a context that carries the invocation-bound authorization. The
      // derived context keeps principal/authority/absolute deadline UNCHANGED and
      // adds the bound authorization. INV-AUTH-02: the invocation identity is
      // BOUND BACK to the context — the auth and the ctx carry the SAME
      // invocationId (the matcher compares the two), so the transport honors
      // it for THIS invocation only.
      const derivedCtx = a.ctx
        ? (invocationAuth
          ? a.ctx.withInvocationId(invocationId).withInvocationAuthorization(invocationAuth)
          : a.ctx.withInvocationId(invocationId))
        : undefined;
      if (remember) {
        this.#grants.grant(a.deviceId, a.tool);
        this.#invoke(a.deviceId, a.tool, a.args, derivedCtx ?? a.ctx).then(a.resolve, a.reject);
      } else {
        // SINGLE approval: NO GrantsStore mutation (Phase 5H — the temporary
        // grant was REJECTED). The invocation carries the bound authorization;
        // the transport honors it for the SAME invocation (including a safe
        // fallback) and rejects any NEW invocation that lacks a standing grant.
        this.#invoke(a.deviceId, a.tool, a.args, derivedCtx ?? a.ctx).then(a.resolve, a.reject);
      }
    } else {
      a.reject(new Error("tool '" + a.tool + "' denied by device owner"));
    }
    return true;
  }
}
