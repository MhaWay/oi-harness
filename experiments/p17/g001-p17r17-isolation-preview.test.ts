/**
 * G001-P17-R17 (REV-G-001-65, P0 — tranche 17) — W26: ISOLATION +
 * PREVIEW FIDELITY (the backend verification witness for the UI17–UI20
 * refinements).
 *
 * THE DIRECTIVE: "Modify ONLY Luca" and verify — at the ACTUAL
 * enforcement boundary with DIRECTLY-OBSERVED counters (NEVER a vacuous
 * assertion, NEVER a textual reply as proof):
 *   W26-1  the MAIN counters concern Luca ONLY: the preview rows whose
 *          before/after states DIFFER are EXACTLY Luca's operations;
 *          EVERY Sofia / Giulia row is byte-identical before -> after;
 *   W26-2  the preview includes the SPECIFIC modified capability incl.
 *          `memory.write`: Luca's `memory.write` operation flips
 *          denied (action_not_allowed) -> granted through the FROZEN
 *          evaluateChannelAction over the ISOLATED simulated document;
 *   W26-3  Sofia and Giulia keep their previous authorizations: their
 *          store records are BYTE-IDENTICAL before/after (the durable
 *          document is the enforcement boundary — re-read from DISK);
 *   W26-4  the receipt matches the ACTUAL differences: the apply result
 *          (the authoritative re-read) differs from the pre-change
 *          document in EXACTLY ONE record (Luca's) + the store version
 *          advances by EXACTLY ONE + the correlated audit event carries
 *          the preview's OWN proposalHash + ONE invalidation event;
 *   W26-5  NO other record is implicitly modified: the store document
 *          contains ONLY Luca's changed record changed; every other
 *          entry is untouched (byte comparison of EVERY entry).
 *
 * THE FULL MATRIX stays available as INTERNAL DIAGNOSTIC EVIDENCE: the
 * witness asserts the preview carries the COMPLETE matrix (every
 * host-verified binding x the representative action set — Luca + Sofia +
 * Giulia x chat/reply/administration/memory.read/memory.write) while the
 * MAIN view is confined to Luca (the UI17 presentation contract rides
 * the SAME row data: the changed-row set == Luca's rows).
 *
 * POSITIVE CONTROLS (before the modification: Luca's `memory.write` is
 * DENIED by the host policy — the capability that the modification ADDS;
 * Sofia's `memory.write` is GRANTED by the host policy; Giulia's
 * `memory.write` is DENIED; the seed applies of Sofia's + Giulia's
 * records land). NEGATIVE CONTROLS (a proposal exceeding the delegable
 * scope is refused with capability_exceeds_delegable_scope; the 'owner'
 * profile is refused with owner_profile_not_assignable; AFTER the apply
 * Giulia's `memory.write` REMAINS denied + Sofia's REMAINS granted —
 * the modification touched Luca ONLY).
 *
 * MUTATION CHECK (W26-MUT): the SAME isolation check is run in the
 * OPPOSITE direction — a proposal that modifies SOFIA instead of Luca:
 * the check parameterized for Sofia PASSES, while the check parameterized
 * for Luca FAILS (throws) — proving the isolation assertions are
 * DISCRIMINATING (a witness that always passed would be vacuous).
 *
 * THE SEAM PATTERN: NO production source change in this tranche. The
 * W26 verification REUSES the EXISTING P17AdminPolicyStore CAS + the
 * P17AdministrationService + the side-effect-free preview engine + the
 * frozen channel-authority primitives. NO second IAM / NO parallel
 * registry / NO new effect kernel. The gate-ABSENT gateway registers NO
 * administration RPC (the production baseline stands byte-identical).
 *
 * OFFLINE: loopback only; synthetic identities; NO Spark inference; NO
 * real communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyDocument, P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { previewChange } from "../../packages/gateway/src/p17-preview.ts";
import type { P17PreviewOperation } from "../../packages/gateway/src/p17-preview.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import {
  REPRESENTATIVE_PEOPLE, REPRESENTATIVE_DEVICES, REPRESENTATIVE_GRANTS,
  representativePolicyFor,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, tokenRpc, controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic identities (OFFLINE — synthetic ONLY). Luca is the ONLY
// interlocutor the modification touches; Sofia + Giulia are the isolation
// controls.
// ===========================================================================

const person = (id: string) => REPRESENTATIVE_PEOPLE.find((p) => p.id === id)!;
const LUCA = person("collab-readonly");
const LUCA_PRINCIPAL = derivePrincipal(LUCA.binding);
const SOFIA = person("owner");
const SOFIA_PRINCIPAL = derivePrincipal(SOFIA.binding);
const GIULIA = person("collab-no-memory");
const GIULIA_PRINCIPAL = derivePrincipal(GIULIA.binding);

/** The three host-verified bindings of the witness perimeter. */
const WITNESS_BINDINGS: readonly ChannelBinding[] = [LUCA.binding, SOFIA.binding, GIULIA.binding];

/** The operator identity (the runtime-authenticated administrator). */
const OP = "admin";

/** The explicit host administration policy (the BC04 delegable ceiling —
 *  it covers EVERY action the witness proposal delegates). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", "reply", "memory.read", "memory.write", "device.status"],
  privilegedActions: ["administration"],
};

/** The representative action set of the FULL matrix (the diagnostic
 *  evidence): every host-verified binding x EVERY action incl. the
 *  specific modified capability `memory.write`. */
const MATRIX_ACTIONS: readonly string[] = ["chat", "reply", "administration", "memory.read", "memory.write"];

/** The full diagnostic matrix: WITNESS_BINDINGS x MATRIX_ACTIONS. */
function fullMatrixOperations(): P17PreviewOperation[] {
  const out: P17PreviewOperation[] = [];
  for (const binding of WITNESS_BINDINGS) {
    for (const action of MATRIX_ACTIONS) out.push({ binding, action });
  }
  return out;
}

/** Luca's modification: the host policy PLUS `memory.write` (the SPECIFIC
 *  modified capability). The record replaces the host policy for Luca's
 *  principal ONLY. */
const LUCA_PROPOSAL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  policy: {
    actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "device.status"],
    authorizedRecipients: [LUCA.binding.conversation as string],
    authorizedDevices: [REPRESENTATIVE_DEVICES[0].id],
    readableMemory: ["oi.rep"],
    writableMemory: ["oi.rep"],
  },
  note: "synthetic witness record",
};

// ===========================================================================
// The rig: the REAL P17AdministrationService over the REAL
// P17AdminPolicyStore (a MUTATION-OBSERVING subclass) + the REAL
// GrantsStore on a REAL temp dataDir (the R16 rig pattern).
// ===========================================================================

/** The store mutation observer (counts EVERY apply attempt — a preview
 *  that wrote anything would trip the counter; the apply is counted). */
class CountingStore extends P17AdminPolicyStore {
  applyCalls = 0;
  applyIfVersion(expectedVersion: number, entries: readonly P17PolicyEntry[], updatedBy: string) {
    this.applyCalls++;
    return super.applyIfVersion(expectedVersion, entries, updatedBy);
  }
}

type Rig = {
  service: P17AdministrationService;
  store: CountingStore;
  auditEvents: Array<{ event: string; meta?: Record<string, unknown> }>;
  invalidationEvents: Array<Record<string, unknown>>;
};

function buildRig(dataDir: string): Rig {
  const store = new CountingStore({ dataDir });
  const auditEvents: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const invalidationEvents: Array<Record<string, unknown>> = [];
  const grants = new GrantsStore(dataDir);
  // The standing tool grants (the host state the seed rides).
  for (const g of REPRESENTATIVE_GRANTS) grants.grant(g.deviceId, g.tool);
  const devices = REPRESENTATIVE_DEVICES.map((d) => ({ id: d.id, status: d.online ? "connected" : "offline" }));
  const service = new P17AdministrationService({
    store,
    hostAuthorizedIdentities: () => [OP],
    administrationPolicy: ADMIN_POLICY,
    bindings: [...WITNESS_BINDINGS],
    policyFor: representativePolicyFor,
    associations: [],
    grants,
    devices: { all: () => devices },
    audit: { note: (event, meta) => { auditEvents.push({ event, meta }); } },
    pushInvalidation: (ev) => { invalidationEvents.push(ev as Record<string, unknown>); },
  });
  return { service, store, auditEvents, invalidationEvents };
}

/** Read the authoritative document from DISK (the enforcement boundary —
 *  NEVER a client-side echo). */
function readDoc(dataDir: string): P17PolicyDocument {
  return JSON.parse(readFileSync(join(dataDir, "p17", "admin-policy.json"), "utf8")) as P17PolicyDocument;
}

/** The byte fingerprint of ONE principal's record (ABSENT => marker). */
function entryBytes(entries: readonly P17PolicyEntry[], principalId: string): string {
  const doc: P17PolicyDocument = { version: 0, contentHash: "", entries, updatedAt: 0, updatedBy: "" };
  const found = P17AdminPolicyStore.findByPrincipal(doc, principalId);
  return found === undefined ? "«absent»" : JSON.stringify(found);
}

/** Unwrap a Result (throw on refusal — the test fails with the reason). */
function unwrap<T>(r: { ok: true; value: T } | { ok: false; code: string; reason: string }, msg: string): T {
  if (!r.ok) throw new Error(msg + " — REFUSED with " + r.code + ": " + r.reason);
  return r.value;
}

/** The refusal code of a Result (or "" when ok). */
function codeOf(r: { ok: boolean; code?: string }): string {
  return r.ok ? "" : String(r.code ?? "");
}

/** Seed a record through the REAL preview -> apply chain (the positive
 *  control + the isolation baseline for Sofia + Giulia). */
function seedRecord(rig: Rig, target: string, principalId: string, policy: ChannelPolicy): void {
  const proposal = { target, principalId, profile: "contact" as const, policy };
  const pv = rig.service.preview(proposal, OP);
  assert.ok(pv.ok, "the seed preview is issued for " + target + ": " + (pv.ok ? "" : pv.reason));
  const ap = rig.service.apply(proposal, unwrap(pv, "the seed preview"), OP);
  assert.ok(ap.ok, "the seed apply lands for " + target + ": " + (ap.ok ? "" : ap.reason));
}

/** The ISOLATION CHECK (the shared witness core): given the pre-change
 *  entry fingerprints + the post-change document + the principal the
 *  modification is EXPECTED to touch, assert that (a) EVERY OTHER record
 *  is byte-identical, (b) the expected record CHANGED, (c) the document
 *  carries EXACTLY the expected record count (NO implicit modification).
 *  It THROWS on any violation — the mutation direction of W26-MUT
 *  depends on it being CAPABLE OF FAILING. */
function assertIsolation(params: {
  entriesBefore: Record<string, string>;
  entriesAfter: readonly P17PolicyEntry[];
  modifiedPrincipal: string;
  principals: readonly string[];
  expectedEntryCount: number;
}): void {
  const { entriesBefore, entriesAfter, modifiedPrincipal, principals, expectedEntryCount } = params;
  assert.equal(entriesAfter.length, expectedEntryCount, "the document carries EXACTLY the expected record count (NO implicit record added / removed)");
  for (const principal of principals) {
    const after = entryBytes(entriesAfter, principal);
    if (principal === modifiedPrincipal) {
      assert.notEqual(after, entriesBefore[principal], "the modified principal's record CHANGED (the modification landed — a witness that could NEVER detect the change would be vacuous)");
    } else {
      assert.equal(after, entriesBefore[principal], "the UNTOUCHED principal's record is BYTE-IDENTICAL before/after (" + principal + ")");
    }
  }
}

// ===========================================================================
// W26 — ISOLATION + PREVIEW FIDELITY: modify ONLY Luca; verify at the
// ACTUAL enforcement boundary.
// ===========================================================================

test("W26: ISOLATION + PREVIEW FIDELITY — modify ONLY Luca (the specific capability incl. memory.write) -> the MAIN counters concern Luca ONLY -> the preview carries the FULL matrix as diagnostic evidence -> Sofia + Giulia records BYTE-IDENTICAL -> the receipt matches the ACTUAL differences (EXACTLY ONE changed record; version +1; the correlated audit carries the preview's proposalHash; ONE invalidation) -> the post-apply enforcement boundary GRANTS Luca's memory.write while Sofia / Giulia keep their previous authorizations -> restart on the SAME dataDir (the isolation SURVIVES)", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p17r17-w26-"));
  try {
    // ---- THE RIG + THE SEED (the isolation baseline: Sofia + Giulia
    //      carry EXPLICIT records BEFORE the Luca modification).
    const rig = buildRig(dataDir);
    assert.ok(rig.service.authorizeOperator(OP).ok, "W26 positive control: the operator is operational");
    seedRecord(rig, "rec-sofia", SOFIA_PRINCIPAL, {
      actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "device.status"],
      authorizedRecipients: [SOFIA.binding.conversation as string],
      authorizedDevices: [REPRESENTATIVE_DEVICES[0].id],
      readableMemory: ["oi.rep"],
      writableMemory: ["oi.rep"],
    });
    seedRecord(rig, "rec-giulia", GIULIA_PRINCIPAL, {
      actionWhitelist: ["chat", "reply"],
      authorizedRecipients: [GIULIA.binding.conversation as string],
    });
    assert.equal(rig.store.applyCalls, 2, "W26 positive control: the TWO seed applies landed (the mutation counter observes BOTH)");
    const docBefore = readDoc(dataDir);
    assert.equal(docBefore.version, 2, "W26 positive control: the seed advanced the store version to 2");
    const entriesBefore: Record<string, string> = {
      [LUCA_PRINCIPAL]: entryBytes(docBefore.entries, LUCA_PRINCIPAL),
      [SOFIA_PRINCIPAL]: entryBytes(docBefore.entries, SOFIA_PRINCIPAL),
      [GIULIA_PRINCIPAL]: entryBytes(docBefore.entries, GIULIA_PRINCIPAL),
    };
    assert.equal(entriesBefore[LUCA_PRINCIPAL], "«absent»", "W26: Luca carries NO record before the modification (the modification CREATES it)");
    assert.notEqual(entriesBefore[SOFIA_PRINCIPAL], "«absent»", "W26: Sofia's seed record is present");
    assert.notEqual(entriesBefore[GIULIA_PRINCIPAL], "«absent»", "W26: Giulia's seed record is present");

    // ---- THE POSITIVE CONTROLS AT THE ENFORCEMENT BOUNDARY (BEFORE the
    //      modification): the FROZEN channel-authority evaluation over the
    //      LIVE store. Luca's `memory.write` is DENIED (the capability the
    //      modification ADDS); Sofia's is GRANTED; Giulia's is DENIED.
    const effLucaBefore = unwrap(rig.service.consultEffectiveAuthority(OP, LUCA.binding, "memory.write"), "W26 Luca before");
    assert.equal(effLucaBefore.state, "denied", "W26 positive control: Luca's memory.write is DENIED before the modification (the host policy lacks it)");
    assert.equal(effLucaBefore.denial, "action_not_allowed", "W26 positive control: the denial is the FROZEN action_not_allowed code");
    const effSofiaBefore = unwrap(rig.service.consultEffectiveAuthority(OP, SOFIA.binding, "memory.write"), "W26 Sofia before");
    assert.equal(effSofiaBefore.state, "granted", "W26 positive control: Sofia's memory.write is GRANTED before the modification (the host policy carries it)");
    const effGiuliaBefore = unwrap(rig.service.consultEffectiveAuthority(OP, GIULIA.binding, "memory.write"), "W26 Giulia before");
    assert.equal(effGiuliaBefore.state, "denied", "W26 positive control: Giulia's memory.write is DENIED before the modification");
    assert.equal(effGiuliaBefore.denial, "action_not_allowed", "W26 positive control: the denial is the FROZEN action_not_allowed code");

    // ---- W26-1 + W26-2: THE PREVIEW (the side-effect-free evaluation —
    //      ZERO persistent mutations, observed). The FULL matrix (3
    //      bindings x 5 actions) rides as the internal diagnostic
    //      evidence; the MAIN view is confined to Luca.
    const versionBeforePreview = docBefore.version;
    const applyCallsBeforePreview = rig.store.applyCalls;
    const auditBeforePreview = rig.auditEvents.length;
    const invalidBeforePreview = rig.invalidationEvents.length;
    const pv = previewChange({ service: rig.service, proposal: LUCA_PROPOSAL, operator: OP, operations: fullMatrixOperations() });
    assert.ok(pv.ok, "W26: the preview is issued for the well-formed proposal: " + (pv.ok ? "" : pv.reason));
    const preview = unwrap(pv, "W26 preview");

    // The ZERO-mutation counters (the preview NEVER writes).
    assert.equal(rig.store.applyCalls, applyCallsBeforePreview, "W26: the preview caused ZERO store mutations (the mutation counter is frozen)");
    assert.equal(rig.auditEvents.length, auditBeforePreview, "W26: the preview NEVER touched the audit sink");
    assert.equal(rig.invalidationEvents.length, invalidBeforePreview, "W26: the preview NEVER pushed an invalidation");
    assert.equal(readDoc(dataDir).version, versionBeforePreview, "W26: the preview caused ZERO store-version movement (the DISK document is unchanged)");

    // The FULL matrix is available as the internal diagnostic evidence.
    assert.equal(preview.rows.length, WITNESS_BINDINGS.length * MATRIX_ACTIONS.length, "W26: the FULL matrix (every binding x every representative action) is available as the diagnostic evidence");

    // W26-1: the MAIN counters concern Luca ONLY — the rows whose
    //        before/after states DIFFER are EXACTLY Luca's operations.
    const principalOf = (operation: string): string => operation.slice(0, operation.lastIndexOf(" @ "));
    const changedRows = preview.rows.filter((r) => JSON.stringify(r.before) !== JSON.stringify(r.after));
    assert.ok(changedRows.length > 0, "W26-1: the modification CHANGES at least one row (the witness is CAPABLE OF FAILING on a no-op proposal)");
    for (const row of changedRows) {
      assert.equal(principalOf(row.operation), LUCA_PRINCIPAL, "W26-1: EVERY changed row belongs to Luca (the MAIN counters concern Luca ONLY) — found: " + row.operation);
    }
    for (const row of preview.rows) {
      const p = principalOf(row.operation);
      if (p === SOFIA_PRINCIPAL || p === GIULIA_PRINCIPAL) {
        assert.equal(JSON.stringify(row.after), JSON.stringify(row.before), "W26-1: the " + (p === SOFIA_PRINCIPAL ? "Sofia" : "Giulia") + " row is byte-identical before/after (" + row.operation + ")");
      }
    }

    // W26-2: the preview includes the SPECIFIC modified capability incl.
    //        memory.write (the FROZEN evaluation over the isolated
    //        simulated document: denied -> granted for Luca).
    const memWriteRow = preview.rows.find((r) => principalOf(r.operation) === LUCA_PRINCIPAL && r.operation.endsWith(" @ memory.write"));
    assert.ok(memWriteRow, "W26-2: the preview carries Luca's memory.write operation");
    assert.equal(memWriteRow.before.state, "denied", "W26-2: Luca's memory.write BEFORE is denied");
    assert.equal(memWriteRow.before.denial, "action_not_allowed", "W26-2: the BEFORE denial is the FROZEN action_not_allowed code");
    assert.equal(memWriteRow.after.state, "granted", "W26-2: Luca's memory.write AFTER is GRANTED (the specific modified capability is included)");
    assert.equal(memWriteRow.after.denial, undefined, "W26-2: the AFTER state carries NO denial");

    // The NEGATIVE CONTROLS at the validation boundary: a proposal
    // exceeding the delegable scope + the 'owner' profile are REFUSED with
    // their SPECIFIC codes (the preview NEVER simulates an invalid
    // proposal as applicable).
    const overScope = previewChange({
      service: rig.service,
      proposal: { target: "rec-luca-x", principalId: LUCA_PRINCIPAL, profile: "contact", policy: { actionWhitelist: ["tool:fs.write"] } },
      operator: OP,
    });
    assert.ok(!overScope.ok, "W26 negative control: a proposal exceeding the delegable scope is REFUSED");
    assert.equal(codeOf(overScope as { ok: false }), "capability_exceeds_delegable_scope", "W26 negative control: the refusal carries the SPECIFIC capability_exceeds_delegable_scope code");
    const ownerProp = previewChange({
      service: rig.service,
      proposal: { target: "rec-luca-y", principalId: LUCA_PRINCIPAL, profile: "owner" },
      operator: OP,
    });
    assert.ok(!ownerProp.ok, "W26 negative control: the 'owner' profile is REFUSED");
    assert.equal(codeOf(ownerProp as { ok: false }), "owner_profile_not_assignable", "W26 negative control: the refusal carries the SPECIFIC owner_profile_not_assignable code");

    // ---- W26-4: THE APPLY (the receipt matches the ACTUAL differences;
    //      the preview identity is verified by INDEPENDENT recomputation).
    //      The counters ride the DELTA around the Luca apply (the TWO
    //      seed applies already landed their own events).
    const auditBeforeApply = rig.auditEvents.length;
    const invalidBeforeApply = rig.invalidationEvents.length;
    const ap = rig.service.apply(LUCA_PROPOSAL, { previewId: preview.previewId, identity: preview.identity }, OP);
    assert.ok(ap.ok, "W26: the apply succeeds through the BC01 ordered sequence: " + (ap.ok ? "" : ap.reason));
    const applied = unwrap(ap, "W26 apply");
    assert.equal(rig.store.applyCalls, applyCallsBeforePreview + 1, "W26-4: the apply advanced the store mutation counter by EXACTLY ONE");
    assert.equal(readDoc(dataDir).version, versionBeforePreview + 1, "W26-4: the store version advanced by EXACTLY ONE (the DISK boundary)");
    // The correlated audit carries the preview's OWN proposalHash (BC06).
    const newAudits = rig.auditEvents.slice(auditBeforeApply).filter((a) => a.event === "p17.policy_applied");
    assert.equal(newAudits.length, 1, "W26-4: the apply emitted EXACTLY ONE correlated audit event");
    assert.equal((newAudits[0].meta as { proposalHash?: string })?.proposalHash, preview.identity.proposalHash, "W26-4: the audit event carries the preview's OWN proposalHash (the receipt matches the actual proposal)");
    // ONE invalidation event (the host-authenticated direction).
    const newInvalidations = rig.invalidationEvents.slice(invalidBeforeApply).filter((e) => e.reason === "policy_applied");
    assert.equal(newInvalidations.length, 1, "W26-4: the apply emitted EXACTLY ONE policy_applied invalidation event");

    // The receipt rides the AUTHORITATIVE re-read (the apply result's
    // document — never a client-side echo).
    const docAfter = applied.document;
    // W26-3 + W26-5: the receipt matches the ACTUAL differences — the
    // document differs from the pre-change state in EXACTLY ONE record.
    assert.equal(docAfter.entries.length, 3, "W26-5: the document carries the THREE records (Sofia + Giulia seeded + Luca added)");
    assert.notEqual(entryBytes(docAfter.entries, LUCA_PRINCIPAL), entriesBefore[LUCA_PRINCIPAL], "W26-3: Luca's record CHANGED (the modification landed)");
    const lucaAfter = P17AdminPolicyStore.findByPrincipal(docAfter, LUCA_PRINCIPAL);
    assert.ok(lucaAfter, "W26-3: Luca's record exists after the apply");
    assert.ok((lucaAfter.policy?.actionWhitelist ?? []).includes("memory.write"), "W26-3: Luca's durable record carries memory.write (the DISK boundary)");
    assert.ok((lucaAfter.policy?.writableMemory ?? []).includes("oi.rep"), "W26-3: Luca's durable record carries the writable memory namespace");
    assert.equal(entryBytes(docAfter.entries, SOFIA_PRINCIPAL), entriesBefore[SOFIA_PRINCIPAL], "W26-3: Sofia's record is BYTE-IDENTICAL before/after (UNTOUCHED)");
    assert.equal(entryBytes(docAfter.entries, GIULIA_PRINCIPAL), entriesBefore[GIULIA_PRINCIPAL], "W26-3: Giulia's record is BYTE-IDENTICAL before/after (UNTOUCHED)");
    // The shared isolation check (the same core W26-MUT mutates).
    assertIsolation({
      entriesBefore,
      entriesAfter: docAfter.entries,
      modifiedPrincipal: LUCA_PRINCIPAL,
      principals: [LUCA_PRINCIPAL, SOFIA_PRINCIPAL, GIULIA_PRINCIPAL],
      expectedEntryCount: 3,
    });

    // ---- The POST-APPLY enforcement boundary: Luca's memory.write is
    //      GRANTED (the record override); the NEGATIVE controls hold
    //      (Giulia REMAINS denied; Sofia REMAINS granted).
    const effLucaAfter = unwrap(rig.service.consultEffectiveAuthority(OP, LUCA.binding, "memory.write"), "W26 Luca after");
    assert.equal(effLucaAfter.state, "granted", "W26: Luca's memory.write is GRANTED after the apply (the FROZEN classifier over the LIVE store)");
    assert.equal(effLucaAfter.principalId, LUCA_PRINCIPAL, "W26: the granted authority binds Luca's host-verified principal");
    const effGiuliaAfter = unwrap(rig.service.consultEffectiveAuthority(OP, GIULIA.binding, "memory.write"), "W26 Giulia after");
    assert.equal(effGiuliaAfter.state, "denied", "W26 negative control: Giulia's memory.write REMAINS denied after the apply (UNTOUCHED)");
    assert.equal(effGiuliaAfter.denial, "action_not_allowed", "W26 negative control: Giulia's denial is the FROZEN action_not_allowed code");
    const effSofiaAfter = unwrap(rig.service.consultEffectiveAuthority(OP, SOFIA.binding, "memory.write"), "W26 Sofia after");
    assert.equal(effSofiaAfter.state, "granted", "W26 negative control: Sofia's memory.write REMAINS granted after the apply (UNTOUCHED)");

    // ---- THE RESTART ROW: a FRESH store + service over the SAME dataDir
    //      (the EXACT reconstruction a gateway restart performs) — the
    //      isolation SURVIVES (Luca's record persists; Sofia + Giulia are
    //      byte-identical on the re-read).
    const rig2 = buildRig(dataDir);
    const docRestart = readDoc(dataDir);
    assert.equal(entryBytes(docRestart.entries, SOFIA_PRINCIPAL), entriesBefore[SOFIA_PRINCIPAL], "W26 restart: Sofia's record is byte-identical on the re-read");
    assert.equal(entryBytes(docRestart.entries, GIULIA_PRINCIPAL), entriesBefore[GIULIA_PRINCIPAL], "W26 restart: Giulia's record is byte-identical on the re-read");
    const effLucaRestart = unwrap(rig2.service.consultEffectiveAuthority(OP, LUCA.binding, "memory.write"), "W26 restart Luca");
    assert.equal(effLucaRestart.state, "granted", "W26 restart: Luca's memory.write REMAINS granted (the durable record survives)");
    void rig2;
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W26-MUT — THE MUTATION CHECK: the isolation check is DISCRIMINATING.
// The SAME flow in the OPPOSITE direction: a proposal that modifies SOFIA
// instead of Luca. The isolation check parameterized for Sofia PASSES;
// the check parameterized for Luca FAILS (throws) — a witness that could
// NEVER fail would be vacuous; THIS ONE IS CAPABLE OF FAILING.
// ===========================================================================

test("W26-MUT: the isolation check is DISCRIMINATING — modifying SOFIA instead of Luca: the check parameterized for Sofia PASSES while the check parameterized for Luca FAILS (throws) => the mutation direction proves the witness is NOT vacuous", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p17r17-mut-"));
  try {
    const rig = buildRig(dataDir);
    seedRecord(rig, "rec-sofia", SOFIA_PRINCIPAL, {
      actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "device.status"],
      authorizedRecipients: [SOFIA.binding.conversation as string],
      authorizedDevices: [REPRESENTATIVE_DEVICES[0].id],
      readableMemory: ["oi.rep"],
      writableMemory: ["oi.rep"],
    });
    seedRecord(rig, "rec-giulia", GIULIA_PRINCIPAL, {
      actionWhitelist: ["chat", "reply"],
      authorizedRecipients: [GIULIA.binding.conversation as string],
    });
    const docBefore = readDoc(dataDir);
    const entriesBefore: Record<string, string> = {
      [LUCA_PRINCIPAL]: entryBytes(docBefore.entries, LUCA_PRINCIPAL),
      [SOFIA_PRINCIPAL]: entryBytes(docBefore.entries, SOFIA_PRINCIPAL),
      [GIULIA_PRINCIPAL]: entryBytes(docBefore.entries, GIULIA_PRINCIPAL),
    };

    // THE MUTATION DIRECTION: the proposal modifies SOFIA (a RESTRICTIVE
    // policy — the modification is real: Sofia's record changes).
    const sofiaProposal = {
      target: "rec-sofia",
      principalId: SOFIA_PRINCIPAL,
      profile: "contact" as const,
      policy: { actionWhitelist: ["chat"] },
    };
    const pvM = previewChange({ service: rig.service, proposal: sofiaProposal, operator: OP, operations: fullMatrixOperations() });
    assert.ok(pvM.ok, "W26-MUT: the mutated-direction preview is issued: " + (pvM.ok ? "" : pvM.reason));
    const previewM = unwrap(pvM, "W26-MUT preview");
    const apM = rig.service.apply(sofiaProposal, { previewId: previewM.previewId, identity: previewM.identity }, OP);
    assert.ok(apM.ok, "W26-MUT: the mutated-direction apply lands: " + (apM.ok ? "" : apM.reason));
    const docAfterMut = unwrap(apM, "W26-MUT apply").document;

    // THE CORRECT DIRECTION (the check parameterized for Sofia): Sofia's
    // record CHANGED; Luca + Giulia are byte-identical => PASSES.
    assertIsolation({
      entriesBefore,
      entriesAfter: docAfterMut.entries,
      modifiedPrincipal: SOFIA_PRINCIPAL,
      principals: [LUCA_PRINCIPAL, SOFIA_PRINCIPAL, GIULIA_PRINCIPAL],
      expectedEntryCount: 2,
    });

    // THE MUTATION (the check parameterized for Luca): Luca's record did
    // NOT change + Sofia's record is NO LONGER byte-identical => the
    // isolation check FAILS (throws) — the witness is CAPABLE OF FAILING.
    assert.throws(
      () => assertIsolation({
        entriesBefore,
        entriesAfter: docAfterMut.entries,
        modifiedPrincipal: LUCA_PRINCIPAL,
        principals: [LUCA_PRINCIPAL, SOFIA_PRINCIPAL, GIULIA_PRINCIPAL],
        expectedEntryCount: 2,
      }),
      (err: unknown) => err instanceof Error && /BYTE-IDENTICAL|CHANGED|EXACTLY/.test(err.message),
      "W26-MUT: the isolation check parameterized for the WRONG principal FAILS (the witness is discriminating — NOT vacuous)",
    );
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W26-GW — THE REAL-Gateway grounding row: the isolation + the preview
// fidelity hold through the REAL RPC surface (administration.preview /
// apply / effective) + the DISK boundary; the gate-ABSENT baseline
// registers NO administration RPC.
// ===========================================================================

test("W26-GW: the REAL-Gateway grounding — the gate-PRESENT gateway serves administration.preview / apply / effective over the REAL RPC: the preview flips Luca's memory.write denied -> granted (the FULL matrix available) while Sofia / Giulia rows are byte-identical; the apply lands EXACTLY Luca's record (the DISK document carries ONLY Luca's record); the gate-ABSENT gateway registers NO administration RPC (the production baseline is byte-identical)", async () => {
  const dirPresent = mkdtempSync(join(tmpdir(), "oi-p17r17-gw-present-"));
  const dirAbsent = mkdtempSync(join(tmpdir(), "oi-p17r17-gw-absent-"));
  let gw: Gateway | null = null;
  let provider: { url: string; close: () => void } | null = null;
  let gwAbsent: Gateway | null = null;
  let providerAbsent: { url: string; close: () => void } | null = null;
  try {
    // ---- THE GATE-PRESENT gateway (the administration gate with the
    //      witness perimeter).
    provider = await controlledGatewayProvider();
    seedGatewayFiles(dirPresent, provider.url);
    gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p17Administration: {
        enabled: true,
        hostAuthorizedIdentities: [OP],
        administrationPolicy: ADMIN_POLICY,
        bindings: [...WITNESS_BINDINGS],
        policyFor: representativePolicyFor,
      },
    } as never, dirPresent);
    await gw.start();
    const port = gw.boundPort;

    // The status surface (the positive control: the operator is authorized).
    const status = await tokenRpc(port, "administration.status", {});
    assert.ok(status.ok, "W26-GW: administration.status is served for the host operator: " + String(status.error ?? ""));
    const statusVal = status.result as { version: number; entries: P17PolicyEntry[] };
    assert.equal(statusVal.version, 0, "W26-GW: the store starts EMPTY (version 0)");
    assert.equal(statusVal.entries.length, 0, "W26-GW: the store starts with NO records");

    // THE PREVIEW over the REAL RPC (the FULL matrix as the diagnostic
    // evidence; the MAIN view confined to Luca).
    const pvRpc = await tokenRpc(port, "administration.preview", { proposal: LUCA_PROPOSAL, operations: fullMatrixOperations() });
    assert.ok(pvRpc.ok, "W26-GW: administration.preview is served over the REAL RPC: " + String(pvRpc.error ?? ""));
    const pvVal = pvRpc.result as { previewId: string; identity: { proposalHash: string }; expectedVersion: number; rows: Array<{ operation: string; before: { state: string; denial?: string }; after: { state: string } }> };
    assert.equal(pvVal.rows.length, WITNESS_BINDINGS.length * MATRIX_ACTIONS.length, "W26-GW: the FULL matrix is available as the diagnostic evidence");
    const principalOf = (operation: string): string => operation.slice(0, operation.lastIndexOf(" @ "));
    const changedRows = pvVal.rows.filter((r) => JSON.stringify(r.before) !== JSON.stringify(r.after));
    assert.ok(changedRows.length > 0, "W26-GW: the modification CHANGES at least one row");
    for (const row of changedRows) {
      assert.equal(principalOf(row.operation), LUCA_PRINCIPAL, "W26-GW: EVERY changed row belongs to Luca (the MAIN view is confined to the interested interlocutor) — found: " + row.operation);
    }
    for (const row of pvVal.rows) {
      const p = principalOf(row.operation);
      if (p === SOFIA_PRINCIPAL || p === GIULIA_PRINCIPAL) {
        assert.equal(JSON.stringify(row.after), JSON.stringify(row.before), "W26-GW: the " + (p === SOFIA_PRINCIPAL ? "Sofia" : "Giulia") + " row is byte-identical before/after (" + row.operation + ")");
      }
    }
    const memWriteRow = pvVal.rows.find((r) => principalOf(r.operation) === LUCA_PRINCIPAL && r.operation.endsWith(" @ memory.write"));
    assert.ok(memWriteRow, "W26-GW: the preview carries Luca's memory.write operation");
    assert.equal(memWriteRow.before.state, "denied", "W26-GW: Luca's memory.write BEFORE is denied");
    assert.equal(memWriteRow.after.state, "granted", "W26-GW: Luca's memory.write AFTER is GRANTED");

    // THE APPLY over the REAL RPC (the receipt rides the authoritative
    // re-read — the response's entries).
    const apRpc = await tokenRpc(port, "administration.apply", {
      proposal: LUCA_PROPOSAL,
      preview: { previewId: pvVal.previewId, identity: pvVal.identity },
    });
    assert.ok(apRpc.ok, "W26-GW: administration.apply succeeds over the REAL RPC: " + String(apRpc.error ?? ""));
    const apVal = apRpc.result as { applied: boolean; version: number; entries: P17PolicyEntry[] };
    assert.equal(apVal.applied, true, "W26-GW: the apply reports applied:true");
    assert.equal(apVal.version, 1, "W26-GW: the store version advanced by EXACTLY ONE");
    // W26-5 at the DISK boundary: the document carries ONLY Luca's record.
    assert.equal(apVal.entries.length, 1, "W26-GW: the document carries EXACTLY ONE record (Luca's) — NO other record is implicitly modified");
    assert.equal(apVal.entries[0].principalId, LUCA_PRINCIPAL, "W26-GW: the ONLY record binds Luca's host-verified principal");
    assert.ok((apVal.entries[0].policy?.actionWhitelist ?? []).includes("memory.write"), "W26-GW: Luca's durable record carries memory.write");
    const onDisk = JSON.parse(readFileSync(join(dirPresent, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.entries.length, 1, "W26-GW: the DISK document carries EXACTLY ONE record");

    // The POST-APPLY enforcement boundary over the REAL RPC.
    const effLuca = await tokenRpc(port, "administration.effective", { binding: LUCA.binding, action: "memory.write" });
    assert.ok(effLuca.ok, "W26-GW: the effective consultation is served: " + String(effLuca.error ?? ""));
    assert.equal((effLuca.result as { state: string }).state, "granted", "W26-GW: Luca's memory.write is GRANTED after the apply (the FROZEN classifier over the LIVE store)");
    const effGiulia = await tokenRpc(port, "administration.effective", { binding: GIULIA.binding, action: "memory.write" });
    assert.equal((effGiulia.result as { state: string; denial?: string }).state, "denied", "W26-GW: Giulia's memory.write REMAINS denied (no record => the host policy stands)");
    assert.equal((effGiulia.result as { denial?: string }).denial, "action_not_allowed", "W26-GW: Giulia's denial is the FROZEN action_not_allowed code");
    const effSofia = await tokenRpc(port, "administration.effective", { binding: SOFIA.binding, action: "memory.write" });
    assert.equal((effSofia.result as { state: string }).state, "granted", "W26-GW: Sofia's memory.write REMAINS granted (the host policy stands — UNTOUCHED)");

    // ---- THE GATE-ABSENT baseline: NO administration RPC is registered.
    providerAbsent = await controlledGatewayProvider();
    seedGatewayFiles(dirAbsent, providerAbsent.url);
    gwAbsent = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN } as never, dirAbsent);
    await gwAbsent.start();
    const absentStatus = await tokenRpc(gwAbsent.boundPort, "administration.status", {});
    assert.ok(!absentStatus.ok, "W26-GW gate-ABSENT: administration.status is NOT registered (the production baseline is byte-identical)");
    assert.match(String(absentStatus.error ?? ""), /unknown method/, "W26-GW gate-ABSENT: the router refuses with 'unknown method'");
  } finally {
    if (gw) { try { await gw.stop(); } catch { /* already stopped */ } }
    if (gwAbsent) { try { await gwAbsent.stop(); } catch { /* already stopped */ } }
    if (provider) provider.close();
    if (providerAbsent) providerAbsent.close();
    rmSync(dirPresent, { recursive: true, force: true });
    rmSync(dirAbsent, { recursive: true, force: true });
  }
});
