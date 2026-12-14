import { EventEmitter } from "node:events";
export * from "./sessions.ts";
export * from "./memory.ts";
export * from "./jsonfile.ts";
export * from "./pairing.ts";
export * from "./grants.ts";
export * from "./mission-journal.ts";
export * from "./b003-contracts.ts";
export * from "./presence-contracts.ts";
// Tranche C (C-001) S-A durable presence stores — frozen contracts above;
// these are the sibling-store implementations (R-4/A-2: journal untouched).
export * from "./presence-event-log.ts";
export * from "./presence-wake-ledger.ts";
export * from "./objective-runtime.ts";
export * from "./presence-normalizer.ts";
// B-002 active wiring: the accepted isolated adapter is exported so the
// gateway can compose the durable boundary WITHOUT duplicating the journal
// logic (single execution path; the kernel stays the decision owner).
export * from "./effect-coordinator.ts";
// Tranche D (D-001) Persistent Main Brain "Ordis" — frozen contracts
// materialized per GPT REV-D-001-03 (CONTRACT_FREEZE_ACCEPTED_WITH_
// BINDING_AMENDMENTS; materialization REQUIRED; shared_contract_ownership:
// LEAD_ONLY; binding amendments CF-D01..CF-D05 received inside).
export * from "./ordis-contracts.ts";

export type DeviceKind = "local" | "remote" | "mobile";

export interface DeviceRuntime {
  id: string;
  name: string;
  kind: DeviceKind;
  status: "connected" | "offline";
  capabilities: string[];
  conn?: unknown; // ws connection to the gateway (device-initiated)
  direct?: unknown; // ws connection gateway->device direct channel
  addresses?: string[]; // candidate direct endpoints (LAN / tailscale)
  localHandler?: (method: string, params: any, ctx?: unknown) => unknown | Promise<unknown>;
  meta?: Record<string, unknown>;
  connectedAt: number;
  lastSeen: number;
}

export type Handler = (params: any, ctx: { deviceId?: string; admin?: boolean; sessionKey?: string }) => unknown | Promise<unknown>;

export class Bus extends EventEmitter {}

export function publicDevice(d: DeviceRuntime) {
  const { conn, localHandler, direct, ...rest } = d;
  return rest;
}

export class Registry {
  #devices = new Map<string, DeviceRuntime>();
  register(dev: DeviceRuntime) { this.#devices.set(dev.id, dev); return dev; }
  get(id: string) { return this.#devices.get(id); }
  remove(id: string) { return this.#devices.delete(id); }
  update(id: string, patch: Partial<DeviceRuntime>) { const dev = this.#devices.get(id); if (dev) Object.assign(dev, patch); return dev; }
  all() { return [...this.#devices.values()]; }
  listPublic() { return this.all().map(publicDevice); }
}

export class RpcRouter {
  #handlers = new Map<string, Handler>();
  set(method: string, h: Handler) { this.#handlers.set(method, h); }
  has(method: string) { return this.#handlers.has(method); }
  methods() { return [...this.#handlers.keys()]; }
  async call(method: string, params: unknown, ctx?: { deviceId?: string; admin?: boolean; sessionKey?: string }): Promise<unknown> {
    const h = this.#handlers.get(method);
    if (!h) throw new Error("unknown method: " + String(method));
    return await h(params ?? {}, ctx ?? {});
  }
}

export interface GatewayApi {
  bus: Bus;
  registerRpc(method: string, handler: Handler): void;
  registerDevice(device: Partial<DeviceRuntime> & Pick<DeviceRuntime, "name" | "kind">): DeviceRuntime;
  unregisterDevice(id: string): void;
  emitEvent(topic: string, data?: unknown): void;
  callDevice(deviceId: string, method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
}

export interface OHarnessPlugin {
  name: string;
  setup(api: GatewayApi): void | Promise<void>;
  teardown?(): void | Promise<void>;
}

export class PluginHost {
  plugins: OHarnessPlugin[] = [];
  register(plugin: OHarnessPlugin) { this.plugins.push(plugin); }
  async setupAll(api: GatewayApi) { for (const p of this.plugins) await p.setup(api); }
  async teardownAll() { for (const p of this.plugins) await p.teardown?.(); }
}
