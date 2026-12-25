/**
 * G001-P18-R10 (REV-G-001-70, P18-BC09, P0 BLOCKING FOR ADOPTION) — THE
 * GENERIC GOVERNED PATH (the REUSABLE HOST PATH).
 *
 * THE GAP THIS CLOSES: W21 and W26 do use the ACTUAL ChatRuntime,
 * MemoryStore and SessionsStore, but in the W26 fixture the runtime
 * selection happens through SPECIFIC CONDITIONS (a per-principal router
 * keyed by the fixture's own principal constants). The system must
 * demonstrate the capacity to compose the appropriate session AUTOMATICALLY
 * for an ARBITRARY interlocutor, WITHOUT knowing the participant names in
 * advance — the composition logic carries NO dedicated branch for ANY
 * participant name (the witness verifies the structural claim directly on
 * this module source).
 *
 * THE PATH (each step composed from the EXISTING primitives — REUSED,
 * never forked):
 *   1. RICEVE il binding verificato (fail closed: any missing / malformed
 *      binding dimension is REFUSED);
 *   2. DERIVA principal + conversation scope (the FROZEN channel-authority
 *      primitives derivePrincipal / conversationScope);
 *   3. RISOLVA la sessione (the SessionsStore — the session id is derived
 *      DETERMINISTICALLY from the conversation scope; the session is
 *      created ONLY when absent — the SAME session across the turns of
 *      the same interlocutor);
 *   4. ACQUISISCA la policy corrente P17 (the LIVE document reader — NO
 *      cache, NO re-injection);
 *   5. COMPONGA il percorso ChatRuntime (the runtime cache is keyed by
 *      the VERIFIED principal + scope — NEVER by a participant name);
 *   6. la consegna della risposta avviene attraverso E001 (the host wires
 *      the delivery through the E001 outbound ledger — the path composes
 *      the turn; the ingress seam delivers the reply).
 *
 * SEAM DISCIPLINE: the module is EXPERIMENTAL (OFFLINE, additive) — the
 * gateway production path NEVER imports it. Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties.
 */

import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { derivePrincipal, conversationScope } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { p17GovernedChannelSeam, p17LiveDocumentReader } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";

/** The session-id namespace the path derives (deterministic; scope-bound). */
export const P18_GOVERNED_PATH_SESSION_PREFIX = "p18-gp-";

export interface P18GovernedPathOptions {
  /** The stores root (SessionsStore / MemoryStore / GrantsStore /
   *  SettingsStore — the REAL primitives over the SAME dataDir). */
  dataDir: string;
  /** The authoritative P17 policy document directory (the LIVE reader
   *  re-reads it on EVERY evaluation — NO cache). */
  policyDataDir: string;
  /** The host-supplied device effect boundary (the witness wires the
   *  controlled effect transport; the path NEVER interprets effects). */
  callDevice: (deviceId: string, method: string, params?: unknown) => Promise<unknown>;
  /** The observational hostname (default: the generic label). */
  hostname?: string;
}

/** The observational record of ONE composed turn. */
export interface P18GovernedPathObservation {
  principalId: string;
  conversationScope: string;
  sessionId: string;
  /** The CURRENT P17 profile resolved at composition time (null => NO
   *  active entry — the turn would have been refused at ingress). */
  policyProfile: string | null;
  /** The memory namespace declared from the CURRENT policy (null => none
   *  declared — the governed turn acquires NO memory, fail closed). */
  memoryNamespace: string | null;
  /** Whether the path RESOLVED an existing session or CREATED it (the
   *  session derivation is deterministic over the conversation scope). */
  sessionCreated: boolean;
}

export interface P18GovernedPathResult {
  text: string;
  observation: P18GovernedPathObservation;
}

export interface P18GovernedPath {
  /** Compose the governed route FOR ONE VERIFIED BINDING. Fail closed:
   *  an invalid binding NEVER composes a route. */
  runForBinding(binding: ChannelBinding, message: string): Promise<P18GovernedPathResult>;
  /** The deterministic session id of a binding (the PUBLIC derivation —
   *  the witness asserts the resolution WITHOUT name knowledge). */
  sessionIdFor(binding: ChannelBinding): string;
}

export function createP18GovernedPath(opts: P18GovernedPathOptions): P18GovernedPath {
  if (!opts || typeof opts !== "object") throw new Error("p18-governed-path requires an options object");
  if (typeof opts.dataDir !== "string" || !opts.dataDir) throw new Error("p18-governed-path requires a dataDir");
  if (typeof opts.policyDataDir !== "string" || !opts.policyDataDir) throw new Error("p18-governed-path requires a policyDataDir");
  if (typeof opts.callDevice !== "function") throw new Error("p18-governed-path requires a callDevice function");

  // The REAL stores (REUSED — NEVER a second store) over the SAME dataDir.
  const sessions = new SessionsStore(opts.dataDir);
  const memory = new MemoryStore(opts.dataDir);
  const grants = new GrantsStore(opts.dataDir);
  const settings = new SettingsStore(opts.dataDir);
  const readDocument = p17LiveDocumentReader(opts.policyDataDir);
  // The runtime cache: keyed by the VERIFIED principal + scope — NEVER by
  // a participant name (the composition is GENERICA: an arbitrary
  // interlocutor composes its OWN route automatically).
  const runtimeCache = new Map<string, ChatRuntime>();

  const requireVerifiedBinding = (binding: ChannelBinding): void => {
    if (!binding || typeof binding !== "object") throw new Error("runForBinding: the VERIFIED binding is REQUIRED (fail closed)");
    if (typeof binding.channel !== "string" || !binding.channel) throw new Error("runForBinding: the binding carries NO channel (fail closed)");
    if (typeof binding.account !== "string" || !binding.account) throw new Error("runForBinding: the binding carries NO account (fail closed)");
    if (typeof binding.conversation !== "string" || !binding.conversation) throw new Error("runForBinding: the binding carries NO conversation (fail closed)");
    if (typeof binding.sender !== "string" || !binding.sender) throw new Error("runForBinding: the binding carries NO sender (fail closed)");
    if (binding.isGroup === true) throw new Error("runForBinding: group bindings are REFUSED (E001 FROZEN; private-only)");
  };

  // (2)+(3) the DETERMINISTIC session derivation: the session id comes
  // from the conversation scope (the FROZEN primitive) — the SAME
  // interlocutor ALWAYS resolves the SAME session; NO name knowledge.
  const sessionIdFor = (binding: ChannelBinding): string => {
    requireVerifiedBinding(binding);
    return P18_GOVERNED_PATH_SESSION_PREFIX + conversationScope(binding);
  };

  return {
    sessionIdFor,

    async runForBinding(binding: ChannelBinding, message: string): Promise<P18GovernedPathResult> {
      requireVerifiedBinding(binding);
      if (typeof message !== "string") throw new Error("runForBinding: the message is REQUIRED");
      // (2) DERIVA principal + conversation scope (the FROZEN primitives).
      const principalId = derivePrincipal(binding);
      const scope = conversationScope(binding);
      if (!principalId || !scope) throw new Error("runForBinding: the binding derives NO principal/scope (fail closed)");
      // (3) RISOLVA la sessione (created ONLY when absent — the SAME
      // session across the turns of the same interlocutor).
      const sessionId = sessionIdFor(binding);
      const existing = sessions.get(sessionId);
      if (!existing) sessions.create("P18 governed conversation — " + scope, sessionId);
      // (4) ACQUISISCA la policy corrente P17 (the LIVE reader — NO cache;
      // the memory namespace is declared from the CURRENT policy ONLY).
      const doc = readDocument();
      const entry = P17AdminPolicyStore.findByPrincipal(doc, principalId);
      const active = entry !== undefined && P17AdminPolicyStore.isActive(entry, Date.now());
      const policyProfile = active && entry ? String(entry.profile) : null;
      const readable = active && entry && Array.isArray(entry.policy.readableMemory) ? entry.policy.readableMemory : [];
      const memoryNamespace = readable.length > 0 ? String(readable[0]) : undefined;
      // (5) COMPONGA il percorso ChatRuntime (the cache key is the
      // VERIFIED principal + scope — NEVER a participant name).
      const cacheKey = principalId + "|" + scope;
      let rt = runtimeCache.get(cacheKey);
      if (!rt) {
        const channelSeam = p17GovernedChannelSeam({
          readDocument,
          binding,
          ...(memoryNamespace !== undefined ? { memoryNamespace, memoryReadAction: "memory.read" } : {}),
        });
        rt = new ChatRuntime({
          settings, sessions, memory, grants,
          callDevice: opts.callDevice,
          contextMode: "oi",
          accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
          host: () => ({ platform: "linux", arch: "x64", hostname: typeof opts.hostname === "string" && opts.hostname ? opts.hostname : "p18-governed-path" }),
          broadcast: () => {},
          experimentalP14: { channel: channelSeam },
        } as never) as ChatRuntime;
        runtimeCache.set(cacheKey, rt);
      }
      // The governed turn on the RESOLVED session.
      const out = await rt.chat(sessionId, message, { principalId, governedContext: true } as never);
      return {
        text: String((out as { text?: string }).text ?? ""),
        observation: {
          principalId, conversationScope: scope, sessionId,
          policyProfile, memoryNamespace: memoryNamespace ?? null,
          sessionCreated: existing === undefined,
        },
      };
    },
  };
}
