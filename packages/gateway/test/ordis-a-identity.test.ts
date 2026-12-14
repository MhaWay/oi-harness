// ============================================================================
// ordis-a-identity.test.ts — S-A (Identity & Supervision), Tranche D D-001.
// Targeted tests for the AssistantIdentityStore (packages/gateway/src/
// ordis-identity.ts), per the frozen contract 1 (ordis-contracts.ts,
// LEAD-owned) + SPEC D-01a + CF-D02.
//
// Evidence mapping:
//   - absent/corrupt identity => the governed delegation path FAILS CLOSED
//     (never auto-created from a caller string) — SPEC §2.1 recovery;
//   - the anchor session MUST exist with kind "core" (D-01a);
//   - logical singleton: ONE identity per gateway instance; assistantId
//     mismatch refused (D-01a);
//   - corrupt => refusal + audit (D-09).
//
// The units under test are NEVER mocked: the real SessionsStore + the real
// jsonfile atomicWrite carry the persistence. Node --experimental-strip-
// types: NO enums / NO namespaces / NO parameter properties.
// ============================================================================

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore } from "@o-harness/core";
import { AssistantIdentityStore } from "../src/ordis-identity.ts";
import type { OrdisAuditSink } from "../src/ordis-identity.ts";

const tmps: string[] = [];
after(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

function auditCapture(events: Array<{ event: string; meta?: Record<string, unknown> }>): OrdisAuditSink {
  return {
    note: (event: string, meta?: Record<string, unknown>) => {
      events.push({ event, meta });
    },
  };
}

/** A dir with the SessionsStore + an anchor core session. */
function setup(dir: string): { sessions: SessionsStore; anchorId: string } {
  const sessions = new SessionsStore(dir);
  const anchor = sessions.create("Ordis core identity anchor", undefined, "core");
  return { sessions, anchorId: anchor.id };
}

test("absent identity => governed path FAILS CLOSED; never auto-created", () => {
  const dir = tmpDir("oh-ordis-id-absent-");
  const { sessions, anchorId } = setup(dir);
  const store = new AssistantIdentityStore({ dataDir: dir, sessions });
  const state = store.load();
  assert.equal(state.status, "absent");
  assert.equal(store.getIdentity(), null);
  // EVERY candidate is refused while the identity is absent.
  const refusal = store.verifyAssistantId("ordis");
  assert.ok(refusal, "absent identity must refuse every candidate");
  assert.match(refusal, /absent/);
  // Repeated loads NEVER create the record (no auto-creation).
  store.load();
  store.load();
  assert.equal(existsSync(join(dir, "ordis", "assistant-identity.json")), false);
  assert.equal(anchorId.length > 0, true);
});

test("host-driven creation anchors an existing kind=core session; persists atomically; survives reload", () => {
  const dir = tmpDir("oh-ordis-id-ok-");
  const { sessions, anchorId } = setup(dir);
  const store = new AssistantIdentityStore({ dataDir: dir, sessions, now: () => 1_700_000_000_000 });
  const created = store.createIdentity({ assistantId: "ordis-main", coreSessionId: anchorId });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.value.assistantId, "ordis-main");
  assert.equal(created.value.coreSessionId, anchorId);
  assert.equal(created.value.schemaVersion, "ordis-assistant-identity-v1");
  // jsonfile atomic write landed on disk.
  const file = join(dir, "ordis", "assistant-identity.json");
  assert.equal(existsSync(file), true);
  const onDisk = JSON.parse(readFileSync(file, "utf-8"));
  assert.equal(onDisk.assistantId, "ordis-main");
  // A RESTART (fresh store over the same data dir) reloads the SAME identity.
  const restarted = new AssistantIdentityStore({ dataDir: dir, sessions: new SessionsStore(dir) });
  const state = restarted.load();
  assert.equal(state.status, "ok");
  assert.equal(state.identity?.assistantId, "ordis-main");
  assert.equal(restarted.verifyAssistantId("ordis-main"), null);
});

test("anchor session MUST exist and be kind 'core' (D-01a)", () => {
  const dir = tmpDir("oh-ordis-id-anchor-");
  const { sessions } = setup(dir);
  const chat = sessions.create("plain chat", undefined, "chat");
  const store = new AssistantIdentityStore({ dataDir: dir, sessions });
  // A non-core session is NOT a valid anchor.
  const wrongKind = store.createIdentity({ assistantId: "ordis-main", coreSessionId: chat.id });
  assert.equal(wrongKind.ok, false);
  if (wrongKind.ok) return;
  assert.match(wrongKind.reason, /core/);
  // A missing session is NOT a valid anchor.
  const missing = store.createIdentity({ assistantId: "ordis-main", coreSessionId: "no-such-session" });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.match(missing.reason, /exist/i);
  // Empty ids are refused (host-provided, never a caller string).
  assert.equal(store.createIdentity({ assistantId: "", coreSessionId: chat.id }).ok, false);
});

test("the anchor session disappearing after creation => anchor-missing FAILS CLOSED", () => {
  const dir = tmpDir("oh-ordis-id-removed-");
  const { sessions, anchorId } = setup(dir);
  const store = new AssistantIdentityStore({ dataDir: dir, sessions });
  assert.equal(store.createIdentity({ assistantId: "ordis-main", coreSessionId: anchorId }).ok, true);
  // The host removes the anchor session (sessions surface act).
  assert.equal(sessions.remove(anchorId), true);
  const restarted = new AssistantIdentityStore({ dataDir: dir, sessions: new SessionsStore(dir) });
  const state = restarted.load();
  assert.equal(state.status, "anchor-missing");
  assert.ok(state.reason);
  const refusal = restarted.verifyAssistantId("ordis-main");
  assert.ok(refusal, "anchor-missing must refuse every candidate");
  assert.match(refusal, /anchor-missing/);
});

test("logical singleton + assistantId mismatch refused (D-01a)", () => {
  const dir = tmpDir("oh-ordis-id-singleton-");
  const { sessions, anchorId } = setup(dir);
  const store = new AssistantIdentityStore({ dataDir: dir, sessions });
  assert.equal(store.createIdentity({ assistantId: "ordis-main", coreSessionId: anchorId }).ok, true);
  // ONE identity per gateway instance: a second creation is refused.
  const second = store.createIdentity({ assistantId: "ordis-2", coreSessionId: anchorId });
  assert.equal(second.ok, false);
  if (second.ok) return;
  assert.match(second.reason, /singleton|already exists/i);
  // A corrupt store NEVER auto-repairs via creation.
  // Mismatched assistantId refused; the matching one passes.
  assert.ok(store.verifyAssistantId("someone-else"));
  assert.equal(store.verifyAssistantId("ordis-main"), null);
  assert.ok(store.verifyAssistantId(""));
});

test("corrupt identity record => refusal + audit (never auto-repaired)", () => {
  const dir = tmpDir("oh-ordis-id-corrupt-");
  const { sessions, anchorId } = setup(dir);
  const events: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const store = new AssistantIdentityStore({ dataDir: dir, sessions, audit: auditCapture(events) });
  assert.equal(store.createIdentity({ assistantId: "ordis-main", coreSessionId: anchorId }).ok, true);
  // Corrupt the durable file (unparseable).
  const file = join(dir, "ordis", "assistant-identity.json");
  writeFileSync(file, "{ not-json", "utf-8");
  const restarted = new AssistantIdentityStore({ dataDir: dir, sessions: new SessionsStore(dir), audit: auditCapture(events) });
  const state = restarted.load();
  assert.equal(state.status, "corrupt");
  assert.ok(state.reason);
  assert.ok(restarted.verifyAssistantId("ordis-main"), "corrupt identity refuses every candidate");
  // Corruption is audited (D-09).
  assert.ok(events.some((e) => e.event === "ordis.identity.corrupt"), "corrupt must be audited: " + JSON.stringify(events));
  // Creation over a corrupt record is refused (no auto-repair).
  const creation = restarted.createIdentity({ assistantId: "ordis-main", coreSessionId: anchorId });
  assert.equal(creation.ok, false);
  // A schema-valid but INVALID record (empty assistantId) is also corrupt.
  writeFileSync(file, JSON.stringify({ schemaVersion: "ordis-assistant-identity-v1", assistantId: "", coreSessionId: anchorId, createdAt: 1, updatedAt: 1 }), "utf-8");
  const again = new AssistantIdentityStore({ dataDir: dir, sessions: new SessionsStore(dir) });
  assert.equal(again.load().status, "corrupt");
});