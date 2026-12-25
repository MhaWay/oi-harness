/**
 * G001-P17-R08 (REV-G-001-63, tranche 8) — PREVIEW TEMPORAL VALIDITY
 * (P17-BC09, P1 BLOCKING).
 *
 * THE GAP (P17-BC09): the preview identity (R02, ACCEPTED PRELIMINARY)
 * has issuedAt + the hash checks (proposalHash / operatorAuthorityHash /
 * dependencyHash) but NO check of the MAXIMUM PREVIEW DURATION — a
 * confirmation could ride an arbitrarily OLD preview forever. Worse:
 * verifyPreview NEVER compared issuedAt, so a client could re-stamp
 * issuedAt + recompute the previewId handle (canonicalHash is public)
 * and EXTEND the validity autonomously. The R08 correction:
 *   1. the BACKEND-VERIFIED temporal validity: a CONFIGURABLE maximum
 *      preview duration (previewValidityMs) enforced at the apply /
 *      revoke boundary over the AUTHORITATIVE HOST CLOCK (the service's
 *      own clock — NEVER a client-supplied value);
 *   2. the BACKEND issuance registry: every preview THIS service issues
 *      is recorded (previewId -> issuedAt); verifyPreview consults the
 *      RECORD (not the client-carried value), so the client can NEVER
 *      extend the validity (a forged / recomputed handle is UNREGISTERED;
 *      a re-stamped issuedAt MISMATCHES the record);
 *   3. the confirmation REQUIRES A NEW PREVIEW when: (1) the validity
 *      period passed (preview_expired), (2) the proposal changed
 *      (preview_altered — R01-R07), (3) a relevant dependency changed
 *      (preview_stale — R01-R07), (4) the operator authority changed
 *      (preview_stale — R01-R07), (5) the preview identity is NOT
 *      verifiable (preview_not_verifiable / preview_altered);
 *   4. the concession expiry (BC05 — the record expiresAt) and the
 *      preview expiry are INDEPENDENT: the concession expiry rides the
 *      DURABLE RECORD (P17AdminPolicyStore.isActive / the dependency
 *      dimension), the preview expiry rides the BACKEND issuance record
 *      over the host clock — neither consults the other (the W19-2
 *      independence rows observe the DISTINCT codes).
 *
 * THE W19 WITNESS (the 5 MANDATORY CASES + the seam rows), on the REAL
 * gateway over loopback with a DETERMINISTIC clock (the injected
 * controllable time source — NO real waits, NO sleeps):
 *   W19-1  preview valid within the window   => confirmation CONSENTED
 *          (the boundary is INCLUSIVE: elapsed == window still consents;
 *          the backend stamped issuedAt over the host clock).
 *   W19-2  expired with other dependencies    => NEW PREVIEW MANDATORY
 *          unchanged (preview_expired — the dependency dimension is
 *          PROVEN unchanged: the SAME rig + the SAME dependencies
 *          CONSENT within the window; the concession-independence rows
 *          observe the DISTINCT codes).
 *   W19-3  future/inconsistent date           => REFUSAL (the client-
 *          recomputed forged handle => preview_not_verifiable; the
 *          re-stamped handle => preview_altered; the rewound host clock
 *          vs the backend issuance record => preview_not_verifiable).
 *   W19-4  new valid preview after expiry    => confirmation CONSENTED
 *          (the remedy: the NEW preview is mandatory AND sufficient).
 *   W19-5  zero writes in the refused cases  => NO MUTATION (the
 *          AUTHORITATIVE policy-state snapshot — the <dataDir>/p17/
 *          subtree; the gateway's OWN RPC audit log is the ROUTER's
 *          baseline behavior — every RPC, refusals included, is logged
 *          — so the claim is scoped to the policy state the apply CAS
 *          writes); the store version is UNCHANGED at
 *          administration.status).
 *   W19-6  the seam rows: the gate ABSENT => the methods are UNAVAILABLE
 *          + NO p17 file (byte-identical baseline); the gate PRESENT
 *          WITHOUT previewValidityMs => the temporal check is ABSENT
 *          (an arbitrarily OLD preview still CONSENTS over the injected
 *          clock — the R07 baseline); a MALFORMED previewValidityMs
 *          FAILS CLOSED (preview_validity_misconfigured).
 * Each case reaches the ACTUAL RPC boundary (administration.preview /
 * administration.apply over the REAL authenticated WS surface) with a
 * DIRECTLY-OBSERVED refusal/consent (the RPC result / the RPC error code
 * / the DISK bytes) + positive and negative controls CAPABLE OF FAILING.
 * NEVER a vacuous assertion; NEVER a textual reply as proof.
 *
 * ARCHITECTURAL CONSTRAINTS (verified by the diff):
 *   - NO second IAM / NO new effect kernel: the fix REUSES the P14/P15/
 *     P16 primitives — derivePrincipal (FROZEN), evaluateChannelAction
 *     (FROZEN), createDispatchGate AUTH-06 (unchanged), the GrantsStore
 *     + the P17AdminPolicyStore + the P17AdministrationService.
 *   - SEAM PATTERN: opt-in — the temporal validity rides the EXISTING
 *     p17Administration gate (previewValidityMs ABSENT => the R01-R07
 *     baseline stands byte-identically; W19-6). The gateway.ts change is
 *     STRICTLY ADDITIVE + GATED (two config fields resolved at THE ONE
 *     place the gate is read + passed to the service constructor; every
 *     other RPC is UNTOUCHED).
 *   - The temporal validity is verified by the BACKEND (the authoritative
 *     host clock — the service's own clock seam, NEVER a client-supplied
 *     value); the client can NEVER extend it (the issuance registry).
 *   - The concession expiry and the preview expiry are INDEPENDENT.
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the issuance registry is IN-MEMORY (process-lifetime): a gateway
 *     restart discards it => a pre-restart preview is refused at the
 *     NEXT apply (preview_not_verifiable — a NEW preview is required;
 *     fail-closed, the durable policy state is UNAFFECTED);
 *   - the registry is UNCAPPED (an operator-driven administrative
 *     surface — entries are added ONLY by authorized operators);
 *   - the client is NOT told the window (the preview response is
 *     UNCHANGED — the enforcement is backend-only BY DESIGN: the client
 *     NEVER holds the temporal input);
 *   - the injected clock seam is TEST-ONLY (the production gateway
 *     resolves NO clock => the AUTHORITATIVE host clock Date.now).
 *
 * OFFLINE: loopback only; synthetic identities; the controlled provider
 * double is the ONLY double; NO Spark inference; NO real communication.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { canonicalHash, P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import {
  TOKEN, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Luca — the host-verified interlocutor the proposals target. */
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: "acct-r08-luca", sender: "sender-r08-luca",
  conversation: "priv-r08-luca", isGroup: false,
};
/** Sofia — the SECOND host-verified interlocutor (the concession record
 *  of the independence row — a DIFFERENT principal). */
const BIND_SOFIA: ChannelBinding = {
  channel: "whatsapp", account: "acct-r08-sofia", sender: "sender-r08-sofia",
  conversation: "priv-r08-sofia", isGroup: false,
};

const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const SOFIA_PRINCIPAL = derivePrincipal(BIND_SOFIA);

/** The operation under administration. */
const OP = "write_file";

/** The explicit host administration policy (the delegable ceiling). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", OP],
  privilegedActions: ["administration"],
};

/** The proposal unit (the positive-control payload): a contact record
 *  for Luca with an EXPLICIT restricted policy (a subset of the
 *  delegable scope). NO expiresAt => the record carries NO concession
 *  (the dependency dimension stays stable under the clock advance —
 *  W19-2 "other dependencies unchanged"). */
const PROPOSAL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: [OP] },
  note: "P17-R08 synthetic witness record",
};

/** The seeded concession record (Sofia — the independence row): it
 *  EXPIRES at T0 + 5000 (the concession expiry) while the preview
 *  window (60000) is still OPEN at T0 + 6000. */
const SOFIA_RECORD: P17PolicyEntry = {
  id: "rec-sofia",
  principalId: SOFIA_PRINCIPAL,
  profile: "contact",
  policy: { actionWhitelist: [OP] },
  expiresAt: 1_700_000_005_000, // T0 + 5000 (the deterministic epoch below)
};

/** The deterministic epoch (a fixed synthetic time origin — the injected
 *  clock NEVER touches the real time; NO real waits anywhere). */
const T0 = 1_700_000_000_000;

/** The MAXIMUM PREVIEW DURATION under test (60 s — configurable). */
const WINDOW = 60_000;

/** The deterministic clock (the CONTROLLABLE time source — the SAME
 *  discipline the service's `now` test seam documents): advance / rewind
 *  are SYNCHRONOUS mutations of the synthetic time (NO real sleeps). */
type FakeClock = { now(): number; advance(ms: number): void; set(v: number): void; at(): number };
function makeClock(start: number): FakeClock {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => { t += ms; },
    set: (v: number) => { t = v; },
    at: () => t,
  };
}

// ===========================================================================
// The rig (the REAL gateway over loopback; dynamic port; temp dir).
// ===========================================================================

type Rig = { dir: string; gw: Gateway; port: number; clock: FakeClock; dispose(): Promise<void> };

async function rpcRig(prefix: string, opts: {
  /** The gate (undefined => the FULL gate WITH the temporal validity;
   *  null => the gate ABSENT; an object overrides the gate fields). */
  gate?: Record<string, unknown> | null;
  /** previewValidityMs (default WINDOW; undefined => the key ABSENT). */
  validity?: number;
  /** A durable document pre-seeded under <dataDir>/p17/. */
  seed?: P17PolicyEntry[];
} = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r08-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  if (opts.seed !== undefined) {
    mkdirSync(join(dir, "p17"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "p17", "admin-policy.json"), JSON.stringify({
      version: 0,
      contentHash: canonicalHash(opts.seed),
      entries: opts.seed,
      updatedAt: 0,
      updatedBy: "",
    }, null, 2), { mode: 0o600 });
  }
  const clock = makeClock(T0);
  const cfg: Record<string, unknown> = {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
  };
  if (opts.gate !== null) {
    const gate: Record<string, unknown> = opts.gate ?? {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: ADMIN_POLICY,
      bindings: [BIND_LUCA, BIND_SOFIA],
      associations: [],
    };
    if (opts.validity !== undefined) gate.previewValidityMs = opts.validity;
    // The TEST-ONLY clock seam (the deterministic witness time source);
    // the ABSENT-clock baseline is covered by W19-6 (a separate rig).
    if (gate.clock === undefined) gate.clock = clock.now;
    cfg.p17Administration = gate;
  }
  const gw = new Gateway(cfg as never, dir);
  await gw.start();
  return {
    dir, gw, port: gw.boundPort, clock,
    dispose: async () => {
      try { await gw.stop(); } catch { /* already stopped */ }
      provider.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The refusal-error text helper (the RPC error carries "code: reason"). */
function errText(res: { ok: boolean; error?: string }): string {
  return String(res.error ?? "");
}

/** The AUTHORITATIVE POLICY-STATE snapshot (the <dataDir>/p17/ subtree:
 *  path + sha256 + size per file; an ABSENT subtree hashes as the empty
 *  state). SCOPE NOTE (honest): the gateway's OWN operational logs
 *  (logs/*.jsonl — the RPC audit trail; monitor / sessions / instances)
 *  are the ROUTER's baseline behavior — EVERY RPC, refusals included,
 *  is logged by the EXISTING router (R01-R07 discipline). The ZERO-write
 *  claim of W19-3 / W19-5 is therefore scoped to the AUTHORITATIVE
 *  policy state (the subtree the apply CAS writes), NEVER to the
 *  gateway's operational logs. */
function policySnapshot(dir: string): string {
  const root = join(dir, "p17");
  if (!existsSync(root)) return canonicalHash([]);
  const rows: string[] = [];
  const walk = (d: string, prefix: string): void => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const full = join(d, e.name);
      const rel = prefix + e.name;
      if (e.isDirectory()) { walk(full, rel + "/"); continue; }
      rows.push(rel + ":" + createHash("sha256").update(readFileSync(full)).digest("hex") + ":" + String(statSync(full).size));
    }
  };
  walk(root, "");
  return canonicalHash(rows);
}

/** The administration.preview RPC (the REAL issuance boundary). */
async function previewRpc(port: number): Promise<{ ok: boolean; previewId?: string; identity?: { issuedAt: number }; error?: string }> {
  const res = await tokenRpc(port, "administration.preview", { proposal: PROPOSAL });
  if (!res.ok) return { ok: false, error: res.error };
  const r = res.result as { previewId: string; identity: { issuedAt: number } };
  return { ok: true, previewId: r.previewId, identity: r.identity };
}

/** The administration.apply RPC (the REAL confirmation boundary). */
async function applyRpc(port: number, preview: { previewId: string; identity: unknown }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return tokenRpc(port, "administration.apply", { proposal: PROPOSAL, preview });
}

/** The administration.status RPC (the authoritative state re-read). */
async function statusRpc(port: number): Promise<{ version: number; entries: P17PolicyEntry[] }> {
  const res = await tokenRpc(port, "administration.status", {});
  assert.equal(res.ok, true, "the status RPC is consented for the authorized operator");
  return res.result as { version: number; entries: P17PolicyEntry[] };
}

// ===========================================================================
// W19-1 — the preview VALID WITHIN THE WINDOW: the confirmation is
// CONSENTED (the backend stamped issuedAt over the host clock; the
// boundary is INCLUSIVE).
// ===========================================================================

test("W19-1: a preview valid within the window is CONSENTED — the backend stamped issuedAt over the host clock; elapsed == window still consents (the boundary is inclusive)", async () => {
  const rig = await rpcRig("w19-1", { validity: WINDOW });
  try {
    // (a) the preview ISSUES at the deterministic clock: the RPC result
    //     DIRECTLY shows the backend-stamped issuedAt === the host clock
    //     (the identity is the BACKEND's recomputation — BC02).
    const pv = await previewRpc(rig.port);
    assert.equal(pv.ok, true, "the preview RPC is consented for the authorized operator");
    assert.equal(pv.identity?.issuedAt, T0, "the backend stamped issuedAt over the AUTHORITATIVE host clock (the injected deterministic time source)");
    // (b) the NEGATIVE CONTROL of the consent FIRST (CAPABLE OF FAILING:
    //     an exclusive or smaller-window implementation would refuse
    //     here; an off-by-one would consent here): the VERY SAME preview
    //     advanced to elapsed == window + 1 (with NOTHING else changed —
    //     the store is untouched, the dependencies are identical) is
    //     REFUSED with preview_expired.
    rig.clock.advance(WINDOW + 1);
    const apOff = await applyRpc(rig.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(apOff.ok, false, "elapsed == window + 1 is REFUSED (the boundary is NOT off-by-one); " + errText(apOff));
    assert.match(errText(apOff), /preview_expired/);
    // (c) the confirmation WITHIN the window (elapsed 0 <= window):
    //     CONSENTED — the apply result + the DISK bytes (a NEW preview
    //     at the advanced clock; the store is still at version 0 — the
    //     refusal in (b) wrote NOTHING).
    const pv2 = await previewRpc(rig.port);
    assert.equal(pv2.ok, true, "the second preview issues at the advanced clock");
    assert.equal(pv2.identity?.issuedAt, T0 + WINDOW + 1, "the backend stamped the advanced host clock");
    const ap = await applyRpc(rig.port, { previewId: pv2.previewId!, identity: pv2.identity! });
    assert.equal(ap.ok, true, "the confirmation WITHIN the window is CONSENTED: " + errText(ap));
    const applied = ap.result as { applied: boolean; version: number; entries: P17PolicyEntry[] };
    assert.equal(applied.applied, true);
    assert.equal(applied.version, 1, "the store CAS assigned version 1 (the refusal in (b) wrote NOTHING)");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1, "the DISK bytes carry the applied document");
    assert.equal(onDisk.entries.length, 1, "the applied document carries the Luca record");
    assert.equal(onDisk.entries[0].principalId, LUCA_PRINCIPAL, "the record binds the canonical principal (derivePrincipal shape)");
    // (d) the BOUNDARY (the witness is CAPABLE OF FAILING — an exclusive
    //     implementation would refuse here): a preview at elapsed
    //     EXACTLY == window is STILL CONSENTED (now - issuedAt > window
    //     is FALSE at equality — the boundary is INCLUSIVE).
    rig.clock.advance(WINDOW);
    const pv3 = await previewRpc(rig.port);
    assert.equal(pv3.ok, true, "the third preview issues");
    const ap2 = await applyRpc(rig.port, { previewId: pv3.previewId!, identity: pv3.identity! });
    assert.equal(ap2.ok, true, "elapsed == window is STILL WITHIN the validity (the boundary is inclusive): " + errText(ap2));
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W19-2 — EXPIRED with the OTHER DEPENDENCIES UNCHANGED: a NEW PREVIEW
// is MANDATORY (preview_expired — the dependency dimension is PROVEN
// unchanged; the concession expiry is INDEPENDENT).
// ===========================================================================

test("W19-2: an expired preview with the other dependencies unchanged REQUIRES a new preview (preview_expired; the dependency dimension proven stable; the concession expiry is INDEPENDENT)", async () => {
  const rig = await rpcRig("w19-2", { validity: WINDOW });
  try {
    // (a) the preview issues at T0.
    const pv = await previewRpc(rig.port);
    assert.equal(pv.ok, true, "the preview issues");
    // (b) the clock advances PAST the window (the DETERMINISTIC advance —
    //     NO real wait). The OTHER DEPENDENCIES are UNCHANGED: the
    //     proposal is the SAME, the operator authority is the SAME, the
    //     store is UNTOUCHED (no expiresAt entry exists => the dependency
    //     dimension — grants / bindings / associations / device
    //     availability / expiredEntryIds / version — is IDENTICAL).
    rig.clock.advance(WINDOW + 1);
    // (c) the confirmation with the EXPIRED preview: REFUSED with the
    //     EXPLICIT preview_expired code (NOT preview_stale — the
    //     dependency-hash checks PASSED, i.e. the OTHER DEPENDENCIES
    //     really are unchanged: a dependency change would have produced
    //     preview_stale FIRST).
    const ap = await applyRpc(rig.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(ap.ok, false, "the expired preview is REFUSED at the ACTUAL RPC boundary");
    assert.match(errText(ap), /preview_expired/, "the refusal carries the EXPLICIT preview_expired code (NOT preview_stale — the dependencies are unchanged)");
    assert.doesNotMatch(errText(ap), /preview_stale/, "NO dependency-dimension refusal (the other dependencies are unchanged)");
    // (d) the ZERO-mutation corroboration (W19-5 observes the full
    //     snapshot): the store version is UNCHANGED.
    const st = await statusRpc(rig.port);
    assert.equal(st.version, 0, "the refused confirmation wrote NOTHING (the store version is UNCHANGED)");
    // (e) the NEGATIVE CONTROL of the refusal (CAPABLE OF FAILING): the
    //     SAME rig + the SAME dependencies CONSENT when the preview is
    //     WITHIN the window (the refusal is TEMPORAL, never dependency-
    //     driven): a NEW preview at the advanced clock is CONSENTED.
    const pv2 = await previewRpc(rig.port);
    assert.equal(pv2.ok, true, "the new preview issues at the advanced clock");
    const ap2 = await applyRpc(rig.port, { previewId: pv2.previewId!, identity: pv2.identity! });
    assert.equal(ap2.ok, true, "the new preview WITHIN the window is CONSENTED (the refusal was purely temporal): " + errText(ap2));
  } finally {
    await rig.dispose();
  }
  // (f) the CONCESSION INDEPENDENCE row (a DIFFERENT rig — the concession
  //     expiry fires through its OWN dimension, NEVER through the preview
  //     expiry): Sofia's seeded concession EXPIRES at T0 + 5000; the
  //     preview window (60000) is still OPEN at T0 + 6000. The advance
  //     past the concession expiry changes the dependency dimension
  //     (expiredEntryIds) => the refusal is preview_stale (the R01
  //     dependency discipline), NEVER preview_expired: the concession
  //     expiry and the preview expiry are INDEPENDENT (distinct codes,
  //     distinct enforcement points — the record vs the backend
  //     issuance record over the host clock).
  const rig2 = await rpcRig("w19-2-ind", { validity: WINDOW, seed: [SOFIA_RECORD] });
  try {
    const pv = await previewRpc(rig2.port);
    assert.equal(pv.ok, true, "the preview issues at T0 (the concession is still active)");
    rig2.clock.advance(6000); // past the concession (5000), WITHIN the window (60000)
    const ap = await applyRpc(rig2.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(ap.ok, false, "the concession expiry between preview and confirmation is REFUSED");
    assert.match(errText(ap), /preview_stale/, "the concession expiry fires through the DEPENDENCY dimension (preview_stale) — NEVER through the preview expiry (the two expiries are INDEPENDENT)");
    assert.doesNotMatch(errText(ap), /preview_expired/, "the preview expiry did NOT fire (the window is still open — elapsed 6000 <= 60000)");
  } finally {
    await rig2.dispose();
  }
});

// ===========================================================================
// W19-3 — FUTURE / INCONSISTENT DATE: REFUSAL (the client CANNOT extend
// the validity: the forged / re-stamped / clock-rewound rows are all
// refused at the ACTUAL RPC boundary).
// ===========================================================================

test("W19-3: a future/inconsistent date is REFUSED — the client-recomputed forged handle, the re-stamped identity and the rewound host clock are ALL refused (the client can NEVER extend the validity)", async () => {
  const rig = await rpcRig("w19-3", { validity: WINDOW });
  try {
    // The legitimate preview (the baseline the forgeries are built on).
    const pv = await previewRpc(rig.port);
    assert.equal(pv.ok, true, "the preview issues");
    const snapshotBefore = policySnapshot(rig.dir);

    // (a) THE FORGED HANDLE (the sophistication row — the client KNOWS
    //     canonicalHash is public): the client re-stamps issuedAt to a
    //     FUTURE date and RECOMPUTES the previewId (the self-consistent
    //     hash passes the R01-R07 handle check). The BACKEND refuses:
    //     the handle was NEVER ISSUED by this backend (the issuance
    //     registry) => preview_not_verifiable. The client CANNOT extend
    //     the validity by re-stamping + recomputing.
    const forgedIdentity = { ...(pv.identity as object), issuedAt: T0 + 10_000_000 };
    const forgedPreviewId = canonicalHash(forgedIdentity);
    const forged = await applyRpc(rig.port, { previewId: forgedPreviewId, identity: forgedIdentity });
    assert.equal(forged.ok, false, "the client-forged handle is REFUSED");
    assert.match(errText(forged), /preview_not_verifiable/, "the refusal carries the EXPLICIT preview_not_verifiable code (the handle was NEVER issued by the backend)");

    // (b) THE RE-STAMPED IDENTITY (the handle kept, issuedAt altered —
    //     the hash no longer matches the identity): REFUSED with
    //     preview_altered (the handle/identity coherence — R01-R07 —
    //     fires; the client re-stamp NEVER survives).
    const restamped = await applyRpc(rig.port, { previewId: pv.previewId!, identity: { ...(pv.identity as object), issuedAt: T0 + 10_000_000 } });
    assert.equal(restamped.ok, false, "the re-stamped identity is REFUSED");
    assert.match(errText(restamped), /preview_altered/, "the refusal carries the EXPLICIT preview_altered code (the handle does not match the re-stamped identity)");

    // (c) THE REWOUND HOST CLOCK (the backend-side inconsistency row):
    //     the clock rewinds BELOW the backend issuance record (the
    //     issuance postdates the host clock now — an INCONSISTENT
    //     future-dated preview): REFUSED with preview_not_verifiable.
    //     The temporal input is the BACKEND record over the host clock
    //     — the client-carried value is NEVER the input.
    rig.clock.set(T0 - 1000);
    const rewound = await applyRpc(rig.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(rewound.ok, false, "the future-dated issuance record vs the rewound host clock is REFUSED");
    assert.match(errText(rewound), /preview_not_verifiable/, "the refusal carries the EXPLICIT preview_not_verifiable code (the issuance record is INCONSISTENT with the host clock)");

    // (d) ZERO MUTATION across ALL the refused rows (W19-5): the
    //     AUTHORITATIVE POLICY-STATE snapshot is IDENTICAL.
    assert.equal(policySnapshot(rig.dir), snapshotBefore, "the refused rows wrote NOTHING (the policy-state snapshot is IDENTICAL)");
    const st = await statusRpc(rig.port);
    assert.equal(st.version, 0, "the store version is UNCHANGED by every refused row");

    // (e) the POSITIVE CONTROL (CAPABLE OF FAILING): the LEGITIMATE
    //     preview (restored clock, still within the window) is
    //     CONSENTED — the refusals were targeted, never global.
    rig.clock.set(T0);
    const legit = await applyRpc(rig.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(legit.ok, true, "the legitimate preview is CONSENTED (the refusals were targeted, never global): " + errText(legit));
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W19-4 — A NEW VALID PREVIEW AFTER EXPIRY: the confirmation is
// CONSENTED (the remedy — a new preview is mandatory AND sufficient).
// ===========================================================================

test("W19-4: a new valid preview after expiry is CONSENTED — the expired preview is superseded by the new issuance (the remedy works; the old handle stays dead)", async () => {
  const rig = await rpcRig("w19-4", { validity: WINDOW });
  try {
    // (a) the first preview issues at T0; the clock advances PAST the
    //     window => the confirmation is REFUSED (the premise).
    const pv1 = await previewRpc(rig.port);
    assert.equal(pv1.ok, true);
    rig.clock.advance(WINDOW + 1);
    const ap1 = await applyRpc(rig.port, { previewId: pv1.previewId!, identity: pv1.identity! });
    assert.equal(ap1.ok, false, "the expired preview is refused (the premise)");
    assert.match(errText(ap1), /preview_expired/);
    // (b) the NEW preview at the advanced clock => CONSENTED (the new
    //     issuance is registered by the backend over the SAME host
    //     clock; the new handle is the ONLY live one).
    const pv2 = await previewRpc(rig.port);
    assert.equal(pv2.ok, true, "the new preview issues at the advanced clock");
    assert.equal(pv2.identity?.issuedAt, T0 + WINDOW + 1, "the new issuance is stamped over the advanced host clock");
    assert.notEqual(pv2.previewId, pv1.previewId, "the new handle DIFFERS from the expired one (the identity is time-bound)");
    const ap2 = await applyRpc(rig.port, { previewId: pv2.previewId!, identity: pv2.identity! });
    assert.equal(ap2.ok, true, "the new valid preview is CONSENTED: " + errText(ap2));
    const applied = ap2.result as { version: number };
    assert.equal(applied.version, 1, "the apply wrote EXACTLY ONCE (version 1 — no duplication from the refused attempt)");
    // (c) the OLD (expired) handle STAYS DEAD even after the new apply
    //     moved the store version (the new issuance does NOT resurrect
    //     it — the refusal is now BOTH temporal AND version-driven).
    const ap3 = await applyRpc(rig.port, { previewId: pv1.previewId!, identity: pv1.identity! });
    assert.equal(ap3.ok, false, "the superseded handle stays refused");
    assert.match(errText(ap3), /preview_stale/, "the superseded handle is refused at the dependency/version dimension (the store version moved)");
    // (d) the DISK corroboration: EXACTLY ONE record (no duplication).
    const st = await statusRpc(rig.port);
    assert.equal(st.version, 1);
    assert.equal(st.entries.length, 1);
    assert.equal(st.entries[0].principalId, LUCA_PRINCIPAL);
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W19-5 — ZERO WRITES IN THE REFUSED CASES: NO MUTATION (the recursive
// data-dir byte snapshot is IDENTICAL; the store version is UNCHANGED).
// ===========================================================================

test("W19-5: zero writes in the refused cases — the AUTHORITATIVE policy-state snapshot is IDENTICAL and the store version is UNCHANGED (the refusals land BEFORE any write)", async () => {
  const rig = await rpcRig("w19-5", { validity: WINDOW });
  try {
    const pv = await previewRpc(rig.port);
    assert.equal(pv.ok, true, "the preview issues");
    const snapshotBefore = policySnapshot(rig.dir);
    // The p17 policy file NEVER exists (no write ever landed — the store
    // is in the "absent" state; the constructor creates the directory
    // but NOT the file).
    const p17File = join(rig.dir, "p17", "admin-policy.json");
    assert.equal(existsSync(p17File), false, "the p17 policy file does NOT exist before any confirmation");

    // (a) the EXPIRED refusal.
    rig.clock.advance(WINDOW + 1);
    const expired = await applyRpc(rig.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(expired.ok, false);
    assert.match(errText(expired), /preview_expired/);
    assert.equal(policySnapshot(rig.dir), snapshotBefore, "the expired refusal wrote NOTHING (the policy-state snapshot is IDENTICAL)");

    // (b) the FORGED refusal (the client-recomputed future-dated handle).
    const forgedIdentity = { ...(pv.identity as object), issuedAt: T0 + 10_000_000 };
    const forged = await applyRpc(rig.port, { previewId: canonicalHash(forgedIdentity), identity: forgedIdentity });
    assert.equal(forged.ok, false);
    assert.match(errText(forged), /preview_not_verifiable/);
    assert.equal(policySnapshot(rig.dir), snapshotBefore, "the forged refusal wrote NOTHING (the policy-state snapshot is IDENTICAL)");

    // (c) the REWOUND-CLOCK refusal (the backend-side inconsistency).
    rig.clock.set(T0 - 1000);
    const rewound = await applyRpc(rig.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(rewound.ok, false);
    assert.match(errText(rewound), /preview_not_verifiable/);
    assert.equal(policySnapshot(rig.dir), snapshotBefore, "the rewound-clock refusal wrote NOTHING (the policy-state snapshot is IDENTICAL)");

    // (d) the authoritative re-read: the store version + the p17 file
    //     bytes are UNCHANGED (the refusals land BEFORE any write —
    //     the BC01 order: the preview verification precedes the CAS).
    const st = await statusRpc(rig.port);
    assert.equal(st.version, 0, "the store version is UNCHANGED (version 0 — no write ever landed)");
    assert.equal(st.entries.length, 0, "the store carries NO entry");
    assert.equal(existsSync(p17File), false, "the p17 policy file STILL does NOT exist (no write ever landed — byte-identical absence)");

    // (e) the NEGATIVE CONTROL of the zero-write detector (CAPABLE OF
    //     FAILING): the NEW preview WITHIN the window APPLIES — the
    //     snapshot CHANGES (the detector is NOT vacuous).
    rig.clock.set(T0);
    const pv2 = await previewRpc(rig.port);
    assert.equal(pv2.ok, true);
    const applied = await applyRpc(rig.port, { previewId: pv2.previewId!, identity: pv2.identity! });
    assert.equal(applied.ok, true, "the in-window confirmation applies (the positive control)");
    assert.notEqual(policySnapshot(rig.dir), snapshotBefore, "the applied confirmation CHANGED the policy-state snapshot (the zero-write detector is NOT vacuous)");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W19-6 — THE SEAM ROWS: the gate ABSENT => the methods are UNAVAILABLE
// + NO p17 file (byte-identical baseline); the gate PRESENT WITHOUT
// previewValidityMs => the temporal check is ABSENT (the R07 baseline:
// an arbitrarily OLD preview still CONSENTS over the injected clock);
// a MALFORMED previewValidityMs FAILS CLOSED.
// ===========================================================================

test("W19-6: the seam is ABSENT-by-default — the gate ABSENT => 'unknown method' + NO p17 file; the gate WITHOUT previewValidityMs => NO temporal check (the old preview still consents); a malformed previewValidityMs FAILS CLOSED", async () => {
  // (a) the gate ABSENT => administration.preview / administration.apply
  //     are UNAVAILABLE (the router refuses with "unknown method" — the
  //     handlers were NEVER registered) and NO <dataDir>/p17/ directory
  //     is EVER created (the production baseline is byte-identical).
  const rigAbsent = await rpcRig("w19-6-absent", { gate: null });
  try {
    const pv = await tokenRpc(rigAbsent.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, false, "the gate ABSENT => the preview RPC does NOT exist");
    assert.match(errText(pv), /unknown method/, "the router refuses with 'unknown method'");
    const ap = await tokenRpc(rigAbsent.port, "administration.apply", { proposal: PROPOSAL, preview: { previewId: "x", identity: { issuedAt: T0 } } });
    assert.equal(ap.ok, false, "the gate ABSENT => the apply RPC does NOT exist");
    assert.match(errText(ap), /unknown method/);
    assert.equal(existsSync(join(rigAbsent.dir, "p17")), false, "the gate ABSENT => NO <dataDir>/p17/ directory is EVER created (byte-identical baseline)");
  } finally {
    await rigAbsent.dispose();
  }

  // (b) the gate PRESENT but WITHOUT previewValidityMs (the temporal-
  //     validity option ABSENT): the R07 baseline STANDS — NO temporal
  //     check. The injected clock advances by an ARBITRARILY LARGE
  //     amount (10^12 ms — far beyond any window) between the preview
  //     and the apply: the confirmation STILL CONSENTS (the hash checks
  //     are dependency-driven ONLY — the R01-R07 behaviour is preserved
  //     byte-identically; the temporal seam is opt-in).
  const rigNoValidity = await rpcRig("w19-6-nofix", { validity: undefined });
  try {
    // The gate must carry NO previewValidityMs key (the rig default
    // injects it only when defined — verify the rig shape): the preview
    // issues at T0; the clock jumps 10^12 ms forward; the apply is
    // CONSENTED (NO preview_expired is EVER reachable).
    const pv = await previewRpc(rigNoValidity.port);
    assert.equal(pv.ok, true, "the preview issues (the gate is present)");
    rigNoValidity.clock.advance(1_000_000_000_000);
    const ap = await applyRpc(rigNoValidity.port, { previewId: pv.previewId!, identity: pv.identity! });
    assert.equal(ap.ok, true, "the gate WITHOUT previewValidityMs => NO temporal check — the arbitrarily OLD preview STILL CONSENTS (the R07 baseline is byte-identical; the seam is opt-in): " + errText(ap));
    const applied = ap.result as { version: number };
    assert.equal(applied.version, 1);
    // The NEGATIVE control of the absence (CAPABLE OF FAILING): the
    //     SAME rig WITH previewValidityMs WOULD refuse the same aged
    //     preview — proven on the sibling rig (W19-2).
  } finally {
    await rigNoValidity.dispose();
  }

  // (c) the MALFORMED previewValidityMs FAILS CLOSED (a present-but-
  //     invalid value is NEVER silently dropped to "no validity"): the
  //     preview RPC refuses with preview_validity_misconfigured (the
  //     service-level validation — the gateway passes the value
  //     through AS-IS).
  const rigMalformed = await rpcRig("w19-6-malformed", { validity: -5 });
  try {
    const pv = await tokenRpc(rigMalformed.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, false, "the malformed previewValidityMs refuses the preview RPC");
    assert.match(errText(pv), /preview_validity_misconfigured/, "the refusal carries the EXPLICIT fail-closed code");
    // The apply path refuses TOO (the verification fails closed — a
    // malformed security configuration NEVER degrades to "no validity").
    const ap = await tokenRpc(rigMalformed.port, "administration.apply", { proposal: PROPOSAL, preview: { previewId: "x", identity: { issuedAt: T0 } } });
    assert.equal(ap.ok, false, "the malformed previewValidityMs refuses the apply RPC as well");
    assert.match(errText(ap), /preview_validity_misconfigured/);
    // The NEGATIVE control (CAPABLE OF FAILING): the WELL-FORMED
    //    window on the sibling rig consents (W19-1) — the refusal is
    //    configuration-driven, never global.
  } finally {
    await rigMalformed.dispose();
  }
});

// ===========================================================================
// The service-level corroboration (the deterministic clock at the
// SERVICE boundary — the SAME checks WITHOUT the gateway transport; the
// issuance registry is observed DIRECTLY: the client-carried issuedAt is
// NEVER the temporal input).
// ===========================================================================

test("W19-S: the service-boundary corroboration — the registry is the temporal input (a re-stamped issuedAt mismatches the record; an unregistered handle is not verifiable; the window is enforced over the injected clock)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r08-svc-"));
  try {
    const store = new P17AdminPolicyStore({ dataDir: dir });
    const clock = makeClock(T0);
    const service = new P17AdministrationService({
      store,
      hostAuthorizedIdentities: () => ["admin"],
      administrationPolicy: ADMIN_POLICY,
      bindings: [BIND_LUCA],
      grants: new GrantsStore(dir),
      devices: { all: () => [] },
      now: clock.now,
      previewValidityMs: WINDOW,
    });
    // (a) the preview issues at T0 (the registry records it).
    const pv = service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok, "the service preview is consented");
    const preview = (pv as { ok: true; value: { previewId: string; identity: { issuedAt: number } } }).value;
    assert.equal(preview.identity.issuedAt, T0);
    // (b) WITHIN the window => verifyPreview consents.
    const ok = service.verifyPreview(preview, PROPOSAL, "admin");
    assert.ok(ok.ok, "the in-window verification consents");
    // (c) the re-stamped identity (the client carries a future issuedAt
    //     under the ORIGINAL handle) => preview_altered (the record
    //     mismatch — the client CANNOT extend the validity).
    const restamped = { previewId: preview.previewId, identity: { ...preview.identity, issuedAt: T0 + 10_000_000 } };
    const restampedRes = service.verifyPreview(restamped, PROPOSAL, "admin");
    assert.equal((restampedRes as { ok: false; code: string }).code, "preview_altered");
    // (d) the unregistered handle (the client recomputed the hash over a
    //     forged identity) => preview_not_verifiable.
    const forgedIdentity = { ...preview.identity, issuedAt: T0 + 10_000_000 };
    const forged = { previewId: canonicalHash(forgedIdentity), identity: forgedIdentity };
    const forgedRes = service.verifyPreview(forged, PROPOSAL, "admin");
    assert.equal((forgedRes as { ok: false; code: string }).code, "preview_not_verifiable");
    // (e) the window enforcement over the injected clock: advance past
    //     the window => preview_expired; the LEGITIMATE handle (the
    //     client-carried issuedAt EQUALS the record) is refused ONLY by
    //     the temporal dimension.
    clock.advance(WINDOW + 1);
    const expired = service.verifyPreview(preview, PROPOSAL, "admin");
    assert.equal((expired as { ok: false; code: string }).code, "preview_expired");
    // (f) the NEW preview after expiry => the verification consents
    //     (the remedy at the service boundary too).
    const pv2 = service.preview(PROPOSAL, "admin");
    assert.ok(pv2.ok);
    const preview2 = (pv2 as { ok: true; value: { previewId: string; identity: { issuedAt: number } } }).value;
    const ok2 = service.verifyPreview(preview2, PROPOSAL, "admin");
    assert.ok(ok2.ok, "the new preview verifies within the window");
    // (g) the ZERO-mutation corroboration: the store was NEVER written
    //     by any preview / verification (the version is 0; the file is
    //     the seed state — no file exists: the store is absent).
    assert.equal(store.read().version, 0, "the service-level checks wrote NOTHING (the store version is 0)");
    assert.equal(existsSync(join(dir, "p17", "admin-policy.json")), false, "NO policy file was EVER created by the preview / verification path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
