/**
 * P16-D2 — REPRESENTATIVE SYNTHETIC DATASET + PERSON-CENTRIC PRESENTATION
 * witnesses (presentation-only; the projection module's internal vocabulary
 * is UNCHANGED).
 *
 * Proves:
 *  R1 the representative dataset shape: 1 owner; 2 collaborators with
 *     DIFFERENT permissions; 3 authorized contacts; 1 unknown interlocutor;
 *     1 revoked interlocutor; 3 devices with DIFFERENT states (online +
 *     trusted / offline / untrusted); at least one approval request
 *     represented through host state (the untrusted-device grant projects
 *     `subordinate_to_approval`).
 *  R2 the PURE representative matrix demonstrates ALL FIVE presentation
 *     states (including the literal `revoked` state via the AUTH-06
 *     revocation shape) — and the unknown/revoked interlocutors carry
 *     DISTINCT frozen refusal codes (policy_unavailable vs
 *     no_applicable_policy: explicit denial vs absence NEVER conflated).
 *  R3 the host-maintained display maps: every named person carries a
 *     host-verified alias + host-assigned profile; the unknown interlocutor
 *     carries NEITHER (the abbreviated identifier is the fallback); a
 *     profile is NEVER inferred from permission similarity (the maps are
 *     EXPLICIT host data, keyed by host-verified account dimensions).
 *  R4 the Persone view stays readable with >=25 interlocutors WITHOUT
 *     auto-expanding all categories (structural: the templates render as
 *     CLOSED <details>; the person-detail category sections are CLOSED
 *     <details> except Conversazioni).
 *  R5 the labelling discipline: every fixture account carries the
 *     "synthetic" marker; real_platform_validation stays NOT_PERFORMED.
 *
 * OFFLINE: no network, no gateway startup. Synthetic host-verified
 * bindings only. Node --experimental-strip-types: NO enums, NO namespaces.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  REPRESENTATIVE_LABEL,
  REAL_PLATFORM_VALIDATION,
  REPRESENTATIVE_PEOPLE,
  REPRESENTATIVE_BINDINGS,
  REPRESENTATIVE_GRANTS,
  REPRESENTATIVE_DEVICES,
  REPRESENTATIVE_DISPLAY_NAMES,
  REPRESENTATIVE_DISPLAY_PROFILES,
  representativePolicyFor,
  projectRepresentativeMatrix,
  representativeRows,
  buildStressBindings,
  DEV_ONLINE_TRUSTED,
  DEV_OFFLINE,
  DEV_UNTRUSTED,
} from "./representative-fixtures.ts";
import {
  projectDashboardMatrix,
  PERMISSION_STATES,
  PERMISSION_STATE_LABELS,
} from "../../packages/gateway/src/dashboard-permission-projection.ts";

const REPO = join(import.meta.dirname, "..", "..");

// ============================================================================
// R1 — the dataset shape.
// ============================================================================
test("R1a: the representative dataset has the required shape", () => {
  const byRole: Record<string, number> = {};
  for (const p of REPRESENTATIVE_PEOPLE) byRole[p.role] = (byRole[p.role] ?? 0) + 1;
  assert.equal(byRole.owner, 1, "exactly 1 owner");
  assert.equal(byRole["collaborator"], 2, "exactly 2 collaborators");
  assert.equal(byRole["authorized-contact"], 3, "exactly 3 authorized contacts");
  assert.equal(byRole.unknown, 1, "exactly 1 unknown interlocutor");
  assert.equal(byRole.revoked, 1, "exactly 1 revoked interlocutor");
  // The TWO collaborators have DIFFERENT permissions (read-only memory vs
  // no memory at all) — asserted through the resolver.
  const collabs = REPRESENTATIVE_PEOPLE.filter((p) => p.role === "collaborator");
  const polA = representativePolicyFor(collabs[0].binding);
  const polB = representativePolicyFor(collabs[1].binding);
  assert.ok(polA && polB);
  assert.notDeepEqual(polA.actionWhitelist, polB.actionWhitelist, "the two collaborators have DIFFERENT permissions");
  assert.deepEqual(polA.writableMemory, [], "a read grant NEVER implies write");
});

test("R1b: the 3 devices carry DIFFERENT states", () => {
  assert.equal(REPRESENTATIVE_DEVICES.length, 3);
  const online = REPRESENTATIVE_DEVICES.find((d) => d.id === DEV_ONLINE_TRUSTED);
  const offline = REPRESENTATIVE_DEVICES.find((d) => d.id === DEV_OFFLINE);
  const untrusted = REPRESENTATIVE_DEVICES.find((d) => d.id === DEV_UNTRUSTED);
  assert.ok(online && offline && untrusted);
  assert.equal(online.online, true);
  assert.equal(online.trusted, true, "device 1: online + trusted");
  assert.equal(offline.online, false, "device 2: offline");
  assert.equal(untrusted.online, true);
  assert.equal(untrusted.trusted, false, "device 3: online but UNtrusted");
});

// ============================================================================
// R2 — the PURE matrix: ALL FIVE states + distinct refusal codes.
// ============================================================================
test("R2a: the representative matrix demonstrates ALL FIVE presentation states", () => {
  const m = projectRepresentativeMatrix();
  const states = new Set<string>();
  for (const { row } of representativeRows(m)) if (row.state) states.add(row.state);
  for (const s of PERMISSION_STATES) assert.ok(states.has(s), "the matrix must demonstrate the state " + s);
});

test("R2b: the approval request is represented through host state", () => {
  const m = projectRepresentativeMatrix();
  const approvals = representativeRows(m).filter((x) => x.row.state === "subordinate_to_approval");
  assert.ok(approvals.length >= 1, "at least one approval request (untrusted-device grant)");
  for (const a of approvals) {
    assert.equal(a.row.allowed, true, "an approval-required row is ALLOWED (the approval step, not a denial)");
    assert.ok(a.row.grantRef, "the approval row rides an EXACT grant row");
    assert.equal(a.row.grantRef.deviceId, DEV_UNTRUSTED, "the approval rides the UNTRUSTED device");
  }
});

test("R2c: unknown vs revoked carry DISTINCT frozen refusal codes", () => {
  const m = projectRepresentativeMatrix();
  const rows = representativeRows(m);
  const unknownAcct = REPRESENTATIVE_PEOPLE.find((p) => p.role === "unknown")!.binding.account;
  const revokedAcct = REPRESENTATIVE_PEOPLE.find((p) => p.role === "revoked")!.binding.account;
  const unknownRows = rows.filter((x) => x.row.account === unknownAcct);
  const revokedRows = rows.filter((x) => x.row.account === revokedAcct);
  assert.ok(unknownRows.length >= 6 && revokedRows.length >= 6, "both interlocutors project full row sets");
  for (const x of unknownRows) {
    assert.equal(x.row.allowed, false, "the unknown is DENIED everywhere (fail closed)");
    assert.equal(x.row.denial, "policy_unavailable", "absence of an applicable policy is an EXPLICIT refusal");
  }
  for (const x of revokedRows) {
    assert.equal(x.row.allowed, false, "the revoked interlocutor is DENIED everywhere");
    assert.equal(x.row.denial, "no_applicable_policy", "the withdrawn action policy is an EXPLICIT refusal — DISTINCT from the unknown's code");
  }
});

test("R2d: the revoked state is reachable through the AUTH-06 revocation shape", () => {
  const m = projectRepresentativeMatrix();
  const revoked = representativeRows(m).filter((x) => x.row.state === "revoked");
  assert.ok(revoked.length >= 1);
  for (const x of revoked) {
    assert.equal(x.row.allowed, false, "a revoked row is NEVER available");
    // A revoked grant is NEVER projected as available (the internal
    // vocabulary is UNCHANGED: the UI only reduces the labels).
    assert.ok(PERMISSION_STATE_LABELS.revoked === "REVOCATI");
  }
});

// ============================================================================
// R3 — the host-maintained display maps (PRESENTATION ONLY).
// ============================================================================
test("R3a: every named person carries a host alias + host profile; the unknown carries NEITHER", () => {
  for (const p of REPRESENTATIVE_PEOPLE) {
    if (p.role === "unknown") {
      assert.equal(REPRESENTATIVE_DISPLAY_NAMES[p.binding.account], undefined, "the unknown has NO alias (the abbreviated identifier is the fallback)");
      assert.equal(REPRESENTATIVE_DISPLAY_PROFILES[p.binding.account], undefined, "the unknown has NO profile");
      continue;
    }
    assert.ok(p.alias, "a named person carries a host-verified alias");
    assert.equal(typeof REPRESENTATIVE_DISPLAY_NAMES[p.binding.account], "string");
    assert.equal(typeof REPRESENTATIVE_DISPLAY_PROFILES[p.binding.account], "string");
  }
});

test("R3b: profiles are EXPLICIT host data, NEVER derived from permission similarity", () => {
  // The two collaborators share chat/reply permissions but carry DIFFERENT
  // host profile labels (read-only vs plain) — a similarity-derived profile
  // would collapse them. The unknown and the revoked share NO permissions
  // yet are distinguished by their host labels, not by permission shape.
  assert.notEqual(REPRESENTATIVE_DISPLAY_PROFILES["synthetic-rep-collab-a-account@s.whatsapp.net"], REPRESENTATIVE_DISPLAY_PROFILES["synthetic-rep-collab-b-account@s.whatsapp.net"]);
  // The maps are keyed by host-verified account dimensions ONLY.
  for (const k of Object.keys(REPRESENTATIVE_DISPLAY_NAMES)) {
    assert.ok(REPRESENTATIVE_BINDINGS.some((b) => b.account === k), "display keys are host-verified binding dimensions");
  }
  for (const k of Object.keys(REPRESENTATIVE_DISPLAY_PROFILES)) {
    assert.ok(REPRESENTATIVE_BINDINGS.some((b) => b.account === k), "profile keys are host-verified binding dimensions");
  }
});

// ============================================================================
// R4 — readability at >=25 interlocutors WITHOUT auto-expanding categories.
// ============================================================================
test("R4a: the stress set projects >=25 distinct interlocutors", () => {
  const stress = buildStressBindings(25);
  const m = projectDashboardMatrix({
    bindings: stress,
    policyFor: () => undefined, // fail-closed for every stress binding
    grants: [],
    hostAuthorizedIdentities: [],
    memoryNamespaces: ["oi.rep"],
  });
  const subjects = new Set(representativeRows(m).map((x) => x.row.subject));
  assert.ok(subjects.size >= 25, "the stress projection carries >=25 interlocutors");
});

test("R4b: structural — the templates render as CLOSED details; the person-detail categories are CLOSED by default", () => {
  const app = readFileSync(join(REPO, "packages/gateway/src/ui/app.js"), "utf8");
  // The templates tab renders <details class='dash-tpl'> WITHOUT the open
  // attribute (initially CLOSED).
  assert.match(app, /<details class='dash-tpl'><summary>/);
  assert.doesNotMatch(app, /<details class='dash-tpl' open/);
  // The person-detail category sections are CLOSED <details>; ONLY
  // Conversazioni opens by default (opts.open on that one section).
  assert.match(app, /dashDetailSection\("Conversazioni", conv, \{ open: true \}\)/);
  assert.match(app, /dashDetailSection\("Dispositivi", dev\)/);
  assert.match(app, /dashDetailSection\("Strumenti", tools\)/);
  // The people LIST never expands a category per card (cards render name /
  // channel / profile / state only).
  assert.match(app, /dash-pcard-meta/);
});

// ============================================================================
// R5 — the labelling discipline + the presentation-only invariants.
// ============================================================================
test("R5a: the fixture is clearly labelled SYNTHETIC; real_platform_validation stays NOT_PERFORMED", () => {
  assert.ok(REPRESENTATIVE_LABEL.includes("SYNTHETIC"));
  assert.equal(REAL_PLATFORM_VALIDATION, "NOT_PERFORMED");
  const m = projectRepresentativeMatrix();
  assert.equal(m.realPlatformValidation, "NOT_PERFORMED");
  for (const b of REPRESENTATIVE_BINDINGS) {
    assert.ok(b.account.includes("synthetic"), "every fixture account is clearly labelled SYNTHETIC");
  }
});

test("R5b: structural — the main surface carries the reduced Italian labels and NEVER the internal contract references", () => {
  const app = readFileSync(join(REPO, "packages/gateway/src/ui/app.js"), "utf8");
  // The FIVE reduced labels + accessible symbols.
  assert.match(app, /"Assegnato"/);
  assert.match(app, /"Disponibile"/);
  assert.match(app, /"Richiede approvazione"/);
  assert.match(app, /"Revocato"/);
  assert.match(app, /"Non disponibile"/);
  // The internal vocabulary is UNCHANGED (the state keys are the projection
  // module's own).
  for (const s of PERMISSION_STATES) assert.ok(app.includes(s), "the internal state vocabulary is preserved: " + s);
  // The compact banner replaces the large diagnostics surface.
  assert.match(app, /Ambiente dimostrativo · Dati sintetici · Sola lettura/);
  assert.match(app, /Informazioni tecniche/);
  // The main surface NEVER renders the contract-section references or the
  // real_platform_validation string (they live INSIDE the technical
  // expansion only).
  const bannerFn = app.slice(app.indexOf("function dashBanner"), app.indexOf("function dashTabs"));
  assert.doesNotMatch(bannerFn, /REV-G/);
  assert.doesNotMatch(bannerFn, /§0\./);
});
