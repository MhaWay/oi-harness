// WC01 — AUTHORITATIVE CAPABILITY REGISTRY witnesses (ALPHA-WC01, REV-G-001-81).
// Verifies: purity/determinism, fail-closed, schema-presence != usability,
// dependency resolution, permission + check gating, state derivation, compact
// index, setup status, config->composed helper, secret-freedom.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO constructor
// parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCapabilityRegistry,
  deriveConfiguredFromGatewayConfig,
  describeCapability,
  checkAvailability,
  listCapabilities,
  getSetupStatus,
  compactIndexForModel,
  CAPABILITY_DEFS,
} from "../src/capability-registry.ts";
import type { CapabilityRuntimeInput, CapabilityRegistry } from "../src/capability-registry.ts";

// Build a registry from a composed map (+ optional permissions/checks/suspended).
function buildReg(composed: Record<string, boolean>, extra: Partial<CapabilityRuntimeInput> = {}): CapabilityRegistry {
  return buildCapabilityRegistry({
    composed,
    permissions: extra.permissions ?? {},
    checkResults: extra.checkResults ?? {},
    suspended: extra.suspended ?? {},
    now: 1000,
  });
}

test("WC01-01: registry is PURE + DETERMINISTIC — identical input yields deep-equal output, input not mutated", () => {
  const input: CapabilityRuntimeInput = { composed: { "runtime.governed": true }, now: 42 };
  const snapshot = JSON.parse(JSON.stringify(input));
  const a = buildCapabilityRegistry(input);
  const b = buildCapabilityRegistry(input);
  assert.deepEqual(a, b);
  assert.deepEqual(input, snapshot, "buildCapabilityRegistry must not mutate its input");
  assert.equal(a.generatedAt, 42);
});

test("WC01-02: fail-closed — an unknown capability id is never optimistic", () => {
  const r = buildReg({});
  const res = checkAvailability(r, "capacita-inesistente");
  assert.equal(res.available, false);
  assert.equal(res.state, "unavailable");
  assert.equal(describeCapability(r, "capacita-inesistente"), undefined);
});

test("WC01-03: schema presence != usability — REV-G-001-81 §4 example table", () => {
  // WhatsApp: installed but NOT configured => "installed", NOT operational.
  const r1 = buildReg({ "runtime.governed": true });
  const wa = describeCapability(r1, "channels.whatsapp");
  assert.ok(wa);
  assert.equal(wa.installed, true);
  assert.equal(wa.configured, false);
  assert.equal(wa.operational, false);
  assert.equal(wa.state, "installed");
  // Scheduler: composed + permission granted but SUSPENDED => "suspended".
  const r2 = buildReg({ "automation.scheduler": true }, { permissions: { "automation.schedule": true }, suspended: { "automation.scheduler": true } });
  const sch = describeCapability(r2, "automation.scheduler");
  assert.ok(sch);
  assert.equal(sch.configured, true);
  assert.equal(sch.operational, false);
  assert.equal(sch.state, "suspended");
  // diagnostics.export: installed=false => "unavailable" even if composed.
  const r3 = buildReg({ "diagnostics.export": true });
  const diag = describeCapability(r3, "diagnostics.export");
  assert.ok(diag);
  assert.equal(diag.installed, false);
  assert.equal(diag.state, "unavailable");
  // memory.governed: composed + dependency runtime.governed operational => operational.
  const r4 = buildReg({ "runtime.governed": true, "memory.governed": true });
  const mem = describeCapability(r4, "memory.governed");
  assert.ok(mem);
  assert.equal(mem.operational, true);
  assert.equal(mem.state, "operational");
});

test("WC01-04: permission gating — a capability requiring a permission is NOT operational without it; reason names it", () => {
  const without = buildReg({ "automation.scheduler": true });
  const s1 = describeCapability(without, "automation.scheduler");
  assert.ok(s1);
  assert.equal(s1.configured, true);
  assert.equal(s1.operational, false);
  assert.equal(s1.state, "configured");
  assert.match(s1.stateReason, /autorizzazioni/);
  const withPerm = buildReg({ "automation.scheduler": true }, { permissions: { "automation.schedule": true } });
  const s2 = describeCapability(withPerm, "automation.scheduler");
  assert.ok(s2);
  assert.equal(s2.operational, true);
  assert.equal(s2.state, "operational");
});

test("WC01-05: check gating — a capability whose operational check fails is NOT operational; reason names the check", () => {
  const base = { "runtime.governed": true, "channels.whatsapp": true };
  const failCheck = buildReg(base, { checkResults: { "whatsapp.transport.status": false } });
  const w1 = describeCapability(failCheck, "channels.whatsapp");
  assert.ok(w1);
  assert.equal(w1.configured, true);
  assert.equal(w1.operational, false);
  assert.equal(w1.state, "configured");
  assert.match(w1.stateReason, /verifica non superata/);
  const passCheck = buildReg(base, { checkResults: { "whatsapp.transport.status": true } });
  const w2 = describeCapability(passCheck, "channels.whatsapp");
  assert.ok(w2);
  assert.equal(w2.operational, true);
  assert.equal(w2.state, "operational");
});

test("WC01-06: nested dependency resolution — governed chain settles operational; breaking the root blocks the chain (fail-closed)", () => {
  const chain = ["runtime.governed", "administration.p17", "identity.p19a", "continuity.p19b"];
  const composed: Record<string, boolean> = {};
  for (const id of chain) composed[id] = true;
  const r1 = buildReg(composed);
  for (const id of chain) {
    const c = describeCapability(r1, id);
    assert.ok(c);
    assert.equal(c.operational, true, id + " should be operational with the full chain composed");
    assert.equal(c.state, "operational");
  }
  // Breaking the root (runtime.governed not composed) => whole chain non-operational.
  const r2 = buildReg({ "administration.p17": true, "identity.p19a": true, "continuity.p19b": true });
  const admin = describeCapability(r2, "administration.p17");
  assert.ok(admin);
  assert.equal(admin.configured, true);
  assert.equal(admin.operational, false);
  assert.equal(admin.state, "configured");
  const cont = describeCapability(r2, "continuity.p19b");
  assert.ok(cont);
  assert.equal(cont.operational, false);
  const avail = checkAvailability(r2, "continuity.p19b");
  assert.equal(avail.available, false);
  assert.ok(avail.missingDependencies.includes("identity.p19a"));
});

test("WC01-07: compactIndexForModel — excludes unavailable by default; includeUnavailable returns all", () => {
  const r = buildReg({ "runtime.governed": true });
  const compact = compactIndexForModel(r);
  const ids = compact.map((c) => c.id);
  assert.ok(!ids.includes("diagnostics.export"), "unavailable cap must be excluded by default");
  for (const c of compact) {
    assert.equal(typeof c.id, "string");
    assert.equal(typeof c.name, "string");
    assert.equal(typeof c.oneLiner, "string");
    assert.ok(["operational", "configured", "installed", "suspended", "unavailable"].includes(c.state));
  }
  const full = compactIndexForModel(r, { includeUnavailable: true });
  assert.equal(full.length, r.capabilities.length);
  assert.ok(full.map((c) => c.id).includes("diagnostics.export"));
});

test("WC01-08: getSetupStatus — groups by state, counts sum to total, groups match counts", () => {
  const r = buildReg({ "runtime.governed": true, "memory.governed": true });
  const st = getSetupStatus(r);
  const total = st.counts.operational + st.counts.configured + st.counts.installed + st.counts.suspended + st.counts.unavailable;
  assert.equal(total, r.capabilities.length);
  assert.ok(st.operational.includes("runtime.governed"));
  assert.ok(st.unavailable.includes("diagnostics.export"));
  assert.match(st.summary, /operative/);
  assert.equal(st.configured.length, st.counts.configured);
  assert.equal(st.installed.length, st.counts.installed);
});

test("WC01-09: deriveConfiguredFromGatewayConfig — maps gates to composed; absent/false yields no entry (fail-closed)", () => {
  const empty = deriveConfiguredFromGatewayConfig({});
  assert.equal(empty["runtime.governed"], undefined);
  assert.equal(empty["automation.scheduler"], true); // ungated
  assert.equal(empty["automation.minions"], true); // ungated
  const governed = deriveConfiguredFromGatewayConfig({ presenceGoverned: true });
  assert.equal(governed["runtime.governed"], true);
  assert.equal(governed["memory.governed"], true);
  const p17 = deriveConfiguredFromGatewayConfig({ p17Administration: { enabled: true, durableOperatorRevocation: true } });
  assert.equal(p17["administration.p17"], true);
  assert.equal(p17["authority.revocation"], true);
  const p17b = deriveConfiguredFromGatewayConfig({ p17Administration: { enabled: true } });
  assert.equal(p17b["administration.p17"], true);
  assert.equal(p17b["authority.revocation"], undefined);
  assert.equal(deriveConfiguredFromGatewayConfig({ overlay: "off" })["network.overlay"], undefined);
  assert.equal(deriveConfiguredFromGatewayConfig({ overlay: "tailscale" })["network.overlay"], true);
  assert.equal(deriveConfiguredFromGatewayConfig({ telegram: { developmentOnly: true } })["channels.telegram"], true);
});

test("WC01-10: listCapabilities — filters by category and state; onlyAvailableImplementation drops unavailable", () => {
  const r = buildReg({ "runtime.governed": true });
  const all = listCapabilities(r);
  assert.equal(all.length, CAPABILITY_DEFS.length);
  const channels = listCapabilities(r, { category: "channels" });
  assert.ok(channels.length > 0);
  for (const c of channels) assert.equal(c.category, "channels");
  const installedState = listCapabilities(r, { state: "installed" });
  for (const c of installedState) assert.equal(c.state, "installed");
  const availImpl = listCapabilities(r, { onlyAvailableImplementation: true });
  for (const c of availImpl) assert.equal(c.installed, true);
  assert.ok(!availImpl.some((c) => c.id === "diagnostics.export"));
});

test("WC01-11: secret-free — no credential-like material in any registry string (full redaction witnesses belong to WC05)", () => {
  const r = buildReg({ "runtime.governed": true, "channels.whatsapp": true, "channels.telegram": true });
  const blob = JSON.stringify(r);
  assert.ok(!/sk-[A-Za-z0-9]{8,}/.test(blob), "no OpenAI-style keys");
  assert.ok(!/Bearer\s+[A-Za-z0-9]{8,}/.test(blob), "no bearer tokens");
  assert.ok(!/api[_-]?key\s*[:=]\s*["'][A-Za-z0-9]/i.test(blob), "no api_key assignments");
  assert.ok(!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(blob), "no private keys");
});
