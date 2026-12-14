// ============================================================================
// ordis-a-principal-binding.test.ts — S-A, Tranche D D-001.
// Targeted tests for the PrincipalContextBindingStore
// (packages/gateway/src/ordis-identity.ts), per frozen contract 2 + CF-D02
// PRINCIPAL_CONTEXT_ISOLATION + SPEC D-01b/D-INT-2.
//
// Evidence mapping:
//   - CF-D02: per-principal isolated core context — NEVER a shared cognitive
//     session; the identity coreSessionId is the ANCHOR only; ownerRef
//     preserves the B-003 technical-principal vs logical-owner distinction;
//   - durable revocation record (state + revokedAt + revokedBy) — a described
//     transition is NOT sufficient; revocation TERMINAL for future deliveries;
//   - orphaned principal (no longer resolvable) => context INACCESSIBLE
//     (fail closed), never silently re-bound;
//   - D-INT-2: a principal WITHOUT a binding refuses governed operations.
//
// The units under test are NEVER mocked (real SessionsStore + real jsonfile).
// ============================================================================

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore } from "@o-harness/core";
import {
  AssistantIdentityStore,
  PrincipalContextBindingStore,
  PRINCIPAL_SCOPED_SURFACES,
} from "../src/ordis-identity.ts";

const tmps: string[] = [];
after(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

interface Harness {
  dir: string;
  sessions: SessionsStore;
  identity: AssistantIdentityStore;
  bindings: PrincipalContextBindingStore;
  anchorId: string;
}

/** Identity + binding harness: one live identity anchored on a core session. */
function harness(dir: string): Harness {
  const sessions = new SessionsStore(dir);
  const anchor = sessions.create("Ordis core anchor", undefined, "core");
  const identity = new AssistantIdentityStore({ dataDir: dir, sessions });
  const created = identity.createIdentity({ assistantId: "ordis-main", coreSessionId: anchor.id });
  assert.equal(created.ok, true);
  const bindings = new PrincipalContextBindingStore({ dataDir: dir, sessions, identity });
  return { dir, sessions, identity, bindings, anchorId: anchor.id };
}

function contextSession(h: Harness, title: string): string {
  const s = h.sessions.create(title, undefined, "core");
  return s.id;
}

test("bind requires a LIVE assistant identity (fail closed)", () => {
  const dir = tmpDir("oh-ordis-pb-noident-");
  const sessions = new SessionsStore(dir);
  const anchor = sessions.create("anchor", undefined, "core");
  const ctx = sessions.create("ctx", undefined, "core");
  // NO identity created => the binding path fails closed.
  const identity = new AssistantIdentityStore({ dataDir: dir, sessions });
  const bindings = new PrincipalContextBindingStore({ dataDir: dir, sessions, identity });
  const res = bindings.bind({
    principalId: "pA",
    ownerRef: { technicalPrincipalId: "svc", logicalOwner: "manu" },
    coreContextSessionId: ctx.id,
  });
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.match(res.reason, /identity/);
  assert.equal(anchor.id.length > 0, true);
});

test("bind: host-derived principal + per-principal isolated core context (CF-D02)", () => {
  const dir = tmpDir("oh-ordis-pb-ok-");
  const h = harness(dir);
  const ctxA = contextSession(h, "principal A core context");
  const res = h.bindings.bind({
    principalId: "pA",
    ownerRef: { technicalPrincipalId: "svc-technical", logicalOwner: "manu-logical" },
    coreContextSessionId: ctxA,
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.value.principalId, "pA");
  assert.equal(res.value.assistantId, "ordis-main");
  // CF-D02: the B-003 technical principal vs logical owner distinction.
  assert.equal(res.value.ownerRef.technicalPrincipalId, "svc-technical");
  assert.equal(res.value.ownerRef.logicalOwner, "manu-logical");
  assert.equal(res.value.coreContextSessionId, ctxA);
  // D-N12: the full scoped-surface enumeration by default.
  assert.deepEqual(res.value.scopedSurfaces, PRINCIPAL_SCOPED_SURFACES);
  assert.equal(res.value.revocation, undefined);
  // A SECOND principal binds its OWN context (never shared).
  const ctxB = contextSession(h, "principal B core context");
  const resB = h.bindings.bind({
    principalId: "pB",
    ownerRef: { technicalPrincipalId: "svc-technical", logicalOwner: "other-logical" },
    coreContextSessionId: ctxB,
  });
  assert.equal(resB.ok, true);
  if (resB.ok) {
    assert.notEqual(resB.value.coreContextSessionId, res.value.coreContextSessionId);
    // D-CE-4 groundwork: the two contexts are DISTINCT sessions.
    assert.notEqual(ctxA, ctxB);
  }
});

test("bind refusals: missing/wrong-kind/anchor/shared context; duplicates (CF-D02/D-CE-4)", () => {
  const dir = tmpDir("oh-ordis-pb-refuse-");
  const h = harness(dir);
  const ctxA = contextSession(h, "A context");
  const chatCtx = h.sessions.create("chat kind context", undefined, "chat").id;
  const base = {
    ownerRef: { technicalPrincipalId: "svc", logicalOwner: "manu" },
  };
  // Missing session.
  assert.equal(
    h.bindings.bind({ ...base, principalId: "pX", coreContextSessionId: "no-such-session" }).ok,
    false,
  );
  // Wrong kind (the core context is kind "core").
  const wrongKind = h.bindings.bind({ ...base, principalId: "pX", coreContextSessionId: chatCtx });
  assert.equal(wrongKind.ok, false);
  if (!wrongKind.ok) assert.match(wrongKind.reason, /core/);
  // The identity ANCHOR is NEVER the shared cognitive session (CF-D02).
  const anchorReuse = h.bindings.bind({ ...base, principalId: "pX", coreContextSessionId: h.anchorId });
  assert.equal(anchorReuse.ok, false);
  if (!anchorReuse.ok) assert.match(anchorReuse.reason, /ANCHOR|anchor/i);
  // Empty principalId (host-derived required).
  assert.equal(
    h.bindings.bind({ ...base, principalId: "", coreContextSessionId: ctxA }).ok,
    false,
  );
  // Incomplete ownerRef.
  assert.equal(
    h.bindings
      .bind({ principalId: "pX", ownerRef: { technicalPrincipalId: "", logicalOwner: "" }, coreContextSessionId: ctxA })
      .ok,
    false,
  );
  // The real binding for pA.
  assert.equal(h.bindings.bind({ ...base, principalId: "pA", coreContextSessionId: ctxA }).ok, true);
  // D-CE-4: pB CANNOT reuse pA's context session.
  const shared = h.bindings.bind({ ...base, principalId: "pB", coreContextSessionId: ctxA });
  assert.equal(shared.ok, false);
  if (!shared.ok) assert.match(shared.reason, /isolated|ALREADY used/i);
  // No silent re-bind: pA already carries a binding.
  const again = h.bindings.bind({ ...base, principalId: "pA", coreContextSessionId: contextSession(h, "second ctx") });
  assert.equal(again.ok, false);
  if (!again.ok) assert.match(again.reason, /TERMINAL|already carries/i);
});

test("revocation is DURABLE and TERMINAL for future deliveries (CF-D02)", () => {
  const dir = tmpDir("oh-ordis-pb-revoke-");
  const h = harness(dir);
  const ctxA = contextSession(h, "A context");
  assert.equal(
    h.bindings.bind({
      principalId: "pA",
      ownerRef: { technicalPrincipalId: "svc", logicalOwner: "manu" },
      coreContextSessionId: ctxA,
    }).ok,
    true,
  );
  // Active before revocation.
  assert.equal(h.bindings.assertActive("pA").ok, true);
  // Host action revokes; the record carries revokedAt + revokedBy (durable).
  const revoked = h.bindings.revoke("pA", { revokedBy: "host-admin", authorityRef: "grant-rev-1" });
  assert.equal(revoked.ok, true);
  if (!revoked.ok) return;
  assert.ok(revoked.value.revocation);
  assert.ok(Number.isFinite(revoked.value.revocation.revokedAt));
  assert.equal(revoked.value.revocation.revokedBy, "host-admin");
  assert.equal(revoked.value.revocation.authorityRef, "grant-rev-1");
  // Revocation is TERMINAL: future deliveries refused.
  const after = h.bindings.assertActive("pA");
  assert.equal(after.ok, false);
  if (after.ok) return;
  assert.match(after.reason, /TERMINAL|revoked/i);
  // A second revocation is refused (the record is terminal, not re-writable).
  assert.equal(h.bindings.revoke("pA", { revokedBy: "host-admin-2" }).ok, false);
  // Revocation without the revokedBy identity is refused.
  const ctxB = contextSession(h, "B context");
  assert.equal(
    h.bindings.bind({
      principalId: "pB",
      ownerRef: { technicalPrincipalId: "svc", logicalOwner: "manu" },
      coreContextSessionId: ctxB,
    }).ok,
    true,
  );
  assert.equal(h.bindings.revoke("pB", { revokedBy: "" }).ok, false);
  // RESTART: the revocation SURVIVES (durable record, never silently re-bound).
  const restarted = new PrincipalContextBindingStore({ dataDir: dir, sessions: new SessionsStore(dir), identity: h.identity });
  const afterRestart = restarted.assertActive("pA");
  assert.equal(afterRestart.ok, false);
  if (afterRestart.ok) return;
  assert.match(afterRestart.reason, /revoked/i);
  // The revoked binding survives verbatim.
  const stored = restarted.getBinding("pA");
  assert.ok(stored?.revocation);
  assert.equal(stored?.revocation?.revokedBy, "host-admin");
});

test("orphaned principal (no longer resolvable) => context INACCESSIBLE, never re-bound", () => {
  const dir = tmpDir("oh-ordis-pb-orphan-");
  const sessions = new SessionsStore(dir);
  const anchor = sessions.create("anchor", undefined, "core");
  const identity = new AssistantIdentityStore({ dataDir: dir, sessions });
  assert.equal(identity.createIdentity({ assistantId: "ordis-main", coreSessionId: anchor.id }).ok, true);
  const ctx = sessions.create("ctx", undefined, "core").id;
  // The runtime can NO LONGER resolve "pA" (AuthCtx resolution fails).
  const bindings = new PrincipalContextBindingStore({
    dataDir: dir,
    sessions,
    identity,
    isPrincipalResolvable: (principalId) => principalId !== "pA",
  });
  assert.equal(
    bindings.bind({
      principalId: "pA",
      ownerRef: { technicalPrincipalId: "svc", logicalOwner: "manu" },
      coreContextSessionId: ctx,
    }).ok,
    true,
  );
  const res = bindings.assertActive("pA");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.match(res.reason, /resolvable|INACCESSIBLE/i);
  // Other principals are unaffected.
  const ctx2 = sessions.create("ctx2", undefined, "core").id;
  assert.equal(
    bindings.bind({
      principalId: "pC",
      ownerRef: { technicalPrincipalId: "svc", logicalOwner: "manu" },
      coreContextSessionId: ctx2,
    }).ok,
    true,
  );
  assert.equal(bindings.assertActive("pC").ok, true);
});

test("D-INT-2: unbound / empty principals refuse governed operations", () => {
  const dir = tmpDir("oh-ordis-pb-unbound-");
  const h = harness(dir);
  const res = h.bindings.assertActive("principal-never-bound");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.match(res.reason, /NO context binding|refused/i);
  // The caller principal is required (host-derived).
  assert.equal(h.bindings.assertActive("").ok, false);
  assert.equal(h.bindings.assertActive("  ").ok, false);
});

test("bindings survive a restart (jsonfile atomic persistence)", () => {
  const dir = tmpDir("oh-ordis-pb-durable-");
  const h = harness(dir);
  const ctxA = contextSession(h, "A context");
  assert.equal(
    h.bindings.bind({
      principalId: "pA",
      ownerRef: { technicalPrincipalId: "svc", logicalOwner: "manu" },
      coreContextSessionId: ctxA,
    }).ok,
    true,
  );
  const restarted = new PrincipalContextBindingStore({ dataDir: dir, sessions: new SessionsStore(dir), identity: h.identity });
  const active = restarted.assertActive("pA");
  assert.equal(active.ok, true);
  if (!active.ok) return;
  assert.equal(active.value.coreContextSessionId, ctxA);
  assert.equal(active.value.ownerRef.logicalOwner, "manu");
});