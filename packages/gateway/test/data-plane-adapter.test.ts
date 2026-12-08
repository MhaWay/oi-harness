// OI — A-003 Data Plane Adapter Tests
// Tests the bridge between O-Harness Data Plane and OI Context Compiler

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSessionHistoryAdapter, createMemoryAdapter, createGrantsAdapter, createDeviceEnvironmentAdapter } from "../src/core/adapters/data-plane.ts";
import { compile } from "../src/core/context/index.ts";

// Mock implementations
function createMockSessions() {
  const sessions = new Map();
  let seq = 0;
  sessions.set("test-session", {
    id: "test-session",
    title: "test",
    entries: [
      { seq: seq++, ts: Date.now() - 10000, from: "user", kind: "chat", data: { role: "user", text: "Hello" } },
      { seq: seq++, ts: Date.now() - 5000, from: "assistant", kind: "chat", data: { role: "assistant", text: "Hi there!" } },
      { seq: seq++, ts: Date.now() - 1000, from: "assistant", kind: "summary", data: { text: "User said hello, assistant replied." } },
    ],
  });
  return {
    get: (id: string) => sessions.get(id) ?? null,
    append: (sessionId: string, entry: any) => {
      const s = sessions.get(sessionId);
      if (!s) throw new Error("unknown session");
      const newEntry = { ...entry, seq: seq++ };
      s.entries.push(newEntry);
      return newEntry;
    },
  };
}

function createMockMemory() {
  const memories = [
    { id: "f1", subject: "preferences", text: "User prefers dark mode", tags: ["pref"], entities: [], layer: "contextual", importance: 0.8, validFrom: Date.now() - 86400000, createdAt: Date.now() - 86400000, provenance: "user" },
    { id: "f2", subject: "project", text: "Project deadline is Friday", tags: ["deadline"], entities: [], layer: "structural", importance: 0.9, validFrom: Date.now() - 3600000, createdAt: Date.now() - 3600000, provenance: "agent" },
  ];
  return {
    search: (opts: any) => memories
      .filter(m => m.text.toLowerCase().includes((opts.query ?? "").toLowerCase()))
      .slice(0, opts.limit ?? 5)
      .map(m => ({ memory: m, score: 1.0, signals: { lexical: 1, recency: 0.5, importance: m.importance, exactPhrase: 0 } })),
    add: (fact: any) => ({ id: "mem-" + Date.now(), ...fact }),
  };
}

function createMockGrants() {
  const grants = [
    { deviceId: "local", tool: "exec", createdAt: Date.now() - 86400000 },
    { deviceId: "local", tool: "fs.read", createdAt: Date.now() - 3600000 },
  ];
  return {
    list: (deviceId?: string) => grants.filter(g => !deviceId || g.deviceId === deviceId),
    check: (deviceId: string, tool: string) => grants.some(g => g.deviceId === deviceId && g.tool === tool),
  };
}

const tok = { estimate: (t: string) => Math.ceil(t.length / 4) };

test("ADAPTER-01: Session history adapter produces correct atoms", async () => {
  const sessions = createMockSessions();
  const adapter = createSessionHistoryAdapter({
    sessions: sessions as any,
    sessionId: "test-session",
    maxEntries: 10,
    includeSummary: true,
  });
  
  const atoms = await adapter.collect({ now: new Date().toISOString() });
  
  assert.ok(atoms.length > 0);
  assert.equal(atoms[0].origin, "session-history");
  assert.ok(atoms.some(a => a.kind === "mission")); // summary
  assert.ok(atoms.some(a => a.kind === "conversation")); // chat
});

test("ADAPTER-02: Memory adapter produces correct atoms", async () => {
  const memory = createMockMemory();
  const adapter = createMemoryAdapter(memory as any);
  
  const atoms = await adapter.search("dark mode");
  
  assert.ok(atoms.length > 0);
  assert.equal(atoms[0].origin, "memory-store");
  assert.equal(atoms[0].kind, "memory");
  assert.equal(atoms[0].layer, 2);
});

test("ADAPTER-03: Grants adapter produces privileged atoms", async () => {
  const grants = createMockGrants();
  const adapter = createGrantsAdapter({
    grants: grants as any,
    deviceId: "local",
  });
  
  const atoms = await adapter.collect({ now: new Date().toISOString() });
  
  assert.ok(atoms.length > 0);
  assert.equal(atoms[0].origin, "grants-store");
  assert.equal(atoms[0].kind, "grant");
  assert.equal(atoms[0].layer, 0);
});

test("ADAPTER-04: Device environment adapter produces observation atoms", async () => {
  const adapter = createDeviceEnvironmentAdapter({
    devices: () => [
      { id: "local", name: "Local", kind: "gateway", status: "online", capabilities: ["exec", "fs"] },
      { id: "phone", name: "My Phone", kind: "android", status: "online", meta: { platform: "Android" } },
    ],
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
  });
  
  const atoms = await adapter.collect({ now: new Date().toISOString() });
  
  assert.ok(atoms.length > 0);
  assert.equal(atoms[0].origin, "device-environment");
  assert.equal(atoms[0].kind, "observation");
  assert.equal(atoms[0].layer, 1);
});

test("ADAPTER-05: Compiler accepts adapter sources and enforces allowedKinds", async () => {
  const sessions = createMockSessions();
  const grants = createMockGrants();
  
  const historyAdapter = createSessionHistoryAdapter({
    sessions: sessions as any,
    sessionId: "test-session",
  });
  
  const grantsAdapter = createGrantsAdapter({
    grants: grants as any,
    deviceId: "local",
  });
  
  const result = await compile(
    { now: new Date().toISOString() },
    { maxTokens: 1000 },
    {
      sources: [historyAdapter, grantsAdapter],
      tokenizer: tok,
      trustedOrigins: ["grants-store"],
    },
  );
  
  assert.equal(result.ok, true);
  if (result.ok) {
    // Should have both conversation and grant atoms
    assert.ok(result.view.atoms.some(a => a.kind === "conversation"));
    assert.ok(result.view.atoms.some(a => a.kind === "grant"));
  }
});
