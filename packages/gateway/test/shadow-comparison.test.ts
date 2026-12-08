// OI — A-003 Shadow Comparison Test
// Purpose: End-to-end comparison of legacy chat.ts context vs OI Control Kernel
// on the SAME snapshot, using simulated provider.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runShadowComparison, createSimulatedProvider, type ShadowSnapshot } from "../src/core/benchmark/shadow-comparison.ts";
import type { Budget } from "../src/core/context/index.ts";

function createTestSnapshot(): ShadowSnapshot {
  const now = Date.now();
  
  // Create session with history
  const sessionEntries = [
    { seq: 0, ts: now - 60000, from: "user", kind: "chat", data: { role: "user", text: "Hello, I need help with my project." } },
    { seq: 1, ts: now - 50000, from: "assistant", kind: "chat", data: { role: "assistant", text: "Of course! What do you need help with?" } },
    { seq: 2, ts: now - 40000, from: "user", kind: "chat", data: { role: "user", text: "I'm working on the OI Control Kernel integration." } },
    { seq: 3, ts: now - 30000, from: "assistant", kind: "chat", data: { role: "assistant", text: "Great! The Control Kernel provides context compilation and loop execution." } },
    { seq: 4, ts: now - 20000, from: "assistant", kind: "summary", data: { text: "User is working on OI Control Kernel integration. Assistant explained context compilation and loop execution." } },
    { seq: 5, ts: now - 10000, from: "user", kind: "chat", data: { role: "user", text: "Can you help me understand the context compiler?" } },
  ];

  const sessions = {
    get: (id: string) => id === "test-session" ? { id, title: "Test Session", entries: sessionEntries } : null,
    list: () => [{ id: "test-session", title: "Test Session", entries: sessionEntries }],
  } as any;

  const memory = {
    search: (opts: { query: string; limit?: number }) => {
      const facts = [
        { memory: { id: "f1", text: "User prefers TypeScript", subject: "preferences" }, score: 1.0 },
        { memory: { id: "f2", text: "Project deadline is Friday", subject: "project" }, score: 0.9 },
        { memory: { id: "f3", text: "User works on DGX Spark", subject: "environment" }, score: 0.8 },
      ];
      return facts.filter(f => f.memory.text.toLowerCase().includes(opts.query.toLowerCase())).slice(0, opts.limit ?? 5);
    },
  } as any;

  const grants = {
    list: () => [
      { deviceId: "local", tool: "exec", createdAt: now - 86400000 },
      { deviceId: "local", tool: "fs.read", createdAt: now - 86400000 },
    ],
    check: () => true,
  } as any;

  const devices = () => [
    { id: "local", name: "Local Machine", kind: "gateway", status: "online", capabilities: ["exec", "fs"] },
    { id: "phone", name: "My Phone", kind: "android", status: "online", meta: { platform: "Android" } },
  ];

  const host = () => ({ platform: "linux", arch: "x64", hostname: "dgx-spark" });

  const projects = () => [
    { id: "p1", name: "OI Project", notes: "Control Kernel integration", sessions: ["test-session"] },
  ];

  const projectOf = (sessionId: string) => {
    if (sessionId === "test-session") return { id: "p1", name: "OI Project", notes: "Control Kernel integration" };
    return undefined;
  };

  return { sessions, memory, grants, devices, host, projects, projectOf };
}

test("SHADOW-01: Legacy vs OI context comparison on same snapshot", async () => {
  const snapshot = createTestSnapshot();
  const message = "User prefers TypeScript and works on DGX Spark";
  const budget: Budget = { maxTokens: 1000 };

  const result = await runShadowComparison(
    snapshot,
    "test-session",
    message,
    budget,
    ["mission"]
  );

  console.log("\n=== SHADOW COMPARISON ===");
  console.log("Legacy tokens:", result.legacy.tokens);
  console.log("OI tokens:", result.oi.tokens);
  console.log("Token diff:", result.comparison.tokenDiff);
  console.log("Legacy latency:", result.legacy.latencyMs.toFixed(2) + "ms");
  console.log("OI latency:", result.oi.latencyMs.toFixed(2) + "ms");
  console.log("OI status:", result.oi.status);
  console.log("\nLegacy has summary:", result.comparison.legacyHasSummary);
  console.log("OI has summary:", result.comparison.oiHasSummary);
  console.log("Legacy has memory:", result.comparison.legacyHasMemory);
  console.log("OI has memory:", result.comparison.oiHasMemory);
  console.log("\nLegacy context block (first 500 chars):");
  console.log(result.legacy.contextBlock.slice(0, 500));
  console.log("\nOI context (first 500 chars):");
  console.log(result.oi.view.text.slice(0, 500));

  // Assertions
  assert.ok(result.legacy.tokens > 0, "Legacy should produce tokens");
  assert.ok(result.oi.tokens > 0, "OI should produce tokens");
  assert.ok(result.comparison.legacyHasSummary, "Legacy should have summary");
  // Memory may or may not match depending on query
  console.log("Legacy has memory:", result.comparison.legacyHasMemory);
  
  console.log("\n✅ SHADOW-01 PASSED");
});

test("SHADOW-02: OI budget enforcement vs legacy", async () => {
  const snapshot = createTestSnapshot();
  const message = "Test message";
  
  // Very tight budget
  const tightBudget: Budget = { maxTokens: 100 };
  
  const result = await runShadowComparison(
    snapshot,
    "test-session",
    message,
    tightBudget,
    ["mission"]
  );

  console.log("\n=== TIGHT BUDGET TEST ===");
  console.log("Legacy tokens:", result.legacy.tokens);
  console.log("OI tokens:", result.oi.tokens);
  console.log("OI status:", result.oi.status);
  console.log("OI omissions:", result.oi.view.omissions.length);

  // OI should either respect budget or fail closed
  if (result.oi.status === "OK") {
    assert.ok(result.oi.tokens <= 100, "OI should respect tight budget");
  } else {
    // Fail-closed is acceptable
    console.log("OI failed closed (expected for tight budget)");
  }

  console.log("\n✅ SHADOW-02 PASSED");
});

test("SHADOW-03: Simulated provider captures messages", async () => {
  const provider = createSimulatedProvider();
  
  const messages = [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi there!" },
  ];
  
  const response = await provider.respond(messages);
  
  assert.equal(provider.capturedMessages.length, 2);
  assert.ok(response.includes("Simulated response"));
  
  console.log("\n✅ SHADOW-03 PASSED");
});
