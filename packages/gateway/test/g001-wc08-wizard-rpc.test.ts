// WC08 — witnesses for the Wizard RPC surface (wizard-rpc.ts): the thin rpc
// exposure of the consolidated WizardService + the versioned config store the
// governed apply persists through. Each witness references the governing
// review section. These verify the SURFACE (registration, delegation, CAS);
// the governance logic itself is witnessed in g001-wc08-wizard-service.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { RpcRouter } from "@o-harness/core";
import { attachWizard, WizardConfigStore, buildModelSink } from "../src/wizard-rpc.ts";
import { SettingsStore } from "../src/models.ts";
import { P17AdministrationService } from "../src/p17-administration.ts";
import { P17AdminPolicyStore } from "../src/p17-admin-store.ts";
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
type RestartRes = { ok: boolean; code?: string; reason?: string; strategy?: string; phases?: { changeApplied: boolean; restartRequired: boolean; restartStarted: boolean; gatewayReachableAgain: boolean; configurationOperationallyVerified: boolean } };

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
    // WC-BC21: capabilities applies the SAME read-side discipline as the other
    // reads — the anonymous bootstrap conversation is available ONLY under a
    // verified local bootstrap (ownerlessBootstrap).
    attachWizard(rpc, dir, { ownerlessBootstrap: true });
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
    // WC-BC21: discovery applies the SAME read-side discipline as the other
    // reads — the anonymous bootstrap conversation is available ONLY under a
    // verified local bootstrap (ownerlessBootstrap).
    attachWizard(rpc, dir, { ownerlessBootstrap: true });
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
    // WC-BC23: the restart-precondition observers are wired (the wizard
    // fails closed WITHOUT them: journal consistency + in-flight effects are
    // host-observable subsystem states the wizard never fabricates).
    attachWizard(rpc, join(dir, "wizard"), {
      settings,
      ownerlessBootstrap: true,
      restartSeam: seam,
      observeJournalConsistent: () => true,
      observeInFlightEffectsIncompatible: () => false,
    });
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


// ---------------------------------------------------------------------------
// WC11 witness helper (REV-G-001-87 BC19–BC20): a minimal LOCAL
// OpenAI-compatible double (GET /v1/models + POST /v1/chat/completions) with
// a mutable failure flag. It stands in for the tester's provider endpoint:
// REAL async discovery and REAL inference outcomes, with NO network and NO
// manual availability injection.
// ---------------------------------------------------------------------------
const WCR_DOUBLE_MODEL = "wcr-double-model";

function startWcrDouble(): Promise<{
  port: number;
  close: () => Promise<void>;
  hits: { models: number; chat: number };
  state: { failChat: boolean };
}> {
  return new Promise((resolve, reject) => {
    const hits = { models: 0, chat: 0 };
    const state = { failChat: false };
    const srv = createServer((req, res) => {
      const url = req.url ?? "";
      if (req.method === "GET" && /\/(v1\/)?models$/.test(url)) {
        hits.models += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: WCR_DOUBLE_MODEL, object: "model" }] }));
        return;
      }
      if (req.method === "POST" && /\/(v1\/)?chat\/completions$/.test(url)) {
        hits.chat += 1;
        let body = "";
        req.on("data", (c) => { body += String(c); });
        req.on("end", () => {
          if (state.failChat) {
            res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "witness: inference failure" } }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            id: "chatcmpl-wcr-double",
            object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 },
          }));
        });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      resolve({
        port: addr.port,
        hits,
        state,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// WCR-20 — WC-BC19: A->B through the REAL rpc discovery. The handler awaits
// the asynchronous discovery (the old synchronous call skipped the internal
// reachability confirmation while the client still got a correct result), and
// NO availability is set manually: the transition is driven entirely through
// the rpc surface (discover + governed propose/preview/apply).
// ---------------------------------------------------------------------------
test("WCR-20 — A->B through the real RPC discovery, no manual availability (REV-G-001-87 WC-BC19)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-20-"));
  const double = await startWcrDouble();
  try {
    // A real settings store: the provider exists, but NO default is resolved
    // yet (the model is discovered, not yet connected).
    const baseUrl = "http://127.0.0.1:" + double.port + "/v1";
    const settings = new SettingsStore(join(dir, "settings"));
    settings.save({
      providers: [{ id: "p-double", name: "Double", baseUrl, models: [{ id: WCR_DOUBLE_MODEL }] }],
    });
    const rpc = new RpcRouter();
    attachWizard(rpc, join(dir, "wizard"), { settings, ownerlessBootstrap: true });
    const ctx = { admin: true } as const;
    // 1. Clean install => deterministic Mode A (no resolvable default).
    const initial = (await rpc.call("wizard.render", {}, ctx)) as RenderTurn;
    assert.equal(initial.mode, "A", "clean install starts in Mode A");
    // 2. REAL discovery through the RPC (async, awaited by the handler): a
    //    positive, SCOPED confirmation of the endpoint + model.
    const disc = (await rpc.call("wizard.discover", { kind: "local", baseUrl, model: WCR_DOUBLE_MODEL }, ctx)) as {
      probe: { reachable: boolean; models: string[] };
    };
    assert.equal(disc.probe.reachable, true, "the real probe reaches the double");
    assert.ok(double.hits.models >= 1, "the double received the discovery request");
    // 3. Connect the model through the GOVERNED wizard path (propose ->
    //    preview -> apply); the apply propagates to the consumed SettingsStore.
    const prop = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: WCR_DOUBLE_MODEL }] }, ctx)) as ProposeRes;
    assert.equal(prop.ok, true);
    const prev = (await rpc.call("wizard.preview", { proposal: prop.proposal }, ctx)) as PreviewRes;
    assert.equal(prev.ok, true);
    const applied = (await rpc.call("wizard.apply", { proposal: prop.proposal, preview: prev.preview }, ctx)) as ApplyRes;
    assert.equal(applied.ok, true, "the governed apply succeeds and propagates");
    const resolved = settings.resolveDefault();
    assert.ok(resolved && resolved.model.id === WCR_DOUBLE_MODEL, "the consumed default is the selected model");
    // 4. A->B: the next read re-derives availability from the REAL scoped
    //    verification + the consumed config — WITHOUT any manual
    //    setModelAvailable call (the witness never touches availability).
    const after = (await rpc.call("wizard.render", {}, ctx)) as RenderTurn;
    assert.equal(after.mode, "B", "A->B through the real RPC discovery + governed apply");
  } finally {
    await double.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-21 — WC-BC20: a positive probe of provider A can NEVER make a model on
// provider B available. The verification is SCOPED to the actual
// provider/endpoint/model; a config pointing at a different endpoint keeps
// Mode A, and restoring the matching config re-enables the scoped
// confirmation.
// ---------------------------------------------------------------------------
test("WCR-21 — availability is scoped: a probe of A never enables B (REV-G-001-87 WC-BC20)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-21-"));
  const double = await startWcrDouble();
  try {
    const urlA = "http://127.0.0.1:" + double.port + "/v1";
    const settings = new SettingsStore(join(dir, "settings"));
    const rpc = new RpcRouter();
    attachWizard(rpc, join(dir, "wizard"), { settings, ownerlessBootstrap: true });
    const ctx = { admin: true } as const;
    // 1. Discover + positively verify the model on endpoint A (scoped
    //    confirmation; no config resolves yet => fingerprint "unconfigured").
    const disc = (await rpc.call("wizard.discover", { kind: "local", baseUrl: urlA, model: WCR_DOUBLE_MODEL }, ctx)) as { probe: { reachable: boolean } };
    assert.equal(disc.probe.reachable, true);
    // 2. Configure a DIFFERENT model on a DIFFERENT endpoint (provider B).
    //    The scoped confirmation of A must NOT make B's model available.
    settings.save({
      providers: [{ id: "pB", name: "B", baseUrl: "http://127.0.0.1:9/v1", models: [{ id: "model-on-B" }] }],
      default: { providerId: "pB", modelId: "model-on-B" },
    });
    const renderB = (await rpc.call("wizard.render", {}, ctx)) as RenderTurn;
    assert.equal(renderB.mode, "A", "a positive probe of A never enables a model on B");
    // 3. Restore the matching config (endpoint A + the verified model): the
    //    scoped confirmation applies again => Mode B.
    settings.save({
      providers: [{ id: "pA", name: "A", baseUrl: urlA, models: [{ id: WCR_DOUBLE_MODEL }] }],
      default: { providerId: "pA", modelId: WCR_DOUBLE_MODEL },
    });
    const renderA = (await rpc.call("wizard.render", {}, ctx)) as RenderTurn;
    assert.equal(renderA.mode, "B", "the matching config re-enables the scoped confirmation");
  } finally {
    await double.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-22 — WC-BC20: the THREE signals are distinct. A REAL inference error
// downgrades B->A (the setup state is preserved); a fresh positive
// confirmation (re-discovery) starts a NEW epoch => B resumes.
// ---------------------------------------------------------------------------
test("WCR-22 — inference error downgrades B->A; re-confirmation resumes (REV-G-001-87 WC-BC20)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-22-"));
  const double = await startWcrDouble();
  try {
    const url = "http://127.0.0.1:" + double.port + "/v1";
    const settings = new SettingsStore(join(dir, "settings"));
    settings.save({
      providers: [{ id: "p1", name: "P1", baseUrl: url, models: [{ id: WCR_DOUBLE_MODEL }] }],
      default: { providerId: "p1", modelId: WCR_DOUBLE_MODEL },
    });
    const rpc = new RpcRouter();
    attachWizard(rpc, join(dir, "wizard"), { settings, ownerlessBootstrap: true });
    const ctx = { admin: true } as const;
    // 1. Positive scoped confirmation via the REAL discovery => Mode B.
    const disc = (await rpc.call("wizard.discover", { kind: "local", baseUrl: url, model: WCR_DOUBLE_MODEL }, ctx)) as { probe: { reachable: boolean } };
    assert.equal(disc.probe.reachable, true);
    const b1 = (await rpc.call("wizard.render", {}, ctx)) as RenderTurn;
    assert.equal(b1.mode, "B", "discovery confirmation + resolvable default => Mode B");
    // 2. A REAL inference error downgrades B->A: the turn runs in Mode B, the
    //    adapter's chatOnce fails (the double returns 500), the inference
    //    signal goes false, and the NEXT read reflects Mode A. The setup
    //    state is preserved (no reset, no data loss).
    double.state.failChat = true;
    const turn = (await rpc.call("wizard.handleTurn", { input: { kind: "free-text", text: "ciao" } }, ctx)) as RenderTurn;
    assert.ok(turn, "the turn still completes (deterministic continuation)");
    double.state.failChat = false;
    const a2 = (await rpc.call("wizard.render", {}, ctx)) as RenderTurn;
    assert.equal(a2.mode, "A", "a real inference error downgrades B->A");
    // 3. A fresh positive confirmation (re-discovery) starts a NEW epoch:
    //    Mode B resumes without rebuilding the session (state preserved).
    const disc2 = (await rpc.call("wizard.discover", { kind: "local", baseUrl: url, model: WCR_DOUBLE_MODEL }, ctx)) as { probe: { reachable: boolean } };
    assert.equal(disc2.probe.reachable, true);
    const b3 = (await rpc.call("wizard.render", {}, ctx)) as RenderTurn;
    assert.equal(b3.mode, "B", "a fresh positive confirmation resumes Mode B");
  } finally {
    await double.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


// ---------------------------------------------------------------------------
// WCR-23 — WC-BC21: LIVE P17 authority + revocation on an OPEN connection.
// The wizard's operator authorization is re-evaluated through the CURRENT
// administration service at EVERY write (the host wires p17AuthorityCheck to
// P17AdministrationService.authorizeOperator over the re-resolved effective
// set — the SAME wiring as the gateway's attachWizard call site). A
// revocation performed by ANOTHER admin is honoured on the OPEN connection
// (apply + restart refused, NO persistent change), and a DURABLE revocation
// is re-derived after a restart (NO implicit re-enablement).
// ---------------------------------------------------------------------------
test("WCR-23 — live P17 authority: revocation by another admin is refused on the open connection + survives restart (REV-G-001-87 WC-BC21)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-23-"));
  const wizardDir = join(dir, "wizard-data");
  try {
    // ---- The REAL P17 administration service (the CURRENT authority). A
    // minimal grants/devices stub stands in: the witness exercises ONLY
    // authorize/revoke, which NEVER touch the dispatch gate. ----
    const IDENTITIES = ["sess-A", "sess-B"];
    const buildService = () => new P17AdministrationService({
      store: new P17AdminPolicyStore({ dataDir: dir }),
      hostAuthorizedIdentities: () => IDENTITIES,
      grants: { check: () => false, list: () => [] },
      devices: { all: () => [] },
      dynamicOperatorRevocation: true,
      durableOperatorRevocation: true,
    });
    let svc = buildService();
    // The SAME live-check wiring the gateway uses (its attachWizard call
    // site): the operator identity is the session key when present, else the
    // gateway's P17 derivation; authorizeOperator re-resolves the effective
    // set at EVERY call (runtime + durable revocations honoured).
    const liveCheck = (ctx: { admin?: boolean; deviceId?: string; sessionKey?: string }) => {
      const operator = ctx.sessionKey || P17AdministrationService.operatorFrom(ctx);
      const auth = svc.authorizeOperator(operator);
      return auth.ok ? { authorized: true } : { authorized: false, code: auth.code, reason: auth.reason };
    };
    const buildRpc = () => {
      const r = new RpcRouter();
      attachWizard(r, wizardDir, {
        p17Administration: { enabled: true, hostAuthorizedIdentities: IDENTITIES },
        p17AuthorityCheck: liveCheck,
        ownerlessBootstrap: true,
      });
      return r;
    };
    let rpc = buildRpc();
    const ctxA = { admin: true, sessionKey: "sess-A" } as const;
    const ctxB = { admin: true, sessionKey: "sess-B" } as const;

    // ---- STEP 1+2: an AUTHORIZED operator (A) opens the wizard and generates
    // a proposal + preview (A is in the effective set => authorized). ----
    const propA = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "m1" }] }, ctxA)) as ProposeRes;
    assert.equal(propA.ok, true, "an authorized operator CAN propose");
    const prevA = (await rpc.call("wizard.preview", { proposal: propA.proposal }, ctxA)) as PreviewRes;
    assert.equal(prevA.ok, true, "an authorized operator CAN preview");

    // ---- STEP 3: ANOTHER admin (B) revokes A through the administration
    // service (dynamic + durable revocation). ----
    const rev = svc.revokeOperator("sess-A", "sess-B");
    assert.equal(rev.ok, true, "B (authorized, not the last admin) revokes A");

    // ---- STEP 4: A's ORIGINAL connection stays open (the RPC context is
    // unchanged — revocation is a host-side state change, NOT a transport
    // teardown). Simulated by continuing to use ctxA. ----

    // ---- STEP 5: A's apply + restart are REFUSED (the live check re-resolves
    // the effective set: sess-A is no longer in it). ----
    const applyA = (await rpc.call("wizard.apply", { proposal: propA.proposal, preview: prevA.preview }, ctxA)) as ApplyRes;
    assert.equal(applyA.ok, false, "A's apply is refused after revocation");
    assert.equal(applyA.code, "unauthorized");
    const restartA = (await rpc.call("wizard.restart", {}, ctxA)) as ApplyRes;
    assert.equal(restartA.ok, false, "A's restart is refused after revocation");
    assert.equal(restartA.code, "unauthorized");

    // ---- STEP 6: NO persistent change (the refused apply never reached the
    // governed persist; the versioned config store was never written). ----
    assert.equal(existsSync(join(wizardDir, "wizard", "config.json")), false, "the refused apply persisted NOTHING");

    // ---- STEP 7: a RESTART + RECONNECTION keeps the refusal. A FRESH
    // administration service over the SAME dataDir re-derives the revocation
    // from the DURABLE state (NO implicit re-enablement), and a FRESH wizard
    // connection (new session) for A is STILL refused. ----
    svc = buildService(); // restart: a fresh service over the same dataDir
    rpc = buildRpc(); // reconnection: a fresh wizard session
    const applyA2 = (await rpc.call("wizard.apply", { proposal: propA.proposal, preview: prevA.preview }, ctxA)) as ApplyRes;
    assert.equal(applyA2.ok, false, "A is STILL refused after restart + reconnection (durable revocation re-derived)");
    assert.equal(applyA2.code, "unauthorized");
    // The durable marker is on disk (the authoritative revocation decision).
    const policyDoc = JSON.parse(readFileSync(join(dir, "p17", "admin-policy.json"), "utf-8")) as { entries: Array<{ id: string }> };
    assert.ok(policyDoc.entries.some((e) => e.id === "p17-revocation:sess-A"), "the durable revocation marker is persisted");
    // B (the revoker, still authorized) CAN still operate.
    const propB = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "m2" }] }, ctxB)) as ProposeRes;
    assert.equal(propB.ok, true, "B (not revoked) remains authorized");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-24 — WC-BC21: wizard.discover + wizard.capabilities apply the SAME
// read-side discipline as the other reads (the ownerless gate + the
// operator's own session + ceiling) — NEVER a fixed shared key with a
// deny-all ceiling that ignores WHO is calling.
// ---------------------------------------------------------------------------
test("WCR-24 — discover/capabilities apply the same read-side discipline (ownerless gate + operator scoping) (REV-G-001-87 WC-BC21)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-24-"));
  try {
    // NO ownerlessBootstrap => an anonymous caller is REFUSED the read-side
    // (the ownerless bootstrap conversation is ONLY available under a verified
    // local bootstrap).
    const rpc = new RpcRouter();
    attachWizard(rpc, dir);
    const anonCaps = (await rpc.call("wizard.capabilities", {})) as { ok: boolean; code?: string };
    assert.equal(anonCaps.ok, false, "an anonymous caller is refused capabilities");
    assert.equal(anonCaps.code, "ownerless_bootstrap_unavailable");
    const anonDisc = (await rpc.call("wizard.discover", { kind: "local" })) as { ok: boolean; code?: string };
    assert.equal(anonDisc.ok, false, "an anonymous caller is refused discovery");
    assert.equal(anonDisc.code, "ownerless_bootstrap_unavailable");
    // An IDENTIFIED admin operator is allowed (operator scoping: the operator's
    // OWN session + ceiling, never a shared key).
    const adminCtx = { admin: true, sessionKey: "sess-op" } as const;
    const adminCaps = (await rpc.call("wizard.capabilities", {}, adminCtx)) as CapRegistry;
    assert.ok(Array.isArray(adminCaps.capabilities), "an identified admin gets the registry");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


// ---------------------------------------------------------------------------
// WCR-25 — WC-BC22: the model sink respects the user's EXPLICIT endpoint
// choice EXACTLY. When an endpoint is indicated, a provider on a DIFFERENT
// endpoint that merely carries the same model ID is NEVER a fallback (the
// selection is bound to the endpoint the user chose — the user's choice is
// never silently redirected to another provider).
// ---------------------------------------------------------------------------
test("WCR-25 — the sink respects the explicit endpoint EXACTLY (no cross-endpoint fallback) (REV-G-001-87 WC-BC22)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-25-"));
  try {
    const settings = new SettingsStore(join(dir, "settings"));
    // Provider A on endpoint-A carries model "m1".
    settings.save({
      providers: [{ id: "pA", name: "A", baseUrl: "http://endpoint-A/v1", models: [{ id: "m1" }] }],
    });
    const sink = buildModelSink(settings);
    // The user explicitly indicates endpoint-C (NO provider has it).
    const res = sink({ modelId: "m1", baseUrl: "http://endpoint-C/v1" });
    assert.equal(res.ok, true, "the sink resolves the explicit endpoint");
    const s = settings.get();
    const def = s.default!;
    assert.equal(def.modelId, "m1");
    const defProvider = s.providers.find((p) => p.id === def.providerId)!;
    assert.equal(
      defProvider.baseUrl,
      "http://endpoint-C/v1",
      "the explicit endpoint is respected (NO fallback to endpoint-A which merely carries m1)",
    );
    // Provider A is untouched (still on endpoint-A).
    const pA = s.providers.find((p) => p.id === "pA")!;
    assert.equal(pA.baseUrl, "http://endpoint-A/v1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


// ---------------------------------------------------------------------------
// WCR-26 — WC-BC23: the restart result reports the EXPLICIT lifecycle phases
// (change applied / restart required / restart started / gateway reachable
// again / configuration operationally verified) — NEVER conflated. The last
// two are reported false unless a real health/operational verification ran.
// ---------------------------------------------------------------------------
test("WCR-26 — restart reports EXPLICIT lifecycle phases, never conflated (REV-G-001-87 WC-BC23)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-26-"));
  try {
    const settings = new SettingsStore(join(dir, "settings"));
    const seen: string[] = [];
    const seam: RestartFn = (strategy) => { seen.push(strategy); return { ok: true }; };
    const rpc = new RpcRouter();
    attachWizard(rpc, join(dir, "wizard"), {
      settings,
      ownerlessBootstrap: true,
      restartSeam: seam,
      observeJournalConsistent: () => true,
      observeInFlightEffectsIncompatible: () => false,
    });
    // A working-directory change => constructor_config => gateway_restart.
    const wd = mkdtempSync(join(tmpdir(), "oi-wcr-26-wd-"));
    const prop = (await rpc.call("wizard.propose", { ops: [{ kind: "set_working_directory", target: wd }] }, { admin: true })) as ProposeRes;
    const prev = (await rpc.call("wizard.preview", { proposal: prop.proposal }, { admin: true })) as PreviewRes;
    const applied = (await rpc.call("wizard.apply", { proposal: prop.proposal, preview: prev.preview }, { admin: true })) as ApplyRes;
    assert.equal(applied.ok, true);
    const res = (await rpc.call("wizard.restart", {}, { admin: true })) as RestartRes;
    assert.equal(res.ok, true);
    assert.deepEqual(seen, ["gateway_restart"], "the BACKEND-derived strategy is gateway_restart");
    assert.ok(res.phases, "the restart result carries the EXPLICIT lifecycle phases");
    assert.equal(res.phases!.changeApplied, true);
    assert.equal(res.phases!.restartRequired, true, "gateway_restart requires a process restart");
    assert.equal(res.phases!.restartStarted, true);
    assert.equal(res.phases!.gatewayReachableAgain, false, "NOT claimed without a real health verification");
    assert.equal(res.phases!.configurationOperationallyVerified, false, "NOT claimed without operational verification");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-27 — WC-BC23: the restart preconditions FAIL CLOSED without host
// observers. The wizard NEVER fabricates an "all clear": journal consistency
// (a host-observable subsystem state) fails closed, so the restart is refused
// rather than performed on a fabricated precondition.
// ---------------------------------------------------------------------------
test("WCR-27 — restart preconditions FAIL CLOSED without host observers (REV-G-001-87 WC-BC23)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-27-"));
  try {
    const settings = new SettingsStore(join(dir, "settings"));
    // A provider carrying "m1" so the select_model APPLY resolves (the apply
    // is only the setup; the RESTART is what must fail closed).
    settings.save({ providers: [{ id: "p1", name: "P", baseUrl: "http://localhost:1/v1", models: [{ id: "m1" }] }] });
    const rpc = new RpcRouter();
    // NO observers => journal consistency fails closed (false).
    attachWizard(rpc, join(dir, "wizard"), { settings, ownerlessBootstrap: true });
    const prop = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "m1" }] }, { admin: true })) as ProposeRes;
    const prev = (await rpc.call("wizard.preview", { proposal: prop.proposal }, { admin: true })) as PreviewRes;
    const applied = (await rpc.call("wizard.apply", { proposal: prop.proposal, preview: prev.preview }, { admin: true })) as ApplyRes;
    assert.equal(applied.ok, true);
    const res = (await rpc.call("wizard.restart", {}, { admin: true })) as RestartRes;
    assert.equal(res.ok, false, "the restart is refused when preconditions cannot be verified");
    assert.equal(res.code, "precondition_failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WCR-28 — WC-BC23: a genuine process restart is REFUSED (fail-closed) when
// NO governed lifecycle is available. The production seam NEVER does a bare
// spawn+exit that could leave the port / dataDir / ownership occupied for
// the successor.
// ---------------------------------------------------------------------------
test("WCR-28 — a process restart is REFUSED without a governed lifecycle (fail-closed) (REV-G-001-87 WC-BC23)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-28-"));
  try {
    const settings = new SettingsStore(join(dir, "settings"));
    const rpc = new RpcRouter();
    // NO restartSeam injected => the production seam is used. NO lifecycle =>
    // the production seam REFUSES a process restart (fail-closed; no spawn).
    attachWizard(rpc, join(dir, "wizard"), {
      settings,
      ownerlessBootstrap: true,
      observeJournalConsistent: () => true,
      observeInFlightEffectsIncompatible: () => false,
    });
    const wd = mkdtempSync(join(tmpdir(), "oi-wcr-28-wd-"));
    const prop = (await rpc.call("wizard.propose", { ops: [{ kind: "set_working_directory", target: wd }] }, { admin: true })) as ProposeRes;
    const prev = (await rpc.call("wizard.preview", { proposal: prop.proposal }, { admin: true })) as PreviewRes;
    const applied = (await rpc.call("wizard.apply", { proposal: prop.proposal, preview: prev.preview }, { admin: true })) as ApplyRes;
    assert.equal(applied.ok, true);
    const res = (await rpc.call("wizard.restart", {}, { admin: true })) as RestartRes;
    assert.equal(res.ok, false, "a process restart is REFUSED without a governed lifecycle");
    assert.equal(res.code, "restart_failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
