/**
 * G001-P17-R07 (REV-G-001-63, tranche 7) — RPC AUTHORITY + BINDING
 * (P17-BC08, P0 BLOCKING).
 *
 * THE GAP (P17-BC08): the administration.effective RPC (R01) verified
 * authentication + acquired a CALLER-PROVIDED binding but did NOT verify
 * the CURRENT ADMINISTRATIVE AUTHORITY. The R07 correction:
 *   1. the RPC verifies the CURRENT administrative authority ALSO (not
 *      just authentication) — authorizeOperator RE-RESOLVES the
 *      host-authorized identity set through the getter at EVERY call;
 *   2. the binding is resolved through HOST-VERIFIED information (the
 *      gate's host-verified perimeter) — the caller-provided binding is
 *      a SELECTION into the perimeter, NEVER an authority input, and
 *      the HOST-SIDE binding object is what the classification evaluates;
 *   3. bindings not belonging to the authorized perimeter are REFUSED
 *      (ONE UNIFORM refusal: unknown / outside-perimeter / malformed —
 *      NO oracle);
 *   4. an unauthorized request NEVER reveals information about
 *      THIRD-PARTY policies (the authority check lands BEFORE any
 *      binding information is touched; the uniform perimeter refusal
 *      NEVER echoes the requested binding and NEVER reveals whether a
 *      THIRD-PARTY record exists);
 *   5. the EXISTING global RPC routing protections are verified and
 *      DOCUMENTED (W18-R below): the WS upgrade refuses an
 *      unauthenticated connection (401); a paired device is refused at
 *      the ROUTING scope layer (administration.* is UNMAPPED in
 *      SCOPE_FOR_METHOD => "*" fail-closed — the device NEVER reaches
 *      the handler); the admin ctx (token/session) bypasses the device
 *      scope check, so the HANDLER-level R07 authorization is the
 *      enforcement layer for host operators; RpcRouter refuses an
 *      UNREGISTERED method with "unknown method" (the gate ABSENT =>
 *      the administration RPCs do not exist).
 *
 * THE W18 WITNESS (6 MANDATORY CASES + the routing-protection case):
 *   W18-1  authorized administrator            => consultation CONSENTED
 *   W18-2  authenticated principal WITHOUT     => REFUSAL
 *          administrative privileges
 *   W18-3  unknown binding                     => REFUSAL
 *   W18-4  binding outside the perimeter       => REFUSAL (+ NO
 *          third-party policy information)
 *   W18-5  administrator subsequently revoked  => REFUSAL
 *   W18-6  P17 gate absent                     => method UNAVAILABLE
 *   W18-R  the EXISTING global routing         => documented behavior
 *          protections                          (401 / scope fail-closed)
 * Each case reaches the ACTUAL RPC boundary (the REAL gateway over
 * loopback, the REAL authenticated WS RPC surface) with a
 * DIRECTLY-OBSERVED refusal/consent (the RPC result / the RPC error
 * code / the DISK bytes) + POSITIVE and NEGATIVE controls — every
 * control is CAPABLE OF FAILING. NEVER a vacuous assertion; NEVER a
 * textual reply as proof.
 *
 * ARCHITECTURAL CONSTRAINTS (verified by the diff):
 *   - NO second IAM / NO new effect kernel: the fix REUSES the P14/P15/
 *     P16 primitives — authorizeOperator (the host-authorized identity
 *     set re-resolved host-side), derivePrincipal (FROZEN), the frozen
 *     evaluateChannelAction (via the EXISTING effective-authority
 *     classification), createDispatchGate AUTH-06 (unchanged).
 *   - SEAM PATTERN: opt-in — the ENTIRE change rides the EXISTING
 *     p17Administration gate (the handler registration itself is inside
 *     the gate block). ABSENT => the RPC is NEVER registered and the
 *     baseline is byte-identical (W18-6); PRESENT => additive,
 *     reversible, fail-closed.
 *   - The governed-stack change (packages/gateway/src/gateway.ts) is
 *     STRICTLY ADDITIVE + GATED: the administration.effective handler
 *     is REPLACED by a delegation to the service's NEW
 *     consultEffectiveAuthority entry (the verification logic lives in
 *     packages/gateway/src/p17-administration.ts, inside the gate);
 *     the registration block, the gate resolution and EVERY OTHER RPC
 *     are UNTOUCHED.
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the host-authorized identity set resolves from the constructor
 *     config surface ONCE (the R01 honest limit — config.json persistence
 *     of the gate is deferred): an in-process REVOCATION of the operator
 *     set is observed at the RPC boundary after the host-config
 *     resolution (the restart on the SAME dataDir — W18-5); the
 *     getter re-read discipline (the SAME gate field re-resolved at
 *     EVERY call) is proven in-process at the SERVICE boundary (the
 *     threshold-mutable set inside W18-5).
 *   - the preview RPC (R02, ACCEPTED) evaluates the operations given to
 *     it: the perimeter enforcement of the CONSULTATION lands on
 *     administration.effective (R07); the preview's representative
 *     operations are host-driven (the editor enumerates the
 *     host-verified bindings); explicit caller-provided operations on
 *     the preview surface are NOT perimeter-checked (residual limit —
 *     the preview is authorized + side-effect-free).
 *
 * OFFLINE: loopback only; synthetic identities; the controlled provider
 * double is the ONLY double; NO Spark inference; NO real communication.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { canonicalHash, P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import {
  TOKEN, tokenRpc, deviceRpc, pairDevice,
  controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

// The experiments tree has NO bare node_modules of its own: `ws` is
// resolved through the GATEWAY package's node_modules (the SAME p16e
// fixtures discipline). NO dependency is added.
const _require = createRequire(import.meta.url);
const _wsPath = _require.resolve("ws", { paths: [fileURLToPath(new URL("../../packages/gateway/", import.meta.url))] });
interface WSLike { send(data: string): void; close(): void; on(event: string, handler: (arg: never) => void): void }
const WebSocket = _require(_wsPath).WebSocket as new (url: string) => WSLike;

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Luca — a host-verified interlocutor INSIDE the perimeter. */
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: "acct-r07-luca", sender: "sender-r07-luca",
  conversation: "priv-r07-luca", isGroup: false,
};
/** Carla — a SECOND host-verified interlocutor INSIDE the perimeter (no
 *  record => the consultation is consented and reports the fail-closed
 *  not_verifiable state — absence NEVER degrades to allow). */
const BIND_CARLA: ChannelBinding = {
  channel: "whatsapp", account: "acct-r07-carla", sender: "sender-r07-carla",
  conversation: "priv-r07-carla", isGroup: false,
};
/** A FABRICATED binding (UNKNOWN — matches NO host-verified binding). */
const BIND_GHOST: ChannelBinding = {
  channel: "whatsapp", account: "acct-r07-ghost", sender: "sender-r07-ghost",
  conversation: "priv-r07-ghost", isGroup: false,
};
/** A THIRD-PARTY binding OUTSIDE the perimeter — with a REAL policy
 *  record in the authoritative store (the leak target: W18-4). */
const BIND_THIRD: ChannelBinding = {
  channel: "whatsapp", account: "acct-r07-third", sender: "sender-r07-third",
  conversation: "priv-r07-third", isGroup: false,
};

const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const THIRD_PRINCIPAL = derivePrincipal(BIND_THIRD);

/** The operation under consultation. */
const OP = "write_file";

/** The explicit host administration policy (the delegable ceiling). */
const ADMIN_POLICY = {
  actionWhitelist: ["administration", "chat", OP],
  privilegedActions: ["administration"],
};

/** The NORMALIZED P17 administration gate (the perimeter = the two
 *  host-verified bindings). */
const ADMIN_GATE: Record<string, unknown> = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [BIND_LUCA, BIND_CARLA],
  associations: [],
};

/** The LUCA record (seeded directly on disk for the revocation case —
 *  the record SURVIVES the operator revocation: the revocation removes
 *  the ACCESS, never the data). */
const LUCA_RECORD: P17PolicyEntry = {
  id: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact",
  policy: { actionWhitelist: [OP] },
};

/** The THIRD-PARTY record (OUTSIDE the perimeter; the leak target). The
 *  marker note is the leak canary: it must NEVER appear in any refusal. */
const THIRD_RECORD: P17PolicyEntry = {
  id: "rec-third",
  principalId: THIRD_PRINCIPAL,
  profile: "contact",
  policy: { actionWhitelist: [OP], authorizedRecipients: ["priv-r07-third"] },
  note: "P17-R07-THIRD-PARTY-POLICY-MARKER-8842",
};

// ===========================================================================
// The rig (the REAL gateway over loopback; dynamic port; temp dir).
// ===========================================================================

type Rig = { dir: string; gw: Gateway; port: number; dispose(): Promise<void> };

async function rpcRig(prefix: string, opts: {
  /** The gate (undefined => ADMIN_GATE; null => the gate ABSENT). */
  gate?: Record<string, unknown> | null;
  /** A durable document pre-seeded under <dataDir>/p17/. */
  seed?: P17PolicyEntry[];
  /** A fixed data dir (the restart-revocation case). */
  dirOverride?: string;
} = {}): Promise<Rig> {
  const dir = opts.dirOverride ?? mkdtempSync(join(tmpdir(), "oi-p17r07-" + prefix + "-"));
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
  const cfg: Record<string, unknown> = {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
  };
  if (opts.gate !== null) cfg.p17Administration = opts.gate === undefined ? ADMIN_GATE : opts.gate;
  const gw = new Gateway(cfg as never, dir);
  await gw.start();
  return {
    dir, gw, port: gw.boundPort,
    dispose: async () => {
      try { await gw.stop(); } catch { /* already stopped */ }
      provider.close();
      if (opts.dirOverride === undefined) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** An UNAUTHENTICATED WS RPC attempt (no token, no session, no secret):
 *  the upgrade MUST be refused (401) — the RPC boundary is NEVER reached. */
function unauthenticatedRpc(port: number, method: string, params: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api");
    const id = "p17r07-unauth-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } reject(new Error("unauthenticated rpc timeout")); }, 5000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string };
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer);
        try { s.close(); } catch { /* noop */ }
        resolve(m);
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

/** The refusal-error text helper (the RPC error carries "code: reason"). */
function errText(res: { ok: boolean; error?: string }): string {
  return String(res.error ?? "");
}

// ===========================================================================
// W18-1 — the AUTHORIZED administrator: the consultation is CONSENTED.
// ===========================================================================

test("W18-1: the authorized administrator is CONSENTED — the consultation reflects the authoritative state (positive control: in-perimeter granted; no-record in-perimeter not_verifiable)", async () => {
  const rig = await rpcRig("w18-1", { seed: [LUCA_RECORD] });
  try {
    // The administrator consults an IN-PERIMETER binding with a record:
    // the consultation is CONSENTED and reports the authoritative state.
    const eff = await tokenRpc(rig.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff.ok, true, "the authorized administrator is CONSENTED: " + errText(eff));
    const res = eff.result as { state: string; principalId: string; denial?: string };
    assert.equal(res.state, "granted", "the consultation reports the authoritative state (granted — the record admits the action)");
    assert.equal(res.principalId, LUCA_PRINCIPAL, "the consultation is about the CANONICAL principal (derivePrincipal shape)");
    assert.equal(res.denial, undefined, "no denial is carried");
    // The NEGATIVE control of the consent (the witness is CAPABLE OF
    // FAILING): a SECOND in-perimeter binding WITHOUT a record is still
    // CONSENTED (the consultation works) but reports the fail-closed
    // not_verifiable state (absence NEVER degrades to allow).
    const eff2 = await tokenRpc(rig.port, "administration.effective", { binding: BIND_CARLA, action: OP });
    assert.equal(eff2.ok, true, "the second in-perimeter consultation is also consented");
    assert.equal((eff2.result as { state: string }).state, "not_verifiable", "the no-record binding reports not_verifiable (fail closed — absence NEVER degrades to allow)");
    // The DISK corroboration: the consulted state IS the durable record.
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { entries: P17PolicyEntry[] };
    assert.equal(onDisk.entries.length, 1, "the durable document carries EXACTLY the seeded record");
    assert.equal(onDisk.entries[0].id, "rec-luca", "the durable record is the one consulted");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W18-2 — an AUTHENTICATED principal WITHOUT privileges: REFUSAL (the
// RPC verifies the CURRENT administrative authority, NOT just auth).
// ===========================================================================

test("W18-2: an authenticated principal WITHOUT administrative privileges is REFUSED (administration_not_authorized) — BEFORE any binding information is touched", async () => {
  // The token operator "admin" is AUTHENTICATED (the WS upgrade passes)
  // but the host-authorized identity set carries a FOREIGN identity.
  const rig = await rpcRig("w18-2", { gate: { ...ADMIN_GATE, hostAuthorizedIdentities: ["operator-x"] }, seed: [THIRD_RECORD] });
  try {
    // (a) the refusal lands EVEN WITH a valid in-perimeter binding: the
    //     authority check lands FIRST (BC08 no-leak: the caller NEVER
    //     reaches the binding resolution).
    const eff = await tokenRpc(rig.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff.ok, false, "the authenticated principal WITHOUT privileges is REFUSED");
    assert.match(errText(eff), /administration_not_authorized/, "the refusal carries the EXPLICIT administration_not_authorized code");
    // (b) NO-LEAK: the refusal reveals NOTHING about ANY binding / policy
    //     (the third-party record is seeded and MUST NOT surface).
    const t = errText(eff);
    assert.ok(!t.includes(THIRD_PRINCIPAL), "the refusal NEVER reveals the third-party principal");
    assert.ok(!t.includes("priv-r07-third"), "the refusal NEVER reveals the third-party conversation");
    assert.ok(!t.includes("rec-third"), "the refusal NEVER reveals the third-party record id");
    assert.ok(!t.includes("P17-R07-THIRD-PARTY-POLICY-MARKER-8842"), "the refusal NEVER reveals the third-party policy marker");
    assert.ok(!t.includes("granted"), "the refusal NEVER carries a state word");
    // (c) the SAME refusal for an OUT-OF-PERIMETER binding: the
    //     unauthorized caller gets the SAME authority refusal REGARDLESS
    //     of the binding (no binding-level oracle either).
    const eff2 = await tokenRpc(rig.port, "administration.effective", { binding: BIND_THIRD, action: OP });
    assert.equal(eff2.ok, false, "the unauthorized caller is refused for ANY binding");
    assert.match(errText(eff2), /administration_not_authorized/, "the SAME authority refusal code (the binding is NEVER evaluated)");
    // (d) the PARAMS-declared operator is IGNORED: a caller declaring
    //     "operator": "admin" in the params NEVER acquires the authority
    //     (the operator comes from the RUNTIME auth context — AUTH-F02).
    const eff3 = await tokenRpc(rig.port, "administration.effective", { operator: "admin", binding: BIND_LUCA, action: OP });
    assert.equal(eff3.ok, false, "the params-declared operator NEVER substitutes the runtime-authenticated operator");
    assert.match(errText(eff3), /administration_not_authorized/);
  } finally {
    await rig.dispose();
  }
  // (e) the POSITIVE CONTROL (the witness is CAPABLE OF FAILING): the
  //     SAME binding + action is CONSENTED when the operator IS in the
  //     host-authorized set.
  const rig2 = await rpcRig("w18-2-pos", { seed: [LUCA_RECORD] });
  try {
    const eff = await tokenRpc(rig2.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff.ok, true, "the positive control — the authorized operator is consented");
    assert.equal((eff.result as { state: string }).state, "granted");
  } finally {
    await rig2.dispose();
  }
});

// ===========================================================================
// W18-3 — an UNKNOWN binding: REFUSAL (ONE UNIFORM refusal; the malformed
// and the unknown shapes are INDISTINGUISHABLE — no oracle).
// ===========================================================================

test("W18-3: an UNKNOWN binding is REFUSED (binding_not_host_verified) — ONE UNIFORM refusal for unknown / malformed shapes", async () => {
  const rig = await rpcRig("w18-3", { seed: [LUCA_RECORD] });
  try {
    // (a) the fabricated binding (matches NO host-verified binding):
    //     REFUSED at the RPC boundary with the EXPLICIT code.
    const eff = await tokenRpc(rig.port, "administration.effective", { binding: BIND_GHOST, action: OP });
    assert.equal(eff.ok, false, "the unknown binding is REFUSED");
    assert.match(errText(eff), /binding_not_host_verified/, "the refusal carries the EXPLICIT binding_not_host_verified code");
    // (b) the UNIFORMITY (no oracle): a MALFORMED binding (missing
    //     fields) and a MISSING binding yield the IDENTICAL refusal
    //     (the caller cannot probe the shape acceptance).
    const malformed = await tokenRpc(rig.port, "administration.effective", { binding: { channel: "whatsapp" }, action: OP });
    assert.equal(malformed.ok, false, "the malformed binding is REFUSED");
    assert.match(errText(malformed), /binding_not_host_verified/);
    const missing = await tokenRpc(rig.port, "administration.effective", { action: OP });
    assert.equal(missing.ok, false, "the missing binding is REFUSED");
    assert.match(errText(missing), /binding_not_host_verified/);
    assert.equal(errText(malformed), errText(eff), "the malformed refusal is BYTE-IDENTICAL to the unknown refusal (no shape oracle)");
    assert.equal(errText(missing), errText(eff), "the missing-binding refusal is BYTE-IDENTICAL (no oracle)");
    // (c) the refusal NEVER echoes the requested binding (no reflection
    //     oracle): the error text carries NONE of the ghost fields.
    const t = errText(eff);
    assert.ok(!t.includes("acct-r07-ghost") && !t.includes("sender-r07-ghost") && !t.includes("priv-r07-ghost"), "the refusal NEVER echoes the requested binding");
    // (d) the POSITIVE CONTROL: the in-perimeter binding on the SAME rig
    //     is CONSENTED (the refusal is perimeter-driven, not global).
    const pos = await tokenRpc(rig.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(pos.ok, true, "the positive control — the in-perimeter binding is consented on the SAME rig");
    assert.equal((pos.result as { state: string }).state, "granted");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W18-4 — a binding OUTSIDE the perimeter: REFUSAL + the THIRD-PARTY
// policy NEVER surfaces (the record EXISTS on disk; the refusal is
// perimeter-driven AND identical to the unknown-binding refusal — no
// existence oracle).
// ===========================================================================

test("W18-4: a binding OUTSIDE the perimeter is REFUSED — the THIRD-PARTY policy record EXISTS on disk but NEVER surfaces (no oracle)", async () => {
  const rig = await rpcRig("w18-4", { seed: [THIRD_RECORD] });
  try {
    // (a) the authoritative store DOES carry a third-party record for the
    //     binding (the DISK bytes — the leak target is REAL).
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { entries: P17PolicyEntry[] };
    assert.equal(onDisk.entries.length, 1, "the THIRD-PARTY record EXISTS in the authoritative store (the leak target is real)");
    assert.equal(onDisk.entries[0].id, "rec-third", "the record binds the third-party principal");
    // (b) the authorized administrator consults the OUT-OF-PERIMETER
    //     binding: REFUSED (the perimeter is host-defined; the caller
    //     selection NEVER widens it).
    const eff = await tokenRpc(rig.port, "administration.effective", { binding: BIND_THIRD, action: OP });
    assert.equal(eff.ok, false, "the outside-perimeter binding is REFUSED");
    assert.match(errText(eff), /binding_not_host_verified/, "the refusal carries the EXPLICIT binding_not_host_verified code");
    // (c) NO THIRD-PARTY INFORMATION: the refusal reveals NONE of the
    //     record (principal / id / conversation / marker / whitelist).
    const t = errText(eff);
    assert.ok(!t.includes(THIRD_PRINCIPAL), "the refusal NEVER reveals the third-party principal");
    assert.ok(!t.includes("rec-third"), "the refusal NEVER reveals the third-party record id");
    assert.ok(!t.includes("priv-r07-third"), "the refusal NEVER reveals the third-party conversation / recipient");
    assert.ok(!t.includes("P17-R07-THIRD-PARTY-POLICY-MARKER-8842"), "the refusal NEVER reveals the third-party policy marker");
    assert.ok(!t.includes("write_file"), "the refusal NEVER echoes the action / policy content");
    // (d) NO EXISTENCE ORACLE: the outside-perimeter refusal is
    //     BYTE-IDENTICAL to the unknown-binding refusal (W18-3) — the
    //     caller CANNOT distinguish "a record exists" from "no record".
    const ghost = await tokenRpc(rig.port, "administration.effective", { binding: BIND_GHOST, action: OP });
    assert.equal(ghost.ok, false);
    assert.match(errText(ghost), /binding_not_host_verified/);
    assert.equal(errText(eff), errText(ghost), "the outside-perimeter refusal is BYTE-IDENTICAL to the unknown-binding refusal (NO existence oracle)");
    // (e) an UNAUTHORIZED caller + the third-party binding: the AUTHORITY
    //     refusal lands FIRST (the caller NEVER reaches the binding
    //     resolution; the third-party policy NEVER surfaces).
    const rig2 = await rpcRig("w18-4-unauth", { gate: { ...ADMIN_GATE, hostAuthorizedIdentities: ["operator-x"] }, seed: [THIRD_RECORD] });
    try {
      const eff2 = await tokenRpc(rig2.port, "administration.effective", { binding: BIND_THIRD, action: OP });
      assert.equal(eff2.ok, false, "the unauthorized caller is refused");
      assert.match(errText(eff2), /administration_not_authorized/, "the authority refusal lands BEFORE any binding information");
      const t2 = errText(eff2);
      assert.ok(!t2.includes(THIRD_PRINCIPAL) && !t2.includes("rec-third") && !t2.includes("P17-R07-THIRD-PARTY-POLICY-MARKER-8842"), "the unauthorized refusal reveals NOTHING about the third-party policy");
    } finally {
      await rig2.dispose();
    }
    // (f) the POSITIVE CONTROL: the in-perimeter binding on the SAME rig
    //     (which carries ONLY the third-party record) is consented and
    //     reports the fail-closed not_verifiable state for Luca.
    const pos = await tokenRpc(rig.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(pos.ok, true, "the positive control — the in-perimeter consultation is consented");
    assert.equal((pos.result as { state: string }).state, "not_verifiable", "Luca has NO record (the store carries ONLY the third-party record) => not_verifiable");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W18-5 — the administrator SUBSEQUENTLY REVOKED: REFUSAL at the RPC
// boundary (the host-config resolution = the restart on the SAME dataDir;
// the durable record SURVIVES — the revocation removes the ACCESS, never
// the data) + the in-process getter re-read at the SERVICE boundary.
// ===========================================================================

test("W18-5: the administrator subsequently revoked is REFUSED at the RPC boundary (the record SURVIVES on disk; the consent RETURNS when the authority is restored)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r07-w18-5-"));
  try {
    // ---- (a) the authority STANDS: the consultation is CONSENTED.
    const rig1 = await rpcRig("w18-5-stand", { seed: [LUCA_RECORD], dirOverride: dir });
    const eff1 = await tokenRpc(rig1.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff1.ok, true, "the standing authority is CONSENTED");
    assert.equal((eff1.result as { state: string }).state, "granted");
    // The dispose closes the gateway + the provider double (the shared
    // data dir SURVIVES: dirOverride => the dispose never removes it).
    await rig1.dispose();
    // ---- (b) the host REVOKES the operator identity (the host-maintained
    //      set is re-resolved at the NEXT host-config resolution — the
    //      restart on the SAME dataDir).
    const rig2 = await rpcRig("w18-5-revoked", { gate: { ...ADMIN_GATE, hostAuthorizedIdentities: [] }, dirOverride: dir });
    const eff2 = await tokenRpc(rig2.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff2.ok, false, "the revoked administrator is REFUSED at the RPC boundary");
    assert.match(errText(eff2), /administration_not_authorized/, "the refusal carries the EXPLICIT administration_not_authorized code");
    // (c) the DATA SURVIVES: the durable record is UNTOUCHED (the
    //     revocation removes the ACCESS, never the authoritative state).
    const onDisk = JSON.parse(readFileSync(join(dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 0, "the store version is UNCHANGED by the revocation");
    assert.equal(onDisk.entries.length, 1, "the durable record SURVIVES the revocation");
    assert.equal(onDisk.entries[0].id, "rec-luca", "the SURVIVING record is the Luca record");
    await rig2.dispose();
    // ---- (d) the POSITIVE CONTROL: the authority RESTORED (the identity
    //      back in the host-maintained set) => the consent RETURNS (the
    //      refusal was AUTHORITY-driven, never data-driven).
    const rig3 = await rpcRig("w18-5-restored", { dirOverride: dir });
    const eff3 = await tokenRpc(rig3.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff3.ok, true, "the restored authority is CONSENTED again (the record was never lost)");
    assert.equal((eff3.result as { state: string }).state, "granted");
    await rig3.dispose();
    // ---- (e) the in-process getter re-read at the SERVICE boundary
    //      (HONEST LIMIT: the gateway gate resolves ONCE in the
    //      constructor — the R01 honest limit; the RPC boundary observes
    //      the revocation at the host-config resolution, above. The SAME
    //      gate field re-resolved at EVERY call is proven HERE with the
    //      threshold-mutable set: the loss lands BETWEEN two calls).
    const svcDir = mkdtempSync(join(tmpdir(), "oi-p17r07-w18-5-svc-"));
    try {
      const store = new P17AdminPolicyStore({ dataDir: svcDir });
      const seeded = store.applyIfVersion(0, [LUCA_RECORD], "admin");
      assert.equal(seeded.applied, true, "the service rig seeds the record");
      let identities: readonly string[] = ["admin"];
      const service = new P17AdministrationService({
        store,
        hostAuthorizedIdentities: () => identities,
        bindings: [BIND_LUCA],
        grants: new GrantsStore(svcDir),
        devices: { all: () => [] },
      });
      const c1 = service.consultEffectiveAuthority("admin", BIND_LUCA, OP);
      assert.ok(c1.ok, "the in-process consultation is consented while the authority stands");
      assert.equal((c1 as { ok: true; value: { state: string } }).value.state, "granted");
      // The REVOCATION lands IN-PROCESS (the host set shrinks).
      identities = [];
      const c2 = service.consultEffectiveAuthority("admin", BIND_LUCA, OP);
      assert.equal(c2.ok, false, "the in-process revocation is observed at the NEXT call (the getter re-reads the SAME gate field)");
      assert.equal((c2 as { ok: false; code: string }).code, "administration_not_authorized");
      // The data SURVIVES the in-process revocation too.
      assert.equal(store.read().entries.length, 1, "the durable record SURVIVES the in-process revocation");
    } finally {
      rmSync(svcDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W18-6 — the P17 gate ABSENT: the method is UNAVAILABLE (the router
// NEVER registered it; NO <dataDir>/p17/ file is ever created) + the
// PRESENCE control.
// ===========================================================================

test("W18-6: the P17 gate ABSENT => administration.effective is UNAVAILABLE ('unknown method'; NO p17 file) with a PRESENCE control", async () => {
  const rig = await rpcRig("w18-6-absent", { gate: null });
  try {
    const eff = await tokenRpc(rig.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff.ok, false, "the method is UNAVAILABLE when the gate is ABSENT");
    assert.match(errText(eff), /unknown method/, "the router refuses with 'unknown method' (the handler was NEVER registered)");
    assert.equal(existsSync(join(rig.dir, "p17")), false, "the gate ABSENT => NO <dataDir>/p17/ store directory may ever be created (byte-identical baseline)");
  } finally {
    await rig.dispose();
  }
  // The PRESENCE control (the witness is CAPABLE OF FAILING: a seam that
  // were always-on would fail the ABSENT branch; a seam that were never
  // registered would fail this branch).
  const rig2 = await rpcRig("w18-6-present", { seed: [LUCA_RECORD] });
  try {
    const eff = await tokenRpc(rig2.port, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff.ok, true, "the gate PRESENT => the method responds");
    assert.equal((eff.result as { state: string }).state, "granted");
  } finally {
    await rig2.dispose();
  }
});

// ===========================================================================
// W18-R — the EXISTING global RPC routing protections (requirement 5:
// verified + DOCUMENTED). The WS upgrade refuses an UNAUTHENTICATED
// connection (401); a paired device is refused at the ROUTING scope
// layer (administration.* is UNMAPPED in SCOPE_FOR_METHOD => "*"
// fail-closed — the device NEVER reaches the handler); the admin ctx
// bypasses the device scope check => the HANDLER-level R07 authorization
// (W18-2) is the enforcement layer for host operators; RpcRouter refuses
// an UNREGISTERED method (W18-6).
// ===========================================================================

test("W18-R: the EXISTING global RPC routing protections — unauthenticated 401 + device scope fail-closed (documented behavior)", async () => {
  const rig = await rpcRig("w18-r", { seed: [LUCA_RECORD] });
  try {
    // (a) UNAUTHENTICATED => the WS upgrade is refused (401): the RPC
    //     boundary is NEVER reached without authentication (the handler
    //     never sees the call).
    await assert.rejects(
      unauthenticatedRpc(rig.port, "administration.effective", { binding: BIND_LUCA, action: OP }),
      (e: Error) => /401/i.test(String(e.message)) || /handshake|socket/i.test(String(e.message)),
      "the unauthenticated WS connection is refused (the RPC NEVER executes)",
    );
    // (b) PAIRED DEVICE (read/write scopes) => the ROUTING scope layer
    //     refuses: administration.* is UNMAPPED in SCOPE_FOR_METHOD =>
    //     the unmapped "*" fail-closed stands (the device NEVER reaches
    //     the handler — defense in depth in front of the R07
    //     handler-level authorization).
    const dev = await pairDevice(rig.port, ["read", "write"]);
    const res = await deviceRpc(rig.port, dev.secret, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(res.ok, false, "the paired device is refused");
    assert.match(errText(res), /lacks scope/, "the ROUTING scope layer refuses with the scope vocabulary (the unmapped '*' fail-closed)");
    // (c) DOCUMENTED: the admin ctx (the token) bypasses #checkScope
    //     (the scope check returns for admin) — the HANDLER-level R07
    //     authorization (W18-2) is the enforcement layer for host
    //     operators; the governed device surface (when composed) adds
    //     the typed authority + admission layers on the device path.
    //     No additional observation is needed here (W18-2 proves the
    //     handler layer on the SAME rig shape).
  } finally {
    await rig.dispose();
  }
});
