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
 *  R6 the BC01 (REV-G-001-60) revocation semantics: the PRESENTATION label
 *     mapping (explicit verified revocation -> "Revocato"; no applicable
 *     policy -> "Nessun accesso autorizzato"; policy unavailable or
 *     unverifiable -> "Accesso negato · Stato non verificabile"; grant
 *     absent -> "Non assegnato"; device offline -> "Temporaneamente
 *     indisponibile") and the Revocati evidence counting ONLY demonstrated
 *     revocations. The projection module's internal five-state vocabulary
 *     is UNCHANGED (only the UI label mapping changes).
 *  R7 the REV-G-001-60 targeted reworks, structural: R1 the 2x2 mobile tab
 *     grid (no horizontal-scroll reliance), R2 the identity readability
 *     ("Contatto sconosciuto" / "Nessun profilo" / masked identifier /
 *     namesake disambiguator), R3 the hover-vs-focus-vs-selected
 *     differentiation, the quantitative person-state synthesis, the
 *     interactive counter filters and the read-only intro text.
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
  // The people LIST never expands a category per card (cards render the
  // name + channel/profile sub-line + the quantitative state synthesis).
  assert.match(app, /dash-psynth/);
  // BC01 (REV-G-001-61): the insufficient-evidence fallback is the
  // simplified "Nessun profilo attivo" (the non-deduction implementation
  // detail lives in the technical diagnostics only).
  assert.match(app, /esc\(profile \|\| "Nessun profilo attivo"\)/);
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
  // The FIVE reduced labels + accessible symbols (BC01 REV-G-001-60
  // mapping: "Non assegnato" for grant absent, "Temporaneamente
  // indisponibile" for device offline; the internal keys are unchanged).
  assert.match(app, /"Non assegnato"/);
  assert.match(app, /"Disponibile"/);
  assert.match(app, /"Richiede approvazione"/);
  assert.match(app, /"Revocato"/);
  assert.match(app, /"Temporaneamente indisponibile"/);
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

// ============================================================================
// R6 — BC01 (REV-G-001-60): revocation semantics (presentation mapping; the
// projection module's internal vocabulary is UNCHANGED).
// ============================================================================
test("R6a: structural — the BC01 presentation label mapping lives in the UI", () => {
  const app = readFileSync(join(REPO, "packages/gateway/src/ui/app.js"), "utf8");
  // The EXACT mapping from the EXISTING evidence:
  assert.match(app, /"Revocato"/, "explicit verified revocation -> 'Revocato'");
  assert.match(app, /"Nessun accesso autorizzato"/, "no applicable policy -> 'Nessun accesso autorizzato'");
  assert.match(app, /"Accesso negato · Stato non verificabile"/, "policy unavailable/unverifiable -> 'Accesso negato · Stato non verificabile'");
  assert.match(app, /"Non assegnato"/, "grant absent -> 'Non assegnato'");
  assert.match(app, /"Temporaneamente indisponibile"/, "device offline -> 'Temporaneamente indisponibile'");
  // The OLD conflation is GONE: the withdrawn-policy refusal was never a
  // revocation ("Policy revocata" / the denial->"Revocato" mapping).
  assert.doesNotMatch(app, /Policy revocata/);
  // The demonstrated-revocation predicate EXCLUDES the policy-absence codes.
  assert.match(app, /function dashDemonstratedRevocation/);
  assert.match(app, /DASH_POLICY_ABSENT_DENIALS = \{ no_applicable_policy: true, policy_unavailable: true \}/);
  // The counter counts the demonstrated revocations ONLY.
  assert.match(app, /if \(dashDemonstratedRevocation\(r\)\) revocN\+\+;/);
});

test("R6b: behavioural — the Revocati evidence counts ONLY demonstrated revocations", () => {
  const m = projectRepresentativeMatrix();
  const rows = representativeRows(m);
  const ABSENT: Record<string, boolean> = { no_applicable_policy: true, policy_unavailable: true };
  const demonstrated = rows.filter((x) => x.row.state === "revoked" && !(x.row.denial && ABSENT[x.row.denial]));
  const unknownAcct = REPRESENTATIVE_PEOPLE.find((p) => p.role === "unknown")!.binding.account;
  const revokedAcct = REPRESENTATIVE_PEOPLE.find((p) => p.role === "revoked")!.binding.account;
  // The unknown (policy_unavailable) and the withdrawn-policy interlocutor
  // (no_applicable_policy) are NEVER demonstrated revocations — the absence
  // of an applicable policy ALONE does not prove a revocation.
  assert.ok(!demonstrated.some((x) => x.row.account === unknownAcct), "policy_unavailable is NEVER a demonstrated revocation");
  assert.ok(!demonstrated.some((x) => x.row.account === revokedAcct), "no_applicable_policy is NEVER a demonstrated revocation");
  // BC01 (REV-G-001-61): the display-map profile label NEVER asserts a
  // revocation the runtime cannot demonstrate — the withdrawn-policy
  // interlocutor's documented PREVIOUS role is presented as "Profilo
  // precedente: Collaboratore"; the label is NOT revocation evidence and
  // the withdrawn-policy interlocutor's own rows carry no demonstrated
  // revocation.
  assert.equal(REPRESENTATIVE_DISPLAY_PROFILES[revokedAcct], "Profilo precedente: Collaboratore", "the profile label documents the previous role WITHOUT asserting a revocation ...");
  assert.ok(!/revocat/i.test(REPRESENTATIVE_DISPLAY_PROFILES[revokedAcct]), "... and NEVER asserts an undemonstrated revocation");
  assert.ok(!demonstrated.some((x) => x.row.account === revokedAcct), "... but is NEVER treated as revocation evidence");
  // The AUTH-06 revocation shape IS demonstrated (the compile-time grant row
  // absent from the live grants set) and rides the `revoked` state.
  assert.ok(demonstrated.length >= 1, "at least one demonstrated revocation (AUTH-06 shape)");
  for (const x of demonstrated) assert.equal(x.row.allowed, false, "a demonstrated revocation is NEVER available");
});

// ============================================================================
// R7 — the REV-G-001-60 targeted reworks (structural witnesses).
// ============================================================================
test("R7a: R1 — the mobile tabs render as a 2x2 grid (all four reachable WITHOUT horizontal scroll)", () => {
  const css = readFileSync(join(REPO, "packages/gateway/src/ui/style.css"), "utf8");
  // The <900px block replaces the nowrap+overflow-x row with the 2-column
  // grid (Persone | Dispositivi / Modelli | Registro).
  assert.match(css, /\.dash-tabs\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:6px;margin-bottom:10px;flex-shrink:0\}/);
  assert.doesNotMatch(css, /dash-tabs\{flex-wrap:nowrap;overflow-x:auto/);
  // The column-flex squeeze guard (the "tabs cut off" diagnosis: overflow-x
  // made min-height:auto collapse; flex-shrink:0 keeps the header blocks).
  assert.match(css, /#v-dashboard>\.dash-h,#v-dashboard>\.dash-sub,#v-dashboard>\.dash-banner,#v-dashboard>\.dash-counters,#v-dashboard>\.dash-tabs,#v-dashboard>\.dash-body\{flex-shrink:0\}/);
});

test("R7b: R2 — identity readability: no dominant technical identifier on the card", () => {
  const app = readFileSync(join(REPO, "packages/gateway/src/ui/app.js"), "utf8");
  assert.match(app, /"Contatto sconosciuto"/, "the unknown interlocutor renders 'Contatto sconosciuto'");
  assert.match(app, /Nessun profilo/, "the sub-line renders '<Canale> · Nessun profilo'");
  assert.match(app, /function dashMaskedIdent/, "a partially-masked identifier is available when needed");
  assert.match(app, /function dashDisambigToken/, "namesakes get a short, STABLE disambiguator");
  assert.match(app, /function dashPersonName/, "the alias/unknown distinction is host-data driven");
  // The card face NO LONGER renders the abbreviated identifier as a sub-line
  // (it moved to the expandable detail: full form + masked form).
  assert.doesNotMatch(app, /dash-psub' title=/);
  assert.match(app, /identificatore \(parzialmente mascherato\)/, "the masked form lives in the technical detail");
});

test("R7c: R3 — hover/focus/selected differentiation, quantitative synthesis, counter filters, intro text", () => {
  const css = readFileSync(join(REPO, "packages/gateway/src/ui/style.css"), "utf8");
  const app = readFileSync(join(REPO, "packages/gateway/src/ui/app.js"), "utf8");
  // R3.1: hover stays neutral; focus-visible gets a violet OUTLINE; the
  // selected card keeps the violet border + a violet left bar.
  assert.match(css, /\.dash-pcard:hover\{border-color:#46505c/);
  assert.match(css, /\.dash-pcard:focus-visible\{outline:2px solid var\(--acc\)/);
  assert.match(css, /\.dash-pcard\.on\{[^}]*box-shadow:inset 3px 0 0 var\(--acc\)/);
  // R3.2: the quantitative person-state synthesis.
  assert.match(app, /function dashPersonSynthesis/);
  // R3.3: the counters are presentation-only FILTERS of the Persone view.
  assert.match(app, /data-dashfilter/);
  assert.match(app, /function dashPersonMatchesFilter/);
  assert.match(app, /data-dashfilterclear/);
  // R3.4: the read-only intro text ("Controlla", never "Gestisci").
  assert.match(app, /Controlla chi può interagire con OI e quali risorse può utilizzare\./);
  assert.doesNotMatch(app, /Gestisci chi può interagire/);
});
