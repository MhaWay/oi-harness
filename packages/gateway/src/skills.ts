// Skills: reusable task procedures stored as markdown files in the gateway data dir.
// The agent lists them (skill_list) and loads the full procedure on demand (skill_load).
// Pattern adapted from dsh-skill / dsh-skill-filesystem, stripped to a plain vault.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync, statSync } from "node:fs";
import { join, basename } from "node:path";

export interface SkillInfo { name: string; description: string; path: string; size: number; updatedAt: number }

export class SkillsRuntime {
  #dir: string;
  constructor(dir: string) {
    this.#dir = dir;
    mkdirSync(this.#dir, { recursive: true });
  }
  /** Sanitize a skill name: basename, strip unsafe chars, force .md. Returns null for empty/dot names. */
  #safe(name: string): string | null {
    const clean = basename(String(name)).replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 60);
    if (!clean || clean.startsWith(".")) return null;
    return clean.endsWith(".md") ? clean : clean + ".md";
  }
  /** Prefer an explicit 'desc:' line; otherwise the first non-heading, non-frontmatter line. */
  #description(text: string): string {
    let fallback = "";
    for (const line of text.split("\n")) {
      const low = line.trim().toLowerCase();
      if (low.startsWith("desc:") || low.startsWith("description:")) {
        const idx = line.indexOf(":");
        if (idx >= 0) return line.slice(idx + 1).trim().slice(0, 160);
      }
      const t = line.trim();
      if (!fallback && t && !t.startsWith("#") && !t.startsWith("---")) fallback = t;
    }
    return fallback.slice(0, 160);
  }
  list(): SkillInfo[] {
    try {
      return readdirSync(this.#dir).filter((f) => f.endsWith(".md")).sort().map((f) => {
        const p = join(this.#dir, f);
        let text = "";
        try { text = readFileSync(p, "utf8"); } catch { /* unreadable */ }
        let size = 0; let mtimeMs = 0;
        try { const st = statSync(p); size = st.size; mtimeMs = st.mtimeMs; } catch { /* gone */ }
        return { name: f.slice(0, -3), description: this.#description(text), path: p, size, updatedAt: mtimeMs };
      });
    } catch { return []; }
  }
  read(name: string): string | null {
    const f = this.#safe(name);
    if (!f) return null;
    const p = join(this.#dir, f);
    try { return existsSync(p) ? readFileSync(p, "utf8") : null; } catch { return null; }
  }
  write(name: string, content: string): { ok: boolean; name: string } {
    const f = this.#safe(name);
    if (!f) return { ok: false, name: "" };
    writeFileSync(join(this.#dir, f), String(content).slice(0, 100000), "utf8");
    return { ok: true, name: f.slice(0, -3) };
  }
  remove(name: string): boolean {
    const f = this.#safe(name);
    if (!f) return false;
    try { unlinkSync(join(this.#dir, f)); return true; } catch { return false; }
  }
}
