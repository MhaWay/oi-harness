// OI — A-003 Shadow Comparison: Legacy vs OI End-to-End
// Purpose: Compare actual context output from legacy chat.ts vs OI Control Kernel
// on the SAME snapshot, using a real (simulated) provider.

import { performance } from "node:perf_hooks";
import { compile, type Decision, type Budget, type ContextView } from "../context/index.ts";
// AUTH-F06: legacy and OI are compared on the SAME observed snapshot — one
// atomic acquisition (core/shadow.ts buildShadowSnapshot), consumed by BOTH
// sides. Neither path re-reads the live stores, so a mid-comparison mutation
// cannot desynchronize the comparison. Live authority revalidation before
// dispatch REMAINS DISTINCT: it consults the live grants store via the
// dispatch gate (chat.ts), never this snapshot.
import { buildShadowSnapshot, snapshotSources, snapshotMemoryPort, type ShadowSnapshot as ObservedSnapshot } from "../shadow.ts";
import type { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";

export interface ShadowSnapshot {
  sessions: SessionsStore;
  memory: MemoryStore;
  grants: GrantsStore;
  devices: () => any[];
  host: () => any;
  projects?: () => any[];
  projectOf?: (sessionId: string) => any;
}

export interface ShadowResult {
  legacy: {
    contextBlock: string;
    envBlock: string;
    tokens: number;
    latencyMs: number;
  };
  oi: {
    view: ContextView;
    tokens: number;
    latencyMs: number;
    status: string;
  };
  comparison: {
    legacyTokens: number;
    oiTokens: number;
    tokenDiff: number;
    legacyHasSummary: boolean;
    oiHasSummary: boolean;
    legacyHasMemory: boolean;
    oiHasMemory: boolean;
  };
}

export interface SimulatedProvider {
  capturedMessages: Array<{ role: string; content: string }>;
  respond: (messages: Array<{ role: string; content: string }>) => Promise<string>;
}

export function createSimulatedProvider(): SimulatedProvider {
  return {
    capturedMessages: [],
    async respond(messages) {
      this.capturedMessages.push(...messages);
      return "Simulated response: " + messages.length + " messages captured";
    },
  };
}

// AUTH-F06: the LEGACY side of the comparison reads the SAME observed
// (frozen, single-acquisition) snapshot as the OI side. It replicates the
// legacy chat.ts tail logic, but over observed inputs — no live-store reads.
function buildLegacyContext(observed: ObservedSnapshot, sessionId: string): {
  contextBlock: string;
  envBlock: string;
} {
  const entries = observed.sessionEntries;

  // Replicate chat.ts verbatim tail logic (over OBSERVED entries)
  const ls = [...entries].reverse().find((e: any) => e.kind === "summary");
  const summaryText = ls ? String((ls.data as any)?.text ?? "") : "";
  void entries.filter((e: any) => e.kind === "chat" && e.data && (e as any).seq > (ls?.seq ?? -1));

  // Memory hits were captured AT ACQUISITION TIME by the snapshot (limit 6).
  const memLine = observed.memoryHits.length
    ? observed.memoryHits.map((h) => "- " + String(h.text ?? "")).join("\n")
    : "";

  const contextBlock = (summaryText ? "SUMMARY OF EARLIER TURNS:\n" + summaryText + "\n\n" : "") +
    (memLine ? "CONTEXT (durable user memory):\n" + memLine + "\n\n" : "") +
    "Current time: " + observed.acquiredAt;

  // Build environment block from the observed snapshot
  const envLines: string[] = [];
  const h = observed.host;
  if (h && h.hostname) {
    envLines.push("Gateway host: " + h.hostname + " (" + h.platform + "/" + h.arch + ").");
  }
  const devs = observed.devices.filter((d: any) => d.status !== "offline");
  if (devs.length) {
    envLines.push("Connected devices:");
    for (const d of devs) {
      envLines.push("- " + d.id + " (name: " + d.name + ")");
    }
  }

  return { contextBlock, envBlock: envLines.join("\n") };
}

// Run shadow comparison
export async function runShadowComparison(
  snapshot: ShadowSnapshot,
  sessionId: string,
  message: string,
  budget: Budget,
  requiredKinds: string[] = []
): Promise<ShadowResult> {
  const tokenizer = { estimate: (t: string) => Math.ceil(t.length / 4) };

  // AUTH-F06 (single atomic acquisition): ONE observed snapshot feeds BOTH
  // sides. buildShadowSnapshot reads each store exactly once and deep-freezes
  // the result, so the comparison cannot observe divergent input states.
  const observed = buildShadowSnapshot({
    sessions: snapshot.sessions,
    sessionId,
    memory: snapshot.memory,
    grants: snapshot.grants,
    devices: snapshot.devices,
    host: snapshot.host,
    memoryQuery: message,
  });

  // 1. Legacy path (over the OBSERVED snapshot)
  const legacyStart = performance.now();
  const legacy = buildLegacyContext(observed, sessionId);
  const legacyTokens = tokenizer.estimate(legacy.contextBlock + legacy.envBlock);
  const legacyLatencyMs = performance.now() - legacyStart;

  // 2. OI path (SAME observed snapshot, snapshot-based sources)
  const decision: Decision = {
    missionId: "shadow-comparison",
    now: observed.acquiredAt,
    requiredKinds: requiredKinds as any,
  };

  const oiStart = performance.now();
  const oiResult = await compile(decision, budget, {
    sources: snapshotSources(observed),
    memory: snapshotMemoryPort(observed),
    tokenizer,
  });
  const oiLatencyMs = performance.now() - oiStart;

  const oiTokens = oiResult.ok ? oiResult.view.tokensUsed : 0;

  // 3. Comparison
  const legacyHasSummary = legacy.contextBlock.includes("SUMMARY OF EARLIER TURNS");
  const oiHasSummary = oiResult.ok && oiResult.view.atoms.some(a => a.kind === "mission" && a.payload.includes("SUMMARY"));
  const legacyHasMemory = legacy.contextBlock.includes("CONTEXT (durable user memory)");
  const oiHasMemory = oiResult.ok && oiResult.view.atoms.some(a => a.kind === "memory");

  return {
    legacy: {
      contextBlock: legacy.contextBlock,
      envBlock: legacy.envBlock,
      tokens: legacyTokens,
      latencyMs: legacyLatencyMs,
    },
    oi: {
      view: oiResult.ok ? oiResult.view : { atoms: [], text: "", tokensUsed: 0, omissions: [], warnings: [], degraded: false, snapshotId: "" },
      tokens: oiTokens,
      latencyMs: oiLatencyMs,
      status: oiResult.ok ? "OK" : oiResult.status,
    },
    comparison: {
      legacyTokens,
      oiTokens,
      tokenDiff: legacyTokens - oiTokens,
      legacyHasSummary,
      oiHasSummary,
      legacyHasMemory,
      oiHasMemory,
    },
  };
}
