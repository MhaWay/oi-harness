// UI-C-BC03 — GOVERNED PERSONAL CHAT HISTORY: the authorized READ-ONLY
// surface over the caller's OWN governed core-context session.
//
// DESIGN (COMPAT-M01): NO second authorization system — the identity /
// visibility / pagination primitives are REUSED from the governed timeline
// projection (personal-timeline.ts): the canon-key machinery
// (buildCanonKey / numericSeqSlot), the source visibility derivation
// (deriveSourceVisibility), the COMMON memory-visibility decision
// (decideGovernedMemoryVisibility — the SAME 4th point the timeline query
// rides), the context-bound cursor (computeCursorContextBinding) and the
// canonical pagination window (paginateCanonically — strictly exclusive
// boundary, deterministic total order). The surface is READ-ONLY: the
// reader resolution NEVER creates a binding/session (the WRITE-capable
// ensurePrincipalContext path is NEVER used here); the authority is
// re-evaluated at EVERY read (a revocation takes effect at the NEXT read,
// even over an already-open connection); a corrupt governed recognition
// FAILS CLOSED with an explicit refusal.
//
// PUBLIC SHAPE: the result carries ONLY the explicit allow-list fields of
// PublicChatEntry (id / seq / ts / role user|assistant / text). System
// prompts, raw reasoning, credentials, integral technical payloads, minion
// private sessions and the administrative audit are EXCLUDED by
// construction (the internal entry object is NEVER exposed whole).
import type { SessionEntry } from "@o-harness/core";
import { decideGovernedMemoryVisibility } from "./memory-visibility.ts";
import {
  TIMELINE_SOURCE_RANK,
  deriveSourceVisibility,
  buildCanonKey,
  numericSeqSlot,
  computeCursorContextBinding,
  paginateCanonically,
  TimelineCursorError,
  type TimelineItem,
  type TimelineCursor,
} from "./personal-timeline.ts";

// ============================================================================
// 1. The PUBLIC shape — the EXPLICIT ALLOW-LIST (UI-C-BC03)
// ============================================================================

/** The public representation of ONE personal chat entry. The field set IS
 *  the allow-list: anything outside it (system prompts, raw reasoning, tool
 *  steps, integral technical payloads, credentials) is EXCLUDED — the
 *  internal session entry object is NEVER exposed whole. */
export interface PublicChatEntry {
  /** The canonical public identity (the reused timeline eventId:
   *  "session:<sessionId>#<seq>"). */
  id: string;
  /** The native session sequence number. */
  seq: number;
  /** The entry timestamp. */
  ts: number;
  /** The message role — ONLY user/assistant (system/tool roles are
   *  EXCLUDED: the system prompt is NEVER part of the public surface). */
  role: "user" | "assistant";
  /** The authorized message text (the user message / the assistant reply). */
  text: string;
}

/** The page contract: {items, nextCursor?, hasMore} — deterministic
 *  canonical ordering; the cursor is bound to the authorized context. */
export interface PersonalChatHistoryPage {
  items: PublicChatEntry[];
  nextCursor?: TimelineCursor;
  hasMore: boolean;
}

export class PersonalChatHistoryRefusal extends Error {
  constructor(message: string) { super(message); this.name = "PersonalChatHistoryRefusal"; }
}

// ============================================================================
// 2. The reader resolution — THREE distinguishable states
// ============================================================================

/** The reader resolution result (the resolver contract of UI-C-BC03):
 *  - "session": the principal carries an ACTIVE binding => the history of
 *    its OWN core-context session is readable;
 *  - "empty": a GENUINE FIRST USE (NO binding yet + the principal
 *    runtime-resolvable) => the EMPTY state — NO session creation, NO
 *    binding write (a read surface NEVER mutates);
 *  - "refused": a revoked/unresolvable principal or an incomplete binding
 *    record => the PRUDENT refusal (fail closed; NEVER a silent legacy
 *    fallback, NEVER an ambiguous empty list). */
export type PersonalReaderResolution =
  | { state: "session"; principalId: string; sessionId: string }
  | { state: "empty"; principalId: string }
  | { state: "refused"; reason: string };

export interface PersonalChatHistoryReadRequest {
  /** The runtime-authenticated context (the REAL AuthCtx — NEVER a client
   *  param): admin -> "admin"; paired device -> its deviceId. */
  auth: { admin?: boolean; deviceId?: string; sessionKey?: string };
  /** The page size (clamped to the EXISTING 1..500 discipline). */
  limit?: number;
  /** The opaque context-bound cursor (the reused TimelineCursor shape). */
  cursor?: { afterCanonKey?: string; direction?: "forward" | "backward"; limit?: number; mode?: "historical" | "incremental"; contextBinding?: string };
}

// ============================================================================
// 3. The projection — authority re-evaluated at EVERY read
// ============================================================================

export class PersonalChatHistoryProjection {
  #resolveReader: (auth: PersonalChatHistoryReadRequest["auth"]) => PersonalReaderResolution;
  #recognitionState: () => { state: "ok" | "corrupt"; reason?: string };
  #readSessionEntries: (sessionId: string) => ReadonlyArray<SessionEntry> | undefined;
  #audit?: (op: string, detail: Record<string, unknown>) => void;

  constructor(opts: {
    resolveReader: (auth: PersonalChatHistoryReadRequest["auth"]) => PersonalReaderResolution;
    recognitionState: () => { state: "ok" | "corrupt"; reason?: string };
    readSessionEntries: (sessionId: string) => ReadonlyArray<SessionEntry> | undefined;
    audit?: (op: string, detail: Record<string, unknown>) => void;
  }) {
    this.#resolveReader = opts.resolveReader;
    this.#recognitionState = opts.recognitionState;
    this.#readSessionEntries = opts.readSessionEntries;
    this.#audit = opts.audit;
  }

  /** The READ-ONLY query: NO mutation of the history, NO implicit session
   *  creation. The authority is re-evaluated at EVERY call (no result
   *  caching beyond the cursor window). */
  query(req: PersonalChatHistoryReadRequest): PersonalChatHistoryPage {
    // (1) governed recognition: corrupt => FAIL CLOSED with an explicit
    //     refusal (NEVER an ambiguous empty list).
    const rec = this.#recognitionState();
    if (rec.state === "corrupt") {
      const reason = "governed recognition CORRUPT (" + String(rec.reason ?? "?") + ") — the personal chat history FAILS CLOSED";
      try { this.#audit?.("personal.history.governed_refusal", { op: "chat.personal.history", reason }); } catch { /* the audit never breaks the refusal */ }
      throw new PersonalChatHistoryRefusal(reason);
    }
    // (2) the reader resolution: refused => explicit refusal; empty =>
    //     the EMPTY state (genuine first use — NO session creation).
    const reader = this.#resolveReader(req.auth);
    if (reader.state === "refused") {
      const reason = "personal chat history REFUSED — " + reader.reason;
      try { this.#audit?.("personal.history.governed_refusal", { op: "chat.personal.history", reason }); } catch { /* */ }
      throw new PersonalChatHistoryRefusal(reason);
    }
    if (reader.state === "empty") {
      return { items: [], hasMore: false };
    }
    // (3) the session entries — READ-ONLY. An ACTIVE binding whose session
    //     is MISSING is an inconsistent state => PRUDENT refusal (never an
    //     ambiguous empty list over a bound principal).
    const entries = this.#readSessionEntries(reader.sessionId);
    if (entries === undefined) {
      const reason = "the bound core-context session '" + reader.sessionId + "' is MISSING (inconsistent state; prudent refusal — fail closed)";
      try { this.#audit?.("personal.history.governed_refusal", { op: "chat.personal.history", reason }); } catch { /* */ }
      throw new PersonalChatHistoryRefusal(reason);
    }
    // (4) the canonical items (the REUSED machinery: canon key + source
    //     visibility). ONLY chat entries with a user/assistant role are
    //     admitted (system/tool entries + system prompts are EXCLUDED).
    const items: TimelineItem[] = [];
    const byEventId = new Map<string, { seq: number; ts: number; role: "user" | "assistant"; text: string }>();
    const visibility = deriveSourceVisibility("session", { principalRef: reader.principalId, sessionRef: reader.sessionId });
    for (const entry of entries) {
      if (entry.kind !== "chat") continue;
      const data = (entry.data ?? {}) as Record<string, unknown>;
      const role = data.role === "user" ? "user" : data.role === "assistant" ? "assistant" : undefined;
      if (!role) continue; // system/tool roles: EXCLUDED (the system prompt is NEVER public)
      const eventId = "session:" + reader.sessionId + "#" + entry.seq;
      const occurredAt = Number(entry.ts) || 0;
      items.push({
        eventId,
        sourceRef: eventId,
        sourceDomain: "session",
        sourceRank: TIMELINE_SOURCE_RANK.session,
        occurredAt,
        recordedAt: occurredAt,
        sessionRef: reader.sessionId,
        parentRef: [],
        eventKind: "session.chat",
        visibility,
        canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.session, seqSlot: numericSeqSlot(entry.seq), eventId }),
        dedupKey: eventId,
      });
      byEventId.set(eventId, { seq: entry.seq, ts: occurredAt, role, text: typeof data.text === "string" ? data.text : "" });
    }
    // (5) the visibility decision — the COMMON decision REUSED (the SAME
    //     4th point the timeline query rides): indeterminate => EXCLUSION
    //     prudential (never an allow by default; NO wildcard).
    const decision = decideGovernedMemoryVisibility({ scopingEnabled: true, principalId: reader.principalId, sessionId: reader.sessionId });
    if (!decision) {
      const reason = "the governed visibility decision is INDETERMINATE (fail closed)";
      try { this.#audit?.("personal.history.governed_refusal", { op: "chat.personal.history", reason }); } catch { /* */ }
      throw new PersonalChatHistoryRefusal(reason);
    }
    const allow = decision.allow;
    const admitted = items.filter((it) => {
      if (it.visibility === undefined) return false;
      const vis = it.visibility;
      return allow.some((a) => a.kind === vis.kind && (a.id === undefined || a.id === vis.id));
    });
    // (6) the cursor is bound to the authorized context: a cursor presented
    //     with a DIFFERENT context => explicit refusal (NEVER
    //     reinterpreted).
    const binding = computeCursorContextBinding({ principalId: reader.principalId, sessionId: reader.sessionId });
    const cur = req.cursor;
    if (cur && typeof cur.contextBinding === "string" && cur.contextBinding !== binding) {
      try { this.#audit?.("personal.history.cursor_refused", { op: "chat.personal.history", reason: "the cursor belongs to a DIFFERENT context" }); } catch { /* */ }
      throw new TimelineCursorError("the cursor belongs to a DIFFERENT context (principal/session) — explicit refusal, never reinterpreted");
    }
    // (7) the canonical pagination window (the REUSED primitive: strictly
    //     exclusive boundary — no duplicates, no losses; deterministic).
    const { page, nextCursor, truncated } = paginateCanonically(
      admitted,
      { afterCanonKey: cur?.afterCanonKey, direction: cur?.direction, limit: req.limit ?? cur?.limit, mode: "historical" },
      binding,
    );
    // (8) the PUBLIC shape — the EXPLICIT ALLOW-LIST mapping (an item
    //     WITHOUT its public content is NEVER exposed — defensive).
    const out: PublicChatEntry[] = [];
    for (const it of page) {
      const pub = byEventId.get(it.eventId);
      if (!pub) continue;
      out.push({ id: it.eventId, seq: pub.seq, ts: pub.ts, role: pub.role, text: pub.text });
    }
    return { items: out, ...(nextCursor ? { nextCursor } : {}), hasMore: truncated };
  }
}
