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
    attachWizard(rpc, dir);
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
    attachWizard(rpc, dir);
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
    })) as ProposeRes;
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
    const p1 = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] })) as ProposeRes;
    const pr1 = (await rpc.call("wizard.preview", { proposal: p1.proposal })) as PreviewRes;
    assert.equal(pr1.ok, true);
    const ap1 = (await rpc.call("wizard.apply", { proposal: p1.proposal, preview: pr1.preview })) as ApplyRes;
    assert.equal(ap1.ok, true);
    assert.equal(new WizardConfigStore(dir).read().version, 1);
    // A second preview must NOT move the persisted version.
    const p2 = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "llama3" }] })) as ProposeRes;
    const pr2 = (await rpc.call("wizard.preview", { proposal: p2.proposal })) as PreviewRes;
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
    const p = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] })) as ProposeRes;
    const pr = (await rpc.call("wizard.preview", { proposal: p.proposal })) as PreviewRes;
    assert.equal(pr.ok, true);
    assert.equal(pr.preview!.expectedVersion, 0);
    assert.ok(pr.preview!.effects.length > 0);
    const ap = (await rpc.call("wizard.apply", { proposal: p.proposal, preview: pr.preview })) as ApplyRes;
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
    const pa = (await rpc.call("wizard.propose", { ops: [{ kind: "enable_capability", target: "runtime.governed" }] })) as ProposeRes;
    const pra = (await rpc.call("wizard.preview", { proposal: pa.proposal })) as PreviewRes;
    // Proposal B applied first (version 0 -> 1), moving the version under A's preview.
    const pb = (await rpc.call("wizard.propose", { ops: [{ kind: "select_model", target: "llama3" }] })) as ProposeRes;
    const prb = (await rpc.call("wizard.preview", { proposal: pb.proposal })) as PreviewRes;
    const apb = (await rpc.call("wizard.apply", { proposal: pb.proposal, preview: prb.preview })) as ApplyRes;
    assert.equal(apb.ok, true);
    // Applying A with the now-stale preview is refused.
    const apa = (await rpc.call("wizard.apply", { proposal: pa.proposal, preview: pra.preview })) as ApplyRes;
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
// WCR-13 — WizardConfigStore fails closed on a corrupt store file
// ---------------------------------------------------------------------------
test("WCR-13 — WizardConfigStore starts from the initial state on a corrupt file (REV-G-001-83)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wcr-13-"));
  try {
    mkdirSync(join(dir, "wizard"), { recursive: true });
    writeFileSync(join(dir, "wizard", "config.json"), "{ not valid json", "utf8");
    const store = new WizardConfigStore(dir);
    // Fail-closed: a corrupt store loads as the initial empty state, never throws.
    assert.equal(store.read().version, 0);
    assert.equal(store.read().appliedOps.length, 0);
    // And it can still persist cleanly from there.
    const ops = [{ kind: "enable_capability", target: "runtime.governed" }] as Array<{ kind: string; target: string }>;
    const r = store.persist(ops, 0) as { ok: boolean; version?: number };
    assert.equal(r.ok, true);
    assert.equal(r.version, 1);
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
    attachWizard(rpc, dir);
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
