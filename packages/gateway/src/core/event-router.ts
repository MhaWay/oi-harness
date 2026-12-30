// OI-EVENT-001 (REV-UI-001-11) — GOVERNED EVENT DISTRIBUTION.
//
// The gateway's legacy #broadcastEvent iterates #clientSockets and sends
// the SAME payload to EVERY open socket WITHOUT consulting the socket's
// authentication context (P0 finding UI-C-BC04-GAP-01, baseline 486dc31).
// This module is the SERVER-SIDE event router with per-recipient
// authorization and EXPLICIT event classification. It is composed ONLY
// through the explicit GatewayConfig.governedEventRouting seam:
//   ABSENT (or any value !== the exact boolean true) => the baseline is
//     BYTE-IDENTICAL (the router is never constructed; #broadcastEvent
//     keeps the legacy loop + the D-W04-R suppression verbatim);
//   PRESENCE (=== true) => ADDITIVE, reversible, FAIL-CLOSED: an event
//     without a verifiable classification or WITHOUT an authoritative
//     attribution is SUPPRESSED (never distributed globally by default);
//     a router failure SUPPRESSES (never falls back to the global loop).
//
// NO second authorization system: the router REUSES the EXISTING
// primitives — the runtime AuthCtx identity (host-derived principal:
// admin token -> "admin"; paired device -> its deviceId), the EXISTING
// PairingStore (revocation state, in-memory, re-checked at EVERY
// delivery), and the PERSISTED governed binding records (read-only,
// stat-memoized) for governed session attribution. No caller-supplied
// string, no message content, no session name and no model-proposed
// identifier EVER authorizes anything (EVENT-BC02).
//
// Node --experimental-strip-types discipline: NO enums, NO namespaces,
// NO constructor parameter properties. Pure module: no fs writes, no
// timers, no provider access.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// ============================================================================
// 1. EVENT-BC01 — the EXPLICIT classification taxonomy
// ============================================================================

/** The classification classes (the reviewer's EVENT-BC01 minimum set). */
export type EventClass =
  | "global_public"     // sanitized general state      -> admitted authenticated clients
  | "principal_private" // personal messages / results  -> the authorized principal
  | "session_scoped"    // tokens / operations / progress -> authorized session readers
  | "mission_scoped"    // delegations / operative tasks -> authorized mission readers
  | "device_scoped"     // pairing / device events       -> authorized device recipients
  | "workspace_scoped"  // project events               -> authorized members
  | "administrative"    // diagnostics / management      -> the pertinent administrative authority
  | "internal_only";    // reserved technical payloads  -> NO ordinary client

/** FROZEN topic table — the ONLY source of classification. A topic NOT
 *  listed here is UNCLASSIFIED: it is NEVER distributed (to ANY client,
 *  admin included) and a sanitized diagnostic is audited once per topic
 *  (events.unclassified_suppressed). ABSENCE of a sessionId is NEVER
 *  evidence that an event is public. */
export const EVENT_TOPIC_CLASSIFICATION: Readonly<Record<string, EventClass>> = Object.freeze({
  // --- session scoped (the chat surface: tokens, operations, progress) ---
  "chat.message": "session_scoped",
  "chat.stream": "session_scoped",
  "chat.tool": "session_scoped",
  "chat.summary": "session_scoped",
  "chat.queue": "session_scoped",
  "chat.steer": "session_scoped",
  "chat.oi.step": "session_scoped",
  "chat.oi.error": "session_scoped",
  "chat.queued_turn_refused": "session_scoped",
  "chat.notify": "session_scoped",
  "sessions.changed": "session_scoped",
  // --- principal private (personal memory records) ---
  "memory.added": "principal_private",
  // --- mission scoped (worker / agent operative state) ---
  "agents.changed": "mission_scoped",
  // --- device scoped ---
  "device.up": "device_scoped",
  "device.down": "device_scoped",
  "devices.changed": "device_scoped",
  "device.intervention": "device_scoped",
  "device.tools": "device_scoped",
  // --- workspace scoped (project / ambient automation) ---
  "projects.changed": "workspace_scoped",
  "initiative.fire": "workspace_scoped",
  "initiative.changed": "workspace_scoped",
  "presence.intervention": "workspace_scoped",
  "presence.launch": "workspace_scoped",
  "presence.recovery.adopted": "workspace_scoped",
  // --- administrative (host diagnostics / management) ---
  "pairing.created": "administrative",
  // --- AUTH-RPC-BC06 (rework, REV-AUTH-RPC-001-02): the revocation
  //     observation introduced by the AUTH-RPC-BC02 invalidation is an
  //     ADMINISTRATIVE act (pairing.revoke is an administrative method):
  //     the pertinent recipients are the administrative authority ONLY.
  //     The topic was introduced by a PARALLEL tranche (AUTH-RPC-001)
  //     and this entry is the coordination with the classification
  //     below — the revocation NEVER rides the global loop when the
  //     governed router is composed (an UNCLASSIFIED topic would be
  //     suppressed fail-closed; the coordination makes the observation
  //     EXPLICIT). The projection is the MINIMAL { deviceId } (the
  //     revoked device CANNOT receive it — the router's LIVE revocation
  //     check denies it + the invalidation closes its sockets; NO secret
  //     material, NO scopes, NO names — NO new metadata disclosure).
  "device.revoked": "administrative",
  "backup.done": "administrative",
  "settings.changed": "administrative",
  "voice.settings": "administrative",
  "administration.invalidated": "administrative",
  "persona.association.invalidated": "administrative",
  "schedule.fire": "administrative",
  "alert.fired": "administrative",
  "alert.resolved": "administrative",
  "connections.changed": "administrative",
  // --- global public (sanitized general state ONLY) ---
  "monitor.changed": "global_public",
  // --- internal only (reserved technical payloads) ---
  "chat.oi.multi_tool_call": "internal_only",
  "chat.oi.toolless_tool_escape": "internal_only",
  "oi.accounting": "internal_only",
  "oi.accounting.second_pass": "internal_only",
  "oi.authoritative": "internal_only",
  "oi.dispatch.denied": "internal_only",
});

/** Returns the class of a topic, or undefined when UNCLASSIFIED. */
export function classifyEventTopic(topic: string): EventClass | undefined {
  return Object.prototype.hasOwnProperty.call(EVENT_TOPIC_CLASSIFICATION, topic)
    ? EVENT_TOPIC_CLASSIFICATION[topic]
    : undefined;
}

// ============================================================================
// 2. EVENT-BC06 — the ONE public projection (shared with the governed
//    personal history surface — sub1 contract, commit 8370e10: the
//    PublicChatEntry allow-list id / seq / ts / role user|assistant / text
//    is the CANONICAL definition of personally representable content).
//    The streaming projection produces ONLY allow-list fields; system
//    prompts, raw reasoning, credentials, integral technical payloads,
//    other-principal data and the administrative audit are EXCLUDED.
//    The UI-002 Developer preset does NOT widen these allow-lists.
// ============================================================================

/** The public representation of ONE chat entry (the SAME allow-list as
 *  PublicChatEntry in core/personal-chat-history.ts — the canonical
 *  definition; the consolidation to a single shared builder is a LEAD
 *  merge decision — sub1-governed-session confirmed the CONTRACT: the
 *  streaming projection produces ONLY allow-list fields and NEVER
 *  re-exposes excluded content). */
export interface PublicStreamChatEntry {
  id: string;
  seq: number;
  ts: number;
  role: "user" | "assistant";
  text: string;
}

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  return v.length > max ? v.slice(0, max) : v;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function dataOf(d: unknown): Record<string, unknown> {
  return (d !== null && typeof d === "object") ? (d as Record<string, unknown>) : {};
}

/** Projects a chat.message / chat.summary session entry onto the public
 *  allow-list. ONLY user/assistant roles survive; EVERY other field of
 *  the entry (outcome, tools, steps, args, reasoning, files, stopReason)
 *  is EXCLUDED — the internal entry object is NEVER exposed whole. */
export function projectPublicChatMessage(data: unknown): { sessionId?: string; entry?: PublicStreamChatEntry } {
  const d = dataOf(data);
  const sessionId = str(d.sessionId, 200);
  const entry = (d.entry !== null && typeof d.entry === "object") ? (d.entry as Record<string, unknown>) : undefined;
  if (!entry) return sessionId !== undefined ? { sessionId } : {};
  const ed = (entry.data !== null && typeof entry.data === "object") ? (entry.data as Record<string, unknown>) : {};
  const role = ed.role === "user" || ed.role === "assistant" ? ed.role : undefined;
  const seq = num(entry.seq);
  const ts = num(entry.ts);
  if (role === undefined || seq === undefined || ts === undefined) {
    // A non-public role (system/tool) or a malformed entry: the CONTENT
    // is excluded — metadata only (fail-closed projection).
    return sessionId !== undefined ? { sessionId } : {};
  }
  const text = typeof ed.text === "string" ? ed.text : "";
  return {
    ...(sessionId !== undefined ? { sessionId } : {}),
    entry: {
      id: "session:" + String(sessionId ?? "") + "#" + String(seq),
      seq,
      ts,
      role,
      text,
    },
  };
}

/** Per-topic projection specs (EVENT-BC03 "proiezione dati ammessi").
 *  Topics WITHOUT a spec fall back to the conservative default in
 *  route() (metadata-only, or the producer's sanitized shape for the
 *  administrative / global-public / device-scoped classes). */
const TOPIC_PROJECTIONS: Readonly<Record<string, (data: unknown) => unknown>> = Object.freeze({
  // AUTH-RPC-BC06: the MINIMAL public projection of the revocation
  // observation — { deviceId } ONLY (the administrative authority needs
  // the identity to correlate the audit record device.revoke; NOTHING
  // else ever leaves).
  "device.revoked": (d) => { const id = str(dataOf(d).deviceId, 100); return id !== undefined ? { deviceId: id } : {}; },
  "chat.message": (d) => projectPublicChatMessage(d),
  "chat.summary": (d) => { const s = str(dataOf(d).sessionId, 200); return s !== undefined ? { sessionId: s } : {}; },
  "chat.stream": (d) => {
    const dd = dataOf(d);
    const s = str(dd.sessionId, 200);
    const turn = num(dd.turn);
    return {
      ...(s !== undefined ? { sessionId: s } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(typeof dd.tok === "string" ? { tok: dd.tok } : {}),
      // the `reasoning` marker is EXCLUDED (raw reasoning NEVER leaves).
    };
  },
  "chat.tool": (d) => {
    const dd = dataOf(d);
    const s = str(dd.sessionId, 200);
    const turn = num(dd.turn);
    const tool = str(dd.tool, 100);
    const status = str(dd.status, 20);
    return {
      ...(s !== undefined ? { sessionId: s } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(tool !== undefined ? { tool } : {}),
      ...(status !== undefined ? { status } : {}),
      // the SANITIZED tool outcome only — the integral args (which may
      // carry credentials) are EXCLUDED.
      ...(typeof dd.result === "string" ? { result: dd.result.slice(0, 200) } : {}),
    };
  },
  "chat.queue": (d) => { const s = str(dataOf(d).sessionId, 200); return s !== undefined ? { sessionId: s } : {}; },
  "chat.steer": (d) => { const s = str(dataOf(d).sessionId, 200); return s !== undefined ? { sessionId: s } : {}; },
  "chat.oi.step": (d) => {
    const dd = dataOf(d);
    const s = str(dd.sessionId, 200);
    const state = str(dd.state, 50);
    const action = str(dd.action, 50);
    return {
      ...(s !== undefined ? { sessionId: s } : {}),
      ...(state !== undefined ? { state } : {}),
      ...(action !== undefined ? { action } : {}),
      // guard + the raw error text are EXCLUDED (technical payloads).
    };
  },
  "chat.oi.error": (d) => {
    const dd = dataOf(d);
    const s = str(dd.sessionId, 200);
    const error = str(dd.error, 300);
    return {
      ...(s !== undefined ? { sessionId: s } : {}),
      ...(error !== undefined ? { error } : {}),
    };
  },
  "chat.queued_turn_refused": (d) => {
    const dd = dataOf(d);
    const s = str(dd.sessionId, 200);
    const messageId = str(dd.messageId, 100);
    const reason = str(dd.reason, 300);
    return {
      ...(s !== undefined ? { sessionId: s } : {}),
      ...(messageId !== undefined ? { messageId } : {}),
      ...(reason !== undefined ? { reason } : {}),
    };
  },
  "chat.notify": (d) => {
    const dd = dataOf(d);
    const title = str(dd.title, 200);
    const body = str(dd.body, 500);
    return {
      ...(title !== undefined ? { title } : {}),
      ...(body !== undefined ? { body } : {}),
    };
  },
  "sessions.changed": (d) => {
    const dd = dataOf(d);
    const s = str(dd.sessionId, 200);
    return {
      ...(s !== undefined ? { sessionId: s } : {}),
      ...(typeof dd.archived === "boolean" ? { archived: dd.archived } : {}),
      ...(typeof dd.pinned === "boolean" ? { pinned: dd.pinned } : {}),
      ...(typeof dd.deleted === "boolean" ? { deleted: dd.deleted } : {}),
      ...(typeof dd.forgotten === "boolean" ? { forgotten: dd.forgotten } : {}),
      // the session ENTRY (message content) is EXCLUDED — the history
      // surface serves it through the authorized read projection.
    };
  },
  "memory.added": (d) => {
    const dd = dataOf(d);
    const id = str(dd.id, 100);
    const subject = str(dd.subject, 200);
    return {
      ...(id !== undefined ? { id } : {}),
      ...(subject !== undefined ? { subject } : {}),
      ...(typeof dd.forgotten === "boolean" ? { forgotten: dd.forgotten } : {}),
    };
  },
  "device.up": (d) => { const x = str(dataOf(d).deviceId, 100); return x !== undefined ? { deviceId: x } : {}; },
  "device.down": (d) => { const x = str(dataOf(d).deviceId, 100); return x !== undefined ? { deviceId: x } : {}; },
  "devices.changed": (d) => {
    const dd = dataOf(d);
    const x = str(dd.deviceId, 100);
    return {
      ...(x !== undefined ? { deviceId: x } : {}),
      ...(typeof dd.forgotten === "boolean" ? { forgotten: dd.forgotten } : {}),
      // the device profile payload is EXCLUDED (technical detail).
    };
  },
  "device.intervention": (d) => {
    const dd = dataOf(d);
    const id = str(dd.interventionId, 100);
    const kind = str(dd.kind, 50);
    return {
      ...(id !== undefined ? { interventionId: id } : {}),
      ...(kind !== undefined ? { kind } : {}),
      // the operator-visible detail text is EXCLUDED from the event
      // distribution (the administrative surface serves it).
    };
  },
  "device.tools": (d) => { const x = str(dataOf(d).deviceId, 100); return x !== undefined ? { deviceId: x } : {}; },
  "initiative.fire": (d) => {
    const dd = dataOf(d);
    const w = str(dd.watch, 100);
    const kind = str(dd.kind, 50);
    return {
      ...(w !== undefined ? { watch: w } : {}),
      ...(kind !== undefined ? { kind } : {}),
    };
  },
  "initiative.changed": (d) => {
    const dd = dataOf(d);
    if (typeof dd.removed === "string") return { removed: str(dd.removed, 100) };
    const w = (dd.watch !== null && typeof dd.watch === "object") ? (dd.watch as Record<string, unknown>) : undefined;
    return w !== undefined && typeof w.id === "string" ? { watch: str(w.id, 100) } : {};
  },
  "presence.launch": (d) => {
    const dd = dataOf(d);
    const wakeId = str(dd.wakeId, 100);
    const missionId = str(dd.missionId, 100);
    return {
      ...(wakeId !== undefined ? { wakeId } : {}),
      ...(missionId !== undefined ? { missionId } : {}),
    };
  },
});

// ============================================================================
// 3. EVENT-BC02 — authoritative attribution (trusted runtime sources ONLY)
// ============================================================================

/** Where an attribution came from (auditable provenance). */
export type AttributionSource = "chat.send" | "governed-binding" | "none";

/** The read-only view of the persisted governed principal-context
 *  bindings (the SAME file the governed stores persist:
 *  <dataDir>/ordis/ordis/principal-context-bindings.json). Stat-
 *  memoized; a CORRUPT record yields state "corrupt" => attribution
 *  FAILS CLOSED (no principal is ever certified from a corrupt record). */
export interface GovernedBindingView {
  state: "ok" | "absent" | "corrupt";
  /** sessionId -> principalId (reverse lookup of coreContextSessionId). */
  sessionToPrincipal: Map<string, string>;
}

let bindingsMemo: { file: string; key: string; view: GovernedBindingView } | undefined;

export function readPersistedPrincipalBindings(dataDir: string): GovernedBindingView {
  const file = join(dataDir, "ordis", "ordis", "principal-context-bindings.json");
  let key = "";
  try { const st = statSync(file); key = st.size + ":" + String(st.mtimeMs); } catch { key = "absent"; }
  if (bindingsMemo !== undefined && bindingsMemo.file === file && bindingsMemo.key === key) return bindingsMemo.view;
  let view: GovernedBindingView;
  if (key === "absent") {
    view = { state: "absent", sessionToPrincipal: new Map() };
  } else {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
      if (!Array.isArray(parsed)) throw new Error("bindings must be an array");
      const map = new Map<string, string>();
      for (const item of parsed) {
        const rec = (item !== null && typeof item === "object") ? (item as Record<string, unknown>) : undefined;
        if (!rec) throw new Error("corrupt binding record");
        const pid = rec.principalId;
        const sid = rec.coreContextSessionId;
        if (typeof pid !== "string" || pid.length === 0 || typeof sid !== "string" || sid.length === 0) {
          throw new Error("corrupt binding record (principalId/coreContextSessionId)");
        }
        map.set(sid, pid);
      }
      view = { state: "ok", sessionToPrincipal: map };
    } catch {
      view = { state: "corrupt", sessionToPrincipal: new Map() };
    }
  }
  bindingsMemo = { file, key, view };
  return view;
}

// ============================================================================
// 4. The router (EVENT-BC03 routing + EVENT-BC05 versioned authorization)
// ============================================================================

/** The minimal identity shape resolved from the runtime AuthCtx by the
 *  gateway (HOST-DERIVED — never a client param). */
export interface ConnectionIdentity {
  /** true when the connection carries the administrative authority. */
  readonly admin: boolean;
  /** the paired device id (host-derived), when the connection is a
   *  paired device. */
  readonly deviceId?: string;
}

/** One distribution target (a connection + its resolved identity). */
export interface RouteTarget {
  readonly socket: unknown;
  /** the WebSocket readyState (1 = OPEN). */
  readonly readyState: number;
  /** the current buffered bytes of the socket (backpressure guard). */
  readonly bufferedAmount: number;
  readonly identity: ConnectionIdentity;
}

export interface RouteInput {
  readonly topic: string;
  readonly data: unknown;
  readonly targets: readonly RouteTarget[];
  /** encodes the PROJECTED payload (injected — the router owns no
   *  transport dependency). */
  readonly encodeFrame: (topic: string, data: unknown) => unknown;
  /** delivers one encoded frame to one socket (injected). */
  readonly deliver: (socket: unknown, frame: unknown) => void;
}

/** The routing outcome counters (sanitized — never content). */
export interface RouteStats {
  delivered: number;
  denied: number;
  suppressedUnclassified: number;
  suppressedInternal: number;
  suppressedUnattributed: number;
  droppedSlowClient: number;
  revokedStops: number;
  errors: number;
}

export interface EventRouterOptions {
  /** The EXISTING pairing primitive (REUSED — in-memory Map lookups;
   *  revocation is re-checked at EVERY delivery, no TTL cache). */
  isDeviceRevoked: (deviceId: string) => boolean;
  /** The data directory (read-only governed binding resolution). */
  dataDir: string;
  /** Sanitized diagnostic sink (the audit). */
  audit?: (topic: string, meta: Record<string, unknown>) => void;
  /** Per-socket buffered-bytes ceiling: a recipient that does NOT consume
   *  the stream is DROPPED for the event (generation is NEVER blocked and
   *  memory NEVER saturates). Default 1 MiB. */
  maxBufferedBytes?: number;
}

const DEFAULT_MAX_BUFFERED_BYTES = 1 * 1024 * 1024;

/** The versioned-authorization state epoch: EVERY revocation bumps the
 *  epoch, invalidating the memoized streaming entitlements (EVENT-BC05 —
 *  NO TTL-only cache: invalidation is event-driven AND the authoritative
 *  pairing state is re-checked at every delivery anyway). */
export class EventRouter {
  #isDeviceRevoked: (deviceId: string) => boolean;
  #dataDir: string;
  #audit?: (topic: string, meta: Record<string, unknown>) => void;
  #maxBufferedBytes: number;
  #epoch = 0;
  /** sessionId -> { principalId, source, at } — recorded ONLY from
   *  trusted runtime sources (EVENT-BC02). */
  #attributions = new Map<string, { principalId: string; source: AttributionSource; at: number }>();
  /** Per-connection streaming entitlement memo (WEAK — dies with the
   *  connection; epoch-guarded; the live revocation check still runs at
   *  every delivery). */
  #entitlements = new WeakMap<object, { sessionId: string; principalId: string; epoch: number }>();
  /** Sanitized diagnostic dedup (one note per key). */
  #diagnostics = new Set<string>();
  #stats: RouteStats = { delivered: 0, denied: 0, suppressedUnclassified: 0, suppressedInternal: 0, suppressedUnattributed: 0, droppedSlowClient: 0, revokedStops: 0, errors: 0 };

  constructor(opts: EventRouterOptions) {
    this.#isDeviceRevoked = opts.isDeviceRevoked;
    this.#dataDir = opts.dataDir;
    this.#audit = opts.audit;
    this.#maxBufferedBytes = typeof opts.maxBufferedBytes === "number" && opts.maxBufferedBytes > 0 ? opts.maxBufferedBytes : DEFAULT_MAX_BUFFERED_BYTES;
  }

  /** Records an authoritative attribution for a session (called by the
   *  gateway at the chat.send boundary with the HOST-DERIVED principal —
   *  the trusted runtime source; EVENT-BC02). */
  attributeSession(sessionId: string, principalId: string, source: AttributionSource): void {
    if (typeof sessionId !== "string" || sessionId.length === 0) return;
    if (typeof principalId !== "string" || principalId.length === 0) return;
    this.#attributions.set(sessionId, { principalId, source, at: Date.now() });
  }

  /** Bumps the authorization epoch (revocation invalidation hook —
   *  EVENT-BC05). The per-delivery live pairing check is the PRIMARY
   *  guarantee; the epoch invalidates the memoized entitlements. */
  noteRevocation(): void { this.#epoch += 1; }

  /** Cumulative sanitized routing counters. */
  stats(): RouteStats { return { ...this.#stats }; }

  /** Resolves the attributed owner principal of a session from the
   *  TRUSTED sources ONLY (the runtime attribution registry, then the
   *  read-only persisted governed bindings). Returns undefined when the
   *  attribution is MISSING (=> prudent suppression, EVENT-BC02). */
  resolveSessionPrincipal(sessionId: string): { principalId: string; source: AttributionSource } | undefined {
    if (typeof sessionId !== "string" || sessionId.length === 0) return undefined;
    const mem = this.#attributions.get(sessionId);
    if (mem !== undefined) return { principalId: mem.principalId, source: mem.source };
    const bindings = readPersistedPrincipalBindings(this.#dataDir);
    if (bindings.state === "corrupt") return undefined; // fail closed
    const pid = bindings.sessionToPrincipal.get(sessionId);
    if (pid !== undefined) return { principalId: pid, source: "governed-binding" };
    return undefined;
  }

  /** The versioned-authorization fast path (EVENT-BC05): a memoized
   *  streaming entitlement is reusable ONLY while the epoch is unchanged
   *  AND the live pairing state still validates (the caller re-checks
   *  revocation at every delivery regardless). */
  #entitlementValid(socket: unknown, sessionId: string, principalId: string): boolean {
    if (typeof socket !== "object" || socket === null) return false;
    const cached = this.#entitlements.get(socket);
    if (cached === undefined) return false;
    if (cached.epoch !== this.#epoch) return false;
    return cached.sessionId === sessionId && cached.principalId === principalId;
  }

  #memoizeEntitlement(socket: unknown, sessionId: string, principalId: string): void {
    if (typeof socket !== "object" || socket === null) return;
    this.#entitlements.set(socket, { sessionId, principalId, epoch: this.#epoch });
  }

  #diagnose(key: string, topic: string, meta: Record<string, unknown>): void {
    if (this.#diagnostics.has(key)) return;
    this.#diagnostics.add(key);
    try { this.#audit?.(topic, meta); } catch { /* the audit never breaks the routing */ }
  }

  /** Routes ONE event through per-recipient authorization. Fail-closed:
   *  an unclassified topic, an internal-only topic, a missing attribution
   *  or a delivery error SUPPRESSES (never a global fallback). */
  route(input: RouteInput): RouteStats {
    const { topic, data, targets, encodeFrame, deliver } = input;
    try {
      const cls = classifyEventTopic(topic);
      if (cls === undefined) {
        this.#stats.suppressedUnclassified += 1;
        this.#diagnose("unclassified:" + topic, "events.unclassified_suppressed", { topic, reason: "topic WITHOUT a verifiable classification — suppressed for EVERY client (EVENT-BC01; absence of a sessionId is NEVER proof of publicity)" });
        return { ...this.#stats };
      }
      if (cls === "internal_only") {
        this.#stats.suppressedInternal += 1;
        this.#diagnose("internal:" + topic, "events.internal_suppressed", { topic, reason: "internal-only payload — no ordinary client receives it" });
        return { ...this.#stats };
      }

      // The projected payload is computed ONCE per event (the SAME
      // public projection for every recipient — EVENT-BC06).
      const spec = TOPIC_PROJECTIONS[topic];
      let projected: unknown;
      if (spec !== undefined) {
        projected = spec(data);
      } else if (cls === "administrative" || cls === "global_public" || cls === "device_scoped") {
        // the producers of these classes are the trusted gateway itself
        // (sanitized shapes) — the payload rides verbatim.
        projected = data;
      } else {
        // Conservative default for the owner-scoped classes: metadata
        // only (sessionId when present).
        const sid = str(dataOf(data).sessionId, 200);
        projected = sid !== undefined ? { sessionId: sid } : {};
      }

      // The attribution of the event OBJECT (session / device).
      const d = dataOf(data);
      const sessionId = str(d.sessionId, 200);
      const deviceId = str(d.deviceId, 100);
      let ownerPrincipal: string | undefined;
      if (sessionId !== undefined) {
        const res = this.resolveSessionPrincipal(sessionId);
        if (res !== undefined) ownerPrincipal = res.principalId;
      }

      // The owner-scoped classes REQUIRE an existing authoritative
      // attribution: an UNATTRIBUTED event is suppressed ONCE for the
      // event (prudent suppression, EVENT-BC02 — NEVER distributed, not
      // even administratively). The check is hoisted BEFORE the target
      // loop (the attribution is event-level, not recipient-level).
      const ownerScoped = cls === "principal_private" || cls === "session_scoped" || cls === "mission_scoped" || cls === "workspace_scoped";
      if (ownerScoped && ownerPrincipal === undefined) {
        this.#stats.suppressedUnattributed += 1;
        this.#diagnose("unattributed:" + topic + "|" + String(sessionId ?? deviceId ?? ""), "events.unattributed_suppressed", { topic, ...(sessionId !== undefined ? { sessionId } : {}), reason: "missing authoritative attribution — prudent suppression (EVENT-BC02)" });
        return { ...this.#stats };
      }

      let frame: unknown; // encoded lazily on the FIRST allowed delivery
      let frameEncoded = false;
      const ensureFrame = (): unknown => {
        if (!frameEncoded) { frame = encodeFrame(topic, projected); frameEncoded = true; }
        return frame;
      };

      for (const t of targets) {
        try {
          // (1) connection validity + identity.
          const ident = t.identity;
          if (t.readyState !== 1) { this.#stats.denied += 1; continue; }
          const principal = ident.admin ? "admin" : (ident.deviceId ?? undefined);
          if (principal === undefined) { this.#stats.denied += 1; continue; } // unauthenticated => DENY everything
          // (2) LIVE revocation check (the authoritative pairing state,
          // re-checked at EVERY delivery — EVENT-BC05; NO TTL cache).
          if (!ident.admin && ident.deviceId !== undefined && this.#isDeviceRevoked(ident.deviceId)) {
            this.#stats.revokedStops += 1;
            this.#diagnose("revoked:" + ident.deviceId, "events.revocation_stopped", { deviceId: ident.deviceId, topic, reason: "revoked device — deliveries stopped, memoized entitlements invalidated by the epoch" });
            continue;
          }
          // (3) the class matrix (EVENT-BC03).
          let allow = false;
          if (cls === "global_public") {
            allow = true;
          } else if (cls === "administrative") {
            allow = ident.admin;
          } else if (cls === "device_scoped") {
            allow = ident.admin || (deviceId !== undefined && ident.deviceId === deviceId);
          } else {
            // principal_private / session_scoped / mission_scoped /
            // workspace_scoped: the attributed owner OR the administrative
            // authority WHEN the attribution exists. An UNATTRIBUTED event
            // is NEVER distributed — not even administratively (prudent
            // suppression, EVENT-BC02).
            if (ownerPrincipal === undefined) { this.#stats.denied += 1; continue; } // defensive: the hoisted check above covers it
            if (ident.admin) {
              // the administrative authority may read governed surfaces
              // (the EXISTING scope hierarchy admin >= write >= read).
              allow = true;
            } else if (ident.deviceId !== undefined) {
              if (this.#entitlementValid(t.socket, sessionId ?? "", ownerPrincipal)) {
                allow = true;
              } else {
                allow = ownerPrincipal === ident.deviceId;
                if (allow && sessionId !== undefined) this.#memoizeEntitlement(t.socket, sessionId, ownerPrincipal);
              }
            }
          }
          if (!allow) { this.#stats.denied += 1; continue; }
          // (4) the slow-recipient guard: a socket that does NOT consume
          // the stream is DROPPED for this event (generation is NEVER
          // blocked; memory NEVER saturates — EVENT-BC05).
          if (t.bufferedAmount > this.#maxBufferedBytes) {
            this.#stats.droppedSlowClient += 1;
            this.#diagnose("slow:" + topic, "events.slow_client_dropped", { topic, reason: "recipient buffer over the ceiling — event dropped for this recipient (no queue growth)" });
            continue;
          }
          deliver(t.socket, ensureFrame());
          this.#stats.delivered += 1;
        } catch {
          this.#stats.errors += 1; // a delivery failure NEVER breaks the other recipients
        }
      }
      return { ...this.#stats };
    } catch {
      this.#stats.errors += 1;
      this.#diagnose("route-error:" + topic, "events.route_error_suppressed", { topic, reason: "the router failed — the event is SUPPRESSED (fail closed; NO global fallback)" });
      return { ...this.#stats };
    }
  }
}
