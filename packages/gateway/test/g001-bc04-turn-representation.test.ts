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

test("BC04-T1 configured + resource available + authorized + permitted => all four YES", () => {
  const vault = mkdtempSync(join(tmpdir(), "oi-bc04-v-"));
  withEnv(vault, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({ catalog: [{ id: "obsidian_write", state: "available" }] }), ["wizard.render", "obsidian_write"]);
    assert.match(b, /configurata: sì; risorsa disponibile: sì; autorizzata per l'operatore corrente: sì; operazione effettivamente consentita in questo turno: sì/);
  });
  rmSync(vault, { recursive: true, force: true });
});

test("BC04-T2 nothing configured => all four NO", () => {
  withEnv(undefined, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({}), ["wizard.render"]);
    assert.match(b, /configurata: no; risorsa disponibile: no; autorizzata per l'operatore corrente: no; operazione effettivamente consentita in questo turno: no/);
  });
});

test("BC04-T3 installed but NOT authorized (registry disabled) => resource may exist, authorization NO", () => {
  withEnv(undefined, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({ catalog: [{ id: "obsidian_write", state: "disabled" }, { id: "obsidian_list", state: "disabled" }] }), ["wizard.render"]);
    assert.match(b, /autorizzata per l'operatore corrente: no/);
  });
});

test("BC04-T4 perimeter active => confinement stated from the record", () => {
  withEnv(undefined, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({ appliedOps: [{ kind: "set_working_directory", target: "/tmp/oi-bc04-per" }] }), ["wizard.render"]);
    assert.match(b, /perimetro di lavoro attivo/);
    assert.match(b, /confinate a \/tmp\/oi-bc04-per/);
  });
});

test("BC04-T5 callable set vs catalog: catalog-only capabilities named NOT callable this turn", () => {
  withEnv(undefined, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({ catalog: [{ id: "exec" }, { id: "read_file" }, { id: "obsidian_write" }] }), ["wizard.render", "wizard.preview"]);
    assert.match(b, /Strumenti effettivamente invocabili in questo turno: wizard\.render, wizard\.preview/);
    assert.match(b, /Capacità nel catalogo ma NON invocabili in questo turno: exec, read_file, obsidian_write/);
    assert.doesNotMatch(b, /Strumenti effettivamente disponibili/);
  });
});

test("BC04-T6 NEGATIVE CONTROL: vault EXISTS but operator NOT authorized => authorization NO, permission NO", () => {
  const vault = mkdtempSync(join(tmpdir(), "oi-bc04-neg-"));
  withEnv(vault, () => {
    const b = authoritativeStateBlockForTest(settingsFake, ctx({ catalog: [{ id: "obsidian_write", state: "disabled" }] }), ["wizard.render"]);
    assert.match(b, /configurata: sì; risorsa disponibile: sì; autorizzata per l'operatore corrente: no; operazione effettivamente consentita in questo turno: no/);
  });
  rmSync(vault, { recursive: true, force: true });
});
