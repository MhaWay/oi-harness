// Connections: model-configured integrations (github, calendar, email, ...) between
// the harness and external services. The LLM sets them up via the connection_* tools;
// the GUI page is read-mostly: it shows what the model configured, never asks the user
// to hand-edit credentials (secrets live here at 0600 and are masked on read).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "@o-harness/core";

export interface Connection {
  id: string;
  kind: string;            // github | calendar | email | home-assistant | other...
  name: string;
  status: "configured" | "error" | "disabled";
  details: string;          // human summary written by the model (what it is for, how to use it)
  config: Record<string, string>; // keys + values incl. tokens (masked on read)
  updatedAt: number;
  createdBy: "model" | "user";
}

export interface ConnectionsOptions {
  storeDir: string;
  broadcast: (topic: string, data: unknown) => void;
  log?: (m: string) => void;
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

const SECRET_KEY_RE = /(token|secret|key|password|passwd|apikey|api_key|credential)/i;

export function maskConnection(c: Connection): Connection {
  const config: Record<string, string> = {};
  for (const [k, v] of Object.entries(c.config ?? {})) {
    config[k] = SECRET_KEY_RE.test(k) ? String(v).slice(0, 4) + "••••" : String(v);
  }
  return { ...c, config };
}

export class ConnectionsRuntime {
  #opts: ConnectionsOptions;
  #conns = new Map<string, Connection>();
  #storeFile: string;
  #loaded = false;

  constructor(opts: ConnectionsOptions) {
    this.#opts = opts;
    mkdirSync(opts.storeDir, { recursive: true, mode: 0o700 });
    this.#storeFile = join(opts.storeDir, "connections.json");
  }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      if (existsSync(this.#storeFile)) {
        const raw = JSON.parse(readFileSync(this.#storeFile, "utf8"));
        for (const c of (raw.connections ?? []) as Connection[]) {
          if (c && typeof c.id === "string") this.#conns.set(c.id, { ...c, config: c.config ?? {} });
        }
      }
    } catch (e) { this.#opts.log?.("connections load failed: " + String(e)); }
  }

  #persist(): void {
    try {
      atomicWrite(this.#storeFile, JSON.stringify({ savedAt: Date.now(), connections: [...this.#conns.values()] }, null, 2), 0o600);
    } catch (e) { this.#opts.log?.("connections persist failed: " + String(e)); }
  }

  list(masked = false): Connection[] {
    this.load();
    const all = [...this.#conns.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return masked ? all.map(maskConnection) : all;
  }

  get(id: string): Connection | undefined { this.load(); return this.#conns.get(String(id)); }

  upsert(p: { kind?: string; name?: string; status?: string; details?: string; config?: Record<string, string>; id?: string; createdBy?: string }): Connection {
    this.load();
    const kind = String(p?.kind ?? "").trim();
    const name = String(p?.name ?? "").trim();
    if (!kind || !name) throw new Error("connections.upsert: kind and name required");
    const id = p?.id && this.#conns.has(String(p.id)) ? String(p.id) : randomId();
    const status = (["configured", "error", "disabled"].includes(String(p?.status)) ? String(p?.status) : "configured") as Connection["status"];
    const conn: Connection = {
      id, kind, name, status,
      details: String(p?.details ?? ""),
      config: p?.config && typeof p.config === "object" ? Object.fromEntries(Object.entries(p.config).map(([k, v]) => [String(k), String(v)])) : {},
      updatedAt: Date.now(),
      createdBy: p?.createdBy === "user" ? "user" : "model",
    };
    this.#conns.set(id, conn);
    this.#persist();
    this.#opts.broadcast("connections.changed", { id });
    return conn;
  }

  remove(id: string): boolean {
    this.load();
    const ok = this.#conns.delete(String(id));
    if (ok) { this.#persist(); this.#opts.broadcast("connections.changed", { removed: String(id) }); }
    return ok;
  }
}
