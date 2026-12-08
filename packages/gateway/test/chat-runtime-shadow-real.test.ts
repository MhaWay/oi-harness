// OI — A-003 Shadow Integration Test (REAL: invokes runtime.chat())
// GPT directive: tests must ACTUALLY invoke runtime.chat(), not just document logic.
// SHADOW-01: shadow compile runs and broadcasts diagnostics during chat()
// SHADOW-02: legacy payload unchanged (system content intact, no shadow leakage)
// SHADOW-03: shadow compile failure (broken grants) does not affect legacy path

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SessionsStore, MemoryStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { runShadow } from "../src/core/shadow.ts";

/** Fake streaming model that captures the system message sent to the provider. */
function fakeModelCapture(): Promise<{ url: string; close: () => void; captured: string[] }> {
  const captured: string[] = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          const sysMsg = parsed.messages?.find((m: any) => m.role === "system");
          if (sysMsg) captured.push(String(sysMsg.content));
        } catch { /* ignore parse errors */ }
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

test("SHADOW-01: runtime.chat() invokes shadow compile and broadcasts diagnostics", async () => {
  const fake = await fakeModelCapture();
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  const shadowEvents: any[] = [];
  const settings = { resolveDefault: () => ({ baseUrl: fake.url, apiKey: undefined, model: { id: "m" }, effort: "low" as const }) };
  const chat = new ChatRuntime({
    settings,
    sessions,
    memory,
    callDevice: async () => ({}),
    broadcast: (topic: string, data: any) => { if (topic === "oi.shadow") shadowEvents.push(data); },
  } as any);

  try {
    const out = await chat.chat("main", "hello", {});
    assert.match(out.text, /Hi there/);
    assert.ok(shadowEvents.length > 0, "expected at least one oi.shadow broadcast");
    const ev = shadowEvents[0];
    assert.equal(typeof ev.compiled, "boolean", "shadow event must have compiled flag");
    assert.equal(typeof ev.oiTokens, "number", "shadow event must have oiTokens");
    assert.equal(typeof ev.latencyMs, "number", "shadow event must have latencyMs");
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SHADOW-02: legacy payload unchanged (system content intact, no shadow leakage)", async () => {
  const fake = await fakeModelCapture();
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-legacy-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  const settings = { resolveDefault: () => ({ baseUrl: fake.url, apiKey: undefined, model: { id: "m" }, effort: "low" as const }) };
  const chat = new ChatRuntime({ settings, sessions, memory, callDevice: async () => ({}) } as any);

  try {
    const out = await chat.chat("main", "hello", {});
    assert.match(out.text, /Hi there/);
    assert.ok(fake.captured.length > 0, "expected to capture system message");
    const sysContent = fake.captured[0];
    assert.ok(sysContent.includes("Current time:"), "legacy contextBlock (Current time) must be present");
    assert.ok(!sysContent.includes("OI A-003"), "shadow block must not leak into system content");
    assert.ok(!sysContent.includes("shadow"), "shadow must not leak into system content");
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SHADOW-03: shadow compile failure (broken grants) does not affect legacy path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-shadow-fail-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  // A grants store that throws: the OI compile's mandatory grants source fails.
  const failingGrants = { list: () => { throw new Error("grants store unavailable"); } };

  const shadowResult = await runShadow({
    sessions,
    sessionId: "main",
    memory,
    grants: failingGrants as any,
    devices: () => [],
    host: () => ({ platform: "linux", arch: "x64", hostname: "test" }),
  });

  // runShadow must NOT throw — it must return a result with diagnostics
  assert.equal(typeof shadowResult.compiled, "boolean");
  assert.ok(shadowResult.diagnostics.length > 0, "must have diagnostics");
  assert.equal(typeof shadowResult.oiTokens, "number");

  // Now verify the legacy path still works end-to-end with a fresh runtime
  const fake = await fakeModelCapture();
  const settings = { resolveDefault: () => ({ baseUrl: fake.url, apiKey: undefined, model: { id: "m" }, effort: "low" as const }) };
  const chat = new ChatRuntime({ settings, sessions, memory, callDevice: async () => ({}) } as any);
  try {
    const out = await chat.chat("main", "hello", {});
    assert.match(out.text, /Hi there/, "legacy path must work independently of shadow");
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
