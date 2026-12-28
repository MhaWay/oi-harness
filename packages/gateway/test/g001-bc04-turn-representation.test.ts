// BC04 (REV-G-001-98 §4): the operational representation handed to the model
// DERIVES FROM THE REAL CONDITIONS OF THE TURN — callable set vs catalog,
// Obsidian state from the ACTUAL configuration, perimeter from the record.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authoritativeStateBlockForTest } from "../src/wizard-rpc.ts";
import type { ConfigToolContext } from "../src/config-tools.ts";

const settingsFake = { get: () => ({}) } as never;

function ctx(opts: { catalog?: Array<{ id: string; state?: string }>; appliedOps?: Array<{ kind: string; target: string }> }): ConfigToolContext {
  const compactIndex = (opts.catalog ?? []).map((c) => ({ id: c.id, name: c.id, oneLiner: "", state: c.state ?? "available" }));
  return {
    registry: { compactIndex } as never,
    ceiling: {} as never,
    store: {} as never,
    applied: () => ({ version: 3, appliedOps: opts.appliedOps ?? [] }),
  };
}

const withEnv = async (vault: string | undefined, fn: () => void) => {
  const prev = process.env.OH_OBSIDIAN_VAULT;
  if (vault === undefined) delete process.env.OH_OBSIDIAN_VAULT;
  else process.env.OH_OBSIDIAN_VAULT = vault;
  try { fn(); } finally {
    if (prev === undefined) delete process.env.OH_OBSIDIAN_VAULT;
    else process.env.OH_OBSIDIAN_VAULT = prev;
  }
};

import { buildCapabilityRegistry } from "../src/capability-registry.ts";

// REV-G-001-100 §1: witnesses built through the REAL capability composition
// (buildCapabilityRegistry with canonical id "integration.obsidian"), never
// synthetic catalog identifiers.
const ceilingWith = (kinds: string[]) => ({ operatorAuthorityKinds: new Set(kinds), grantedPermissions: new Set<string>(), sessionAllowedKinds: new Set<string>() });
const realCtx = (composed: Record<string, boolean>, opts?: { suspended?: Record<string, boolean>; ceiling?: unknown; appliedOps?: Array<{ kind: string; target: string }> }): ConfigToolContext => {
  const registry = buildCapabilityRegistry({ composed, suspended: opts?.suspended ?? {} });
  return {
    registry: registry as never,
    ceiling: (opts?.ceiling ?? ceilingWith([])) as never,
    store: {} as never,
    applied: () => ({ version: 3, appliedOps: opts?.appliedOps ?? [] }),
  };
};

test("BC04-T1 POSITIVE (real composition): configured + operational + vault exists + obsidian tool callable => all four YES", () => {
  const vault = mkdtempSync(join(tmpdir(), "oi-bc04-v-"));
  withEnv(vault, () => {
    const b = authoritativeStateBlockForTest(settingsFake, realCtx({ "integration.obsidian": true }, { ceiling: ceilingWith(["enable_capability"]), appliedOps: [{ kind: "enable_capability", target: "integration.obsidian" }] }), ["wizard.render", "obsidian_write"]);
    assert.match(b, /stato registro: operational/);
    assert.match(b, /autorizzata per l'operatore corrente: sì \(decisione effettiva dell'autorità: abilitazione applicata nel record\)/);
    assert.match(b, /Operazione effettivamente consentita in questo turno: sì/);
  });
  rmSync(vault, { recursive: true, force: true });
});

test("BC04-T2 NEGATIVE (real composition): vault EXISTS but operator NOT authorized (not composed) => authorization NO", () => {
  const vault = mkdtempSync(join(tmpdir(), "oi-bc04-neg-"));
  withEnv(vault, () => {
    const b = authoritativeStateBlockForTest(settingsFake, realCtx({ "integration.obsidian": false }), ["wizard.render"]);
    assert.match(b, /stato registro: installed/);
    assert.match(b, /risorsa disponibile: sì; autorizzata per l'operatore corrente: no \(l'autorità dell'operatore corrente non\(abilita\)\(enable_capability\)\)/);
  });
  rmSync(vault, { recursive: true, force: true });
});

test("BC04-T3 NEGATIVE (real composition): composed but SUSPENDED at runtime => not authorized", () => {
  const vault = mkdtempSync(join(tmpdir(), "oi-bc04-sus-"));
  withEnv(vault, () => {
    const b = authoritativeStateBlockForTest(settingsFake, realCtx({ "integration.obsidian": true }, { suspended: { "integration.obsidian": true }, ceiling: ceilingWith(["enable_capability"]) }), ["wizard.render", "obsidian_write"]);
    assert.match(b, /stato registro: suspended/);
    assert.match(b, /autorizzata per l'operatore corrente: no \(abilitazione non applicata nel record governato\)/);
  });
  rmSync(vault, { recursive: true, force: true });
});

test("BC04-T4 nothing composed, no vault => all four NO", () => {
  withEnv(undefined, () => {
    const b = authoritativeStateBlockForTest(settingsFake, realCtx({}), ["wizard.render"]);
    assert.match(b, /configurata: no; risorsa disponibile: no; autorizzata per l'operatore corrente: no \(l'autorità dell'operatore corrente non\(abilita\)\(enable_capability\)\)/);
    const b2 = authoritativeStateBlockForTest(settingsFake, realCtx({}, { ceiling: {} }), ["wizard.render"]);
    assert.match(b2, /autorizzata per l'operatore corrente: da verificare al momento dell'utilizzo/);
  });
});

test("BC04-T5 perimeter active => confinement stated from the record", () => {
  withEnv(undefined, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({ appliedOps: [{ kind: "set_working_directory", target: "/tmp/oi-bc04-per" }] }), ["wizard.render"]);
    assert.match(b, /perimetro di lavoro attivo/);
    assert.match(b, /confinate a \/tmp\/oi-bc04-per/);
  });
});

test("BC04-T6 callable set vs catalog: catalog-only capabilities named NOT callable this turn", () => {
  withEnv(undefined, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({ catalog: [{ id: "exec" }, { id: "read_file" }, { id: "integration.obsidian" }] }), ["wizard.render", "wizard.preview"]);
    assert.match(b, /Strumenti effettivamente invocabili in questo turno: wizard\.render, wizard\.preview/);
    assert.match(b, /Capacità nel catalogo ma NON invocabili in questo turno: exec, read_file, integration\.obsidian/);
    assert.doesNotMatch(b, /Strumenti effettivamente disponibili/);
  });
});
