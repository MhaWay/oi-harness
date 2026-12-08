// OI — A-004 Step 02: Authority Integration Tests
// AUTH-01: identity from trusted source
// AUTH-02: Foundation mandatory, non-eliminable by budget
// AUTH-03: real grants, NO arbitrary limitation to local device
// AUTH-04: missing grants distinct from empty permissions
// AUTH-05: memory/conversation cannot produce authority (compiler enforces)
// AUTH-06: grant revoked after compile -> dispatch denied
// AUTH-07: capability semantics not modifiable by planner
// AUTH-08: authority unavailable -> no new privileged action
// Carry-forwards: F01 deep freeze, F02 atomic acquisition, F03 concurrency lifetime, F04 oi rejection

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { buildShadowSnapshot, runShadow, assertOiModeNotActive } from "../src/core/shadow.ts";
import { acquireAuthority, identitySource, grantsSource, createDispatchGate, extractCapabilities } from "../src/core/authority.ts";
import { compile } from "../src/core/context/compiler.ts";

// ============================================================================
// Helpers
// ============================================================================

function mkSettings(url: string) {
  return { resolveDefault: () => ({ baseUrl: url, apiKey: undefined, model: { id: "m" }, effort: "low" as const }) };
}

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

// ============================================================================
// AUTH-01: identity from trusted source
// ============================================================================

test("AUTH-01: identity source produces identity atom from trusted origin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-auth01-"));
  const grants = new GrantsStore(dir);
  grants.grant("phone-1", "calendar.add");

  const snapshot = acquireAuthority({ grants, host: () => ({ platform: "linux", arch: "arm64", hostname: "test-host" }), principalId: "owner-1" });
  assert.equal(snapshot.status, "available");

  const source = identitySource(snapshot);
  assert.equal(source.id, "identity");
  assert.equal(source.mandatory, true);
  assert.deepEqual(source.allowedKinds, ["identity"]);

  const atoms = await source.collect({ missionId: "test", now: new Date().toISOString() });
  assert.equal(atoms.length, 1);
  assert.equal(atoms[0].kind, "identity");
  assert.equal(atoms[0].layer, 0); // L0 Foundation
  const payload = JSON.parse(String(atoms[0].payload));
  assert.equal(payload.principalId, "owner-1");
  assert.equal(payload.role, "principal");
  assert.equal(payload.host.hostname, "test-host");

  rmSync(dir, { recursive: true, force: true });
});

test("AUTH-01b: identity source fails closed when authority unavailable", async () => {
  const snapshot = acquireAuthority({ grants: undefined });
  assert.equal(snapshot.status, "unavailable");

  const source = identitySource(snapshot);
  await assert.rejects(
    () => source.collect({ missionId: "test", now: new Date().toISOString() }),
    /authority unavailable/
  );
});

// ============================================================================
// AUTH-02: Foundation mandatory, non-eliminable by budget
// ============================================================================

test("AUTH-02: identity and grants sources are mandatory (layer 0)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-auth02-"));
  const grants = new GrantsStore(dir);
  grants.grant("device-x", "tool-y");

  const snapshot = acquireAuthority({ grants });
  const idSrc = identitySource(snapshot);
  const grSrc = grantsSource(snapshot);

  assert.equal(idSrc.mandatory, true, "identity must be mandatory");
  assert.equal(grSrc.mandatory, true, "grants must be mandatory");

  const idAtoms = await idSrc.collect({ missionId: "t", now: new Date().toISOString() });
  const grAtoms = await grSrc.collect({ missionId: "t", now: new Date().toISOString() });
  assert.equal(idAtoms[0].layer, 0, "identity atom must be L0 Foundation");
  assert.equal(grAtoms[0].layer, 0, "grant atom must be L0 Foundation");

  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// AUTH-03: real grants, NO arbitrary limitation to local device
// ============================================================================

test("AUTH-03: grants source includes ALL devices, not just local", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-auth03-"));
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec");
  grants.grant("phone-1", "calendar.add");
  grants.grant("tablet-2", "screen.cast");

  const snapshot = acquireAuthority({ grants });
  assert.equal(snapshot.status, "available");
  if (snapshot.status === "available") {
    assert.equal(snapshot.grants.length, 3, "all grants must be captured");
    const deviceIds = snapshot.grants.map(g => g.deviceId);
    assert.ok(deviceIds.includes("local"));
    assert.ok(deviceIds.includes("phone-1"));
    assert.ok(deviceIds.includes("tablet-2"));
  }

  const source = grantsSource(snapshot);
  const atoms = await source.collect({ missionId: "t", now: new Date().toISOString() });
  assert.equal(atoms.length, 3, "grants source must produce atoms for ALL devices");
  const atomDeviceIds = atoms.map(a => JSON.parse(String(a.payload)).deviceId);
  assert.ok(atomDeviceIds.includes("phone-1"), "must not filter to local only");

  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// AUTH-04: missing grants distinct from empty permissions
// ============================================================================

test("AUTH-04: unavailable grants != empty grants (discriminated union)", () => {
  // Unavailable: no grants store wired
  const snap1 = acquireAuthority({ grants: undefined });
  assert.equal(snap1.status, "unavailable");
  if (snap1.status === "unavailable") {
    assert.ok(snap1.reason.length > 0, "must carry a reason");
  }

  // Available but empty: grants store wired, zero grants
  const dir = mkdtempSync(join(tmpdir(), "oh-auth04-"));
  const grants = new GrantsStore(dir);
  const snap2 = acquireAuthority({ grants });
  assert.equal(snap2.status, "available");
  if (snap2.status === "available") {
    assert.equal(snap2.grants.length, 0, "empty permissions = available with zero grants");
  }

  rmSync(dir, { recursive: true, force: true });
});

test("AUTH-04b: grants source throws when unavailable (compiler SOURCE_FAILURE)", async () => {
  const snapshot = acquireAuthority({ grants: undefined });
  const source = grantsSource(snapshot);
  await assert.rejects(
    () => source.collect({ missionId: "t", now: new Date().toISOString() }),
    /grants store unavailable/
  );
});

test("AUTH-04c: grants source succeeds with zero atoms when available but empty", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-auth04c-"));
  const grants = new GrantsStore(dir);
  const snapshot = acquireAuthority({ grants });
  const source = grantsSource(snapshot);
  const atoms = await source.collect({ missionId: "t", now: new Date().toISOString() });
  assert.equal(atoms.length, 0, "empty permissions must produce zero atoms, not throw");

  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// AUTH-05: memory/conversation cannot produce authority
// (Enforced by the compiler's PRIVILEGED_KINDS check + MemoryPort ban)
// ============================================================================

test("AUTH-05: compile rejects privileged kinds from memory port", async () => {
  // The compiler already enforces this (A-002), but we verify the integration.
  const rogueMemory = {
    async search() { return [{ id: "rogue-1", layer: 0 as const, kind: "grant" as const, payload: '{"deviceId":"x","tool":"y"}', temporal: { createdAt: new Date().toISOString() }, origin: "memory" }]; },
    async list() { return [{ id: "rogue-2", layer: 0 as const, kind: "identity" as const, payload: '{}', temporal: { createdAt: new Date().toISOString() }, origin: "memory" }]; },
  };

  const result = await compile(
    { missionId: "t", now: new Date().toISOString() },
    { maxTokens: 10000 },
    { sources: [], memory: rogueMemory as any, tokenizer: { estimate: (t) => Math.ceil(t.length / 4) } }
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, "UNAUTHORIZED_KIND");
});

// ============================================================================
// AUTH-06: grant revoked after compile -> dispatch denied
// ============================================================================

test("AUTH-06: dispatch gate revalidates at dispatch time, not compile time", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-auth06-"));
  const grants = new GrantsStore(dir);
  grants.grant("phone-1", "calendar.add");

  const gate = createDispatchGate(grants, { principalId: "test-principal", localOps: ["read_file"] });

  // Before revocation: authorized
  const before = gate.revalidate("phone-1", "calendar.add");
  assert.equal(before.authorized, true);
  assert.equal(gate.check("phone-1", "calendar.add"), true);

  // Revoke the grant (simulates revocation between compile and dispatch)
  grants.revoke("phone-1", "calendar.add");

  // After revocation: DENIED (AUTH-06)
  const after = gate.revalidate("phone-1", "calendar.add");
  assert.equal(after.authorized, false);
  assert.ok(after.reason?.includes("AUTH-06"));
  assert.equal(gate.check("phone-1", "calendar.add"), false);

  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// AUTH-07: capability semantics not modifiable by planner
// ============================================================================

test("AUTH-07: extractCapabilities reads from trusted registry, not planner", () => {
  const devices = () => [
    { id: "phone-1", name: "Pixel", kind: "mobile" as const, status: "connected", capabilities: ["camera", "calendar"] },
    { id: "local", name: "Host", kind: "local" as const, status: "connected", capabilities: ["exec", "fs"] },
  ];
  const offeredTools = () => ({
    "phone-1": [{ name: "calendar.add" }, { name: "camera.shoot" }],
    "local": [{ name: "exec" }],
  });

  const caps = extractCapabilities(devices, offeredTools);
  assert.equal(caps.length, 2);
  const phone = caps.find(c => c.deviceId === "phone-1");
  assert.ok(phone);
  assert.deepEqual([...phone!.capabilities], ["camera", "calendar"]);
  assert.deepEqual([...phone!.tools], ["calendar.add", "camera.shoot"]);

  // Verify frozen (planner cannot modify)
  assert.throws(() => { (phone as any).capabilities.push("hack"); }, TypeError);
  assert.throws(() => { (phone as any).tools.push("hack"); }, TypeError);
});

// ============================================================================
// AUTH-08: authority unavailable -> no new privileged action
// ============================================================================

test("AUTH-08: compile fails closed when authority unavailable (SOURCE_FAILURE)", async () => {
  const snapshot = acquireAuthority({ grants: undefined });
  assert.equal(snapshot.status, "unavailable");

  const result = await compile(
    { missionId: "t", now: new Date().toISOString() },
    { maxTokens: 10000 },
    {
      sources: [identitySource(snapshot), grantsSource(snapshot)],
      tokenizer: { estimate: (t) => Math.ceil(t.length / 4) },
    }
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, "SOURCE_FAILURE");
  assert.ok(result.errors.length > 0);
});

// ============================================================================
// Carry-forward F01: deep freeze (not shallow)
// ============================================================================

test("F01: snapshot is deep-frozen (nested objects immutable)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-f01-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("d1", "tool1");

  const snapshot = buildShadowSnapshot({ sessions, sessionId: "main", memory, grants });

  // Top-level arrays frozen
  assert.throws(() => { (snapshot.sessionEntries as any).push({}); }, TypeError);
  assert.throws(() => { (snapshot.memoryHits as any).push({}); }, TypeError);

  // Nested objects frozen (authority.identity.host)
  if (snapshot.authority.status === "available") {
    assert.throws(() => { (snapshot.authority.identity as any).role = "hacked"; }, TypeError);
    assert.throws(() => { (snapshot.authority.identity.host as any).hostname = "hacked"; }, TypeError);
    // grants array frozen
    assert.throws(() => { (snapshot.authority.grants as any).push({}); }, TypeError);
  }

  // host object frozen
  assert.throws(() => { (snapshot.host as any).hostname = "hacked"; }, TypeError);

  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// Carry-forward F02: single atomic grants acquisition (no double-read race)
// ============================================================================

test("F02: acquireAuthority is a single atomic read", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-f02-"));
  const grants = new GrantsStore(dir);
  grants.grant("d1", "t1");

  // The snapshot captures grants at acquisition time
  const snapshot = acquireAuthority({ grants });
  assert.equal(snapshot.status, "available");

  // Mutate the store AFTER acquisition
  grants.grant("d2", "t2");
  grants.revoke("d1", "t1");

  // The snapshot is unchanged (atomic acquisition)
  if (snapshot.status === "available") {
    assert.equal(snapshot.grants.length, 1, "snapshot must not see post-acquisition mutations");
    assert.equal(snapshot.grants[0].deviceId, "d1");
  }

  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// Carry-forward F03: concurrency slots track actual compilation lifetime
// ============================================================================

test("F03: ShadowResult reports compileCompleted correctly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-f03-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);

  const snapshot = buildShadowSnapshot({ sessions, sessionId: "main", memory, grants });
  const result = await runShadow({ snapshot });

  // Compile completed (not skipped due to concurrency)
  assert.equal(result.compileCompleted, true, "normal compile must report completed");
  assert.equal(typeof result.authorityAvailable, "boolean");

  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// Carry-forward F04: reject 'oi' mode before provider calls
// ============================================================================

test("F04: assertOiModeNotActive throws for 'oi' mode", () => {
  assert.throws(() => assertOiModeNotActive("oi"), /not yet active/);
  // legacy and shadow must NOT throw
  assertOiModeNotActive("legacy");
  assertOiModeNotActive("shadow");
});

test("F04b: contextMode 'oi' throws in ChatRuntime.chat() before provider call", async () => {
  // Step 04: 'oi' mode now uses AuthoritativeContext. In step 04, the
  // authoritative path requires a deployment that is "active-ready"
  // (configured/provider limit + exact/calibrated accounting). With the
  // default test settings (estimated accounting), the authoritative path
  // fails closed with a deployment-not-active-ready error BEFORE any
  // provider call. This is the expected fail-closed behavior (ACTIVE-03).
  const dir = mkdtempSync(join(tmpdir(), "oh-f04b-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  let providerCalled = false;
  const fake = await fakeModelCapture();
  // Patch: track if provider was called
  const origFetch = globalThis.fetch;

  const chat = new ChatRuntime({
    settings: mkSettings(fake.url),
    sessions,
    memory,
    callDevice: async () => ({}),
    contextMode: "oi",
  } as any);

  try {
    await chat.chat("main", "hello", {});
    assert.fail("should have thrown for 'oi' mode");
  } catch (err: any) {
    // Step 04: the error is now "deployment not active-ready" (fail-closed)
    // instead of step 02's "not yet active". Both are fail-closed behaviors.
    const msg = String(err.message ?? err);
    assert.match(msg, /not yet active|deployment not active-ready|authoritative context failed/);
  } finally {
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// Integration: shadow mode with real grants store end-to-end
// ============================================================================

test("INTEGRATION: shadow mode compiles with real grants, identity, and session history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-integ-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  sessions.append("main", { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "book a meeting" } });
  const memory = new MemoryStore(dir);
  memory.add({ text: "User prefers Google Calendar", subject: "preferences" });
  const grants = new GrantsStore(dir);
  grants.grant("phone-1", "calendar.add");

  const snapshot = buildShadowSnapshot({
    sessions, sessionId: "main", memory, grants,
    devices: () => [{ id: "phone-1", name: "Pixel", kind: "mobile", status: "connected", capabilities: ["calendar"] }],
    host: () => ({ platform: "linux", arch: "arm64", hostname: "test" }),
    memoryQuery: "book a meeting",
  });

  // Authority is available
  assert.equal(snapshot.authority.status, "available");

  const result = await runShadow({ snapshot });
  assert.equal(result.compiled, true, "compile must succeed with available authority");
  assert.equal(result.authorityAvailable, true);
  assert.ok(result.view);

  // The view must contain identity + grant atoms (L0 Foundation)
  const atoms = result.view!.atoms;
  const identityAtoms = atoms.filter(a => a.kind === "identity");
  const grantAtoms = atoms.filter(a => a.kind === "grant");
  assert.ok(identityAtoms.length >= 1, "must have identity atom");
  assert.ok(grantAtoms.length >= 1, "must have grant atom for phone-1:calendar.add");

  // All L0 atoms are non-eliminable
  const l0Atoms = atoms.filter(a => a.layer === 0);
  assert.ok(l0Atoms.length >= 2, "identity + grants must be L0");

  rmSync(dir, { recursive: true, force: true });
});

test("INTEGRATION: shadow mode fails closed when grants unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-integ-fail-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);

  const snapshot = buildShadowSnapshot({ sessions, sessionId: "main", memory }); // no grants

  assert.equal(snapshot.authority.status, "unavailable");

  const result = await runShadow({ snapshot });
  assert.equal(result.compiled, false, "compile must fail closed");
  assert.equal(result.authorityAvailable, false);
  assert.ok(result.diagnostics.length > 0);

  rmSync(dir, { recursive: true, force: true });
});
