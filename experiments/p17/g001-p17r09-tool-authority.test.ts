/**
 * G001-P17-R09 (REV-G-001-63, tranche 9) — TOOL AUTHORITY COMPOSITION
 * (P17-BC10, P0 BLOCKING): the W20 witness — the P17 administration
 * surface can ACTUALLY administer the tools too.
 *
 * THE CONFIRMED LIMITATION (the code): the administration service
 * constructed its AUTH-06 dispatch gate UNBOUND (createDispatchGate over
 * the GrantsStore with NO principal — AUTH-F02), so the tool dimension of
 * the effective-authority classification could NEVER produce a verified
 * positive authorization when the principal was missing: the recheck
 * ALWAYS failed closed ("no authenticated principal bound to the
 * dispatch gate"), unable to DISTINGUISH a missing grant from a missing
 * principal. The fail-closed behaviour is correct as the temporary
 * protection; P17 must ACTUALLY administer the tools too.
 *
 * THE R09 CORRECTION (opt-in seam `toolAuthorityComposition`): the tool
 * dimension is composed through the authority construction path ALREADY
 * AVAILABLE in the runtime (createDispatchGate over the SAME GrantsStore
 * — the SAME construction the governed runtime uses), bound to the
 * HOST-VERIFIED identity of the evaluated subject (derivePrincipal over
 * the HOST-SIDE binding resolved through the perimeter — NEVER a
 * synthetic principal). The FIVE DISTINCT entities the composition
 * separates:
 *   - the OPERATOR who administers: the runtime-authenticated operator
 *     (authorizeOperator — the host-authorized identity set); governs
 *     ONLY the administrative act and is NEVER the gate principal (the
 *     administrator does NOT implicitly transfer their own authority to
 *     the recipient);
 *   - the INTERLOCUTOR who receives the permission: the host-verified
 *     binding -> derivePrincipal (FROZEN canonicalization);
 *   - the TARGET DEVICE: the tool dimension's deviceId;
 *   - the EFFECTIVE GRANT: the GrantsStore entry, LIVE-rechecked at USE
 *     time (AUTH-06 — no cache; a revocation is honoured);
 *   - the CEILING + further governed restrictions: the record policy
 *     (the frozen evaluateChannelAction — a contrary policy refuses
 *     BEFORE the tool dimension), the concession expiry (BC05), the
 *     device availability, the operator's delegable scope (BC04).
 *
 * THE W20 WITNESS (7 MANDATORY CASES; each reaches the ACTUAL
 * enforcement boundary — the REAL governed dispatch path (the REAL
 * chat.ts OI cognitive loop, the REAL AUTH-06 dispatch gate, the REAL
 * frozen channel-authority evaluation via the seam) and/or the REAL
 * administration boundary (the REAL authenticated RPC surface of the
 * REAL gateway) — with a DIRECTLY-OBSERVED effect counter (the files
 * the write_file local tool ACTUALLY wrote, read from the DISK) +
 * positive AND negative controls CAPABLE OF FAILING. NEVER a vacuous
 * assertion; NEVER a textual reply as proof:
 *   W20-1 authorized tool + device AVAILABLE => EXECUTED (exactly ONE
 *        controlled effect on disk; the composed classification says
 *        granted with the subject-bound evidence).
 *   W20-2 authorized tool + device OFFLINE => REFUSAL (device
 *        unavailable — the device dimension of the composed
 *        classification; the effect counter stays FROZEN).
 *   W20-3 favorable policy but grant ABSENT => REFUSAL (grant absent —
 *        the composed classification denies via the AUTH-06 live
 *        recheck AND the REAL dispatch refuses at the gate; the counter
 *        is FROZEN; the grant state is observed on the DISK).
 *   W20-4 grant present but policy CONTRARY => REFUSAL (policy
 *        contrary — the frozen channel denial action_not_allowed wins
 *        BEFORE the tool dimension at BOTH boundaries; the counter is
 *        FROZEN).
 *   W20-5 principal UNRESOLVABLE => REFUSAL (the binding OUTSIDE the
 *        host-verified perimeter: the composition NEVER composes —
 *        fail closed; the REAL dispatch refuses the outsider too; the
 *        counter is FROZEN).
 *   W20-6 revocation AFTER PREVIEW => REFUSAL (the preview indicated
 *        granted; the record is REVOKED through the REAL apply path;
 *        the subsequent consultation + the REAL dispatch refuse; the
 *        counter is FROZEN).
 *   W20-7 controlled REAL-DISPATCH comparison => the REAL dispatch
 *        consumes the SAME authority: the SAME GrantsStore INSTANCE
 *        feeds BOTH the composed classification AND the runtime's
 *        dispatch gate — revoking the grant flips BOTH at once (the
 *        composed refusal + the dispatch refusal + the effect file NOT
 *        rewritten) and re-granting restores BOTH (the effect file IS
 *        rewritten — mtime observed on the DISK).
 *
 * SEAM PATTERN (opt-in): `toolAuthorityComposition` ABSENT => the
 * R01-R08 baseline stands byte-identically (the tool dimension keeps
 * the UNBOUND gate — the limitation is PRESERVED as the temporary
 * protection; proven by the baseline rows). The gateway.ts change is
 * STRICTLY ADDITIVE + GATED (one optional config field resolved at THE
 * ONE place the gate is read + passed to the service constructor; every
 * other RPC is UNTOUCHED).
 *
 * NO second IAM / NO new effect kernel: derivePrincipal + the frozen
 * evaluateChannelAction (FROZEN), createDispatchGate AUTH-06 (the SAME
 * construction the runtime uses), the GrantsStore + the
 * P17AdminPolicyStore are REUSED. The 6 frozen files are byte-identical.
 *
 * HONEST LIMIT (documented, never simulated): the device-availability
 * dimension is enforced at the effective-authority classification (the
 * actual boundary of that dimension) — the runtime dispatch gate itself
 * does NOT consult the administration device view; W20-2 observes the
 * composed refusal + the FROZEN effect counter. The operator
 * distinction is enforced by ORDER (authorizeOperator FIRST — BC01
 * step 1) and by construction (the gate principal is the SUBJECT's
 * host-verified identity, NEVER the operator's).
 *
 * OFFLINE: loopback only; synthetic identities; the controlled provider
 * double is the ONLY double; NO Spark inference; NO real communication.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import { P17AdminPolicyStore, canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { previewChange } from "../../packages/gateway/src/p17-preview.ts";
import {
  p17GovernedChannelSeam,
  p17LiveDocumentReader,
} from "../../packages/gateway/src/p17-runtime-seam.ts";
import type { GrantsStore } from "../../packages/core/src/index.ts";
import {
  TOKEN, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles,
  startChatRig, writeEffectScript,
} from "../p16e/p16e-fixtures.ts";
import type { ChatRig } from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Luca — the governed interlocutor (host-verified binding; the channel
 *  adapter builds it from transport/authentication metadata, NEVER from
 *  message content). The SUBJECT the administration grants the tool
 *  permission to. */
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: "acct-r09-luca", sender: "sender-r09-luca",
  conversation: "priv-r09-luca", isGroup: false,
};
/** An OUTSIDE-PERIMETER binding (W20-5: the principal is UNRESOLVABLE —
 *  the composition NEVER composes for an unverified subject). */
const BIND_OUTSIDER: ChannelBinding = {
  channel: "whatsapp", account: "acct-r09-outsider", sender: "sender-r09-outsider",
  conversation: "priv-r09-outsider", isGroup: false,
};

const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

/** The operation under test (the controlled effect: the write_file local
 *  tool REALLY writes under the rig's effects dir — the counter reads
 *  the DISK). */
const OP = "write_file";

/** The tool dimension under composition (the target device = "local"). */
const TD_LOCAL = { deviceId: "local", tool: OP };

/** The explicit host administration policy (the BC04 delegable ceiling:
 *  the proposal's whitelist must be a SUBSET of it). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", OP],
  privilegedActions: ["administration"],
};

/** The grant proposal (the positive-control payload): a contact record
 *  for Luca with an EXPLICIT restricted policy (a subset of the
 *  delegable scope). */
const GRANT_FULL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: [OP] },
};
/** The CONTRARY-policy proposal (W20-4: the grant is present but the
 *  policy does NOT carry the tool — the frozen channel denial wins). */
const GRANT_NARROW = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat"] },
};
/** The revocation proposal (EXACTLY the shape service.revoke rebuilds). */
const REVOKE_PROPOSAL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  revoke: true,
};
/** The OUTSIDER record proposals (W20-5: the composition's perimeter
 *  check — the tool authority is NEVER composed for a subject outside
 *  the host-verified perimeter, EVEN WITH a policy record). */
const GRANT_OUTSIDER = {
  target: "rec-outsider",
  principalId: derivePrincipal(BIND_OUTSIDER),
  profile: "contact" as const,
  policy: { actionWhitelist: [OP] },
};
const REVOKE_OUTSIDER = {
  target: "rec-outsider",
  principalId: derivePrincipal(BIND_OUTSIDER),
  profile: "contact" as const,
  revoke: true,
};

const MARKER = "P17-R09-W20-EFFECT-MARKER-9317";
const EFFECT_FILE = "r09-effect.txt";

/** The controllable device-availability view (the administration device
 *  dimension): "local" is connected; "dev-r09-off" is OFFLINE. */
function makeDevices(): Array<{ id: string; status: string }> {
  return [
    { id: "local", status: "connected" },
    { id: "dev-r09-off", status: "disconnected" },
  ];
}

// ===========================================================================
// The administration service (the REAL service over the REAL stores; the
// tool-authority composition seam is OPT-IN).
// ===========================================================================

/** Construct the REAL P17AdministrationService over: the versioned store
 *  under `adminDir`; the SHARED GrantsStore instance (the SAME instance
 *  the governed runtime's dispatch gate consumes — W20-7's "the real
 *  dispatch consumes the SAME authority" is LITERAL); the controllable
 *  device view; the host-verified perimeter [BIND_LUCA]. The composition
 *  seam rides `toolAuthorityComposition` (ABSENT => the R01-R08 baseline
 *  stands byte-identically). */
function composeService(adminDir: string, grants: GrantsStore, devices: Array<{ id: string; status: string }>, composition: boolean | undefined): P17AdministrationService {
  return new P17AdministrationService({
    store: new P17AdminPolicyStore({ dataDir: adminDir }),
    hostAuthorizedIdentities: () => ["admin"],
    administrationPolicy: ADMIN_POLICY,
    bindings: [BIND_LUCA],
    associations: [],
    grants,
    devices: { all: () => devices },
    ...(composition !== undefined ? { toolAuthorityComposition: composition } : {}),
  });
}

/** The governed channel seam over the SAME authoritative P17 file the
 *  service writes (the R06 live-read discipline: a FRESH store load per
 *  dispatch — corrupt => fail closed). */
function seamFor(adminDir: string, binding: ChannelBinding) {
  return p17GovernedChannelSeam({
    readDocument: p17LiveDocumentReader(adminDir),
    binding,
  });
}

/** ONE governed turn through the REAL chat.ts governed path (contextMode
 *  "oi" + governedContext:true). Vacuity guard: every turn MUST produce
 *  a captured provider request. */
async function governedTurn(rig: ChatRig, adminDir: string, binding: ChannelBinding, message: string): Promise<void> {
  const before = rig.provider.requests.length;
  const rt = rig.runtime({ channel: seamFor(adminDir, binding) });
  await rt.chat("p16e-main", message, {
    principalId: "p16e-host",
    governedContext: true,
  } as never);
  const recs = rig.provider.requests.slice(before);
  if (recs.length === 0) throw new Error("the turn produced NO captured provider request (vacuity)");
}

/** The dispatch-boundary refusal evidence the governed path EMITTED (the
 *  DIRECT observation of the refusal at the enforcement boundary). */
function denials(rig: ChatRig, fromIndex = 0): Array<{ tool?: string; reason?: string }> {
  return rig.events
    .slice(fromIndex)
    .filter((e) => e.event === "oi.dispatch.denied")
    .map((e) => (e.detail ?? {}) as { tool?: string; reason?: string });
}

/** The preview rows for ONE representative operation (the REAL preview
 *  boundary — the SAME entry the administration.preview RPC delegates
 *  to). */
function previewRows(service: P17AdministrationService, proposal: typeof GRANT_FULL, operation: { binding: ChannelBinding; action: string; device?: string; toolDimension?: { deviceId: string; tool: string } }) {
  const res = previewChange({
    service,
    proposal,
    operator: "admin",
    bindings: [BIND_LUCA],
    operations: [operation],
  });
  if (!res.ok) throw new Error("preview refused: " + res.code + ": " + res.reason);
  return res.value.rows;
}

/** The grants JSON the rig's GrantsStore ACTUALLY persisted (the
 *  DIRECT disk observation of the effective-grant state). */
function grantsOnDisk(rig: ChatRig): Array<{ deviceId: string; tool: string }> {
  const f = join(rig.dir, "grants", "grants.json");
  return JSON.parse(readFileSync(f, "utf8")) as Array<{ deviceId: string; tool: string }>;
}

// ===========================================================================
// W20 — THE 7 MANDATORY CASES (the REAL governed dispatch path + the
// REAL administration boundary; the effect counter reads the DISK).
// ===========================================================================

test("P17-R09-W20: the tool authority composition — EXECUTE (1 effect) / device OFFLINE refuse / grant ABSENT refuse / policy CONTRARY refuse / principal UNRESOLVABLE refuse / revocation AFTER PREVIEW refuse / the REAL dispatch consumes the SAME authority (total effect counter directly observed)", async () => {
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p17r09-eff-"));
  const adminDir = mkdtempSync(join(tmpdir(), "oi-p17r09-admin-"));
  const script = writeEffectScript(effectsDir, MARKER, EFFECT_FILE);
  // The REAL governed ChatRuntime path (the REAL chat.ts OI cognitive
  // loop + the REAL AUTH-06 dispatch gate + the REAL frozen
  // channel-authority evaluation). The rig's GrantsStore is the SHARED
  // instance the administration service consumes (W20-7).
  const rig = await startChatRig("r09-", script, { captureToolResultContent: true }, effectsDir);
  const devices = makeDevices();
  const service = composeService(adminDir, rig.grants, devices, true);
  try {
    // ==================================================================
    // W20-1 — AUTHORIZED TOOL + DEVICE AVAILABLE => EXECUTED (exactly
    // ONE controlled effect; the composed classification says granted
    // with the subject-bound evidence — IMPOSSIBLE in the baseline when
    // the principal was missing).
    // ==================================================================
    // The preview INDICATES the new tool authorization (the AFTER row
    // rides the ISOLATED simulation + the composition).
    const rows1 = previewRows(service, GRANT_FULL, { binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL });
    assert.equal(rows1.length, 1, "the preview carries the representative tool operation");
    assert.equal(rows1[0].before.state, "not_verifiable", "PRIMA: not_verifiable (no record yet)");
    assert.equal(rows1[0].after.state, "granted", "DOPO: granted (the preview indicates the new TOOL authorization)");
    assert.equal(rows1[0].after.toolComposition?.subjectPrincipalId, LUCA_PRINCIPAL, "the composition binds the HOST-VERIFIED identity of the evaluated SUBJECT (derivePrincipal — NEVER a synthetic principal)");
    assert.equal(rows1[0].after.toolComposition?.targetDeviceId, "local", "the composition names the TARGET DEVICE");
    assert.equal(rows1[0].after.toolComposition?.tool, OP, "the composition names the tool");
    assert.equal(rows1[0].after.toolComposition?.grantPresent, true, "the EFFECTIVE GRANT (the LIVE GrantsStore entry) is present");
    // The REAL apply path (the CAS writes the durable record).
    const pv1 = previewChange({ service, proposal: GRANT_FULL, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pv1.ok, "the preview succeeds");
    const ap1 = service.apply(GRANT_FULL, pv1.ok ? pv1.value : failPreview(), "admin");
    assert.ok(ap1.ok, "the confirmed apply succeeds: " + String(ap1.ok ? "" : ap1.reason));
    assert.equal(ap1.ok && ap1.value.document.version, 1, "the CAS advanced the store to version 1");
    // The composed consultation: the VERIFIED POSITIVE authorization
    // (the operator "admin" is the ADMINISTRATOR — authorizeOperator
    // FIRST; the gate principal is the SUBJECT's host-verified
    // identity — NO implicit authority transfer).
    const c1 = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.ok(c1.ok, "the consultation resolves");
    assert.equal(c1.ok && c1.value.state, "granted", "the composed classification says GRANTED (the verified positive authorization — impossible in the baseline)");
    assert.equal(c1.ok && c1.value.toolComposition?.subjectPrincipalId, LUCA_PRINCIPAL, "the SUBJECT carries the host-verified identity");
    assert.equal(c1.ok && c1.value.toolComposition?.grantPresent, true, "the EFFECTIVE GRANT is present (LIVE GrantsStore recheck)");
    // The REAL enforcement: the governed dispatch EXECUTES EXACTLY ONE
    // controlled effect (the counter reads the DISK).
    const evBefore1 = rig.events.length;
    await governedTurn(rig, adminDir, BIND_LUCA, "P17-R09-W20-TURN-1-AUTHORIZED-TOOL-DEVICE-AVAILABLE");
    assert.equal(rig.effectFiles().length, 1, "W20-1: EXACTLY ONE effect file (the counter reads the disk)");
    assert.ok(rig.effectFiles().includes(EFFECT_FILE), "the effect file is the scripted one");
    assert.equal(readFileSync(join(effectsDir, EFFECT_FILE), "utf8"), MARKER, "the effect content is the scripted marker (the REAL write_file dispatch)");
    assert.equal(denials(rig, evBefore1).length, 0, "W20-1: NO dispatch-boundary refusal on the authorized turn");
    const effectMtime0 = statSync(join(effectsDir, EFFECT_FILE)).mtimeMs;

    // ==================================================================
    // W20-2 — AUTHORIZED TOOL + DEVICE OFFLINE => REFUSAL (device
    // unavailable). The device-availability dimension is enforced at
    // the effective-authority classification (the actual boundary of
    // that dimension); the effect counter stays FROZEN.
    // ==================================================================
    const c2 = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "dev-r09-off", toolDimension: { deviceId: "dev-r09-off", tool: OP } });
    assert.ok(c2.ok, "the consultation resolves");
    assert.equal(c2.ok && c2.value.state, "authorized_but_unavailable", "W20-2: the OFFLINE device => authorized_but_unavailable (the refusal is EXPLICIT)");
    assert.ok(c2.ok && /OFFLINE/.test(c2.value.reason), "the refusal names the device unavailability");
    assert.equal(rig.effectFiles().length, 1, "W20-2: the effect counter stays FROZEN at ONE (no effect materialized for the unavailable device)");
    // The POSITIVE contrast on the SAME store: "local" is still granted.
    const c2b = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.equal(c2b.ok && c2b.value.state, "granted", "W20-2 positive control: the connected device is STILL granted (the refusal is the device dimension, NOT the whole authority)");

    // ==================================================================
    // W20-3 — FAVORABLE POLICY BUT GRANT ABSENT => REFUSAL (grant
    // absent). The composed classification denies via the AUTH-06 live
    // recheck AND the REAL dispatch refuses at the gate (the SAME
    // shared GrantsStore instance); the counter is FROZEN.
    // ==================================================================
    assert.ok(grantsOnDisk(rig).some((g) => g.deviceId === "local" && g.tool === OP), "W20-3: the grant IS on disk before the revocation (the starting state is directly observed)");
    assert.ok(rig.grants.revoke("local", OP), "the host revokes the local write grant (the SHARED store)");
    assert.ok(!grantsOnDisk(rig).some((g) => g.deviceId === "local" && g.tool === OP), "W20-3: the grant is REMOVED from the DISK (directly observed)");
    const c3 = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.ok(c3.ok, "the consultation resolves");
    assert.equal(c3.ok && c3.value.state, "denied", "W20-3: the composed classification DENIES (grant absent)");
    assert.equal(c3.ok && c3.value.denial, "AUTH-06", "the frozen AUTH-06 denial code is carried verbatim");
    assert.equal(c3.ok && c3.value.toolComposition?.grantPresent, false, "the composition reports the EFFECTIVE GRANT absent");
    assert.ok(c3.ok && /not permitted to principal/.test(c3.value.reason), "the refusal reflects the MISSING GRANT at the subject's bound principal (the local-op permission source is the GrantsStore)");
    assert.ok(c3.ok && !/no authenticated principal bound/.test(c3.value.reason), "the composed refusal is NEVER the principal-absence reason (AUTH-F02): the principal IS bound — to the SUBJECT's host-verified identity (the confirmed limitation is gone)");
    // The REAL dispatch refuses at the gate (the SAME shared store).
    const evBefore3 = rig.events.length;
    await governedTurn(rig, adminDir, BIND_LUCA, "P17-R09-W20-TURN-3-GRANT-ABSENT");
    const d3 = denials(rig, evBefore3);
    assert.ok(d3.length >= 1, "W20-3: the REAL dispatch refuses at the enforcement boundary (oi.dispatch.denied)");
    assert.ok(d3.some((d) => /not permitted to principal/.test(String(d.reason ?? ""))), "the dispatch refusal is the SHARED-store grant refusal (the SAME authority — the gate reads the revoked shared store)");
    assert.ok(d3.every((d) => !/no authenticated principal bound/.test(String(d.reason ?? ""))), "the dispatch refusal is NEVER the principal-absence reason");
    assert.equal(rig.effectFiles().length, 1, "W20-3: the effect counter stays FROZEN at ONE");
    // The POSITIVE control: re-granting restores the composed granted
    // state (the live recheck — no cache).
    rig.grants.grant("local", OP);
    const c3b = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.equal(c3b.ok && c3b.value.state, "granted", "W20-3 positive control: re-granting restores GRANTED (the AUTH-06 live recheck — no cache)");
    assert.equal(rig.effectFiles().length, 1, "W20-3: no NEW effect from the re-grant alone (the counter reads the disk)");

    // ==================================================================
    // W20-4 — GRANT PRESENT BUT POLICY CONTRARY => REFUSAL (policy
    // contrary). The frozen channel denial (action_not_allowed) wins
    // BEFORE the tool dimension at BOTH boundaries.
    // ==================================================================
    // The preview INDICATES the contrary state (DOPO: denied — the
    // simulated record carries the narrow whitelist).
    const rows4 = previewRows(service, GRANT_NARROW, { binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL });
    assert.equal(rows4[0].before.state, "granted", "W20-4 PRIMA: granted (the full record is live)");
    assert.equal(rows4[0].after.state, "denied", "W20-4 DOPO: denied (the contrary policy)");
    assert.equal(rows4[0].after.denial, "action_not_allowed", "the frozen denial code is carried verbatim");
    const pv4 = previewChange({ service, proposal: GRANT_NARROW, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pv4.ok, "the preview succeeds");
    const ap4 = service.apply(GRANT_NARROW, pv4.ok ? pv4.value : failPreview(), "admin");
    assert.ok(ap4.ok, "the apply of the narrow record succeeds: " + String(ap4.ok ? "" : ap4.reason));
    assert.ok(grantsOnDisk(rig).some((g) => g.deviceId === "local" && g.tool === OP), "W20-4: the grant is STILL present on disk (the policy dimension is the ONLY difference)");
    const c4 = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.ok(c4.ok, "the consultation resolves");
    assert.equal(c4.ok && c4.value.state, "denied", "W20-4: the contrary policy refuses EVEN WITH the grant present");
    assert.equal(c4.ok && c4.value.denial, "action_not_allowed", "the refusal is the FROZEN channel denial (the policy dimension wins BEFORE the tool dimension)");
    assert.equal(c4.ok && c4.value.toolComposition, undefined, "the composition is NEVER reached for a policy-contrary refusal (the ceiling + governed restrictions stand)");
    // The REAL dispatch refuses at the channel boundary too.
    const evBefore4 = rig.events.length;
    await governedTurn(rig, adminDir, BIND_LUCA, "P17-R09-W20-TURN-4-POLICY-CONTRARY");
    const d4 = denials(rig, evBefore4);
    assert.ok(d4.some((d) => /p14-channel: action_not_allowed/.test(String(d.reason ?? ""))), "the REAL dispatch refuses at the channel boundary (the frozen code)");
    assert.equal(rig.effectFiles().length, 1, "W20-4: the effect counter stays FROZEN at ONE");

    // ==================================================================
    // W20-5 — PRINCIPAL UNRESOLVABLE => REFUSAL (the binding OUTSIDE
    // the host-verified perimeter: the composition NEVER composes —
    // fail closed; NO synthetic principal, NO operator-identity
    // fallback).
    // ==================================================================
    // The CONSULTATION path (the RPC entry): the OUTSIDER binding is
    // refused by the host-verified perimeter resolution BEFORE any
    // evaluation (the R07 layer — ONE UNIFORM refusal).
    const c5rpc = service.consultEffectiveAuthority("admin", BIND_OUTSIDER, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.equal(c5rpc.ok, false, "W20-5: the OUTSIDER consultation is REFUSED (the binding is not host-verified)");
    assert.equal(!c5rpc.ok && c5rpc.code, "binding_not_host_verified", "the uniform refusal code (NO oracle)");
    // The COMPOSITION path (the preview boundary — explicit representative
    // operations are NOT perimeter-resolved; the R07 honest limit): seed
    // a record for the OUTSIDER's principal through the REAL apply path
    // (the policy dimension PASSES) — the tool-dimension composition
    // STILL refuses: the subject is NOT part of the host-verified
    // perimeter => the principal is UNRESOLVABLE => the tool authority is
    // NEVER composed.
    const pv5s = previewChange({ service, proposal: GRANT_OUTSIDER, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_OUTSIDER, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pv5s.ok, "the outsider-record preview succeeds");
    const ap5s = service.apply(GRANT_OUTSIDER, pv5s.ok ? pv5s.value : failPreview(), "admin");
    assert.ok(ap5s.ok, "the outsider record is applied (the policy dimension has a source): " + String(ap5s.ok ? "" : ap5s.reason));
    const rows5 = previewRows(service, GRANT_OUTSIDER, { binding: BIND_OUTSIDER, action: OP, device: "local", toolDimension: TD_LOCAL });
    assert.equal(rows5[0].before.state, "not_verifiable", "W20-5: the OUTSIDER is not_verifiable at the tool dimension (the principal is UNRESOLVABLE)");
    assert.ok(/UNRESOLVABLE/.test(rows5[0].before.reason), "the refusal states the UNRESOLVABLE principal");
    assert.ok(/host-verified binding perimeter/.test(rows5[0].before.reason), "the refusal names the host-verified perimeter (fail closed)");
    assert.equal(rows5[0].before.toolComposition, undefined, "the composition evidence is NEVER produced for an unverified subject");
    // Remove the outsider record (the state is restored — the REAL
    // revocation path) so the REAL dispatch observation below observes
    // the frozen fail-closed refusal (the seam resolves NO record).
    const pv5r = previewChange({ service, proposal: REVOKE_OUTSIDER, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_OUTSIDER, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pv5r.ok, "the outsider-revocation preview succeeds");
    const rv5 = service.revoke("rec-outsider", pv5r.ok ? pv5r.value : failPreview(), "admin");
    assert.ok(rv5.ok, "the outsider record is revoked (the state is restored): " + String(rv5.ok ? "" : rv5.reason));
    // The REAL dispatch refuses the outsider too (the seam resolves NO
    // record for the outsider — the frozen fail-closed refusal).
    const evBefore5 = rig.events.length;
    await governedTurn(rig, adminDir, BIND_OUTSIDER, "P17-R09-W20-TURN-5-PRINCIPAL-UNRESOLVABLE");
    const d5 = denials(rig, evBefore5);
    assert.ok(d5.some((d) => /p14-channel: policy_unavailable/.test(String(d.reason ?? ""))), "the REAL dispatch refuses the OUTSIDER at the enforcement boundary");
    assert.equal(rig.effectFiles().length, 1, "W20-5: the effect counter stays FROZEN at ONE");

    // ==================================================================
    // W20-6 — REVOCATION AFTER PREVIEW => REFUSAL (revocation after
    // preview). The preview indicated granted; the record is REVOKED
    // through the REAL apply path; the subsequent consultation + the
    // REAL dispatch refuse; the counter is FROZEN.
    // ==================================================================
    // Restore the full record (the preview of the revocation needs a
    // live granted state).
    const pv6a = previewChange({ service, proposal: GRANT_FULL, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pv6a.ok, "the restore preview succeeds");
    const ap6a = service.apply(GRANT_FULL, pv6a.ok ? pv6a.value : failPreview(), "admin");
    assert.ok(ap6a.ok, "the restore apply succeeds");
    // The PREVIEW of the revocation (PRIMA granted -> DOPO not_verifiable).
    const rows6 = previewRows(service, REVOKE_PROPOSAL, { binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL });
    assert.equal(rows6[0].before.state, "granted", "W20-6 PRIMA (revocation preview): granted");
    assert.equal(rows6[0].after.state, "not_verifiable", "W20-6 DOPO (revocation preview): not_verifiable (the record is removed)");
    const pv6b = previewChange({ service, proposal: REVOKE_PROPOSAL, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pv6b.ok, "the revocation preview succeeds");
    // The REAL revocation (the SAME ordered apply path).
    const rv6 = service.revoke("rec-luca", pv6b.ok ? pv6b.value : failPreview(), "admin");
    assert.ok(rv6.ok, "the revoke applies through the FULL path: " + String(rv6.ok ? "" : rv6.reason));
    assert.equal(rv6.ok && rv6.value.document.entries.find((e) => e.id === "rec-luca"), undefined, "the durable record is REMOVED");
    // The subsequent consultation refuses (no record => no applicable
    // policy — fail closed; the seam's LIVE re-read observes the revocation).
    const c6 = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.ok(c6.ok, "the consultation resolves");
    assert.equal(c6.ok && c6.value.state, "not_verifiable", "W20-6: the post-revocation consultation is not_verifiable (the revocation is honoured — fail closed)");
    assert.ok(/no applicable policy/.test(c6.ok ? c6.value.reason : ""), "the refusal states the absent policy");
    // The REAL dispatch refuses too (the seam re-derives the refusal from
    // the DURABLE record).
    const evBefore6 = rig.events.length;
    await governedTurn(rig, adminDir, BIND_LUCA, "P17-R09-W20-TURN-6-REVOCATION-AFTER-PREVIEW");
    const d6 = denials(rig, evBefore6);
    assert.ok(d6.some((d) => /p14-channel: policy_unavailable/.test(String(d.reason ?? ""))), "the REAL dispatch refuses AFTER the revocation");
    assert.equal(rig.effectFiles().length, 1, "W20-6: the effect counter stays FROZEN at ONE");

    // ==================================================================
    // W20-7 — CONTROLLED REAL-DISPATCH COMPARISON: the REAL dispatch
    // consumes the SAME authority (the SAME GrantsStore INSTANCE feeds
    // BOTH the composed classification AND the runtime's dispatch gate).
    // ==================================================================
    // Restore the record (the composed granted state).
    const pv7a = previewChange({ service, proposal: GRANT_FULL, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pv7a.ok, "the W20-7 restore preview succeeds");
    const ap7a = service.apply(GRANT_FULL, pv7a.ok ? pv7a.value : failPreview(), "admin");
    assert.ok(ap7a.ok, "the W20-7 restore apply succeeds");
    // The SAME authority, observed at BOTH boundaries: the composed
    // classification says granted; the SHARED store carries the grant.
    const c7a = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.equal(c7a.ok && c7a.value.state, "granted", "W20-7: the composed classification says granted");
    assert.equal(c7a.ok && c7a.value.toolComposition?.grantPresent, true, "W20-7: the composed evidence reports the grant present");
    assert.ok(rig.grants.check("local", OP), "W20-7: the SHARED GrantsStore (the SAME instance the runtime dispatch gate consumes) carries the grant");
    // The REAL dispatch EXECUTES (the effect file is REWRITTEN — the
    // mtime advances; the counter stays ONE file).
    await governedTurn(rig, adminDir, BIND_LUCA, "P17-R09-W20-TURN-7A-REAL-DISPATCH-CONSUMES-THE-SAME-AUTHORITY");
    assert.equal(rig.effectFiles().length, 1, "W20-7: the effect counter is ONE file (the rewrite)");
    const mtimeAfterExec = statSync(join(effectsDir, EFFECT_FILE)).mtimeMs;
    assert.ok(mtimeAfterExec > effectMtime0, "W20-7: the effect file was REWRITTEN by the REAL dispatch (the mtime advanced — observed on the disk)");
    assert.equal(readFileSync(join(effectsDir, EFFECT_FILE), "utf8"), MARKER, "W20-7: the rewritten file carries the scripted marker");
    // Revoke the grant on the SHARED store: BOTH boundaries flip at once.
    assert.ok(rig.grants.revoke("local", OP), "the host revokes the grant on the SHARED store");
    const c7b = service.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.equal(c7b.ok && c7b.value.state, "denied", "W20-7: the composed classification flips to DENIED (grant absent)");
    assert.equal(c7b.ok && c7b.value.toolComposition?.grantPresent, false, "W20-7: the composed evidence reports the grant absent");
    const evBefore7b = rig.events.length;
    await governedTurn(rig, adminDir, BIND_LUCA, "P17-R09-W20-TURN-7B-SAME-AUTHORITY-REVOKED");
    const d7b = denials(rig, evBefore7b);
    assert.ok(d7b.some((d) => /not permitted to principal/.test(String(d.reason ?? ""))), "W20-7: the REAL dispatch flips too (the SAME authority — the dispatch refusal is the shared-store grant refusal)");
    assert.equal(statSync(join(effectsDir, EFFECT_FILE)).mtimeMs, mtimeAfterExec, "W20-7: the effect file was NOT rewritten (the refusal reached the enforcement boundary BEFORE any effect)");
    assert.equal(rig.effectFiles().length, 1, "W20-7: the effect counter stays ONE");
  } finally {
    rig.close();
    rmSync(effectsDir, { recursive: true, force: true });
    rmSync(adminDir, { recursive: true, force: true });
  }
});

/** The preview handle fallback (unreachable when the preview succeeded —
 *  the assertion above refuses BEFORE this line on a failed preview). */
function failPreview(): never {
  throw new Error("the preview failed — the apply cannot proceed (fail closed)");
}

// ===========================================================================
// W20-RPC — THE REAL AUTHENTICATED RPC SURFACE of the REAL gateway: the
// composed tool authority is reachable through administration.effective
// (the additive + gated gateway wiring); the BASELINE rows prove the
// seam is ABSENT-by-default.
// ===========================================================================

test("P17-R09-RPC: the composition rides the REAL gateway RPC surface (administration.effective with the tool dimension => granted with the subject-bound evidence); the BASELINE (the field ABSENT) keeps the UNBOUND gate (the limitation preserved — fail closed)", async () => {
  // ---- the shared rig: the REAL gateway over loopback + the P17 gate.
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r09-gw-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  // The gateway's OWN grants store reads <dataDir>/grants/grants.json —
  // the witness seeds the EFFECTIVE GRANT directly on disk (the host
  // state; NO new grants schema).
  mkdirSync(join(dir, "grants"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "grants", "grants.json"), JSON.stringify([
    { deviceId: "local", tool: OP, createdAt: 1_700_000_000_000 },
  ], null, 2), { mode: 0o600 });
  // The authoritative P17 state: Luca's record (the policy dimension).
  mkdirSync(join(dir, "p17"), { recursive: true, mode: 0o700 });
  const seed: P17PolicyEntry[] = [{
    id: "rec-luca",
    principalId: LUCA_PRINCIPAL,
    profile: "contact",
    policy: { actionWhitelist: [OP] },
  }];
  writeFileSync(join(dir, "p17", "admin-policy.json"), JSON.stringify({
    version: 0,
    contentHash: canonicalHash(seed),
    entries: seed,
    updatedAt: 0,
    updatedBy: "",
  }, null, 2), { mode: 0o600 });

  const gate = {
    enabled: true,
    hostAuthorizedIdentities: ["admin"],
    administrationPolicy: ADMIN_POLICY,
    bindings: [BIND_LUCA],
    associations: [],
  };

  // The cleanup is failure-safe (a refused assertion NEVER leaks the
  // provider / the gateways / the temp dir).
  let gwPresent: Gateway | undefined;
  let gwBase: Gateway | undefined;
  try {
    // ---- the SEAM PRESENT row: the composition produces the VERIFIED
    // POSITIVE authorization through the REAL RPC surface.
    const cfgPresent: Record<string, unknown> = {
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p17Administration: { ...gate, toolAuthorityComposition: true },
    };
    gwPresent = new Gateway(cfgPresent as never, dir);
    await gwPresent.start();
    const res = await tokenRpc(gwPresent.boundPort, "administration.effective", {
      binding: BIND_LUCA,
      action: OP,
      device: "local",
      toolDimension: TD_LOCAL,
    });
    assert.equal(res.ok, true, "the consultation RPC succeeds: " + String(res.error ?? ""));
    const eff = res.result as { state: string; principalId: string; denial?: string; reason: string; toolComposition?: { subjectPrincipalId: string; targetDeviceId: string; tool: string; grantPresent: boolean } };
    assert.equal(eff.state, "granted", "the REAL RPC surface returns the VERIFIED POSITIVE tool authorization");
    assert.equal(eff.principalId, LUCA_PRINCIPAL, "the principal is the canonical derivePrincipal identity");
    assert.equal(eff.toolComposition?.subjectPrincipalId, LUCA_PRINCIPAL, "the composition binds the SUBJECT's host-verified identity (NEVER the operator's)");
    assert.equal(eff.toolComposition?.targetDeviceId, "local", "the composition names the TARGET DEVICE");
    assert.equal(eff.toolComposition?.tool, OP, "the composition names the tool");
    assert.equal(eff.toolComposition?.grantPresent, true, "the EFFECTIVE GRANT (the gateway's GrantsStore entry) is present");
    // The SAME dataDir is reused by the baseline row => the first
    // gateway is stopped BEFORE the second starts (the restore-lock
    // discipline); the finally block is the failure-safe safety net.
    try { await gwPresent.stop(); } catch { /* already stopped */ }
    gwPresent = undefined;

    // ---- the BASELINE row (the field ABSENT): the tool dimension keeps
    // the UNBOUND gate — the confirmed limitation is PRESERVED (fail
    // closed; the R01-R08 behaviour stands byte-identically).
    gwBase = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p17Administration: { ...gate },
    } as never, dir);
    await gwBase.start();
    const resBase = await tokenRpc(gwBase.boundPort, "administration.effective", {
      binding: BIND_LUCA,
      action: OP,
      device: "local",
      toolDimension: TD_LOCAL,
    });
    assert.equal(resBase.ok, true, "the baseline consultation RPC succeeds (the refusal is the CLASSIFICATION, not an RPC error)");
    const effBase = resBase.result as { state: string; denial?: string; reason: string; toolComposition?: unknown };
    assert.equal(effBase.state, "denied", "the BASELINE tool dimension DENIES (the UNBOUND gate — the confirmed limitation)");
    assert.equal(effBase.denial, "AUTH-06", "the baseline refusal carries the AUTH-06 code");
    assert.ok(/no authenticated principal bound to the dispatch gate/.test(effBase.reason), "the baseline refusal is the AUTH-F02 unbound-gate reason (it can NEVER produce a verified positive authorization when the principal is missing)");
    assert.equal(effBase.toolComposition, undefined, "the baseline carries NO composition evidence (byte-identical R01-R08 behaviour)");
  } finally {
    try { await gwPresent?.stop(); } catch { /* already stopped */ }
    try { await gwBase?.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W20-BASELINE — the SEAM ABSENT-by-default proof: the SERVICE-level
// baseline (the option ABSENT => the limitation stands) + the GATEWAY
// baseline (the gate ABSENT => NO administration RPC exists and NO
// <dataDir>/p17/ file is ever created) + the SERVICE-level contrast (the
// SAME durable state: ABSENT => denied, PRESENT => granted).
// ===========================================================================

test("P17-R09-BASELINE: the seam is ABSENT-by-default (the option ABSENT => the tool dimension keeps the UNBOUND gate — the limitation preserved; the SAME state with the seam PRESENT => granted; the gate ABSENT => NO RPC + NO p17 file)", async () => {
  // ---- the shared durable state: the rig's GrantsStore + the P17 store.
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p17r09-eff-base-"));
  const adminDir = mkdtempSync(join(tmpdir(), "oi-p17r09-admin-base-"));
  const script = writeEffectScript(effectsDir, MARKER, EFFECT_FILE);
  const rig = await startChatRig("r09base-", script, {}, effectsDir);
  const devices = makeDevices();
  try {
    // The record is applied through the BASELINE service (the REAL apply
    // path — the same CAS the RPC delegates to).
    const baseService = composeService(adminDir, rig.grants, devices, undefined);
    const pvB = previewChange({ service: baseService, proposal: GRANT_FULL, operator: "admin", bindings: [BIND_LUCA], operations: [{ binding: BIND_LUCA, action: OP, device: "local", toolDimension: TD_LOCAL }] });
    assert.ok(pvB.ok, "the baseline preview succeeds");
    const apB = baseService.apply(GRANT_FULL, pvB.ok ? pvB.value : failPreview(), "admin");
    assert.ok(apB.ok, "the baseline apply succeeds");
    // The BASELINE consultation (the option ABSENT): the tool dimension
    // keeps the UNBOUND gate — the confirmed limitation (fail closed; a
    // verified positive authorization is IMPOSSIBLE).
    const cBase = baseService.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.ok(cBase.ok, "the baseline consultation resolves");
    assert.equal(cBase.ok && cBase.value.state, "denied", "the BASELINE tool dimension denies (the UNBOUND gate)");
    assert.equal(cBase.ok && cBase.value.denial, "AUTH-06", "the baseline denial code");
    assert.ok(cBase.ok && /no authenticated principal bound to the dispatch gate/.test(cBase.value.reason), "the baseline refusal is the AUTH-F02 unbound-gate reason");
    assert.equal(cBase.ok && cBase.value.toolComposition, undefined, "the baseline carries NO composition evidence");
    // The CONTRAST (the SAME durable state — the SAME store file + the
    // SAME shared grants store): the seam PRESENT => the VERIFIED
    // POSITIVE authorization. The limitation is GONE (the fix works).
    const composedService = composeService(adminDir, rig.grants, devices, true);
    const cComp = composedService.consultEffectiveAuthority("admin", BIND_LUCA, OP, { device: "local", toolDimension: TD_LOCAL });
    assert.ok(cComp.ok, "the composed consultation resolves");
    assert.equal(cComp.ok && cComp.value.state, "granted", "the SEAM PRESENT => the VERIFIED POSITIVE authorization (the SAME state)");
    assert.equal(cComp.ok && cComp.value.toolComposition?.grantPresent, true, "the composed evidence reports the grant present");
    // The REAL governed path under the composed authority: the effect is
    // written (the counter reads the disk — the composition is NOT
    // vacuous).
    await governedTurn(rig, adminDir, BIND_LUCA, "P17-R09-BASELINE-CONTRAST-GRANTED");
    assert.equal(rig.effectFiles().length, 1, "the baseline-contrast governed turn executed EXACTLY ONE effect");
    assert.equal(readFileSync(join(effectsDir, EFFECT_FILE), "utf8"), MARKER, "the effect content is the scripted marker");
  } finally {
    rig.close();
    rmSync(effectsDir, { recursive: true, force: true });
    rmSync(adminDir, { recursive: true, force: true });
  }

  // ---- the GATEWAY baseline: the gate ABSENT => NO administration RPC
  // exists ("unknown method") and NO <dataDir>/p17/ file is ever created
  // (the production baseline is byte-identical).
  const dirG = mkdtempSync(join(tmpdir(), "oi-p17r09-gw-base-"));
  const providerG = await controlledGatewayProvider();
  seedGatewayFiles(dirG, providerG.url);
  const gwG = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
  } as never, dirG);
  await gwG.start();
  try {
    const resG = await tokenRpc(gwG.boundPort, "administration.effective", {
      binding: BIND_LUCA, action: OP, toolDimension: TD_LOCAL,
    });
    assert.equal(resG.ok, false, "the gate ABSENT => the administration RPC does NOT exist (unknown method)");
    assert.equal(existsSync(join(dirG, "p17")), false, "the gate ABSENT => NO <dataDir>/p17/ file is ever created (the baseline is byte-identical)");
  } finally {
    try { await gwG.stop(); } catch { /* already stopped */ }
    providerG.close();
    rmSync(dirG, { recursive: true, force: true });
  }
});
