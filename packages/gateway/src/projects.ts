// Projects: first-class work units grouping sessions + dot watches + notes.
// Mirrors the initiative.ts pattern (atomic JSON store, CRUD, change broadcasts).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "@o-harness/core";

export interface Project {
  id: string;
  name: string;
  notes: string;
  sessions: string[];
  watches: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ProjectOptions {
  storeDir: string;
  broadcast: (topic: string, data: unknown) => void;
  log?: (m: string) => void;
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export class ProjectRuntime {
  #opts: ProjectOptions;
  #projects = new Map<string, Project>();
  #storeFile: string;
  #loaded = false;

  constructor(opts: ProjectOptions) {
    this.#opts = opts;
    mkdirSync(opts.storeDir, { recursive: true, mode: 0o700 });
    this.#storeFile = join(opts.storeDir, "projects.json");
  }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      if (existsSync(this.#storeFile)) {
        const raw = JSON.parse(readFileSync(this.#storeFile, "utf8"));
        for (const p of (raw.projects ?? []) as Project[]) {
          if (p && typeof p.id === "string") this.#projects.set(p.id, { ...p, sessions: Array.isArray(p.sessions) ? p.sessions : [], watches: Array.isArray(p.watches) ? p.watches : [] });
        }
      }
    } catch (e) { this.#opts.log?.("projects load failed: " + String(e)); }
  }

  #persist(): void {
    try {
      atomicWrite(this.#storeFile, JSON.stringify({ savedAt: Date.now(), projects: [...this.#projects.values()] }, null, 2), 0o600);
    } catch (e) { this.#opts.log?.("projects persist failed: " + String(e)); }
  }

  list(): Project[] {
    this.load();
    return [...this.#projects.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): Project | undefined { this.load(); return this.#projects.get(id); }

  create(p: { name: string; notes?: string }): Project {
    this.load();
    const name = String(p?.name ?? "").trim();
    if (!name) throw new Error("projects.create: name required");
    const now = Date.now();
    const proj: Project = { id: randomId(), name, notes: String(p?.notes ?? ""), sessions: [], watches: [], createdAt: now, updatedAt: now };
    this.#projects.set(proj.id, proj);
    this.#persist();
    this.#opts.broadcast("projects.changed", { id: proj.id });
    return proj;
  }

  remove(id: string): boolean {
    this.load();
    const ok = this.#projects.delete(String(id));
    if (ok) { this.#persist(); this.#opts.broadcast("projects.changed", { removed: String(id) }); }
    return ok;
  }

  update(id: string, p: { name?: string; notes?: string }): Project | null {
    this.load();
    const cur = this.#projects.get(String(id));
    if (!cur) return null;
    if (p?.name !== undefined) cur.name = String(p.name).trim() || cur.name;
    if (p?.notes !== undefined) cur.notes = String(p.notes);
    cur.updatedAt = Date.now();
    this.#persist();
    this.#opts.broadcast("projects.changed", { id: cur.id });
    return cur;
  }

  linkSession(id: string, sessionId: string, linked = true): Project | null {
    this.load();
    const cur = this.#projects.get(String(id));
    if (!cur) return null;
    const sid = String(sessionId);
    const has = cur.sessions.includes(sid);
    if (linked && !has) cur.sessions.push(sid);
    if (!linked && has) cur.sessions = cur.sessions.filter((x) => x !== sid);
    cur.updatedAt = Date.now();
    this.#persist();
    this.#opts.broadcast("projects.changed", { id: cur.id });
    return cur;
  }

  linkWatch(id: string, watchId: string, linked = true): Project | null {
    this.load();
    const cur = this.#projects.get(String(id));
    if (!cur) return null;
    const wid = String(watchId);
    const has = cur.watches.includes(wid);
    if (linked && !has) cur.watches.push(wid);
    if (!linked && has) cur.watches = cur.watches.filter((x) => x !== wid);
    cur.updatedAt = Date.now();
    this.#persist();
    this.#opts.broadcast("projects.changed", { id: cur.id });
    return cur;
  }

  /** Sessions belonging to a project (id list). */
  sessionsOf(id: string): string[] { this.load(); return this.#projects.get(String(id))?.sessions ?? []; }

  /** Find the project (if any) a session belongs to. */
  projectOfSession(sessionId: string): Project | undefined {
    this.load();
    return [...this.#projects.values()].find((p) => p.sessions.includes(sessionId));
  }
}
