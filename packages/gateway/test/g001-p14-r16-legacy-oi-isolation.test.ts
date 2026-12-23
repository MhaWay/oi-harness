/**
 * G001-P14-R16 — End-to-end LEGACY/OI memory isolation with a SHARED store.
 *
 * R16 (REV-G-001-45): the legacy (unscoped) and OI (governed) subsystems may
 * share the SAME persistent MemoryStore. The governed (OI) context MUST be
 * isolated END-TO-END: a governed turn acquires memory ONLY within its OWN
 * scope (subject "principal:<id>") and NEVER a legacy-subsystem fact (the
 * default "general" subject or any other legacy subject), even though both
 * live in the same store. MemoryStore.search filters by STRICT subject
 * equality, so the governed scoped acquisition structurally cannot surface a
 * differently-subjected legacy fact; the witnesses prove this on the ACTUAL
 * provider payload (store -> scoped acquisition -> context block -> system
 * message -> provider request).
 *
 *  - W1: shared store (legacy "general" + OI scoped fact) => the governed
 *    turn acquires ONLY its own scoped fact; the legacy fact NEVER reaches it;
 *  - W2: shared store with MULTIPLE legacy subjects => the governed turn still
 *    surfaces ONLY its scoped fact (no legacy subject leaks);
 *  - W3: control => the SAME legacy fact IS retrievable from the shared store
 *    by the unscoped (legacy) surface, proving the W1/W2 exclusion is due to
 *    subject-scoped acquisition and NOT an empty or mis-seeded store. The
 *    legacy acquisition surface is the baseline (BIT-IDENTICAL, unchanged).
 *
 * Deterministic + isolated; frozen contracts A-F and the AUTH-06 dispatch gate
 * are NOT altered (the governed scoped acquisition is the accepted D-FCL-02
 * boundary; this suite is its end-to-end evidence).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";
const BASE16 = { profile: "legacy", scenarioId: "TC-14", provider: "controlled" };
// governedContext:true activates the OI governed scoped-subject acquisition
// (D-FCL-02); profile:"legacy" is the observability surface where the
// acquisition is visible end-to-end on the provider payload (the accepted
// R09/R15 pattern).
const governed = { ...BASE16, governedContext: true };
const providerOpts = { scenarioScript: { sequence: [], finalAnswer: "ok" }, captureMessageContents: true };

const payloadOf = (run: any): string => JSON.stringify(run.measured?.providerRequestDetails ?? []);

// runP04Chat passes principalId "p04-chatrun"; the governed scoped-subject
// path acquires "principal:<id>" => "principal:p04-chatrun".
const OI_SUBJECT = "principal:p04-chatrun";

test("R16-W1: shared store — a governed (OI) turn acquires ONLY its OWN scoped fact and NEVER the legacy 'general' fact", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const memorySeed = [
    { subject: "general", text: "LEGACY-UNSCOPED-SECRET-11" },
    { subject: OI_SUBJECT, text: "OI-SCOPED-FACTOR-22" },
  ];
  const run = await runP04Chat({ ...governed, memorySeed, providerOpts });
  assert.ok(payloadOf(run).includes("OI-SCOPED-FACTOR-22"), "the governed turn acquires its OWN scoped fact");
  assert.ok(!payloadOf(run).includes("LEGACY-UNSCOPED-SECRET-11"), "the governed turn NEVER acquires the legacy unscoped fact (shared-store isolation)");
});

test("R16-W2: shared store with MULTIPLE legacy subjects — the governed turn still surfaces ONLY its scoped fact", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const memorySeed = [
    { subject: "general", text: "LEGACY-GENERAL-FACT-A" },
    { subject: "user:pref", text: "LEGACY-USER-PREF-FACT-B" },
 { subject: "project:alpha", text: "LEGACY-PROJECT-FACT-C" },
    { subject: OI_SUBJECT, text: "OI-SCOPED-FACTOR-D" },
  ];
  const run = await runP04Chat({ ...governed, memorySeed, providerOpts });
  assert.ok(payloadOf(run).includes("OI-SCOPED-FACTOR-D"), "the governed turn acquires its scoped fact");
  assert.ok(!payloadOf(run).includes("LEGACY-GENERAL-FACT-A"), "no legacy 'general' fact leaks into the governed context");
  assert.ok(!payloadOf(run).includes("LEGACY-USER-PREF-FACT-B"), "no legacy 'user:pref' fact leaks into the governed context");
  assert.ok(!payloadOf(run).includes("LEGACY-PROJECT-FACT-C"), "no legacy 'project:alpha' fact leaks into the governed context");
});

test("R16-W3: control — the SAME legacy fact IS retrievable from the shared store by the unscoped (legacy) surface (store is NOT empty; W1/W2 exclusion is subject-scoping, not mis-seeding)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const memorySeed = [
    { subject: "general", text: "LEGACY-UNSCOPED-SECRET-11" },
    { subject: OI_SUBJECT, text: "OI-SCOPED-FACTOR-22" },
  ];
  // No governedContext => the legacy (ungoverned) acquisition surface: the
  // baseline unscoped pool (BIT-IDENTICAL, unchanged by this suite).
  const run = await runP04Chat({ ...BASE16, memorySeed, providerOpts });
  assert.ok(payloadOf(run).includes("LEGACY-UNSCOPED-SECRET-11"), "the legacy fact IS present in the shared store and retrievable by the unscoped surface");
});
