// OI — A-003 Shadow Comparison: Legacy vs OI End-to-End
// Purpose: Compare actual context output from legacy chat.ts vs OI Control Kernel
// on the SAME snapshot, using a real (simulated) provider.

import { performance } from "node:perf_hooks";
import { compile, type Decision, type Budget, type ContextView } from "../context/index.ts";
import { createDataPlaneAdapters } from "../adapters/data-plane.ts";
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

// Extract context building from legacy chat.ts (replicating the logic)
function buildLegacyContext(snapshot: ShadowSnapshot, sessionId: string, message: string): {
  contextBlock: string;
  envBlock: string;
} {
  const session = snapshot.sessions.get(sessionId);
  if (!session) {
    return { contextBlock: "", envBlock: "" };
  }

  // Replicate chat.ts verbatim tail logic
  const chatEntries = session.entries.filter((e: any) => e.kind === "chat" && e.data?.role);
  const ls = [...session.entries].reverse().find((e: any) => e.kind === "summary");
  let summaryText = ls ? String(ls.data?.text ?? "") : "";
  let verbatim = chatEntries.filter((e: any) => e.seq > (ls?.seq ?? -1));

  // Build context block
  let memLine = "";
  try {
    const hits = snapshot.memory.search({ query: message, limit: 6 });
    if (hits.length) {
      memLine = hits.map((h: any) => "- " + String(h.memory?.text ?? h.text)).join("\n");
    }
  } catch { /* memory optional */ }

  const contextBlock = (summaryText ? "SUMMARY OF EARLIER TURNS:\n" + summaryText + "\n\n" : "") +
    (memLine ? "CONTEXT (durable user memory):\n" + memLine + "\n\n" : "") +
    "Current time: " + new Date().toISOString();

  // Build environment block
  const envLines: string[] = [];
  try {
    const h = snapshot.host();
    if (h) {
      envLines.push("Gateway host: " + h.hostname + " (" + h.platform + "/" + h.arch + ").");
    }
  } catch { /* host unknown */ }

  try {
    const devs = snapshot.devices().filter((d: any) => d.status !== "offline");
    if (devs.length) {
      envLines.push("Connected devices:");
      for (const d of devs) {
        envLines.push("- " + d.id + " (name: " + d.name + ")");
      }
    }
  } catch { /* devices optional */ }

  const myProject = snapshot.projectOf?.(sessionId);
  if (myProject) {
    envLines.push("Project: " + myProject.name + (myProject.notes ? " — " + myProject.notes : ""));
  }

  const envBlock = envLines.join("\n");

  return { contextBlock, envBlock };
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

  // 1. Legacy path
  const legacyStart = performance.now();
  const legacy = buildLegacyContext(snapshot, sessionId, message);
  const legacyTokens = tokenizer.estimate(legacy.contextBlock + legacy.envBlock);
  const legacyLatencyMs = performance.now() - legacyStart;

  // 2. OI path
  const adapters = createDataPlaneAdapters({
    sessions: snapshot.sessions,
    sessionId,
    memory: snapshot.memory,
    grants: snapshot.grants,
    devices: snapshot.devices,
    host: snapshot.host,
    projects: snapshot.projects,
    projectOf: snapshot.projectOf,
  });

  const decision: Decision = {
    now: new Date().toISOString(),
    requiredKinds: requiredKinds as any,
  };

  const oiStart = performance.now();
  const oiResult = await compile(decision, budget, {
    sources: adapters.sources,
    memory: adapters.memory,
    tokenizer,
    trustedOrigins: adapters.trustedOrigins,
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
