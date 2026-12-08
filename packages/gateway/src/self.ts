// Self: transparency module answering "cosa vedi di me?" with real state:
// devices the harness knows, what each may do, stored memories, and the audit trail.
import { AuditStore } from "./audit.ts";
import { DeviceProfiles } from "./deviceprofiles.ts";
import type { MemoryStore } from "@o-harness/core";

export interface SelfReport {
  devices: Array<{ id: string; alias?: string; kind: string; trusted: boolean; allow?: string[]; tools?: string[]; note?: string }>;
  memories: Array<{ subject: string; text: string; importance?: number }>;
  audit: Array<{ at: number; event: string; actor?: string }>;
  generatedAt: number;
}

export interface SelfOptions {
  devices: () => Array<{ id: string; name: string; kind: string; status?: string }>;
  profiles: DeviceProfiles;
  memory: MemoryStore;
  audit: AuditStore;
  toolNames?: (deviceId: string) => string[];
}

export class SelfRuntime {
  #opts: SelfOptions;
  constructor(opts: SelfOptions) { this.#opts = opts; }

  report(): SelfReport {
    const devices = this.#opts.devices().map((d) => {
      const p = this.#opts.profiles.get(d.id);
      return {
        id: d.id,
        alias: p?.alias,
        kind: d.kind,
        trusted: Boolean(p?.trusted),
        allow: p?.allow,
        tools: this.#opts.toolNames?.(d.id),
        note: p?.note,
      };
    });
    let memories: SelfReport["memories"] = [];
    try {
      const hits = this.#opts.memory.search({ query: "", limit: 40 }) ?? [];
      memories = hits.map((h: any) => ({ subject: h?.memory?.subject ?? "user", text: String(h?.memory?.text ?? h?.text ?? ""), importance: h?.memory?.importance }));
    } catch { /* memory unavailable */ }
    const audit = this.#opts.audit.tail({ limit: 20 }).map((a: any) => ({ at: a.at, event: a.event, actor: a.actor }));
    return { devices, memories, audit, generatedAt: Date.now() };
  }
}
