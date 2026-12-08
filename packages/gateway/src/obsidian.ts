import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";

/**
 * Obsidian vault integration: read/write/search markdown notes in a vault directory.
 * The vault is plain markdown, so the harness memory and the user vault stay in sync.
 */
export interface ObsidianNote { name: string; path: string; size: number; mtime: number }

export class ObsidianRuntime {
  #dir: string;
  constructor(vaultDir: string) {
    this.#dir = vaultDir;
    try { mkdirSync(this.#dir, { recursive: true }); } catch { /* read-only fallback */ }
  }
  get dir(): string { return this.#dir; }

  /** Sanitise a note name: strip path traversal, force .md extension. */
  #safe(name: string): string {
    const n = String(name).replace(/\.\./g, "").replace(/^\/+/, "").replace(/[\\]/g, "/");
    const clean = n.endsWith(".md") ? n : n + ".md";
    return clean;
  }

  #full(name: string): string { return join(this.#dir, this.#safe(name)); }

  list(prefix?: string, limit = 200): ObsidianNote[] {
    const out: ObsidianNote[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 3 || out.length >= limit) return;
      let entries: string[]; try { entries = readdirSync(dir); } catch { return; }
      for (const e of entries) {
        const p = join(dir, e);
        let st; try { st = statSync(p); } catch { continue; }
        if (st.isDirectory()) walk(p, depth + 1);
        else if (e.endsWith(".md")) {
          if (!prefix || p.startsWith(join(this.#dir, prefix)) || p.includes(prefix)) out.push({ name: p.slice(this.#dir.length + 1), path: p, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    walk(this.#dir, 0);
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, limit);
  }

  read(name: string): string | null {
    try { return readFileSync(this.#full(name), "utf8"); } catch { return null; }
  }

  /** Write (overwrite) or append a note. Returns the resolved path. */
  write(name: string, content: string, append = false): { ok: boolean; path: string } {
    const p = this.#full(name);
    try {
      mkdirSync(join(p, ".."), { recursive: true });
      if (append && existsSync(p)) {
        const cur = readFileSync(p, "utf8");
        writeFileSync(p, cur.replace(/\s*$/, "") + "\n\n" + content, "utf8");
      } else {
        writeFileSync(p, content, "utf8");
      }
      return { ok: true, path: p };
    } catch (err) { return { ok: false, path: p }; }
  }

  /** Grep-like search across markdown notes. Returns matching lines with note names. */
  search(query: string, limit = 20): { name: string; line: number; text: string }[] {
    const q = String(query).toLowerCase();
    const out: { name: string; line: number; text: string }[] = [];
    for (const note of this.list(undefined, 400)) {
      let lines: string[]; try { lines = readFileSync(note.path, "utf8").split("\n"); } catch { continue; }
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) { out.push({ name: note.name, line: i + 1, text: lines[i].slice(0, 200) }); if (out.length >= limit) return out; }
      }
    }
    return out;
  }
}