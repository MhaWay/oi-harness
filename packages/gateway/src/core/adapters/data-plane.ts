// OI — A-003 Context Integration Adapter
// Adapts existing O-Harness Data Plane (SessionsStore, MemoryStore, GrantsStore)
// to the OI Context Compiler's ContextSource and MemoryPort interfaces.
// 
// This is the BRIDGE between the legacy O-Harness stores and the new OI Control Kernel.
// The adapter is READ-ONLY: it never mutates the existing stores.

import type { ContextSource, ContextAtom, MemoryPort, ContextKind, Decision } from "../context/index.ts";
import type { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";

// ============================================================================
// Adapter 1: Session History -> ContextSource
// ============================================================================

export interface SessionHistoryAdapterOptions {
  sessions: SessionsStore;
  /** Which session to read from */
  sessionId: string;
  /** Maximum number of recent entries to include */
  maxEntries?: number;
  /** Include summary entries */
  includeSummary?: boolean;
}

/**
 * Adapts session chat history to a ContextSource.
 * 
 * Layer mapping:
 * - Summary entries -> Layer 1 (mission context)
 * - Recent chat entries -> Layer 2 (conversation context)
 * 
 * Origin: "session-history" (trusted, read-only)
 * Allowed kinds: ["conversation", "mission"]
 */
export function createSessionHistoryAdapter(opts: SessionHistoryAdapterOptions): ContextSource {
  return {
    id: "session-history",
    mandatory: false, // Session history is optional context
    allowedKinds: ["conversation", "mission"],
    
    async collect(decision: Decision): Promise<ContextAtom[]> {
      const session = opts.sessions.get(opts.sessionId);
      if (!session) return [];
      
      const atoms: ContextAtom[] = [];
      const maxEntries = opts.maxEntries ?? 20;
      const includeSummary = opts.includeSummary ?? true;
      
      // Filter entries
      const entries = session.entries.filter(e => {
        if (e.kind === "summary") return includeSummary;
        if (e.kind === "chat") return true;
        return false;
      });
      
      // Take the most recent entries
      const recent = entries.slice(-maxEntries);
      
      for (const entry of recent) {
        if (entry.kind === "summary") {
          // Summary -> Layer 1 (mission context)
          atoms.push({
            id: "summary-" + entry.seq,
            layer: 1,
            kind: "mission",
            payload: String((entry.data as any)?.text ?? ""),
            temporal: {
              createdAt: new Date(entry.ts).toISOString(),
            },
            origin: "session-history",
          });
        } else if (entry.kind === "chat") {
          // Chat entry -> Layer 2 (conversation context)
          const data = entry.data as any;
          atoms.push({
            id: "chat-" + entry.seq,
            layer: 2,
            kind: "conversation",
            payload: JSON.stringify({
              role: data.role,
              text: String(data.text ?? "").slice(0, 4000), // Match legacy 4000 char limit
            }),
            temporal: {
              createdAt: new Date(entry.ts).toISOString(),
            },
            origin: "session-history",
          });
        }
      }
      
      return atoms;
    },
  };
}

// ============================================================================
// Adapter 2: Memory Store -> MemoryPort
// ============================================================================

/**
 * Adapts the existing bi-temporal MemoryStore to the OI MemoryPort interface.
 * 
 * Memory atoms are Layer 2 (knowledge context) by default.
 * Origin: "memory-store" (trusted, read-only)
 * Allowed kinds: ["memory"] — NEVER privileged kinds (grant, identity)
 * 
 * CTX-04 compliance: MemoryPort never produces privileged atoms.
 */
export function createMemoryAdapter(memory: MemoryStore): MemoryPort {
  return {
    async search(query: string, limit?: number): Promise<ContextAtom[]> {
      const hits = memory.search({ query, limit: limit ?? 6 });
      
      return hits.map((hit, idx) => ({
        id: "mem-" + hit.memory.id,
        layer: 2, // Memory is knowledge context
        kind: "memory" as ContextKind,
        payload: JSON.stringify({
          id: hit.memory.id,
          subject: hit.memory.subject,
          text: hit.memory.text,
          tags: hit.memory.tags,
          score: hit.score,
        }),
        temporal: {
          createdAt: new Date(hit.memory.validFrom).toISOString(),
          expiresAt: hit.memory.validUntil ? new Date(hit.memory.validUntil).toISOString() : undefined,
        },
        origin: "memory-store",
      }));
    },
    
    async list(layer: ContextLayer, limit?: number): Promise<ContextAtom[]> {
      // List recent memories without query
      // Note: layer parameter is ignored for memory (always Layer 2)
      const hits = memory.search({ limit: limit ?? 10 });
      
      return hits.map(hit => ({
        id: "mem-" + hit.memory.id,
        layer: 2,
        kind: "memory" as ContextKind,
        payload: JSON.stringify({
          id: hit.memory.id,
          subject: hit.memory.subject,
          text: hit.memory.text,
          tags: hit.memory.tags,
        }),
        temporal: {
          createdAt: new Date(hit.memory.validFrom).toISOString(),
          expiresAt: hit.memory.validUntil ? new Date(hit.memory.validUntil).toISOString() : undefined,
        },
        origin: "memory-store",
      }));
    },
  };
}

// ============================================================================
// Adapter 3: Grants -> ContextSource (for authorization context)
// ============================================================================

export interface GrantsAdapterOptions {
  grants: GrantsStore;
  /** Which device to check grants for */
  deviceId?: string;
}

/**
 * Adapts the GrantsStore to provide authorization context.
 * 
 * Grant atoms are Layer 0 (mandatory) and kind "grant" (PRIVILEGED).
 * Origin: "grants-store" (trusted, authorized via Data Plane)
 * 
 * CTX-04 compliance: This is the ONLY source that can produce "grant" atoms.
 * The atom factory must be configured with "grants-store" in trustedOrigins.
 */
export function createGrantsAdapter(opts: GrantsAdapterOptions): ContextSource {
  return {
    id: "grants-store",
    mandatory: true, // Grants are mandatory for authorization
    allowedKinds: ["grant"], // Can ONLY produce grant atoms
    
    async collect(decision: Decision): Promise<ContextAtom[]> {
      const deviceId = opts.deviceId ?? "local";
      const grants = opts.grants.list(deviceId);
      
      return grants.map(g => ({
        id: "grant-" + g.deviceId + "-" + g.tool,
        layer: 0, // Grants are mandatory (Layer 0)
        kind: "grant" as ContextKind, // PRIVILEGED kind
        payload: JSON.stringify({
          deviceId: g.deviceId,
          tool: g.tool,
          createdAt: new Date(g.createdAt).toISOString(),
          lastUsedAt: g.lastUsedAt ? new Date(g.lastUsedAt).toISOString() : undefined,
        }),
        temporal: {
          createdAt: new Date(g.createdAt).toISOString(),
          // Grants don't expire by default, but could have optional expiry
        },
        origin: "grants-store", // Trusted origin for grant atoms
      }));
    },
  };
}

// ============================================================================
// Adapter 4: Device Environment -> ContextSource
// ============================================================================

export interface DeviceEnvironmentAdapterOptions {
  devices: () => Array<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>;
  host: () => { platform: string; arch: string; hostname: string };
}

/**
 * Adapts device environment info to a ContextSource.
 * 
 * Environment atoms are Layer 1 (mission context) — they describe the operational environment.
 * Origin: "device-environment" (trusted, read-only)
 * Allowed kinds: ["observation"]
 */
export function createDeviceEnvironmentAdapter(opts: DeviceEnvironmentAdapterOptions): ContextSource {
  return {
    id: "device-environment",
    mandatory: false,
    allowedKinds: ["observation"],
    
    async collect(decision: Decision): Promise<ContextAtom[]> {
      const atoms: ContextAtom[] = [];
      
      // Host info
      try {
        const h = opts.host();
        atoms.push({
          id: "env-host",
          layer: 1,
          kind: "observation",
          payload: JSON.stringify({
            platform: h.platform,
            arch: h.arch,
            hostname: h.hostname,
          }),
          temporal: {
            createdAt: new Date().toISOString(),
          },
          origin: "device-environment",
        });
      } catch {
        // Host info unavailable
      }
      
      // Connected devices
      try {
        const devs = opts.devices().filter(d => d.status !== "offline");
        for (const d of devs) {
          atoms.push({
            id: "env-device-" + d.id,
            layer: 1,
            kind: "observation",
            payload: JSON.stringify({
              id: d.id,
              name: d.name,
              kind: d.kind,
              capabilities: d.capabilities ?? [],
              meta: d.meta ?? {},
            }),
            temporal: {
              createdAt: new Date().toISOString(),
            },
            origin: "device-environment",
          });
        }
      } catch {
        // Devices unavailable
      }
      
      return atoms;
    },
  };
}

// ============================================================================
// Composite Adapter: All Data Plane sources
// ============================================================================

export interface DataPlaneAdapterOptions {
  sessions: SessionsStore;
  sessionId: string;
  memory: MemoryStore;
  grants: GrantsStore;
  devices: () => Array<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>;
  host: () => { platform: string; arch: string; hostname: string };
}

/**
 * Creates all adapters for the existing O-Harness Data Plane.
 * 
 * Returns:
 * - sources: ContextSource[] for the compiler
 * - memory: MemoryPort for the compiler
 * - trustedOrigins: string[] for the atom factory
 */
export function createDataPlaneAdapters(opts: DataPlaneAdapterOptions) {
  const sources: ContextSource[] = [
    createSessionHistoryAdapter({
      sessions: opts.sessions,
      sessionId: opts.sessionId,
      maxEntries: 20,
      includeSummary: true,
    }),
    createGrantsAdapter({
      grants: opts.grants,
      deviceId: "local", // Default to local device
    }),
    createDeviceEnvironmentAdapter({
      devices: opts.devices,
      host: opts.host,
    }),
  ];
  
  const memory = createMemoryAdapter(opts.memory);
  
  // Trusted origins for atom factory:
  // - "grants-store" can produce grant atoms (Layer 0, privileged)
  // - "session-history", "memory-store", "device-environment" cannot produce privileged atoms
  const trustedOrigins = ["grants-store"];
  
  return { sources, memory, trustedOrigins };
}
