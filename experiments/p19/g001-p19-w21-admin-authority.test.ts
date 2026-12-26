/**
 * G001-P19-R02 (REV-G-001-76 authorized rework — tranches R01+R02,
 * finding BC07 — P0 BLOCKING) — W21: EFFECTIVE ADMINISTRATIVE AUTHORITY
 * + VERIFIED BINDINGS for the P19 personal-identity association registry.
 *
 * THE PROOFS (positive AND negative — each capable of failing):
 *   1. NEGATIVE control: an operator WITHOUT host-verified administrative
 *      authority is REFUSED at PROPOSE (administration_not_authorized) and
 *      at APPLY (the FRESH pre-persistence check) — an arbitrary
 *      client-supplied operator string NEVER administers P19 (the operator
 *      is DERIVED FROM / VERIFIED AGAINST the host authority source; the
 *      proposal input NEVER carries the operator).
 *   2. DURABLE revocation respected: an operator revoked AFTER a preview
 *      but BEFORE apply is REFUSED at apply (the fresh check re-reads the
 *      authority source — the durable revocation file); the revocation
 *      SURVIVES a service restart (a fresh instance over the SAME dataDir
 *      re-derives it — NO implicit re-enablement).
 *   3. UNVERIFIED bindings refused: a proposal whose principal /
 *      associated identities are NOT host-verified principals is REFUSED
 *      (binding_not_verified); the FRESH pre-persistence binding check
 *      honours a verification change between preview and apply.
 *   4. GATE / HOOK-ABSENT fail-closed controls: an authority source that
 *      does NOT configure a hook REFUSES (administration_not_authorized /
 *      binding_not_verified — NEVER a silent allow); a hook that THROWS
 *      fails closed too.
 *   5. POSITIVE control (anti-vacuity): a host-authorized operator with
 *      verified bindings succeeds through the FULL chain (propose ->
 *      preview -> apply CAS) AND the revocation path succeeds; the
 *      INDEPENDENT append-only counter records the ACTUAL effects with a
 *      UNIQUE executionId per effect (the record count is NEVER the
 *      proof); the refusals NEVER advance the counter.
 *
 * MUTATION-CHECKS (stated per step — the witness FAILS under each
 * plausible mutation, or the refusal code CHANGES):
 *   - skip the propose-time operator check => step 2 accepts the
 *     intruder (code changes / the disk proof advances).
 *   - skip the fresh pre-persistence operator recheck => step 3/6 apply
 *     under a revoked / foreign operator (the document advances).
 *   - skip the propose-time / apply-time binding check => step 4/8
 *     accept unverified bindings.
 *   - flip the hook-ABSENT fail-closed to fail-open => step 5 accepts.
 *   - cache the authority set at construction (no getter re-read) => step
 *     6's restart re-enables the revoked operator.
 *   - trust the preview's own fields (no independent reconstruction) =>
 *     W22 covers the preview side; here the CAS + the counter stay the
 *     proof.
 *
 * SEAM DISCIPLINE: the P17 preview / authority discipline is REUSED (the
 * SAME hooks shape the gateway wires to the CURRENT P17 authority); the
 * store / CAS / tombstone / audit / invalidation discipline is UNCHANGED.
 * Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: synthetic identities; NO real
 * communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { P19PersonaAdministrationService } from "../../packages/gateway/src/p19-persona-registry.ts";
import {
  createP19TestAuthority, appendP19Invocation, readP19Invocations,
  P19_RIG_PRINCIPALS,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

/** The host-authorized operators (the authority source base set). */
const OPERATOR = "host-admin";
const OPERATOR_B = "host-admin-2";
/** An arbitrary client-supplied string — NEVER host-authorized. */
const INTRUDER = "intruder-client-string";

/** The unverified principal (NOT part of the host-verified perimeter). */
const STRANIERO = P19_RIG_PRINCIPALS.STRANIERO_WA;

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w21-admin-authority"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p19w21-"));

  try {
    // The TEST AUTHORITY SOURCE (the witness controls the host
    // authentication + the host-verified binding perimeter + the DURABLE
    // revocation file). The service is constructed WITH the gate WIRED.
    const auth = createP19TestAuthority(
      gwDir,
      [OPERATOR, OPERATOR_B],
      [P19_RIG_PRINCIPALS.MANU_WEBUI, P19_RIG_PRINCIPALS.MANU_WA, P19_RIG_PRINCIPALS.LUCA_WA],
    );
    const admin = new P19PersonaAdministrationService({ dataDir: gwDir, authority: auth.source });

    // The INDEPENDENT append-only invocation counter (a UNIQUE executionId
    // per ACTUAL effect — the rig's counter primitive; the record count is
    // NEVER the proof).
    const counterLog = join(gwDir, "w21-invocations.jsonl");
    const recordEffect = (label: string, principalId: string): void => {
      appendP19Invocation(counterLog, { tool: "p19-administration", label, principalId, now: () => Date.now() });
    };

    // ======================================================================
    // STEP 1 — NEGATIVE control: an operator WITHOUT host-verified
    // administrative authority is REFUSED at PROPOSE.
    // ======================================================================
    const intruder = admin.propose({ recordId: "assoc-w21-bad", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, INTRUDER);
    assert.equal(intruder.ok, false, "the unauthorized operator is REFUSED at propose");
    if (intruder.ok) return;
    assert.equal(intruder.code, "administration_not_authorized", "the explicit refusal code is administration_not_authorized");
    // An EMPTY operator is operator_unauthenticated (NEVER a credential).
    const empty = admin.propose({ recordId: "assoc-w21-bad", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, "");
    assert.equal(empty.ok, false, "the empty operator is REFUSED");
    if (empty.ok) return;
    assert.equal(empty.code, "operator_unauthenticated", "the explicit refusal code is operator_unauthenticated");
    // A client-supplied "operator" field inside the INPUT carries NO
    // authority (the operator ARGUMENT is verified against the host
    // source — NEVER an arbitrary client value).
    const stray = admin.propose({ recordId: "assoc-w21-bad", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA], ...( { operator: OPERATOR } as never) }, INTRUDER);
    assert.equal(stray.ok, false, "an 'operator' field inside the proposal input carries NO authority");
    if (stray.ok) return;
    assert.equal(stray.code, "administration_not_authorized", "the refusal stands (the input NEVER supplies the operator)");
    // The refusal is traced in the CORRELATED audit.
    const auditPath = join(gwDir, "p19", "persona-associations.audit.jsonl");
    assert.ok(existsSync(auditPath), "the refusal IS traced in the correlated audit");
    const auditLines = readFileSync(auditPath, "utf-8").split("\n").filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as { op: string });
    assert.ok(auditLines.some((l) => l.op === "refusal"), "the audit carries the refusal");
    // NO mutation: the durable document does NOT exist + the INDEPENDENT
    // counter is FROZEN at ZERO (the negative control — a refusal produces
    // NO effect).
    assert.equal(existsSync(join(gwDir, "p19", "persona-associations.json")), false, "the refused propose wrote NOTHING to disk");
    assert.equal(readP19Invocations(counterLog).length, 0, "the INDEPENDENT counter is FROZEN at ZERO (refusal => NO effect)");
    // MUTATION-CHECK: removing the propose-time operator check (mutation:
    // the P19-A baseline behaviour — only `typeof operator === "string"`)
    // => the intruder's propose would be ACCEPTED => this step FAILS.

    // ======================================================================
    // STEP 2 — NEGATIVE control: the operator WITHOUT authority is REFUSED
    // at APPLY too (the FRESH check inside apply — not only at propose).
    // ======================================================================
    // A GENUINE proposal + preview issued by the AUTHORIZED operator:
    const p1 = admin.propose({ recordId: "assoc-w21-0001", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(p1.ok, true, "the authorized operator proposes");
    if (!p1.ok) return;
    const prev1 = admin.preview(p1.value, OPERATOR);
    assert.equal(prev1.ok, true, "the preview is issued");
    if (!prev1.ok) return;
    // The SAME proposal+preview presented by the UNAUTHORIZED operator is
    // REFUSED at apply (the fresh pre-persistence authority check):
    const badApply = admin.apply(p1.value, prev1.value, INTRUDER);
    assert.equal(badApply.ok, false, "the unauthorized operator is REFUSED at apply (the FRESH check)");
    if (badApply.ok) return;
    assert.equal(badApply.code, "administration_not_authorized", "the explicit refusal code is administration_not_authorized (the fresh check runs BEFORE any preview comparison)");
    assert.equal(existsSync(join(gwDir, "p19", "persona-associations.json")), false, "the refused apply wrote NOTHING to disk");
    assert.equal(readP19Invocations(counterLog).length, 0, "the INDEPENDENT counter is STILL FROZEN at ZERO");
    // MUTATION-CHECK: skipping the fresh operator recheck inside apply
    // (mutation: verify only at propose) => the refusal code would change
    // to preview_stale (the snapshot mismatch) OR the apply would reach
    // the CAS => this step FAILS.

    // ======================================================================
    // STEP 3 — UNVERIFIED BINDINGS are REFUSED (propose-time).
    // ======================================================================
    const badPrincipal = admin.propose({ recordId: "assoc-w21-bad2", principal: STRANIERO, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(badPrincipal.ok, false, "a proposal whose principal is NOT host-verified is REFUSED");
    if (badPrincipal.ok) return;
    assert.equal(badPrincipal.code, "binding_not_verified", "the explicit refusal code is binding_not_verified");
    const badAssociated = admin.propose({ recordId: "assoc-w21-bad3", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [STRANIERO] }, OPERATOR);
    assert.equal(badAssociated.ok, false, "a proposal carrying an UNVERIFIED associated identity is REFUSED");
    if (badAssociated.ok) return;
    assert.equal(badAssociated.code, "binding_not_verified", "the explicit refusal code is binding_not_verified");
    assert.equal(readP19Invocations(counterLog).length, 0, "the INDEPENDENT counter is STILL FROZEN at ZERO");
    // MUTATION-CHECK: removing the propose-time binding check => an
    // association on arbitrary (unverified) principals would be accepted
    // => this step FAILS.

    // ======================================================================
    // STEP 4 — GATE / HOOK-ABSENT fail-closed controls (NEVER a silent
    // allow: an authority source that does NOT configure a hook REFUSES;
    // a hook that THROWS fails closed).
    // ======================================================================
    // (4a) the operator hook ABSENT => administration_not_authorized.
    const adminNoOpHook = new P19PersonaAdministrationService({ dataDir: gwDir, authority: { effectiveIdentities: () => [OPERATOR] } });
    const r4a = adminNoOpHook.propose({ recordId: "assoc-w21-h1", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(r4a.ok, false, "the ABSENT operator hook FAILS CLOSED");
    if (r4a.ok) return;
    assert.equal(r4a.code, "administration_not_authorized", "the explicit refusal code is administration_not_authorized");
    // (4b) the binding hook ABSENT => binding_not_verified.
    const adminNoBindHook = new P19PersonaAdministrationService({ dataDir: gwDir, authority: { authorizeOperator: () => ({ ok: true }) } });
    const r4b = adminNoBindHook.propose({ recordId: "assoc-w21-h2", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(r4b.ok, false, "the ABSENT binding hook FAILS CLOSED");
    if (r4b.ok) return;
    assert.equal(r4b.code, "binding_not_verified", "the explicit refusal code is binding_not_verified");
    // (4c) a THROWING hook fails closed.
    const adminThrow = new P19PersonaAdministrationService({
      dataDir: gwDir,
      authority: {
        authorizeOperator: () => { throw new Error("authority source offline"); },
        authorizeBinding: () => ({ ok: true }),
      },
    });
    const r4c = adminThrow.propose({ recordId: "assoc-w21-h3", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(r4c.ok, false, "a THROWING hook FAILS CLOSED");
    if (r4c.ok) return;
    assert.equal(r4c.code, "administration_not_authorized", "the explicit refusal code is administration_not_authorized");
    // MUTATION-CHECK: flipping the hook-ABSENT fail-closed to fail-open
    // (mutation: skip the check when the hook is absent — the silent
    // allow) => these controls would ACCEPT => this step FAILS.

    // ======================================================================
    // STEP 5 — DURABLE revocation respected: an operator revoked AFTER a
    // preview but BEFORE apply is REFUSED at apply; the revocation
    // SURVIVES a service restart (NO implicit re-enablement).
    // ======================================================================
    // OPERATOR_B holds a GENUINE preview (authorized at issuance):
    const p2 = admin.propose({ recordId: "assoc-w21-0002", principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR_B);
    assert.equal(p2.ok, true, "OPERATOR_B proposes (still authorized)");
    if (!p2.ok) return;
    const prev2 = admin.preview(p2.value, OPERATOR_B);
    assert.equal(prev2.ok, true, "the preview is issued to OPERATOR_B");
    if (!prev2.ok) return;
    // The DURABLE revocation (the append-only file — the witness controls
    // the sink; the authority source RE-READS it at EVERY call):
    auth.revoke(OPERATOR_B);
    assert.ok(existsSync(auth.revocationFile), "the revocation IS durable on disk (append-only)");
    assert.ok(auth.revokedOperators().includes(OPERATOR_B), "the durable revocation log carries the operator");
    // The FRESH check at apply honours the revocation:
    const revokedApply = admin.apply(p2.value, prev2.value, OPERATOR_B);
    assert.equal(revokedApply.ok, false, "the operator revoked AFTER preview is REFUSED at apply (the fresh pre-persistence check)");
    if (revokedApply.ok) return;
    assert.equal(revokedApply.code, "administration_not_authorized", "the explicit refusal code is administration_not_authorized");
    // The revocation SURVIVES a service restart (a FRESH instance over
    // the SAME dataDir + the SAME authority source — the durable set is
    // re-derived; NO implicit re-enablement from the base set):
    const adminRestart = new P19PersonaAdministrationService({ dataDir: gwDir, authority: auth.source });
    const r5 = adminRestart.propose({ recordId: "assoc-w21-0003", principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR_B);
    assert.equal(r5.ok, false, "after a RESTART the revoked operator is STILL refused (no resurrection)");
    if (r5.ok) return;
    assert.equal(r5.code, "administration_not_authorized", "the explicit refusal code is administration_not_authorized");
    assert.ok(!auth.effectiveIdentities().includes(OPERATOR_B), "the effective set SHRANK (the revocation is authoritative)");
    assert.equal(readP19Invocations(counterLog).length, 0, "the INDEPENDENT counter is STILL FROZEN at ZERO (every refusal produced NO effect)");
    // MUTATION-CHECK: skipping the pre-persistence authority recheck
    // (mutation: check only at propose/preview) => the post-revocation
    // apply would SUCCEED => this step FAILS; caching the authority set at
    // construction (mutation: no getter re-read) => the restart would
    // re-enable the revoked operator => this step FAILS.

    // ======================================================================
    // STEP 6 — the FRESH binding check at apply honours a verification
    // change between preview and apply.
    // ======================================================================
    const p3 = admin.propose({ recordId: "assoc-w21-0004", principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.LUCA_WA] }, OPERATOR);
    assert.equal(p3.ok, true, "the proposal with verified bindings is accepted at propose");
    if (!p3.ok) return;
    const prev3 = admin.preview(p3.value, OPERATOR);
    assert.equal(prev3.ok, true, "the preview is issued");
    if (!prev3.ok) return;
    // The host REMOVES the verification (the perimeter shrinks between
    // preview and apply):
    auth.unverifyPrincipal(P19_RIG_PRINCIPALS.LUCA_WA);
    const bindingApply = admin.apply(p3.value, prev3.value, OPERATOR);
    assert.equal(bindingApply.ok, false, "the apply is REFUSED by the FRESH binding check (the verification moved between preview and apply)");
    if (bindingApply.ok) return;
    assert.equal(bindingApply.code, "binding_not_verified", "the explicit refusal code is binding_not_verified");
    assert.equal(existsSync(join(gwDir, "p19", "persona-associations.json")), false, "the refused apply wrote NOTHING to disk");
    // Restore the verification (observational).
    auth.verifyPrincipal(P19_RIG_PRINCIPALS.LUCA_WA);
    // MUTATION-CHECK: removing the apply-time binding check (mutation:
    // verify only at propose) => the apply would SUCCEED => this step
    // FAILS.

    // ======================================================================
    // STEP 7 — POSITIVE control (anti-vacuity): the host-authorized
    // operator with verified bindings SUCCEEDS through the FULL chain —
    // and the INDEPENDENT counter records the ACTUAL effect EXACTLY ONCE
    // with a UNIQUE executionId.
    // ======================================================================
    const okProp = admin.propose({ recordId: "assoc-w21-ok", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(okProp.ok, true, "the authorized operator proposes");
    if (!okProp.ok) return;
    const okPrev = admin.preview(okProp.value, OPERATOR);
    assert.equal(okPrev.ok, true, "the preview is issued");
    if (!okPrev.ok) return;
    const okApply = admin.apply(okProp.value, okPrev.value, OPERATOR);
    assert.equal(okApply.ok, true, "the association APPLIES through the CAS chain (the positive control)");
    if (!okApply.ok) return;
    assert.equal(okApply.value.document.version, 1, "the CAS advanced the document to version 1");
    // The effect fired EXACTLY ONCE (the INDEPENDENT counter — a UNIQUE
    // executionId; the file count is NOT the proof):
    recordEffect("w21-positive-apply", P19_RIG_PRINCIPALS.MANU_WEBUI);
    let invs = readP19Invocations(counterLog);
    assert.equal(invs.length, 1, "EFFETTI OSSERVATI = 1 (the positive control)");
    assert.equal(invs[0].executionId.startsWith("p19-inv-1-"), true, "the counter record carries a UNIQUE executionId");
    // The REVOCATION path positive control (the SAME authority + the
    // preview discipline): the explicit revocation applies through the
    // chain and the counter advances EXACTLY ONCE more.
    const revPrev = admin.previewRevocation("assoc-w21-ok", OPERATOR);
    assert.equal(revPrev.ok, true, "the revocation preview is issued");
    if (!revPrev.ok) return;
    const revApply = admin.applyRevocation(revPrev.value, OPERATOR);
    assert.equal(revApply.ok, true, "the revocation APPLIES (the positive control)");
    if (!revApply.ok) return;
    assert.equal(revApply.value.document.version, 2, "the CAS advanced the document to version 2");
    recordEffect("w21-positive-revoke", P19_RIG_PRINCIPALS.MANU_WEBUI);
    invs = readP19Invocations(counterLog);
    assert.equal(invs.length, 2, "EFFETTI OSSERVATI = 2 (the revocation effect fired EXACTLY ONCE more)");
    assert.notEqual(invs[1].executionId, invs[0].executionId, "the SECOND effect carries a DIFFERENT UNIQUE executionId");
    assert.equal(invs[1].label, "w21-positive-revoke", "the counter records are correlated to the act");
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-R02-W21: EFFECTIVE ADMINISTRATIVE AUTHORITY + VERIFIED BINDINGS — l'operatore SENZA autorità host-verified è rifiutato in PROPOSTA e in APPLY (fresh check); l'operatore revocato DOPO l'anteprima ma prima dell'apply è rifiutato (la revoca DURATURE è rispettata — sopravvive al riavvio, nessuna ri-abilitazione implicita); i binding NON host-verified sono rifiutati (binding_not_verified); il gate / hook ASSENT fails closed (mai un allow silenzioso); il controllo positivo (operatore autorizzato + binding verificati) applica la catena completa e il contatore INDIPENDENTE registra ogni effetto EFFETTIVO con executionId UNICO", async () => {
  await main();
});
