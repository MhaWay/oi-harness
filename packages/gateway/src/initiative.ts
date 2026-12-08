// Initiative engine: event-driven dot wakeups.
// A dot registers a watch (what it observes, its remit, what it may do).
// When a matching signal arrives, the engine judges relevance and wakes the dot.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "@o-harness/core";

export type SignalKind = "notification" | "session_message" | "schedule" | "device" | "alert" | "manual";

export interface Signal {
  kind: SignalKind;
  ts: number;
  text: string;
  source?: string;
  meta?: Record<string, unknown>;
}

export interface Watch {
  id: string;
  dotSessionId: string;
  label: string;
  observes: SignalKind[];
  remit: string;
  actions: string[];
  enabled: boolean;
  createdAt: number;
  lastFiredAt?: number;
  fires: number;
}

export interface InitiativeOptions {
  storeDir?: string;
  chat: (sessionId: string, message: string, opts?: { effort?: string; persona?: "core" | "dot" }) => Promise<{ text: string }>;
  notify: (title: string, body: string, deviceId?: string) => Promise<boolean>;
  send: (sessionId: string, message: string, mode?: string) => Promise<unknown>;
  isBusy: (sessionId: string) => boolean;
  broadcast: (topic: string, data: unknown) => void;
  audit?: (event: string, meta: Record<string, unknown>) => void;
  judge?: (signal: Signal, watch: Watch) => Promise<boolean>;
  log?: (m: string) => void;
}

const KINDS: SignalKind[] = ["notification", "session_message", "schedule", "device", "alert", "manual"];

export class InitiativeRuntime {
  #opts: InitiativeOptions;
  #watches = new Map<string, Watch>();
  #storeFile: string | null = null;
  #loaded = false;
  #firing = false;
  #queue: Signal[] = [];

  constructor(opts: InitiativeOptions) {
    this.#opts = opts;
    if (opts.storeDir) this.#storeFile = join(opts.storeDir, "watches.json");
  }

  load() {
    if (this.#loaded || !this.#storeFile || !existsSync(this.#storeFile)) { this.#loaded = true; return; }
    try {
      const raw = JSON.parse(readFileSync(this.#storeFile, "utf-8"));
      for (const w of (raw.watches ?? [])) this.#watches.set(w.id, w as Watch);
    } catch { this.#loaded = true; return; }
    this.#loaded = true;
  }

  #persist() {
    if (!this.#storeFile) return;
    try {
      mkdirSync(join(this.#storeFile, ".."), { recursive: true });
      atomicWrite(this.#storeFile, JSON.stringify({ savedAt: Date.now(), watches: [...this.#watches.values()] }, null, 2));
    } catch (e) { this.#opts.log?.("watches persist failed: " + String(e)); }
  }

  list(): Watch[] { return [...this.#watches.values()]; }

  create(p: { dotSessionId?: string; label?: string; observes?: string[]; remit?: string; actions?: string[]; enabled?: boolean }): Watch {
    const dot = String(p.dotSessionId ?? "");
    if (!dot) throw new Error("initiative.create: dotSessionId required");
    const obs = (Array.isArray(p.observes) && p.observes.length ? p.observes : ["notification"]) as SignalKind[];
    const bad = obs.filter((k) => !KINDS.includes(k));
    if (bad.length) throw new Error("initiative.create: unknown observe kinds: " + bad.join(","));
    const w: Watch = {
      id: randomId(),
      dotSessionId: dot,
      label: String(p.label ?? "watch"),
      observes: obs,
      remit: String(p.remit ?? ""),
      actions: (Array.isArray(p.actions) && p.actions.length ? p.actions : ["notify_user", "dot_send"]) as string[],
      enabled: p.enabled !== false,
      createdAt: Date.now(),
      fires: 0,
    };
    this.#watches.set(w.id, w);
    this.#persist();
    this.#opts.broadcast("initiative.changed", { watch: w });
    return w;
  }

  remove(id: string): boolean {
    const ok = this.#watches.delete(String(id));
    if (ok) { this.#persist(); this.#opts.broadcast("initiative.changed", { removed: String(id) }); }
    return ok;
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const w = this.#watches.get(String(id));
    if (!w) return false;
    w.enabled = enabled;
    this.#persist();
    this.#opts.broadcast("initiative.changed", { watch: w });
    return true;
  }

  emit(sig: Signal) {
    if (!sig || !sig.kind) return;
    const s: Signal = { kind: sig.kind, ts: Date.now(), text: String(sig.text ?? ""), source: sig.source ? String(sig.source) : undefined, meta: sig.meta };
    let matched = false;
    for (const w of this.#watches.values()) {
      if (!w.enabled) continue;
      if (!w.observes.includes(s.kind)) continue;
      matched = true;
      break;
    }
    if (!matched) return;
    this.#queue.push(s);
    this.#pump();
  }

  async #pump() {
    if (this.#firing) return;
    this.#firing = true;
    try {
      while (this.#queue.length) {
        const sig = this.#queue.shift()!;
        for (const w of [...this.#watches.values()]) {
          if (!w.enabled || !w.observes.includes(sig.kind)) continue;
          try { await this.#fire(w, sig); } catch (e) { this.#opts.log?.("initiative fire failed: " + String(e)); }
        }
      }
    } finally { this.#firing = false; }
  }

  async #fire(w: Watch, sig: Signal) {
    let relevant = false;
    if (this.#opts.judge) relevant = await this.#opts.judge(sig, w);
    else relevant = await this.#defaultJudge(sig, w);
    if (!relevant) { this.#opts.audit?.("initiative.skip", { watch: w.id, dot: w.dotSessionId, kind: sig.kind, reason: "not relevant" }); return; }
    w.lastFiredAt = Date.now();
    w.fires = (w.fires ?? 0) + 1;
    this.#persist();
    this.#opts.audit?.("initiative.fire", { watch: w.id, dot: w.dotSessionId, kind: sig.kind, source: sig.source });
    this.#opts.broadcast("initiative.fire", { watch: w.id, dot: w.dotSessionId, kind: sig.kind, text: sig.text });
    const src = sig.source ? (", source=" + sig.source) : "";
    const wake = "[initiative:wakeup] A signal matched your watch (" + w.label + ", kind=" + sig.kind + src + "). Read it, form an opinion, then act within your remit using your tools. Signal: " + sig.text;
    await this.#opts.chat(w.dotSessionId, wake, { effort: "low", persona: "dot" });
  }

  async #defaultJudge(sig: Signal, w: Watch): Promise<boolean> {
    if (!w.remit.trim()) return true;
    const hay = (sig.text + " " + (sig.source ?? "") + " " + JSON.stringify(sig.meta ?? {})).toLowerCase();
    const words = w.remit.toLowerCase().split(" ").filter((x) => x.length > 2);
    if (!words.length) return true;
    return words.some((wd) => hay.includes(wd));
  }
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}
