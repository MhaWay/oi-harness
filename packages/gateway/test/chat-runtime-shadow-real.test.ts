// OI — A-004 Step 01: Shadow Integration Tests (REAL: invoke runtime.chat())
// S01: explicit ContextMode selector. S02: broadcast isolation. S03: immutable snapshot.
// S05: grants unavailable != empty permissions. Bounds: time budget + concurrency.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SessionsStore, MemoryStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { buildShadowSnapshot, runShadow } from "../src/core/shadow.ts";

/** Fake streaming model that captures the system message sent to the provider. */
function fakeModelCapture(): Promise<{ url: string; close: () => void; captured: string[] }> {
  const captured: string[] = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: any) => { body += chunk; });
      req.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          const sysMsg = parsed.messages?.find((m: any) => m.role === "system");
          if (sysMsg) captured.push(String(sysMsg.content));
        } catch { /* ignore */ }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":" there"}}]}\n\n');
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as any).port + "/v1";
      resolve({ url, close: () => srv.close(), captured });
    });
  });
}

function mkSettings(url: string) {
  return { resolveDefault: () => ({ baseUrl: url, apiKey: undefined, model: { id: "m" }, effort: "low" as const }) };
}

test("SHADOW-01: contextMode shadow -> runtime.chat() broadcasts diagnostics", async () => {
  const fake = await fakeModelCapture();
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  const shadowEvents: any[] = [];
  const chat = new ChatRuntime({
    settings: mkSettings(fake.url),
    sessions,
    memory,
    callDevice: async () => ({}),
    contextMode: "shadow",
    broadcast: (topic: string, data: any) => { if (topic === "oi.shadow") shadowEvents.push(data); },
  } as any);

  try {
    const out = await chat.chat("main", "hello", {});
    assert.match(out.text, /Hi there/);
    assert.ok(shadowEvents.length > 0, "expected oi.shadow broadcasts");
    const ev = shadowEvents[0];
    assert.equal(ev.mode, "shadow", "diagnostic must carry the mode");
    assert.equal(typeof ev.compiled, "boolean");
    assert.equal(typeof ev.oiTokens, "number");
    assert.equal(typeof ev.latencyMs, "number");
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SHADOW-01b: contextMode legacy (default) -> NO shadow activity", async () => {
  const fake = await fakeModelCapture();
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-legacy-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  const shadowEvents: any[] = [];
  const chat = new ChatRuntime({
    settings: mkSettings(fake.url),
    sessions,
    memory,
    callDevice: async () => ({}),
    // contextMode omitted -> default "legacy"
    broadcast: (topic: string, data: any) => { if (topic === "oi.shadow") shadowEvents.push(data); },
  } as any);

  try {
    const out = await chat.chat("main", "hello", {});
    assert.match(out.text, /Hi there/);
    assert.equal(shadowEvents.length, 0, "legacy mode must produce NO shadow activity");
    assert.ok(fake.captured.length > 0);
    assert.ok(fake.captured[0].includes("Current time:"), "legacy contextBlock intact");
    assert.ok(!fake.captured[0].includes("shadow"), "no shadow leakage");
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SHADOW-03: grants unavailable (S05) -> compile fails closed, legacy unaffected", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-fail-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  const snapshot = buildShadowSnapshot({ sessions, sessionId: "main", memory, memoryQuery: "hello" });
  const shadowResult = await runShadow({ snapshot, grantsAvailable: false });

  // Mandatory grants source unavailable -> compile fails closed (no throw)
  assert.equal(shadowResult.compiled, false);
  assert.equal(shadowResult.authorityAvailable, false);
  assert.ok(shadowResult.diagnostics.length > 0, "must have diagnostics");

  // Legacy path still works end-to-end
  const fake = await fakeModelCapture();
  const chat = new ChatRuntime({ settings: mkSettings(fake.url), sessions, memory, callDevice: async () => ({}) } as any);
  try {
    const out = await chat.chat("main", "hello", {});
    assert.match(out.text, /Hi there/, "legacy path independent of shadow");
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SHADOW-04: grants available but empty -> compile succeeds with zero grant atoms", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-empty-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const { GrantsStore } = await import("@o-harness/core");
  const grants = new GrantsStore(dir); // wired but empty = genuinely empty permissions (S05)

  const snapshot = buildShadowSnapshot({ sessions, sessionId: "main", memory, grants, memoryQuery: "hello" });
  // Authority available with zero grants = genuinely empty permissions
  assert.equal(snapshot.authority.status, "available");
  const shadowResult = await runShadow({ snapshot });

  assert.equal(shadowResult.compiled, true, "empty permissions must NOT fail the compile");
  assert.equal(shadowResult.authorityAvailable, true);
  // Zero grant atoms but compile succeeds
  const grantAtoms = shadowResult.view?.atoms.filter((a: any) => a.kind === "grant") ?? [];
  assert.equal(grantAtoms.length, 0);

  rmSync(dir, { recursive: true, force: true });
});

test("SHADOW-05: snapshot immutability (S03) — mutation attempts throw or no-op", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-immutable-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  const snapshot = buildShadowSnapshot({ sessions, sessionId: "main", memory, memoryQuery: "hello" });

  // Frozen arrays: push must throw in strict mode (ESM is strict)
  assert.throws(() => { (snapshot.sessionEntries as any).push({ seq: 99, kind: "chat", ts: 0, data: {} }); }, TypeError);
  assert.throws(() => { (snapshot.grants as any).push({ deviceId: "x", tool: "y", createdAt: "z" }); }, TypeError);

  // Mutating the session AFTER the snapshot must NOT change the snapshot
  sessions.append("main", { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "late message" } });
  assert.equal(snapshot.sessionEntries.some((e: any) => String((e.data as any)?.text ?? "").includes("late message")), false,
    "snapshot must not see post-acquisition mutations");

  rmSync(dir, { recursive: true, force: true });
});
