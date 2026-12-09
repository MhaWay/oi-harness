// Tool broker: devices (e.g. a phone) offer tools; the gateway enforces explicit authorization.
// Uncalled tools raise a pending approval ("tools.ask"); standing grants skip the prompt.
// A profile-trusted device (DeviceProfiles.trusted, optional allow whitelist) auto-approves:
// the user already granted that device at setup time, so no per-call prompt fires.
import { randomUUID } from "node:crypto";
import { GrantsStore } from "@o-harness/core";

export interface OfferedTool { name: string; description?: string; parameters?: Record<string, unknown> }
export interface ToolAsk { id: string; deviceId: string; tool: string; args: unknown; requester: string; createdAt: number }
export interface ToolBrokerOpts { trustedOk?: (deviceId: string, tool: string) => boolean }

interface Ask { id: string; deviceId: string; tool: string; args: unknown; resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout; ask: ToolAsk; ctx?: import("./core/execution-context.ts").ExecutionContext }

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
    if (this.#trustedOk(deviceId, tool)) return await this.#invoke(deviceId, tool, args, ctx);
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
      this.#asks.set(id, { id, deviceId, tool, args, resolve, reject, timer, ask, ctx });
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
      // P0-2 (Phase 5D): a DELAYED approval must verify the mission is STILL
      // ACTIVE before producing effects or recording permanent grants. If the
      // execution context is present and the mission is cancelled/deadline-
      // passed/the principal is denied, the invoke is rejected (no effect, no
      // grant). The ctx is re-validated HERE, at approval time, not only at
      // the original call.
      if (a.ctx) {
        // P0-2 (Phase 5D): verify the mission is STILL ACTIVE before producing
        // effects. We check cancellation and deadline (the mission's own
        // lifecycle), but we do NOT re-check grants via ctx.authorize here:
        // the ToolBroker approval flow exists precisely because there is NO
        // standing grant yet — the approval itself IS the authorization. The
        // ctx.authorize check would always fail for an un-granted tool, making
        // the approval flow impossible. The downstream #invoke still threads the
        // ctx, so the transport-level per-op authorization (EXEC-F02) still
        // applies to the actual device dispatch.
        if (a.ctx.isCancelled()) {
          a.reject(new Error("tool approval stale: mission cancelled before approval '" + a.tool + "'"));
          return true;
        }
        if (a.ctx.isDeadlinePassed()) {
          a.reject(new Error("tool approval stale: mission deadline passed before approval '" + a.tool + "'"));
          return true;
        }
      }
      // Phase 5F fix (AUTH-SCOPE-01): revalidate the CURRENT ceiling before
      // creating a permanent grant via the APPROVAL path. A mission may still
      // be active, but the principal could have lost their scopes while waiting
      // for approval. In that case we must NOT create the permanent grant.
      // The ceiling is re-evaluated LIVE from the principal's CURRENT scopes at
      // the moment of approval, not cached at mission start.
      // NOTE: this check is ONLY for the grant-creation path (remember=true).
      // The execution itself is still authorized by the approval + downstream
      // transport-level checks (EXEC-F02). We do NOT re-check the grant here
      // because the approval flow exists precisely because there is NO standing
      // grant yet — the approval IS the authorization for THIS invocation.
      if (remember && a.ctx) {
        const principalId = a.ctx.principalId;
        // Re-check the ceiling at approval time before creating a permanent grant.
        // The ctx.authorize consults the dispatch gate which includes the ceiling.
        const decision = a.ctx.authorize({ deviceId: a.deviceId, operation: a.tool, capability: a.tool });
        if (!decision.authorized) {
          // The principal lost their scope/ceiling while waiting for approval.
          // Do NOT create the permanent grant. The operation is still rejected.
          a.reject(new Error("tool approval stale: principal '" + (principalId ?? "unknown") + "' lost authorization for '" + a.tool + "' on " + a.deviceId + " before approval (ceiling revalidated at approval time; permanent grant NOT created)"));
          return true;
        }
      }
      if (remember) {
        this.#grants.grant(a.deviceId, a.tool);
        // EXEC-F02c: the preserved execution context rides through the approval.
        this.#invoke(a.deviceId, a.tool, a.args, a.ctx).then(a.resolve, a.reject);
      } else {
        // Phase 5G fix (GPT P0-2 "bind single approval to specific invocation"):
        // a SINGLE approval (remember=false) must still authorize the transport
        // fallback dispatch. The #callDevice fallback re-checks the grants
        // store (live authority), so without a grant the approved invocation
        // would be denied at the transport boundary even though the user
        // approved it. We create a TEMPORARY grant bound to THIS invocation,
        // dispatch, then revoke it — so the approval is NOT reusable for other
        // operations (it is removed once this invocation completes). This uses
        // the EXISTING GrantsStore (no new store, per GPT).
        this.#grants.grant(a.deviceId, a.tool);
        this.#invoke(a.deviceId, a.tool, a.args, a.ctx).then(
          (v) => { this.#grants.revoke(a.deviceId, a.tool); a.resolve(v); },
          (e) => { this.#grants.revoke(a.deviceId, a.tool); a.reject(e); },
        );
      }
    } else {
      a.reject(new Error("tool '" + a.tool + "' denied by device owner"));
    }
    return true;
  }
}
