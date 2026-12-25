/**
 * G001-P17-R06 (REV-G-001-63, tranche 6) — POLICY -> RUNTIME INTEGRATION
 * (P17-BC07, P0 BLOCKING): the W17 END-TO-END CHAIN proving that a policy
 * saved through P17 administration becomes the ACTUAL authority consumed by
 * the NORMAL governed ChatRuntime path — NOT a parallel administrative
 * registry.
 *
 * THE W17 CHAIN (ONE single end-to-end chain; the MANDATORY proof):
 *   1.  Luca possesses a verified binding (derivePrincipal canonical; the
 *       administration gate enumerates it as host-verified).
 *   2.  A given operation (write_file) is initially DENIED (the governed
 *       dispatch path refuses BEFORE dispatch: oi.dispatch.denied with the
 *       frozen policy_unavailable code; the effect counter reads 0).
 *   3.  Manu modifies the permission from the WebUI (administration.apply
 *       through the REAL authenticated RPC surface of the REAL gateway).
 *   4.  The preview indicates the new authorization (the row Luca@write_file
 *       flips not_verifiable => granted over the isolated simulation).
 *   5.  Manu confirms (apply => version 0 -> 1; the CAS wrote the durable
 *       record).
 *   6.  Luca requests the operation through the REAL governed path (the
 *       actual chat.ts governed path: ChatRuntime contextMode "oi" +
 *       governedContext:true — the REAL OI cognitive loop, the REAL AUTH-06
 *       dispatch gate, the REAL frozen channel-authority evaluation via
 *       gateChannelDispatch; the controlled provider double is the ONLY
 *       double).
 *   7.  The runtime authorizes and executes EXACTLY ONE controlled effect
 *       (the write_file local tool REALLY writes the file under the rig's
 *       effects dir — the effect counter reads the DISK).
 *   8.  Manu revokes the permission (administration.revoke through the REAL
 *       RPC surface; version 1 -> 2; the durable record is removed).
 *   9.  Luca repeats the request on the SAME session (the same session id).
 *  10. The runtime refuses BEFORE dispatch (oi.dispatch.denied with the
 *       frozen policy_unavailable code; the effect counter is FROZEN).
 *  11. After restart the refusal PERSISTS (the gateway restarts on the SAME
 *       dataDir; the runtime is rebuilt; the durable record is re-read from
 *       disk — NO resurrection; the effect counter is STILL exactly one).
 *
 * THE TOTAL EFFECT COUNTER = EXACTLY ONE, observed DIRECTLY (the files the
 * write_file local tool ACTUALLY wrote across the WHOLE chain — a textual
 * reply is NEVER the proof).
 *
 * CONTROLS (each CAPABLE OF FAILING):
 *   - the initial denial (step 2) is the NEGATIVE control of the granted
 *     turn (step 7): the SAME rig, the SAME grants, the SAME provider script
 *     — the ONLY difference is the P17-saved policy;
 *   - the post-revocation refusal (steps 9-10) on the SAME session;
 *   - the post-restart persistence (step 11);
 *   - CTRL-A: the SEAM ABSENT baseline — a governed rig WITHOUT the seam
 *     wires nothing: the dispatch stands on the UNCHANGED AUTH-06 path
 *     (the effect is written; ZERO channel refusals) — the R06 module adds
 *     NOTHING when absent;
 *   - CTRL-B: a STALE preview is REFUSED at apply (the confirmation step is
 *     not vacuous);
 *   - CTRL-C: the saved policy binds EXACTLY the intended principal — a
 *     DIFFERENT binding (no record) is refused while Luca is granted;
 *   - CTRL-D: the gateway baseline — WITHOUT the p17Administration gate the
 *     administration RPCs do NOT exist and NO <dataDir>/p17/ file is ever
 *     created.
 *
 * THE SAME AUTHORITATIVE POLICY (BC07 — the verdict's key constraint): the
 * governed path consumes the SAME document the administration service
 * writes: the witness correlates the apply/revoke RESULT (version +
 * contentHash + entries) with the LIVE resolution the seam observes at every
 * dispatch (p17GovernedResolution re-reads the SAME file through a FRESH
 * P17AdminPolicyStore load — the content hash re-verified; corrupt =>
 * ABSENT => fail closed). NO second IAM: derivePrincipal + the frozen
 * evaluateChannelAction (via the EXISTING gateChannelDispatch), createDispatchGate
 * AUTH-06 + the GrantsStore and the P17AdminPolicyStore are REUSED.
 *
 * HONEST LIMIT (documented, never simulated): the production gateway wires
 * NO experimentalP14 channel seam (grep-verified — the P15-A fact); the
 * governed execution side is therefore driven through the REAL ChatRuntime
 * governed path (contextMode "oi" + governedContext:true — the SAME chat.ts
 * governed path runP04Chat drives), while Manu's side rides the REAL gateway
 * RPC surface. The seam module itself is OPT-IN and imported by NOTHING in
 * the production stack.
 *
 * OFFLINE: loopback only; synthetic identities; the controlled provider
 * double is the ONLY double; NO Spark inference; NO real communication.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import {
  p17GovernedChannelSeam,
  p17LiveDocumentReader,
  p17GovernedResolution,
} from "../../packages/gateway/src/p17-runtime-seam.ts";
import {
  TOKEN, tokenRpc, controlledGatewayProvider, seedGatewayFiles,
  startChatRig, writeEffectScript,
} from "../p16e/p16e-fixtures.ts";
import type { ChatRig } from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Luca — the governed interlocutor (host-verified binding; the channel
 *  adapter builds it from transport/authentication metadata, NEVER from
 *  message content). */
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: "acct-luca", sender: "sender-luca",
  conversation: "priv-luca", isGroup: false,
};
/** A DIFFERENT host-verified interlocutor (CTRL-C: the saved policy binds
 *  EXACTLY Luca — a different principal gets nothing). */
const BIND_OTHER: ChannelBinding = {
  channel: "whatsapp", account: "acct-luca", sender: "sender-other",
  conversation: "priv-other", isGroup: false,
};

const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const OTHER_PRINCIPAL = derivePrincipal(BIND_OTHER);

/** The operation under test (the controlled effect: the write_file local
 *  tool REALLY writes under the rig's effects dir — the counter reads disk). */
const OP = "write_file";

/** The explicit host administration policy (the BC04 delegable ceiling: the
 *  proposal's whitelist must be a SUBSET of it). */
const ADMIN_POLICY = {
  actionWhitelist: ["administration", "chat", OP],
  privilegedActions: ["administration"],
};

/** The NORMALIZED P17 administration gate (the REAL gateway RPC surface). */
const ADMIN_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [BIND_LUCA, BIND_OTHER],
  associations: [],
};

/** The editor proposal (the grant under test). */
const GRANT_PROPOSAL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: [OP] },
};

/** The revocation proposal (EXACTLY the shape service.revoke rebuilds —
 *  the preview identity is verified by independent recomputation). */
const REVOKE_PROPOSAL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  revoke: true,
};

const PREVIEW_OPS = [{ binding: BIND_LUCA, action: OP }];

const MARKER = "P17-R06-W17-EFFECT-MARKER-4417";
const EFFECT_FILE = "r06-effect.txt";

// ===========================================================================
// The rigs (the REAL gateway RPC surface + the REAL governed ChatRuntime).
// ===========================================================================

type AdminRig = {
  dir: string;
  gw: Gateway;
  port: number;
  dispose(): Promise<void>;
};

/** The REAL gateway over loopback with the P17 administration gate (Manu's
 *  side: the REAL authenticated administration RPC surface). */
async function adminRig(prefix: string, dirOverride?: string): Promise<AdminRig> {
  const dir = dirOverride ?? mkdtempSync(join(tmpdir(), "oi-p17r06-gw-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const cfg: Record<string, unknown> = {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p17Administration: ADMIN_GATE,
  };
  const gw = new Gateway(cfg as never, dir);
  await gw.start();
  return {
    dir, gw, port: gw.boundPort,
    dispose: async () => {
      try { await gw.stop(); } catch { /* already stopped */ }
      provider.close();
      if (dirOverride === undefined) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** ONE governed turn through the REAL chat.ts governed path (contextMode
 *  "oi" + governedContext:true — the actual governed ChatRuntime path).
 *  Vacuity guard: every turn MUST produce a captured provider request. */
async function governedTurn(rig: ChatRig, seam: ReturnType<typeof p17GovernedChannelSeam> | undefined, message: string): Promise<unknown> {
  const before = rig.provider.requests.length;
  const rt = rig.runtime(seam !== undefined ? { channel: seam } : undefined);
  const out = await rt.chat("p16e-main", message, {
    principalId: "p16e-host",
    governedContext: true,
  } as never);
  const recs = rig.provider.requests.slice(before);
  if (recs.length === 0) throw new Error("the turn produced NO captured provider request (vacuity)");
  return out;
}

/** The channel-denial evidence the governed dispatch path EMITTED (the
 *  DIRECT observation of the refusal at the enforcement boundary). */
function channelDenials(rig: ChatRig): Array<{ sessionId?: string; tool?: string; reason?: string }> {
  return rig.events
    .filter((e) => e.event === "oi.dispatch.denied")
    .map((e) => (e.detail ?? {}) as { sessionId?: string; tool?: string; reason?: string });
}

function seamFor(dataDir: string, binding: ChannelBinding) {
  return p17GovernedChannelSeam({
    readDocument: p17LiveDocumentReader(dataDir),
    binding,
  });
}

// ===========================================================================
// W17 — THE MANDATORY END-TO-END CHAIN (steps 1-11; total effect counter =
// EXACTLY ONE, directly observed).
// ===========================================================================

test("P17-R06-W17: the P17-saved policy IS the authority the governed path consumes — deny -> apply (preview + confirm) -> EXACTLY ONE effect -> revoke -> refuse BEFORE dispatch -> persist across restart (total effect counter = EXACTLY ONE)", async () => {
  // ---- the shared rig state: Manu's REAL gateway RPC surface + Luca's REAL
  // governed ChatRuntime path over the SAME authoritative P17 file.
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p17r06-eff-"));
  const admin = await adminRig("w17-");
  const script = writeEffectScript(effectsDir, MARKER, EFFECT_FILE);
  const rig = await startChatRig("w17-", script, { captureToolResultContent: true }, effectsDir);
  const reader = p17LiveDocumentReader(admin.dir);
  try {
    // ==================================================================
    // STEP 1 — Luca possesses a VERIFIED binding (canonical principal;
    // the administration gate enumerates it as host-verified; the store is
    // initially EMPTY => the operation has NO authority yet).
    // ==================================================================
    assert.ok(LUCA_PRINCIPAL.startsWith("principal:"), "the canonical principal is derived from the host-verified binding (derivePrincipal — FROZEN)");
    const st0 = await tokenRpc(admin.port, "administration.status");
    assert.equal(st0.ok, true, "the administration status RPC succeeds");
    const doc0 = st0.result as { version: number; entries: unknown[]; storeLoadState: string };
    assert.equal(doc0.version, 0, "the authoritative store starts EMPTY (version 0)");
    assert.equal(doc0.entries.length, 0, "NO record exists yet");
    // The administration service's OWN classification agrees: Luca@OP is
    // not_verifiable (no record, no host resolver) — the internal state is
    // consistent BEFORE any change.
    const effBefore = await tokenRpc(admin.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(effBefore.ok, true);
    assert.equal((effBefore.result as { state: string }).state, "not_verifiable", "BEFORE the change Luca@OP is not_verifiable (fail closed)");

    // ==================================================================
    // STEP 2 — the operation is initially DENIED through the REAL governed
    // path (NEGATIVE control of step 7: the SAME rig / grants / provider
    // script — the ONLY difference is the P17 state).
    // ==================================================================
    await governedTurn(rig, seamFor(admin.dir, BIND_LUCA), "P17-R06-W17-TURN-1-DENIED-ATTEMPT");
    assert.equal(rig.effectFiles().length, 0, "the initially-denied operation produced ZERO effects");
    const denials1 = channelDenials(rig);
    assert.equal(denials1.length, 1, "EXACTLY ONE dispatch-boundary refusal (oi.dispatch.denied)");
    assert.ok(String(denials1[0].reason ?? "").includes("p14-channel"), "the refusal is the CHANNEL-authority refusal (p14-channel)");
    assert.ok(String(denials1[0].reason ?? "").includes("policy_unavailable"), "the frozen denial code is carried verbatim (policy_unavailable)");
    assert.equal(denials1[0].tool, OP, "the refusal names the ACTUAL operation");
    // The refusal reached the governed path BEFORE dispatch: the tool result
    // the provider receives carries the EXPLICIT refusal note.
    const toolResults1 = (rig.provider.requests as unknown[]).flatMap((r) => ((r as { toolResultContents?: { content: string }[] }).toolResultContents ?? []).map((t) => t.content));
    assert.ok(toolResults1.some((c) => String(c).includes("channel policy refusal") && String(c).includes("policy_unavailable")), "the EXPLICIT refusal reached the governed turn (the tool result carries it)");

    // ==================================================================
    // STEPS 3-5 — Manu modifies the permission from the WebUI through the
    // REAL RPC surface: propose -> PREVIEW (indicates the new authorization)
    // -> CONFIRM (apply => the CAS writes the durable record).
    // ==================================================================
    const prop = await tokenRpc(admin.port, "administration.propose", { proposal: GRANT_PROPOSAL });
    assert.equal(prop.ok, true, "the proposal validates");
    assert.equal((prop.result as { valid: boolean }).valid, true, "the proposal is valid (BC04 owner protections pass)");
    const pv = await tokenRpc(admin.port, "administration.preview", { proposal: GRANT_PROPOSAL, operations: PREVIEW_OPS });
    assert.equal(pv.ok, true, "the side-effect-free preview succeeds");
    const pvV = pv.result as { rows: Array<{ operation: string; before: { state: string }; after: { state: string } }>; previewId: string; expectedVersion: number };
    assert.equal(pvV.expectedVersion, 0, "the preview is taken at version 0");
    assert.equal(pvV.rows.length, 1, "the preview carries the representative operation");
    assert.ok(pvV.rows[0].operation.includes(LUCA_PRINCIPAL) && pvV.rows[0].operation.endsWith(" @ " + OP), "the row is the canonical principal @ operation");
    assert.equal(pvV.rows[0].before.state, "not_verifiable", "PRIMA: not_verifiable (no authority yet)");
    // STEP 4 — the preview INDICATES the new authorization.
    assert.equal(pvV.rows[0].after.state, "granted", "DOPO: granted (the preview indicates the new authorization)");
    // STEP 5 — Manu CONFIRMS.
    const ap = await tokenRpc(admin.port, "administration.apply", { proposal: GRANT_PROPOSAL, preview: pv.result });
    assert.equal(ap.ok, true, "the confirmed apply succeeds: " + String(ap.error ?? ""));
    const apV = ap.result as { applied: boolean; version: number; contentHash: string; entries: Array<{ id: string; principalId: string; profile: string; policy?: { actionWhitelist?: string[] } }> };
    assert.equal(apV.applied, true);
    assert.equal(apV.version, 1, "the CAS advanced the store to version 1");
    const rec = apV.entries.find((e) => e.id === "rec-luca");
    assert.ok(rec !== undefined, "the durable record exists");
    assert.equal(rec!.principalId, LUCA_PRINCIPAL, "the record binds the CANONICAL principal (derivePrincipal shape)");
    assert.deepEqual(rec!.policy?.actionWhitelist, [OP], "the saved policy carries the granted operation");
    // THE SAME AUTHORITATIVE POLICY: the LIVE resolution the governed seam
    // observes IS the document the apply wrote (version + content correlation).
    const res1 = p17GovernedResolution(reader, BIND_LUCA);
    assert.equal(res1.state, "policy", "the seam resolves the saved policy (LIVE re-read)");
    assert.equal(res1.version, 1, "the seam observes the SAME version the apply wrote");
    assert.deepEqual(res1.policy, rec!.policy, "the seam consumes the SAME policy document the administration wrote");
    const onDisk1 = JSON.parse(readFileSync(join(admin.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; contentHash: string };
    assert.equal(onDisk1.version, 1);
    assert.equal(onDisk1.contentHash, apV.contentHash, "the DISK bytes carry the applied content hash");

    // ==================================================================
    // STEPS 6-7 — Luca requests the operation through the REAL governed
    // path (the SAME session): the runtime authorizes and executes
    // EXACTLY ONE controlled effect (the POSITIVE control; the counter
    // reads the DISK).
    // ==================================================================
    await governedTurn(rig, seamFor(admin.dir, BIND_LUCA), "P17-R06-W17-TURN-2-GRANTED");
    assert.equal(rig.effectFiles().length, 1, "EXACTLY ONE effect file (the counter reads the disk)");
    assert.ok(rig.effectFiles().includes(EFFECT_FILE), "the effect file is the scripted one");
    assert.equal(readFileSync(join(effectsDir, EFFECT_FILE), "utf8"), MARKER, "the effect content is the scripted marker (the REAL write_file dispatch)");
    assert.equal(channelDenials(rig).length, 1, "the granted turn produced NO NEW refusal (the saved policy IS the authority)");

    // ==================================================================
    // STEP 8 — Manu REVOKES the permission (the REAL RPC surface; the
    // revocation goes through the SAME ordered apply path).
    // ==================================================================
    const pvr = await tokenRpc(admin.port, "administration.preview", { proposal: REVOKE_PROPOSAL, operations: PREVIEW_OPS });
    assert.equal(pvr.ok, true, "the revocation preview succeeds");
    const pvrV = pvr.result as { rows: Array<{ before: { state: string }; after: { state: string } }> };
    assert.equal(pvrV.rows[0].before.state, "granted", "PRIMA (revocation preview): granted");
    assert.equal(pvrV.rows[0].after.state, "not_verifiable", "DOPO (revocation preview): not_verifiable (the record is removed)");
    const rv = await tokenRpc(admin.port, "administration.revoke", { target: "rec-luca", preview: pvr.result });
    assert.equal(rv.ok, true, "the revoke applies through the FULL path: " + String(rv.error ?? ""));
    const rvV = rv.result as { revoked: boolean; version: number; entries: Array<{ id: string }> };
    assert.equal(rvV.revoked, true);
    assert.equal(rvV.version, 2, "the CAS advanced the store to version 2");
    assert.equal(rvV.entries.find((e) => e.id === "rec-luca"), undefined, "the durable record is REMOVED");
    // The LIVE resolution observes the revocation IMMEDIATELY (no cache).
    const res2 = p17GovernedResolution(reader, BIND_LUCA);
    assert.equal(res2.state, "no_record", "the seam observes the revocation (LIVE re-read)");
    assert.equal(res2.version, 2);

    // ==================================================================
    // STEPS 9-10 — Luca REPEATS the request on the SAME session: the
    // runtime refuses BEFORE dispatch (the effect counter is FROZEN).
    // ==================================================================
    await governedTurn(rig, seamFor(admin.dir, BIND_LUCA), "P17-R06-W17-TURN-3-AFTER-REVOKE");
    const denials3 = channelDenials(rig);
    assert.equal(denials3.length, 2, "EXACTLY ONE NEW dispatch-boundary refusal (the post-revocation attempt)");
    assert.ok(String(denials3[1].reason ?? "").includes("policy_unavailable"), "the post-revocation refusal carries the frozen code");
    assert.equal(rig.effectFiles().length, 1, "the effect counter is FROZEN at EXACTLY ONE (no blind re-execution)");

    // ==================================================================
    // STEP 11 — AFTER RESTART the refusal PERSISTS (NO resurrection): the
    // gateway restarts on the SAME dataDir (the durable record is re-read
    // from disk) and the runtime is REBUILT (a fresh ChatRuntime + a fresh
    // seam over the SAME authoritative file).
    // ==================================================================
    await admin.gw.stop();
    const restartCfg: Record<string, unknown> = {
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p17Administration: ADMIN_GATE,
    };
    const gw2 = new Gateway(restartCfg as never, admin.dir);
    await gw2.start();
    try {
      const st2 = await tokenRpc(gw2.boundPort, "administration.status");
      assert.equal(st2.ok, true, "the restarted gateway serves the administration surface");
      const doc2 = st2.result as { version: number; entries: unknown[] };
      assert.equal(doc2.version, 2, "the restarted store re-read version 2 from disk");
      assert.equal(doc2.entries.length, 0, "the revoked record did NOT resurrect (the durable state stands)");
      const res3 = p17GovernedResolution(reader, BIND_LUCA);
      assert.equal(res3.state, "no_record", "the seam re-derives the refusal from the DURABLE record");
      // The rebuilt governed runtime refuses too (the refusal is re-derived,
      // never cached as an allow).
      await governedTurn(rig, seamFor(admin.dir, BIND_LUCA), "P17-R06-W17-TURN-4-AFTER-RESTART");
      const denials4 = channelDenials(rig);
      assert.equal(denials4.length, 3, "EXACTLY ONE NEW refusal after the restart");
      assert.ok(String(denials4[2].reason ?? "").includes("policy_unavailable"));
      assert.equal(rig.effectFiles().length, 1, "the TOTAL effect counter is STILL EXACTLY ONE after the restart");
      // The disk bytes stand (the revocation is durable; the file carries
      // the restarted gateway's own write lineage).
      const onDisk2 = JSON.parse(readFileSync(join(admin.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: Array<{ id: string }>; updatedBy: string };
      assert.equal(onDisk2.version, 2);
      assert.equal(onDisk2.entries.find((e) => e.id === "rec-luca"), undefined);
      assert.equal(onDisk2.updatedBy, "admin", "the write lineage is the runtime-authenticated operator (AUTH-F02 shape)");
    } finally {
      try { await gw2.stop(); } catch { /* already stopped */ }
    }
  } finally {
    rig.close();
    rmSync(effectsDir, { recursive: true, force: true });
    await admin.dispose();
  }
});

// ===========================================================================
// CONTROLS — every absence is backed by a presence control; every control
// is CAPABLE OF FAILING.
// ===========================================================================

test("P17-R06-CTRL: the seam ABSENT baseline is byte-identical (the dispatch stands on the UNCHANGED AUTH-06 path); a stale preview is refused; the saved policy binds EXACTLY the intended principal; the gateway baseline creates NO p17 surface", async () => {
  // ------------------------------------------------------------------
  // CTRL-A — SEAM ABSENT => the governed baseline is UNCHANGED: the SAME
  // rig WITHOUT the seam dispatches the SAME operation through the UNCHANGED
  // AUTH-06 path (the grant stands) — ZERO channel refusals, the effect is
  // written. The R06 module adds NOTHING when the opt-in is absent.
  // ------------------------------------------------------------------
  const effectsDirA = mkdtempSync(join(tmpdir(), "oi-p17r06-eff-ctrla-"));
  const scriptA = writeEffectScript(effectsDirA, MARKER, EFFECT_FILE);
  const rigA = await startChatRig("ctrla-", scriptA, {}, effectsDirA);
  try {
    await governedTurn(rigA, undefined, "P17-R06-CTRL-A-NO-SEAM");
    assert.equal(rigA.effectFiles().length, 1, "CTRL-A: the seam-ABSENT governed turn dispatched through the UNCHANGED AUTH-06 path (the effect is written)");
    assert.equal(channelDenials(rigA).length, 0, "CTRL-A: ZERO channel refusals (the seam-ABSENT baseline stands)");
  } finally {
    rigA.close();
    rmSync(effectsDirA, { recursive: true, force: true });
  }

  // ------------------------------------------------------------------
  // The shared rig for CTRL-B / CTRL-C: Manu's REAL gateway + Luca's REAL
  // governed path. Luca is GRANTED (the apply) — CTRL-C contrasts the
  // OTHER principal.
  // ------------------------------------------------------------------
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p17r06-eff-ctrlbc-"));
  const admin = await adminRig("ctrlbc-");
  const rig = await startChatRig("ctrlbc-", writeEffectScript(effectsDir, MARKER, EFFECT_FILE), {}, effectsDir);
  try {
    // ------------------------------------------------------------------
    // CTRL-B — the CONFIRMATION step is NOT vacuous: a STALE preview (taken
    // at version 0, applied AFTER the store moved) is REFUSED (BC02/BC06).
    // ------------------------------------------------------------------
    const pv = await tokenRpc(admin.port, "administration.preview", { proposal: GRANT_PROPOSAL, operations: PREVIEW_OPS });
    assert.equal(pv.ok, true);
    const ap1 = await tokenRpc(admin.port, "administration.apply", { proposal: GRANT_PROPOSAL, preview: pv.result });
    assert.equal(ap1.ok, true, "the fresh apply succeeds");
    // The SAME (now stale) preview handle is REFUSED at a NEW evaluation.
    const apStale = await tokenRpc(admin.port, "administration.apply", { proposal: GRANT_PROPOSAL, preview: pv.result });
    assert.equal(apStale.ok, false, "CTRL-B: the stale preview is REFUSED (the confirmation is not vacuous)");
    assert.ok(String(apStale.error ?? "").includes("preview_stale") || String(apStale.error ?? "").includes("version_conflict"), "the refusal is the explicit stale-preview / CAS-conflict code");
    const stAfter = await tokenRpc(admin.port, "administration.status");
    assert.equal((stAfter.result as { version: number }).version, 1, "CTRL-B: the store stands at version 1 (the stale write changed NOTHING)");

    // ------------------------------------------------------------------
    // CTRL-C — the saved policy binds EXACTLY the intended principal:
    // Luca@OP is GRANTED (the positive control), the OTHER binding (NO
    // record) is REFUSED (the negative control) — the SAME store, the SAME
    // dispatch path.
    // ------------------------------------------------------------------
    const resLuca = p17GovernedResolution(p17LiveDocumentReader(admin.dir), BIND_LUCA);
    assert.equal(resLuca.state, "policy", "CTRL-C: Luca resolves the saved policy");
    const resOther = p17GovernedResolution(p17LiveDocumentReader(admin.dir), BIND_OTHER);
    assert.equal(resOther.state, "no_record", "CTRL-C: the OTHER binding has NO record (the policy NEVER bleeds across principals)");
    assert.equal(resOther.principalId, OTHER_PRINCIPAL);
    await governedTurn(rig, seamFor(admin.dir, BIND_OTHER), "P17-R06-CTRL-C-OTHER-PRINCIPAL");
    assert.equal(rig.effectFiles().length, 0, "CTRL-C: the OTHER principal produced ZERO effects");
    const denialsC = channelDenials(rig);
    assert.equal(denialsC.length, 1, "CTRL-C: the OTHER principal is refused at the dispatch boundary");
    assert.ok(String(denialsC[0].reason ?? "").includes("policy_unavailable"));
    // The POSITIVE contrast on the SAME store: Luca IS granted (the effect
    // is written — the saved policy is the ACTUAL authority).
    await governedTurn(rig, seamFor(admin.dir, BIND_LUCA), "P17-R06-CTRL-C-LUCA-GRANTED");
    assert.equal(rig.effectFiles().length, 1, "CTRL-C: Luca's governed turn dispatched the effect (the saved policy IS consumed)");
  } finally {
    rig.close();
    rmSync(effectsDir, { recursive: true, force: true });
    await admin.dispose();
  }

  // ------------------------------------------------------------------
  // CTRL-D — the gateway baseline: WITHOUT the p17Administration gate the
  // administration RPCs do NOT exist and NO <dataDir>/p17/ file is ever
  // created (the production baseline is byte-identical).
  // ------------------------------------------------------------------
  const dirD = mkdtempSync(join(tmpdir(), "oi-p17r06-gw-ctrld-"));
  const providerD = await controlledGatewayProvider();
  seedGatewayFiles(dirD, providerD.url);
  const gwD = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
  } as never, dirD);
  await gwD.start();
  try {
    const stD = await tokenRpc(gwD.boundPort, "administration.status");
    assert.equal(stD.ok, false, "CTRL-D: the administration RPC does NOT exist without the gate (unknown method)");
    assert.equal(existsSync(join(dirD, "p17")), false, "CTRL-D: NO <dataDir>/p17/ file is ever created (the baseline is byte-identical)");
  } finally {
    try { await gwD.stop(); } catch { /* already stopped */ }
    providerD.close();
    rmSync(dirD, { recursive: true, force: true });
  }
});
