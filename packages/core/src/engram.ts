import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import type { Memory } from "./memory.ts";

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Position-independent features. Bound work even on hostile tool output.
function grams(text: string) {
  const words = text.slice(0, 4096).normalize("NFKC").toLowerCase()
    .match(/[\p{L}\p{N}_]+/gu)?.slice(0, 128) ?? [];
  const keys = new Map<string, number>();
  for (let i = 0; i < words.length; i++) {
    for (let n = 1; n <= 3 && i + n <= words.length; n++)
      keys.set(digest(words.slice(i, i + n).join(" ")), n ** 2);
    const w = words[i].slice(0, 48);
    for (let j = 0; j + 4 <= w.length && keys.size < 512; j++)
      keys.set(digest("#" + w.slice(j, j + 4)), 0.25);
  }
  return keys;
}

export class EngramIndex {
  #db: DatabaseSync;

  constructor(root: string, source: string) {
    if (!isAbsolute(root)) throw Error("OI_ENGRAM_SSD requires an absolute path");
    const dir = join(root, digest(realpathSync(source)));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    this.#db = new DatabaseSync(join(dir, "associations-v1.db"));
    this.#db.exec('PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-8192;');
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, rev TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS postings(
        key TEXT, id TEXT REFERENCES docs ON DELETE CASCADE, PRIMARY KEY(key,id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS by_doc ON postings(id);
      CREATE TABLE IF NOT EXISTS outcomes(
        id TEXT REFERENCES docs ON DELETE CASCADE, evidence TEXT, ok INTEGER,
        PRIMARY KEY(id,evidence)
      ) WITHOUT ROWID;
    `);
  }

  #atomic(run: () => void) {
    this.#db.exec("BEGIN IMMEDIATE");
    try { run(); this.#db.exec("COMMIT"); }
    catch (err) { this.#db.exec("ROLLBACK"); throw err; }
  }

  sync(records: Iterable<Memory>) {
    this.#atomic(() => {
      const stale = new Set(this.#db.prepare("SELECT id FROM docs").all().map(row => row.id));
      for (const record of records) {
        stale.delete(record.id);
        this.#update(record);
      }
      const remove = this.#db.prepare("DELETE FROM docs WHERE id=?");
      for (const id of stale) remove.run(id);
    });
  }

  put(m: Memory) { this.#atomic(() => this.#update(m)); }

  #update(m: Memory) {
    const rev = digest(JSON.stringify([m.subject, m.createdAt, m.text, m.entities, m.tags]));
    if (this.#db.prepare("SELECT rev FROM docs WHERE id=?").get(m.id)?.rev === rev) return;
    this.#db.prepare("DELETE FROM docs WHERE id=?").run(m.id);
    this.#db.prepare("INSERT INTO docs VALUES (?,?)").run(m.id, rev);
    const insert = this.#db.prepare("INSERT INTO postings VALUES (?,?)");
    for (const key of grams([m.text, ...m.entities, ...m.tags].join(" ")).keys())
      insert.run(key, m.id);
  }

  outcome(id: string, evidence: string, success: boolean) {
    if (!evidence.trim() || typeof success !== "boolean") throw Error("invalid outcome");
    const key = digest(evidence);
    this.#atomic(() => {
      this.#db.prepare("INSERT OR IGNORE INTO outcomes VALUES (?,?,?)").run(id, key, +success);
      if (this.#db.prepare("SELECT ok FROM outcomes WHERE id=? AND evidence=?").get(id,key)?.ok !== +success)
        throw Error("conflicting outcome");
    });
  }

  positive(id: string) {
    const row = this.#db.prepare("SELECT sum(2*ok-1) net FROM outcomes WHERE id=?").get(id);
    return Number(row?.net) > 0;
  }

  lookup(query: string, permitted: Memory[]) {
    const allowed = new Set(permitted.map(m => m.id));
    const hits = new Map<string, number>();
    const select = this.#db.prepare("SELECT id FROM postings WHERE key=?");
    let total = 0;
    for (const [key, weight] of grams(query)) {
      total += weight;
      for (const row of select.iterate(key)) {
        const id = String(row.id);
        if (allowed.has(id)) hits.set(id, (hits.get(id) ?? 0) + weight);
      }
    }
    const stats = this.#db.prepare("SELECT count(*) n, sum(ok) wins FROM outcomes WHERE id=?");
    for (const [id, weight] of hits) {
      const row = stats.get(id)!;
      const confidence = (1 + Number(row.wins)) / (2 + Number(row.n));
      hits.set(id, weight / total * (0.5 + 0.5 * confidence));
    }
    return hits;
  }

  close() { this.#db.close(); }
}
