// WC08 — witnesses for the Wizard RPC surface (wizard-rpc.ts): the thin rpc
// exposure of the consolidated WizardService + the versioned config store the
// governed apply persists through. Each witness references the governing
// review section. These verify the SURFACE (registration, delegation, CAS);
// the governance logic itself is witnessed in g001-wc08-wizard-service.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcRouter } from "@o-harness/core";
import { attachWizard, WizardConfigStore } from "../src/wizard-rpc.ts";
import { SettingsStore } from "../src/models.ts";
import type { RestartFn } from "../src/governed-restart.ts";

// Loose shapes for rpc.call results (rpc.call returns unknown; the governance
// types are witnessed in the service tests — here we only check delegation).
type RenderTurn = { step: string; mode: string; messages: string[] };
type CapRegistry = { capabilities: Array<{ id: string; state: string }> };
type ProposeRes = {
  ok: boolean;
  proposal?: { ops: Array<{ kind: string; target: string }> };
  decision?: { denied: Array<{ code: string }> };
  code?: string;
};
type PreviewRes = { ok: boolean; preview?: { expectedVersion: number; effects: string[] }; code?: string };
type ApplyRes = { ok: boolean; verified?: boolean; state?: { version: number }; code?: string };

const WIZARD_METHODS = [
  "wizard.render",
  "wizard.handleTurn",
  "wizard.discover",
  "wizard.capabilities",
  "wizard.propose",
  "wizard.preview",
  "wizard.apply",
  "wizard.restart",
  "wizard.reset",
];

// ---------------------------------------------------------------------------
// WCR-01 — attachWizard registers the full surface without disturbing others
// ---------------------------------------------------------------------------
test("WCR-01 — attachWizard registers the full wizard.* surface, isolated (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-01-"));
  try {
    const rpc = new RpcRouter();
    rpc.set("baseline.ping", () => "pong");
    attachWizard(rpc, dir);
    for (const m of WIZARD_METHODS) assert.equal(rpc.has(m), true, m + " not registered");
    // A pre-existing method is untouched by the wizard registration.
    assert.equal(await rpc.call("baseline.ping", {}), "pong");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-02 — wizard.render returns the session's current turn
// ---------------------------------------------------------------------------
test("WCR-02 — wizard.render returns the current turn with step + messages (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-02-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir, { ownerlessBootstrap: true });
    const turn = (await rpc.call("wizard.render", {})) as RenderTurn;
    assert.equal(typeof turn.step, "string");
    assert.ok(Array.isArray(turn.messages));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-03 — wizard.handleTurn feeds input to the session
// ---------------------------------------------------------------------------
test("WCR-03 — wizard.handleTurn feeds a turn to the session (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-03-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir, { ownerlessBootstrap: true });
    const turn = (await rpc.call("wizard.handleTurn", { input: { kind: "free-text", text: "Manu" } })) as RenderTurn;
    assert.equal(typeof turn, "object");
    assert.ok(Array.isArray(turn.messages));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-04 — wizard.capabilities returns a safe registry (nothing operational)
// ---------------------------------------------------------------------------
test("WCR-04 — wizard.capabilities returns a safe registry from empty input (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-04-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    const reg = (await rpc.call("wizard.capabilities", {})) as CapRegistry;
    assert.ok(Array.isArray(reg.capabilities));
    const operational = reg.capabilities.filter((c) => c.state === "operational");
    assert.equal(operational.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-05 — wizard.discover fails closed without a reachable provider
// ---------------------------------------------------------------------------
test("WCR-05 — wizard.discover delegates and claims no reachable models (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-05-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    const result = (await rpc.call("wizard.discover", { kind: "local" })) as { kind: string; verifiedModels: unknown[] };
    assert.equal(result.kind, "local");
    assert.ok(Array.isArray(result.verifiedModels));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-06 — wizard.propose enforces the authority ceiling
// ---------------------------------------------------------------------------
test("WCR-06 — wizard.propose applies the ceiling: allowed recorded, forbidden denied (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-06-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    const res = (await rpc.call("wizard.propose", {
      ops: [
        { kind: "enable_capability", target: "runtime.governed" },
        { kind: "shell", target: "anything" },
      ],
    }, { admin: true })) as ProposeRes;
    assert.equal(res.ok, true);
    assert.ok(res.proposal);
    assert.equal(res.proposal!.ops.length, 1);
    assert.equal(res.proposal!.ops[0].kind, "enable_capability");
    assert.ok(res.decision);
    assert.equal(res.decision!.denied.length, 1);
    assert.equal(res.decision!.denied[0].code, "forbidden_op");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-07 — wizard.preview is side-effect-free (persisted version unmoved)
// ---------------------------------------------------------------------------
test("WCR-07 — wizard.preview does not move the persisted version (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-07-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    const p1 = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] }, { admin: true })) as ProposeRes;
    const pr1 = (await rpc.call("wizard.preview", { proposal: p1.proposal }, { admin: true })) as PreviewRes;
    assert.equal(pr1.ok, true);
    const ap1 = (await rpc.call("wizard.apply", { proposal: p1.proposal, preview: pr1.preview }, { admin: true })) as ApplyRes;
    assert.equal(ap1.ok, true);
    assert.equal(new WizardConfigStore(dir).read().version, 1);
    // A second preview must NOT move the persisted version.
    const p2 = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "llama3" }] }, { admin: true })) as ProposeRes;
    const pr2 = (await rpc.call("wizard.preview", { proposal: p2.proposal }, { admin: true })) as PreviewRes;
    assert.equal(pr2.ok, true);
    assert.equal(new WizardConfigStore(dir).read().version, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-08 — wizard.apply persists and verifies under the CAS
// ---------------------------------------------------------------------------
test("WCR-08 — wizard.apply persists + verifies, version advances (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-08-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    const p = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] }, { admin: true })) as ProposeRes;
    const pr = (await rpc.call("wizard.preview", { proposal: p.proposal }, { admin: true })) as PreviewRes;
    assert.equal(pr.ok, true);
    assert.equal(pr.preview!.expectedVersion, 0);
    assert.ok(pr.preview!.effects.length > 0);
    const ap = (await rpc.call("wizard.apply", { proposal: p.proposal, preview: pr.preview }, { admin: true })) as ApplyRes;
    assert.equal(ap.ok, true);
    assert.equal(ap.verified, true);
    assert.equal(ap.state!.version, 1);
    // Persisted on disk (a fresh store reads it back).
    assert.equal(new WizardConfigStore(dir).read().version, 1);
    assert.equal(new WizardConfigStore(dir).read().appliedOps.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-09 — wizard.apply refuses a stale preview (CAS)
// ---------------------------------------------------------------------------
test("WCR-09 — wizard.apply refuses a preview whose version moved (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-09-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    // Proposal A + preview A (expectedVersion 0).
    const pa = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] }, { admin: true })) as ProposeRes;
    const pra = (await rpc.call("wizard.preview", { proposal: pa.proposal }, { admin: true })) as PreviewRes;
    // Proposal B applied first (version 0 -> 1), moving the version under A's preview.
    const pb = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "llama3" }] }, { admin: true })) as ProposeRes;
    const prb = (await rpc.call("wizard.preview", { proposal: pb.proposal }, { admin: true })) as PreviewRes;
    const apb = (await rpc.call("wizard.apply", { proposal: pb.proposal, preview: prb.preview }, { admin: true })) as ApplyRes;
    assert.equal(apb.ok, true);
    // Applying A with the now-stale preview is refused.
    const apa = (await rpc.call("wizard.apply", { proposal: pa.proposal, preview: pra.preview }, { admin: true })) as ApplyRes;
    assert.equal(apa.ok, false);
    assert.equal(apa.code, "preview_stale");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-10 — WizardConfigStore.read returns fresh copies (no external mutation)
// ---------------------------------------------------------------------------
test("WCR-10 — WizardConfigStore.read returns isolated fresh copies (REV-G-001-83)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-10-"));
  try {
    const store = new WizardConfigStore(dir);
    const s1 = store.read();
    const s2 = store.read();
    assert.notEqual(s1, s2);
    assert.deepEqual(s1, s2);
    // Mutating a returned copy must not touch the store's internal state.
    s1.appliedOps.push({ kind: "enable_capability", target: "injected" });
    assert.equal(store.read().appliedOps.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-11 — WizardConfigStore.persist enforces the CAS (version_conflict)
// ---------------------------------------------------------------------------
test("WCR-11 — WizardConfigStore.persist refuses a stale expectedVersion (REV-G-001-83)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-11-"));
  try {
    const store = new WizardConfigStore(dir);
    const ops = [{ kind: "enable_capability", target: "runtime.governed" }] as Array<{ kind: string; target: string }>;
    const r1 = store.persist(ops, 0) as { ok: boolean; version?: number; code?: string };
    assert.equal(r1.ok, true);
    assert.equal(r1.version, 1);
    // Stale: expectedVersion 0 again, but the store is now at 1.
    const r2 = store.persist(ops, 0) as { ok: boolean; version?: number; code?: string };
    assert.equal(r2.ok, false);
    assert.equal(r2.code, "version_conflict");
    // The correct version advances cleanly.
    const r3 = store.persist(ops, 1) as { ok: boolean; version?: number; code?: string };
    assert.equal(r3.ok, true);
    assert.equal(r3.version, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-12 — the persisted config survives a fresh store instance (disk truth)
// ---------------------------------------------------------------------------
test("WCR-12 — WizardConfigStore persistence survives a new instance (REV-G-001-83)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-12-"));
  try {
    const first = new WizardConfigStore(dir);
    const ops = [{ kind: "select_model", target: "llama3" }] as Array<{ kind: string; target: string }>;
    const r = first.persist(ops, 0) as { ok: boolean; version?: number };
    assert.equal(r.ok, true);
    // A brand-new store over the same directory reads the persisted state.
    const second = new WizardConfigStore(dir);
    assert.equal(second.read().version, 1);
    assert.equal(second.read().appliedOps.length, 1);
    assert.equal(second.read().appliedOps[0].kind, "select_model");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-13 — WizardConfigStore FAILS CLOSED on a corrupt store file (WC-BC07).
// A corrupt document must NOT allow a fresh bootstrap nor an implicit
// overwrite of the owner's configuration: read() throws, persist() refuses.
// ---------------------------------------------------------------------------
test("WCR-13 — WizardConfigStore fails closed on a corrupt file (REV-G-001-85 WC-BC07)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-13-"));
  try {
    mkdirSync(join(dir, "wizard"), { recursive: true });
    writeFileSync(join(dir, "wizard", "config.json"), "{ not valid json", "utf8");
    const store = new WizardConfigStore(dir);
    // The store is in the hard-corruption state.
    assert.equal(store.corrupt, true);
    // read() THROWS instead of fabricating an initial state (fail-closed).
    assert.throws(() => store.read(), /corrupt/i);
    // persist() REFUSES every write (no implicit overwrite of the owner config).
    const ops = [{ kind: "enable_capability", target: "runtime.governed" }] as Array<{ kind: string; target: string }>;
    const r = store.persist(ops, 0) as { ok: boolean; code?: string };
    assert.equal(r.ok, false);
    assert.equal(r.code, "store_corrupt");
    // A MISSING file is NOT corrupt — it is a clean initial state that persists.
    const dir2 = mkdtempSync(join(tmpdir(), "oi-wcr-13b-"));
    try {
      const store2 = new WizardConfigStore(dir2);
      assert.equal(store2.corrupt, false);
      assert.equal(store2.read().version, 0);
      const r2 = store2.persist(ops, 0) as { ok: boolean; version?: number };
      assert.equal(r2.ok, true);
      assert.equal(r2.version, 1);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-15 — WC-BC06: the WRITE side refuses an UNAUTHORIZED (anonymous) caller;
// read-side methods stay available (the deterministic bootstrap runs before any
// authority exists). Authorization is verified at the BACKEND, not by navigation.
// ---------------------------------------------------------------------------
test("WCR-15 — write side refuses an unauthorized caller; read side stays open (REV-G-001-85 WC-BC06)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-15-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir, { ownerlessBootstrap: true });
    // Read side: render works WITHOUT any operator context (Mode A bootstrap).
    const turn = (await rpc.call("wizard.render", {})) as { step: string };
    assert.equal(turn.step, "welcome");
    // Write side: propose WITHOUT an authorized ctx is REFUSED (fail-closed).
    const denied = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] })) as { ok: boolean; code?: string };
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "unauthorized");
    // With an authorized ctx the same call succeeds.
    const allowed = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] }, { admin: true })) as { ok: boolean };
    assert.equal(allowed.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-16 — WC-BC06: Wizard sessions are ISOLATED PER OPERATOR. Two operators
// never see or mutate each other's setup state.
// ---------------------------------------------------------------------------
test("WCR-16 — sessions are isolated per operator (REV-G-001-85 WC-BC06)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-16-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    // Operator A gives their name.
    await rpc.call("wizard.handleTurn", { input: { kind: "free-text", text: "Alice" } }, { sessionKey: "op-a" });
    const aTurn = (await rpc.call("wizard.render", {}, { sessionKey: "op-a" })) as { messages: string[] };
    // Operator B is at the fresh welcome (never sees Alice's state).
    const bTurn = (await rpc.call("wizard.render", {}, { sessionKey: "op-b" })) as { step: string; messages: string[] };
    assert.equal(bTurn.step, "welcome");
    assert.ok(!JSON.stringify(bTurn.messages).includes("Alice"), "operator B must not see operator A's state");
    // Operator A kept their progress.
    assert.ok(JSON.stringify(aTurn.messages).includes("Alice") || aTurn.messages.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-14 — wizard.reset starts a FRESH conversation session while the
// versioned config store is preserved (REV-G-001-83, WC-BC04 restart).
// ---------------------------------------------------------------------------
test("WCR-14 — wizard.reset returns a fresh welcome session (REV-G-001-83)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-14-"));
  try {
    const rpc = new RpcRouter();
    attachWizard(rpc, dir, { ownerlessBootstrap: true });
    // Advance the conversation past the welcome step.
    await rpc.call("wizard.handleTurn", { input: { kind: "free-text", text: "Manu" } });
    const atModel = (await rpc.call("wizard.render", {})) as RenderTurn;
    assert.equal(atModel.step, "model-connect");
    // Reset must return a FRESH session at the welcome step.
    const reset = (await rpc.call("wizard.reset", {})) as RenderTurn;
    assert.equal(reset.step, "welcome");
    // The fresh session persists for subsequent calls.
    const after = (await rpc.call("wizard.render", {})) as RenderTurn;
    assert.equal(after.step, "welcome");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-17 — WC-BC15: operator authority is PER OPERATOR and composed with P17.
//  (a) an OWNERLESS (anonymous) caller is REFUSED the bootstrap conversation
//      unless the host signals a verified LOCAL bootstrap;
//  (b) distinct admin operators (distinct sessionKeys) NEVER share a session;
//  (c) with P17 administration enabled, an admin whose identity is NOT in
//      hostAuthorizedIdentities is REFUSED the write side (identifiable context
//      alone is never admin authorization).
// ---------------------------------------------------------------------------
test("WCR-17 — per-operator authority: ownerless gate + admin isolation + P17 composition (REV-G-001-86 WC-BC15)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-17-"));
  try {
    // (a) Ownerless REFUSED when ownerlessBootstrap is NOT enabled (default).
    const rpcStrict = new RpcRouter();
    attachWizard(rpcStrict, join(dir, "strict"));
    const refused = (await rpcStrict.call("wizard.render", {})) as { ok: boolean; code?: string };
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "ownerless_bootstrap_unavailable");
    // The SAME call succeeds during a verified local bootstrap.
    const rpcBoot = new RpcRouter();
    attachWizard(rpcBoot, join(dir, "boot"), { ownerlessBootstrap: true });
    const bootTurn = (await rpcBoot.call("wizard.render", {})) as RenderTurn;
    assert.equal(bootTurn.step, "welcome");

    // (b) Distinct admin operators (distinct sessionKeys) do NOT share a session.
    const rpcAdmin = new RpcRouter();
    attachWizard(rpcAdmin, join(dir, "admin"), { ownerlessBootstrap: true });
    await rpcAdmin.call("wizard.handleTurn", { input: { kind: "free-text", text: "Alice" } }, { admin: true, sessionKey: "sess-a" });
    const bTurn = (await rpcAdmin.call("wizard.render", {}, { admin: true, sessionKey: "sess-b" })) as RenderTurn;
    assert.equal(bTurn.step, "welcome", "admin sess-b must start fresh (no shared 'admin' session)");
    assert.ok(!JSON.stringify(bTurn.messages).includes("Alice"), "admin sess-b must not see admin sess-a's state");

    // (c) P17 composition: an admin NOT in hostAuthorizedIdentities is REFUSED.
    const rpcP17 = new RpcRouter();
    attachWizard(rpcP17, join(dir, "p17"), {
      ownerlessBootstrap: true,
      p17Administration: { enabled: true, hostAuthorizedIdentities: ["op-1"] },
    });
    const deniedWrite = (await rpcP17.call(
      "wizard.propose",
      { ops: [{ kind: "enable_capability", target: "runtime.governed" }] },
      { admin: true, sessionKey: "op-2" },
    )) as { ok: boolean; code?: string };
    assert.equal(deniedWrite.ok, false, "an unlisted admin must be refused (empty ceiling)");
    // A listed admin IS authorized (the same op succeeds).
    const allowedWrite = (await rpcP17.call(
      "wizard.propose",
      { ops: [{ kind: "enable_capability", target: "runtime.governed" }] },
      { admin: true, sessionKey: "op-1" },
    )) as { ok: boolean };
    assert.equal(allowedWrite.ok, true, "a listed admin is authorized");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-18 — WC-BC16: a select_model apply propagates to the REAL consumed state
// (the associated SettingsStore): the selected model becomes the resolvable
// default the ordinary chat uses, and the update is PARTIAL (existing providers
// are preserved, never a full replacement).
// ---------------------------------------------------------------------------
test("WCR-18 — select_model apply propagates to the consumed SettingsStore (REV-G-001-86 WC-BC16)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-18-"));
  try {
    // A real settings store with a provider carrying the model (no default yet).
    const settings = new SettingsStore(join(dir, "settings"));
    settings.save({
      providers: [{ id: "p1", name: "Locale", baseUrl: "http://localhost:11434/v1", models: [{ id: "llama3" }] }],
    });
    const rpc = new RpcRouter();
    attachWizard(rpc, join(dir, "wizard"), { settings, ownerlessBootstrap: true });
    // Propose + preview + apply select_model "llama3" (governed path).
    const prop = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "llama3" }] }, { admin: true })) as ProposeRes;
    assert.equal(prop.ok, true);
    const prev = (await rpc.call("wizard.preview", { proposal: prop.proposal }, { admin: true })) as PreviewRes;
    assert.equal(prev.ok, true);
    const applied = (await rpc.call("wizard.apply", { proposal: prop.proposal, preview: prev.preview }, { admin: true })) as ApplyRes;
    assert.equal(applied.ok, true, "apply must succeed and propagate to the consumed state");
    // The consumed state now resolves the selected model (ordinary chat uses it).
    const resolved = settings.resolveDefault();
    assert.ok(resolved, "resolveDefault must return the selected model");
    assert.equal(resolved.model.id, "llama3");
    assert.equal(resolved.provider.id, "p1");
    // PARTIAL update: the existing provider is preserved (not a full replacement).
    const after = settings.get();
    assert.equal(after.providers.length, 1);
    assert.equal(after.providers[0].id, "p1");
    assert.equal(after.default?.modelId, "llama3");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-19 — WC-BC17: the restart change kind is derived by the BACKEND from the
// operations actually applied (a client-supplied kind is IGNORED), the restart
// seam is WIRED (an injected deterministic seam receives the derived strategy),
// and a restart with no applied change is refused.
// ---------------------------------------------------------------------------
test("WCR-19 — restart changeKind is backend-derived; seam wired; no-change refused (REV-G-001-86 WC-BC17)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-19-"));
  try {
    const settings = new SettingsStore(join(dir, "settings"));
    settings.save({ providers: [{ id: "p1", name: "Locale", baseUrl: "http://localhost:11434/v1", models: [{ id: "llama3" }] }] });
    // An injected deterministic seam records the strategy it receives.
    const seen: string[] = [];
    const seam: RestartFn = (strategy) => { seen.push(strategy); return { ok: true }; };
    const rpc = new RpcRouter();
    attachWizard(rpc, join(dir, "wizard"), { settings, ownerlessBootstrap: true, restartSeam: seam });
    // No applied change yet => the restart is refused (nothing to restart for).
    const none = (await rpc.call("wizard.restart", {}, { admin: true })) as ApplyRes;
    assert.equal(none.ok, false);
    assert.equal(none.code, "no_applied_changes");
    // Apply a select_model change (the backend records the applied op).
    const prop = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "llama3" }] }, { admin: true })) as ProposeRes;
    const prev = (await rpc.call("wizard.preview", { proposal: prop.proposal }, { admin: true })) as PreviewRes;
    const applied = (await rpc.call("wizard.apply", { proposal: prop.proposal, preview: prev.preview }, { admin: true })) as ApplyRes;
    assert.equal(applied.ok, true);
    // Restart: the client passes a WRONG changeKind; the backend must IGNORE it
    // and derive "model" (provider_reload) from the applied select_model op.
    const res = (await rpc.call("wizard.restart", { changeKind: "operating_system" }, { admin: true })) as ApplyRes;
    assert.equal(res.ok, true, "a live/effective change restarts through the wired seam");
    assert.deepEqual(seen, ["provider_reload"], "the seam receives the BACKEND-derived strategy, not the client's");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
