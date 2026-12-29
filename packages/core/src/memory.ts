import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { atomicWrite } from "./jsonfile.ts";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * O-Harness memory layer.
 *
 * Design, modeled on the most popular memory plugins (researched 2026-11):
 * - Mem0 (2026 algorithm): ADD-only accumulation — facts are never overwritten or deleted;
 *   staleness is handled by temporal validity + retrieval ranking, not mutation.
 * - Zep: bitemporal records — validFrom / validUntil; a query "now" or at any past instant returns
 *   the valid instance, past events return superseded ones.
 * - Letta: memory "slots" — an agent-editable core block (persona/task) alongside the
 *   searchable pool.
 * Retrieval is BM25 (deterministic, zero-dependency) fused with exact-phrase, recency and importance
 * signals; embeddings can plug into the same interface later (score is a weighted sum).
 */

export interface Memory {
  id: string;
  /** Stable subject the fact is about: user, project, repo, a person, a component… */
  subject: string;
  /** The fact itself (one concise sentence). */
  text: string;
  /** Tags for routing / capability suggestions, e.g. "decision", "user:pref", "cap:deploy". */
  tags: string[];
  /** Free-text entity names extracted for linking (names, paths, tools). */
  entities: string[];
  /** Layer for coarse routing: anchor | structural | knowledge | contextual | self. */
  layer: string;
  /** 0..1 */
  importance: number;
  /** Bitemporal validity (Zep-style). validUntil undefined = open-ended. */
  validFrom: number;
  validUntil?: number;
  createdAt: number;
  /** Source of truth, e.g. "agent:main", "user", "session:main#12". */
  provenance: string;
  /** True if a later memory superseded it (kept for history, excluded from "now" reads). */
  supersededBy?: string;
  /** ALPHA-GOV-ISO-01 / ISO-BC02 (ADDITIVE, reversible): the VISIBILITY scope
   *  of this record, resolved by the RUNTIME from authority (authenticated
   *  identity + current session + authorized project + applicable permissions
   *  + explicit consent) — NEVER from a model-supplied subject. This is a
   *  dimension SEPARATE from the semantic `subject` (which keeps identifying
   *  WHO/WHAT the fact is about). ABSENT => indeterminate visibility (a
   *  historical record with no verifiable provenance): preserved on disk,
   *  EXCLUDED from automatic recall (ISO-BC04), reachable only through an
   *  explicit administrative/historical path. Backward compatible: records
   *  written before this field simply carry no visibility. */
  visibility?: MemoryVisibility;
}

/** ISO-BC02 visibility scope kinds. `session` = single conversation (the
 *  DEFAULT for conversation-private facts); `personal` = the same user's
 *  sessions (explicit authorization); `project` = sessions authorized for the
 *  project (explicit); `shared` = expressly authorized subjects (only if the
 *  sharing was already supported); `indeterminate` = historical/unprovenanced
 *  (never auto-recalled). */
export interface MemoryVisibility {
  kind: "session" | "personal" | "project" | "shared" | "indeterminate";
  /** Scope identifier: session id (session), user/principal id (personal),
   *  project id (project), or an authorized subject key (shared). REQUIRED
   *  (non-empty) for "personal": ISO-BC12 — a personal scope WITHOUT a
   *  concrete owner id is NEVER a wildcard; a personal RECORD without a
   *  verifiable owner is treated as INDETERMINATE (never admitted by an
   *  ordinary scoped read). Undefined for "indeterminate". */
  id?: string;
}

export interface MemorySearchOptions {
  query?: string;
  subject?: string;
  tags?: string[];
  layer?: string;
  /** Only memories whose validity overlaps this instant. Default: now. */
  at?: number;
  /** "now" (default) = exclude superseded + expired; "history" = include them (read-only). */
  validity?: "now" | "history";
  limit?: number;
  /** ALPHA-GOV-ISO-01 / ISO-BC03 (ADDITIVE): confine retrieval to the caller's
   *  AUTHORIZED visibility scope. When PRESENT, only records whose `visibility`
   *  the caller is authorized to read are returned: a `session` scope admits
   *  only that session's records; `personal`/`project`/`shared` admit their
   *  kind; records with INDETERMINATE visibility (historical, unprovenanced)
   *  are NEVER auto-recalled (ISO-BC04) unless `includeIndeterminate` is set
   *  (the explicit administrative/historical path). When ABSENT => the
   *  pre-fix unscoped behaviour stands VERBATIM (byte-identical baseline). */
  visibility?: {
    /** The kinds/scopes the caller may read. A record is admitted iff its
     *  visibility.kind is listed AND (for session/project/shared) its id
     *  matches the caller's authorized id. ISO-BC12: a `personal` entry
     *  WITHOUT a concrete id matches NO personal record (fail closed —
     *  never a wildcard); personal matching is STRICT concrete-id equality
     *  on BOTH sides. */
    allow: Array<{ kind: MemoryVisibility["kind"]; id?: string }>;
    /** Explicit administrative/historical escape hatch (ISO-BC04): admit
     *  indeterminate-visibility records. DEFAULT false (auto-recall excludes
     *  them). */
    includeIndeterminate?: boolean;
  };
}

export interface MemoryHit {
  memory: Memory;
  score: number;
  signals: { lexical: number; recency: number; importance: number; exactPhrase: number };
}

function tokenize(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length > 1);
}

/** BM25 over an in-memory corpus (k1=1.2, b=0.75) — same lexical signal Mem0 fuses with vectors. */
function bm25(queryTokens: string[], docs: string[][]): number[] {
  const k1 = 1.2, b = 0.75;
  const n = docs.length;
  const avgLen = n ? docs.reduce((s, d) => s + d.length, 0) / n : 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  return docs.map((d) => {
    const tf = new Map<string, number>();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const q of queryTokens) {
      const f = tf.get(q) ?? 0;
      if (!f) continue;
      const idf = Math.log(1 + (n - (df.get(q) ?? 0) + 0.5) / ((df.get(q) ?? 0) + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.length / avgLen)));
    }
    return score;
  });
}

const RECENCY_HALF_LIFE_MS = 30 * 24 * 3600_000;

export class MemoryStore {
  #dir: string;
  #mems = new Map<string, Memory>();

  constructor(dir: string) {
    this.#dir = join(dir, "memory");
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    for (const f of readdirSync(this.#dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const m = JSON.parse(readFileSync(join(this.#dir, f), "utf-8")) as Memory;
        if (m && typeof m.id === "string" && typeof m.text === "string") this.#mems.set(m.id, m);
      } catch { /* skip corrupt */ }
    }
  }

  #persist(m: Memory) {
    atomicWrite(join(this.#dir, m.id + ".json"), JSON.stringify(m, null, 2), 0o600);
  }

  /**
   * ADD-only write (Mem0 rule): nothing is mutated or overwritten on conflict.
   * Pass supersedeIds to link older memories this new one replaces — they stay readable with
   * validity:"history", get supersededBy + validUntil stamped.
   */
  add(
    partial: Partial<Omit<Memory, "id" | "createdAt">> & Pick<Memory, "text">,
    opts: { supersedeIds?: string[] } = {},
  ): Memory {
    const now = Date.now();
    const m: Memory = {
      id: partial.id ?? randomUUID().slice(0, 12),
      subject: partial.subject ?? "general",
      text: partial.text,
      tags: partial.tags ?? [],
      entities: partial.entities ?? [],
      layer: partial.layer ?? "knowledge",
      importance: Math.max(0, Math.min(1, partial.importance ?? 0.5)),
      validFrom: partial.validFrom ?? now,
      ...(partial.validUntil ? { validUntil: partial.validUntil } : {}),
      createdAt: now,
      provenance: partial.provenance ?? "unknown",
      // ISO-BC02: the runtime-resolved visibility rides through ADD-only. ABSENT
      // => the record carries NO visibility (indeterminate), exactly as before
      // this field existed (backward compatible).
      ...(partial.visibility ? { visibility: partial.visibility } : {}),
    };
    this.#mems.set(m.id, m);
    this.#persist(m);
    for (const id of opts.supersedeIds ?? []) {
      const old = this.#mems.get(id);
      if (old && !old.supersededBy) {
        old.supersededBy = m.id;
        if (old.validUntil === undefined) old.validUntil = now;
        this.#persist(old);
      }
    }
    return m;
  }

  get(id: string): Memory | undefined { return this.#mems.get(id); }

  /** Soft-forget: stamps validUntil=now + "forgotten" tag. Records stay on disk (ADD-only rule)
   * and remain readable with validity:"history"; they vanish from "now" reads immediately. */
  forget(id: string): boolean {
    const m = this.#mems.get(id);
    if (!m) return false;
    m.validUntil = Date.now();
    if (!m.tags.includes("forgotten")) m.tags.push("forgotten");
    this.#persist(m);
    return true;
  }

  list(filter: { subject?: string; layer?: string; validity?: "now" | "history"; visibility?: MemorySearchOptions["visibility"] } = {}): Memory[] {
    const now = Date.now();
    const hist = filter.validity === "history";
    let out = [...this.#mems.values()];
    if (filter.visibility) {
      const allow = filter.visibility.allow ?? [];
      const incIndet = filter.visibility.includeIndeterminate === true;
      out = out.filter((m) => {
        const v = m.visibility;
        if (!v) return incIndet;
        if (v.kind === "indeterminate") return incIndet;
        // ISO-BC12: a personal record WITHOUT a verifiable owner is
        // INDETERMINATE (historical, unprovenanced): NEVER admitted by an
        // ordinary scoped read (the explicit administrative/historical
        // escape hatch — includeIndeterminate — remains the ONLY path).
        if (v.kind === "personal" && !(typeof v.id === "string" && v.id.length > 0)) return incIndet;
        // ISO-BC12: a personal allow-entry WITHOUT a concrete id is NOT a
        // wildcard (it would match personal records of ANY identity):
        // personal matching is STRICT concrete-id equality on BOTH sides.
        // The other kinds keep their existing matching VERBATIM.
        return allow.some((a) => a.kind === v.kind && (
          v.kind === "personal"
            ? (typeof a.id === "string" && a.id.length > 0 && a.id === v.id)
            : (a.id === undefined || a.id === v.id)
        ));
      });
    }
    return out
      .filter((m) => !filter.subject || m.subject === filter.subject)
      .filter((m) => !filter.layer || m.layer === filter.layer)
      .filter((m) => hist || (m.validFrom <= now && (m.validUntil === undefined || m.validUntil > now)))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Hybrid retrieval: BM25 lex + exact-phrase bonus + recency + importance, validity-filtered. */
  search(opts: MemorySearchOptions): MemoryHit[] {
    const at = opts.at ?? Date.now();
    const hist = opts.validity === "history";
    let pool = [...this.#mems.values()];
    if (opts.subject) pool = pool.filter((m) => m.subject === opts.subject);
    if (opts.layer) pool = pool.filter((m) => m.layer === opts.layer);
    // ISO-BC02/BC03 (ADDITIVE): confine to the caller's authorized visibility.
    // ABSENT => pre-fix unscoped behaviour VERBATIM.
    if (opts.visibility) {
      const allow = opts.visibility.allow ?? [];
      const incIndet = opts.visibility.includeIndeterminate === true;
      pool = pool.filter((m) => {
        const v = m.visibility;
        if (!v) return incIndet; // indeterminate (historical): only via the explicit path
        if (v.kind === "indeterminate") return incIndet;
        // ISO-BC12: a personal record WITHOUT a verifiable owner is
        // INDETERMINATE (historical, unprovenanced): NEVER admitted by an
        // ordinary scoped read (the explicit administrative/historical
        // escape hatch — includeIndeterminate — remains the ONLY path).
        if (v.kind === "personal" && !(typeof v.id === "string" && v.id.length > 0)) return incIndet;
        // ISO-BC12: a personal allow-entry WITHOUT a concrete id is NOT a
        // wildcard (it would match personal records of ANY identity):
        // personal matching is STRICT concrete-id equality on BOTH sides.
        // The other kinds keep their existing matching VERBATIM.
        return allow.some((a) => a.kind === v.kind && (
          v.kind === "personal"
            ? (typeof a.id === "string" && a.id.length > 0 && a.id === v.id)
            : (a.id === undefined || a.id === v.id)
        ));
      });
    }
    if (opts.tags?.length) pool = pool.filter((m) => m.tags.some((t) => opts.tags!.includes(t)));
    // temporal window: visible iff validity covers at. Superseded records carry validUntil =
    // the supersession time, so invisible 'now' but visible at a past instant.
    pool = pool.filter((m) => (hist ? m.validFrom <= at : m.validFrom <= at && (m.validUntil === undefined || m.validUntil > at)));
    if (!pool.length) return [];
    const limit = opts.limit ?? 10;

    let lexical: number[];
    let exact: number[];
    if (opts.query) {
      const q = tokenize(opts.query);
      const docs = pool.map((m) => [...tokenize(m.text), ...tokenize(m.subject + " " + m.tags.join(" ") + " " + m.entities.join(" "))]);
      lexical = bm25(q, docs);
      const ql = opts.query.toLowerCase();
      exact = pool.map((m) => (m.text.toLowerCase().includes(ql) ? 1 : 0));
    } else {
      lexical = pool.map(() => 0);
      exact = pool.map(() => 0);
    }
    const maxLex = Math.max(1, ...lexical);
    const hits = pool.map((m, i) => {
      const ageMs = Math.max(0, at - m.createdAt);
      const recency = Math.pow(0.5, ageMs / RECENCY_HALF_LIFE_MS);
      const lex = lexical[i] / maxLex;
      const score = 0.55 * lex + 0.2 * recency + 0.15 * m.importance + 0.1 * exact[i];
      return { memory: m, score, signals: { lexical: lex, recency, importance: m.importance, exactPhrase: exact[i] } };
    });
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
