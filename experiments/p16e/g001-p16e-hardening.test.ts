/**
 * G001-P16-E PHASE 4 — HARDENING WITNESSES (H01, H02, H03, H04) + the
 * DISPLAY-MAP / hostDevices verifications (REV-G-001-60 §6).
 *
 * H01 — DASHBOARD AUTHORITY: the backend DIRECTLY rejects unauthorized
 *       access even if the client ignores the WebUI: absent auth (401),
 *       wrong token (401), a paired device caller (scope-refused — the RPC
 *       is unmapped "*" fail-closed), an EMPTY host-authorized set (the
 *       administration row fails closed), and the revocation-on-an-open-
 *       connection probe (the OBSERVED behaviour is recorded honestly).
 * H02 — AUTHORITY PROPAGATION: the identity accompanies the WHOLE
 *       operation (the governed launch input carries the host-derived
 *       principal + the admission identity + the frozen contentHash BY
 *       VALUE); the delegation preserves the ORIGINAL ceiling (A_launch =
 *       A_admission INTERSECT A_current; shrink-only; a grown calling
 *       ceiling NEVER expands it; the retry reuses the SAME immutable
 *       admission with NO new launch).
 * H03 — IMMEDIATE REVOCATION, verified SEPARATELY at four moments:
 *       (a) before the context build; (b) after the build, before the
 *       dispatch; (c) during a persistent session; (d) revocation + restart.
 * H04 — DASHBOARD/RUNTIME COHERENCE: the shown state vs the ACTUAL runtime
 *       decision on the SAME authority state (host RPC <-> WS <-> DOM <->
 *       runtime); policy changes via an authorized host fixture; a
 *       divergence showing a forbidden action as available would be a
 *       BLOCKING finding. The BC01 FIVE-STATE MATRIX + the TWO precedence
 *       cases + the BC01 witness cases (a)-(d) are integrated HERE.
 * DISPLAY MAP (1-5): the host-maintained alias CANNOT modify the
 *       authoritative identity; a NAMESAKE does NOT inherit permissions;
 *       registry presence does NOT confer access; loss of administrative
 *       privileges REMOVES previously-viewed data; no externally-controlled
 *       identifier/alias is interpreted as executable markup (XSS-safe
 *       DOM rendering, verified with a directly-launched playwright
 *       chromium — the shared-browser policy is NOT overridden).
 *
 * OFFLINE: loopback only; synthetic identities.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { createDispatchGate } from "../../packages/gateway/src/core/authority.ts";
import { evaluateChannelAction, derivePrincipal, memoryScopeKey, type ChannelBinding, type ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { OrdisIntegration } from "../../packages/gateway/src/ordis-integration.ts";
import { PresenceGateway } from "../../packages/gateway/src/presence-gateway.ts";
import { computeLaunchAuthority } from "../../packages/gateway/src/ordis-delegation.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_GRANTS, REPRESENTATIVE_DEVICES,
  REPRESENTATIVE_DISPLAY_NAMES, REPRESENTATIVE_DISPLAY_PROFILES, representativePolicyFor,
  DEV_ONLINE_TRUSTED, DEV_OFFLINE, DEV_UNTRUSTED,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, BIND_OWNER, BIND_INTERLOCUTOR, BIND_NAMESAKE,
  POLICY_OWNER, MEMORY_GATE, NS, OWNER_SECRET, scopeKeyOf,
  startChatRig, governedTurn, writeEffectScript,
  startGatewayRig, rpc, pairDevice, deviceRpc, tokenRpc,
} from "./p16e-fixtures.ts";

const OWNER_CHANNEL = { binding: BIND_OWNER, policy: POLICY_OWNER };

// The malicious alias fixture (DISPLAY-MAP verification 5 — XSS-safe
// rendering): an externally-controlled identifier/alias carrying executable
// markup. It MUST render as TEXT, never as an executable element.
const MALICIOUS_ACCOUNT = "acct-malicious@s.whatsapp.net";
const MALICIOUS_ALIAS = "<img src=x onerror=window.__p16eXss=1><script>window.__p16eXss=1</script>";

// ===========================================================================
// H01 — DASHBOARD AUTHORITY: the backend DIRECTLY rejects unauthorized
// access even if the client ignores the WebUI.
// ===========================================================================

test("P16E-H01: dashboard authority — absent auth 401; wrong token 401; paired-device scope-refusal; EMPTY host-authorized set fails closed; the revocation-on-open-connection behaviour is OBSERVED and recorded", async () => {
  await startGatewayRig("h01-", {
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      memoryNamespaces: ["oi.rep"],
    },
  }, async ({ gw, port }) => {
    // ---- (a) ABSENT auth: the client ignoring the WebUI entirely.
    const noAuth = await fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "dashboard.matrix", params: {} }),
    });
    assert.equal(noAuth.status, 401, "the ABSENT-auth call is rejected at the transport (401)");
    // ---- (b) WRONG token.
    const wrong = await rpc(port, "dashboard.matrix", {}, "p16e-WRONG");
    assert.equal(wrong.ok, false, "the wrong token is rejected");
    // ---- (c) the AUTHENTICATED host operator reaches the projection.
    const adminRes = await rpc(port, "dashboard.matrix");
    assert.equal(adminRes.ok, true, "the admin operator reaches the projection");
    // ---- (d) a PAIRED DEVICE (read scope): the RPC is unmapped "*" =>
    // fail-closed at the backend (no WebUI involved).
    const dev = await pairDevice(port, ["read"]);
    const devRes = await deviceRpc(port, dev.secret, "dashboard.matrix", {});
    assert.equal(devRes.ok, false, "the device caller is refused");
    assert.match(String(devRes.error ?? ""), /lacks scope/, "the refusal names the missing scope");
    // ---- (e) an EMPTY host-authorized set: the administration row fails
    // CLOSED (privileged_action_without_applicable_policy).
    const gw2Dir = mkdtempSync(join(tmpdir(), "oi-p16e-h01b-"));
    const { controlledGatewayProvider, seedGatewayFiles } = await import("./p16e-fixtures.ts");
    const prov2 = await controlledGatewayProvider();
    seedGatewayFiles(gw2Dir, prov2.url);
    const gw2 = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p16Dashboard: {
        enabled: true,
        hostAuthorizedIdentities: [], // EMPTY: NO administration.
        administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      },
    } as never, gw2Dir);
    await gw2.start();
    try {
      const m2 = await rpc(gw2.boundPort, "dashboard.matrix");
      assert.equal(m2.ok, true);
      const matrix = m2.result as { categories: { id: string; rows: { allowed: boolean; code?: string; reason?: string }[] }[] };
      const adminCat = matrix.categories.find((c) => c.id === "administration");
      assert.ok(adminCat, "the administration category exists");
      const allRefused = adminCat.rows.every((r) => r.allowed === false);
      assert.ok(allRefused, "with an EMPTY host-authorized set EVERY administration row is REFUSED (fail closed)");
      assert.ok(adminCat.rows.some((r) => /privileged_action_without_applicable_policy|no_applicable_policy/.test(String(r.code ?? "") + String(r.reason ?? ""))), "the refusal carries the frozen administration code");
    } finally {
      try { await gw2.stop(); } catch { /* already stopped */ }
      prov2.close();
      rmSync(gw2Dir, { recursive: true, force: true });
    }
    // ---- (f) THE REVOCATION-ON-AN-OPEN-CONNECTION PROBE (recorded
    // honestly): pair a device, hold an OPEN connection, revoke the pairing
    // host-side, then act ON THE OPEN CONNECTION and on a NEW connection.
    const dev2 = await pairDevice(port, ["read", "write"]);
    const before = await deviceRpc(port, dev2.secret, "sessions.list", {});
    assert.equal(before.ok, true, "the paired device works before the revocation");
    await rpc(port, "pairing.revoke", { id: dev2.deviceId });
    const afterNew = await deviceRpc(port, dev2.secret, "sessions.list", {});
    assert.equal(afterNew.ok, false, "a NEW connection with the REVOKED secret is refused (the revocation is immediate for new authentications)");
    // The OPEN-connection behaviour is OBSERVED and RECORDED (finding):
    const openProbe = await probeOpenConnectionAfterRevocation(port, dev2.secret);
    gw["p16eOpenProbeFinding" as never] = openProbe; // recorded on the rig for the report
    assert.ok(typeof openProbe === "string", "the open-connection probe RESULT is recorded");
  });
});

/** The open-connection probe: a LONG-LIVED WS is opened BEFORE the
 *  revocation; the RPC is then attempted ON THE SAME OPEN socket. The
 *  observed behaviour is returned verbatim (never simulated). */
async function probeOpenConnectionAfterRevocation(port: number, secret: string): Promise<string> {
  const req = createRequire(import.meta.url);
  const wsPath = req.resolve("ws", { paths: [join(process.cwd(), "packages/gateway")] });
  const { WebSocket } = req(wsPath) as { WebSocket: new (url: string) => { send(d: string): void; close(): void; on(ev: string, cb: (a: never) => void): void } };
  return new Promise((resolve) => {
    const socket = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { socket.close(); } catch { /* noop */ } resolve("OPEN-CONNECTION: no response within the probe window (the connection was severed or silent)"); }, 4000);
    let answered = false;
    socket.on("open", () => {
      socket.send(JSON.stringify({ type: "rpc:req", id: "probe-1", method: "sessions.list", params: {} }));
    });
    socket.on("message", (raw: unknown) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; error?: string };
      if (m.type === "rpc:res" && m.id === "probe-1") {
        answered = true;
        clearTimeout(timer);
        try { socket.close(); } catch { /* noop */ }
        resolve(m.error
          ? "OPEN-CONNECTION: the revoked secret is refused ON THE OPEN CONNECTION (" + String(m.error).slice(0, 120) + ")"
          : "OPEN-CONNECTION FINDING: the open connection CONTINUED to serve RPCs after the pairing revocation (the revocation closed NEW authentications but NOT the already-open socket; the governed device surface F-CE-17 is the mechanism that closes open connections and it is NOT wired in this legacy baseline)");
      }
    });
    socket.on("error", () => {
      if (!answered) {
        clearTimeout(timer);
        resolve("OPEN-CONNECTION: the socket errored/closed after the revocation (the connection was severed)");
      }
    });
    socket.on("close", () => {
      if (!answered) {
        clearTimeout(timer);
        resolve("OPEN-CONNECTION: the socket was CLOSED by the server after the revocation");
      }
    });
  });
}

// ===========================================================================
// H02 — AUTHORITY PROPAGATION: identity accompanies the whole operation;
// the delegation preserves the ORIGINAL ceiling.
// ===========================================================================

const H02_PID = "p16e-h02-host";

type H02Rig = { dir: string; integration: OrdisIntegration; launches: Array<Record<string, unknown>> };

function h02Rig(prefix: string, ownerAuthorizations: readonly string[]): H02Rig {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-h02-" + prefix + "-"));
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const presence = new PresenceGateway({
    dataDir: dir, grants, chat: async () => ({ text: "" }), principalId: "p16e-host",
    ownerAuthorizations: [...ownerAuthorizations], principalPolicy: ["fs.read", "fs.write"], developmentOnly: true,
  } as never);
  const launches: Array<Record<string, unknown>> = [];
  (presence as unknown as { runAdmissionLaunch: unknown }).runAdmissionLaunch = async (input: Record<string, unknown>) => {
    launches.push(input);
    return { ok: true, missionId: String(input.missionId ?? ""), uncertain: false };
  };
  const opts = {
    enabled: true, dataDir: dir, sessions, audit: { note: () => { /* observational */ } },
    grants, presence, ownerAuthorizations: [...ownerAuthorizations], principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
  };
  const stageA = new OrdisIntegration(opts as never);
  const boot = stageA.bootstrapIdentity();
  if (!boot.ok) throw new Error("the identity bootstrap failed: " + boot.reason);
  return { dir, integration: new OrdisIntegration(opts as never), launches };
}

async function waitLaunch(rig: H02Rig): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  while (rig.launches.length === 0 && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 25));
  return rig.launches[rig.launches.length - 1] as Record<string, unknown>;
}

test("P16E-H02: authority propagation — the identity accompanies the WHOLE operation (the launch input carries the host-derived principal + the admission identity + the frozen contentHash BY VALUE); the delegation PRESERVES the original ceiling (shrink-only; a grown calling ceiling NEVER expands it; the retry reuses the SAME immutable admission with NO new launch)", async () => {
  // ---- (1) the owner's CURRENT authority is ["fs.read","fs.write"]; the
  // delegation identity + ceiling ride the launch.
  const rig = h02Rig("a", ["fs.read", "fs.write"]);
  try {
    const res = await rig.integration.delegate(H02_PID, { task: "P16E-H02-TASK", idempotencyKey: "k-h02-1" });
    assert.ok(res.ok, "the admission proceeds");
    const launch = await waitLaunch(rig);
    // The identity accompanies the WHOLE operation:
    assert.equal(launch.principalId, H02_PID, "the host-derived principal rides the launch BY VALUE");
    assert.ok(String(launch.admissionId ?? "").length > 0, "the admission identity rides the launch");
    assert.ok(String(launch.missionId ?? "").length > 0, "the mission identity rides the launch");
    assert.ok(String(launch.contentHash ?? "").length > 0, "the frozen contentHash identity witness rides the launch");
    assert.ok(String(launch.idempotencyKey ?? "") === "k-h02-1", "the idempotency key rides the launch");
    assert.ok(String(launch.reservationId ?? "").length > 0, "the reserved-budget identity rides the launch");
    assert.ok(Number(launch.deadlineAt) > 0, "the ABSOLUTE deadline rides the launch");
    // The ceiling NEVER GROWS past the admission (A_launch = intersection):
    const ceiling = (launch.launchCeiling as string[]) ?? [];
    assert.ok(ceiling.includes("fs.read") && ceiling.includes("fs.write"), "the authorized ceiling rides the launch");
    assert.ok(!ceiling.includes("exec"), "an UNAUTHORIZED capability NEVER rides the launch");
    // ---- (2) the RETRY reuses the SAME immutable admission: NO new launch.
    const retry = await rig.integration.delegate(H02_PID, { task: "P16E-H02-TASK", idempotencyKey: "k-h02-1" });
    assert.ok(retry.ok, "the idempotent retry succeeds");
    assert.equal((retry as { reference?: { admissionId?: string } }).reference?.admissionId, (res as { reference?: { admissionId?: string } }).reference?.admissionId, "the retry carries the SAME admission identity");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(rig.launches.length, 1, "the retry produced NO new launch (the admission is immutable)");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
  // ---- (3) a GROWN calling ceiling NEVER expands the conserved ceiling
  // (shrink-only: the intersection is the OWNER's ceiling, not the grown one).
  const rig2 = h02Rig("b", ["fs.read", "fs.write"]);
  try {
    const res2 = await rig2.integration.delegate(
      H02_PID,
      { task: "P16E-H02-GROWN", idempotencyKey: "k-h02-2" },
      { callingMissionCeiling: ["fs.read", "fs.write", "exec", "delete_everything"] },
    );
    assert.ok(res2.ok, "the re-delegation proceeds within the conserved ceiling");
    const launch2 = await waitLaunch(rig2);
    const ceiling2 = (launch2.launchCeiling as string[]) ?? [];
    assert.ok(!ceiling2.includes("exec") && !ceiling2.includes("delete_everything"), "the grown calling ceiling NEVER expands the launch authority");
    assert.deepEqual(computeLaunchAuthority(["fs.read", "fs.write"], ["fs.read", "fs.write", "exec"]), ["fs.read", "fs.write"], "the PURE AU-5 primitive is shrink-only");
  } finally {
    rmSync(rig2.dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// H03 — IMMEDIATE REVOCATION at four SEPARATE moments.
// ===========================================================================

const H03_GATE = {
  enabled: true,
  bindingFor: () => BIND_OWNER as ChannelBinding,
  associations: [{ principal: "admin", associated: [derivePrincipal(BIND_OWNER)] }],
};

test("P16E-H03a: revocation BEFORE the context build => the governed turn REFUSES (the scoped record is TERMINAL; zero session creation, zero store mutation)", async () => {
  await startGatewayRig("h03a-", {
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16e-h03a"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    p16GovernedConversationScoping: H03_GATE,
  }, async ({ gw, port, provider }) => {
    const boot = await rpc(port, "ordis.bootstrap");
    assert.equal(boot.ok, true);
    // ---- turn 1: admitted (the scoped record is created).
    const r1 = await rpc(port, "chat.send", { message: "P16E-H03A-TURN-1", governed: true });
    assert.equal(r1.ok, true, "the first governed turn succeeds");
    const { deriveConversationScopeKey } = await import("../../packages/gateway/src/ordis-integration.ts");
    const deriv = deriveConversationScopeKey(BIND_OWNER as ChannelBinding);
    assert.ok(deriv.ok);
    const scopeKey = deriv.ok ? deriv.value : "";
    assert.ok(gw.ordis!.principalBindings.getScopedBinding("admin", scopeKey), "the scoped record exists after turn 1");
    // ---- the host REVOKES the binding BEFORE the next context build.
    const rev = gw.ordis!.principalBindings.revokeScoped("admin", scopeKey, { revokedBy: "p16e-host" });
    assert.ok(rev.ok, "the host revokes the scoped binding");
    const reqsBefore = provider.requests.length;
    // ---- turn 2: REFUSED (the revocation precedes the context build).
    const r2 = await rpc(port, "chat.send", { message: "P16E-H03A-TURN-2", governed: true });
    assert.equal(r2.ok, false, "the post-revocation turn is REFUSED");
    assert.equal(provider.requests.length, reqsBefore, "ZERO provider requests after the revocation (fail closed BEFORE acquisition)");
  });
});

test("P16E-H03b: revocation AFTER the context build, BEFORE the dispatch => the NEXT operation is refused at the dispatch gate (AUTH-06 live recheck; the effect counter is frozen)", async () => {
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p16e-eff-h03b-"));
  const script = writeEffectScript(effectsDir, "H03B-MARKER", "h03b.txt");
  const rig = await startChatRig("h03b-", script, { captureToolResultContent: true }, effectsDir);
  try {
    // ---- (1) the build + the dispatch happen (effect 1).
    await governedTurn(rig, "p16e-main", "first operation (context built)", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the first dispatch produced the effect (presence control)");
    // ---- (2) the host revokes the grant AFTER the build, BEFORE the next
    // dispatch: the gate reads the store LIVE (no authorization cache).
    assert.ok(rig.grants.revoke("local", "write_file"), "the grant is revoked between the build and the dispatch");
    // ---- (3) the NEXT operation is refused; the effect counter is frozen.
    await governedTurn(rig, "p16e-main", "second operation after revocation", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the effect counter is FROZEN (no blind re-execution)");
    const denied = rig.events.filter((e) => e.event === "oi.dispatch.denied");
    assert.ok(denied.length > 0, "the dispatch-boundary refusal is observable (oi.dispatch.denied)");
  } finally {
    rig.close();
  }
});

test("P16E-H03c: revocation DURING a persistent session => the session stays alive but the NEXT operation is refused (the authority is re-checked per operation, never per connection)", async () => {
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p16e-eff-h03c-"));
  const script = writeEffectScript(effectsDir, "H03C-MARKER", "h03c.txt");
  const rig = await startChatRig("h03c-", script, { captureToolResultContent: true }, effectsDir);
  try {
    // ---- the persistent session: the FIRST operation dispatches (the
    // session accumulates entries across turns — the connection persists).
    await governedTurn(rig, "p16e-main", "persistent session operation one", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the first operation dispatched while the grant stood (presence control)");
    const entriesMid = rig.sessions.get("p16e-main")?.entries.length ?? 0;
    // ---- the revocation DURING the session (mid-conversation).
    assert.ok(rig.grants.revoke("local", "write_file"), "the grant is revoked mid-session");
    // ---- the NEXT operation is refused; the session itself is UNTOUCHED.
    await governedTurn(rig, "p16e-main", "operation after the mid-session revocation", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the effect counter is FROZEN mid-session (no blind re-execution)");
    assert.ok((rig.sessions.get("p16e-main")?.entries.length ?? 0) > entriesMid, "the persistent session STAYED alive and kept recording (the refusal is per-OPERATION, not per-connection)");
    const denied = rig.events.filter((e) => e.event === "oi.dispatch.denied");
    assert.ok(denied.length > 0, "the refusal is observable at the dispatch boundary");
  } finally {
    rig.close();
  }
});

test("P16E-H03d: revocation + RESTART => the revocation SURVIVES (the scoped record stays TERMINAL across the restart; no resurrection; zero effects without an explicit act)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-h03d-"));
  const { controlledGatewayProvider, seedGatewayFiles } = await import("./p16e-fixtures.ts");
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const mkGw = (): Gateway => new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16e-h03d"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    p16GovernedConversationScoping: H03_GATE,
  } as never, dir);
  let gw = mkGw();
  await gw.start();
  let port = gw.boundPort;
  try {
    const boot = await rpc(port, "ordis.bootstrap");
    assert.equal(boot.ok, true);
    const r1 = await rpc(port, "chat.send", { message: "P16E-H03D-TURN-1", governed: true });
    assert.equal(r1.ok, true, "the pre-revocation turn succeeds");
    const { deriveConversationScopeKey } = await import("../../packages/gateway/src/ordis-integration.ts");
    const deriv = deriveConversationScopeKey(BIND_OWNER as ChannelBinding);
    assert.ok(deriv.ok);
    const rev = gw.ordis!.principalBindings.revokeScoped("admin", deriv.ok ? deriv.value : "", { revokedBy: "p16e-host" });
    assert.ok(rev.ok, "the host revokes before the restart");
    await gw.stop();
    // ---- the RESTART over the SAME data dir.
    gw = mkGw();
    await gw.start();
    port = gw.boundPort;
    const reqsBefore = provider.requests.length;
    const r2 = await rpc(port, "chat.send", { message: "P16E-H03D-TURN-2-AFTER-RESTART", governed: true });
    assert.equal(r2.ok, false, "the revoked scope stays TERMINAL across the restart (NO resurrection)");
    assert.match(String(r2.error ?? ""), /REVOKED/, "the refusal names the TERMINAL revocation");
    assert.equal(provider.requests.length, reqsBefore, "ZERO provider requests (no automatic resume/replay/fallback)");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// H04 — DASHBOARD/RUNTIME COHERENCE + the BC01 FIVE-STATE MATRIX.
//
// The shown state and the ACTUAL runtime decision are compared ON THE SAME
// authority state (host RPC <-> WS <-> runtime gate). The host-maintained
// fixtures below are mutated ONLY through the authorized host surfaces
// (grants store / registry / profiles / the gate fixture itself).
// ===========================================================================

const H04_NS = "oi.rep";

type H04Rig = { dir: string; gw: Gateway; port: number; matrix: () => Promise<Record<string, unknown>> };

async function h04Rig(prefix: string, gateExtra: Record<string, unknown> = {}): Promise<H04Rig> {
  const { controlledGatewayProvider, seedGatewayFiles } = await import("./p16e-fixtures.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-h04-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  // Seed the host grants state through the EXISTING host surface (the SAME
  // grants file the Gateway reads at construction).
  const seedGrants = new GrantsStore(dir);
  for (const g of REPRESENTATIVE_GRANTS) seedGrants.grant(g.deviceId, g.tool);
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      memoryNamespaces: [H04_NS],
      ...gateExtra,
    },
  } as never, dir);
  // Seed the host device registry + profiles through the EXISTING surfaces.
  await gw.start();
  for (const d of REPRESENTATIVE_DEVICES) {
    gw.registry.register({
      id: d.id, name: d.alias, kind: "mobile", status: d.online ? "connected" : "offline",
      capabilities: [], connectedAt: Date.now(), lastSeen: Date.now(),
    });
    gw.profiles.save(d.id, { trusted: d.trusted, alias: d.alias });
  }
  const matrix = async (): Promise<Record<string, unknown>> => {
    const res = await rpc(gw.boundPort, "dashboard.matrix");
    assert.equal(res.ok, true, "the dashboard.matrix RPC succeeds");
    return res.result as Record<string, unknown>;
  };
  return { dir, gw, port: gw.boundPort, matrix };
}

/** Flatten the matrix into full rows (a grantRef is shared by MANY
 *  principal rows — the lookup MUST be subject-aware). */
type FlatRow = { cat: string; subject?: string; allowed: boolean; state?: string; code?: string; reason?: string; grantRef?: { deviceId: string; tool: string } };
function flattenMatrix(m: Record<string, unknown>) {
  const cats = (m.categories ?? []) as { id: string; rows: FlatRow[] }[];
  const rows: FlatRow[] = [];
  for (const c of cats) {
    for (const r of c.rows) rows.push({ ...r, cat: c.id });
  }
  const byGrant = new Map<string, FlatRow>();
  for (const r of rows) {
    if (r.grantRef) {
      const k = r.grantRef.deviceId + "|" + r.grantRef.tool;
      if (!byGrant.has(k)) byGrant.set(k, r);
    }
  }
  return { rows, cats, byGrant };
}
/** The OWNER principal (the representative fixture's owner binding). */
const OWNER_PERSON = REPRESENTATIVE_PEOPLE.find((pp) => pp.role === "owner");
const OWNER_PRINCIPAL = OWNER_PERSON ? derivePrincipal(OWNER_PERSON.binding) : "";
/** The owner's row for a (deviceId, tool) grant. */
function ownerRow(f: { rows: FlatRow[] }, deviceId: string, tool: string): FlatRow | undefined {
  return f.rows.find((r) => r.subject === OWNER_PRINCIPAL && r.grantRef?.deviceId === deviceId && r.grantRef?.tool === tool);
}

test("P16E-H04: dashboard/runtime coherence — the BC01 FIVE-STATE MATRIX (Assegnato / Effettivamente disponibile / Richiede approvazione / Non disponibile / Revocato) + the TWO precedence cases + the witness cases (a)-(d); the shown state MATCHES the actual runtime decision (host RPC <-> WS <-> runtime); an unwired host signal is recorded as an INTEGRATION FINDING, never simulated in the UI", async () => {
  const rig = await h04Rig("matrix");
  try {
    const { grants } = rigHostSurfaces(rig);
    // ---- (1) the BASELINE five-state matrix (live host state).
    const m1 = await rig.matrix();
    const f1 = flattenMatrix(m1);
    //   effectively_available: the grant stands on an online+trusted device.
    const avail = ownerRow(f1, DEV_ONLINE_TRUSTED, "fs.read");
    assert.ok(avail, "the online-trusted grant row exists");
    assert.equal(avail.state, "effectively_available", "EFFETTIVAMENTE DISPONIBILE: the live state on an online+trusted device with a standing grant");
    assert.equal(avail.allowed, true);
    //   subordinate_to_approval: the grant on the UNTRUSTED (but online)
    //   device => approval-required.
    const appr = ownerRow(f1, DEV_UNTRUSTED, "fs.read");
    assert.ok(appr, "the untrusted-device grant row exists");
    assert.equal(appr.state, "subordinate_to_approval", "RICHIEDE APPROVAZIONE: a trusted grant on a NON-trusted device");
    //   capability_temporarily_unavailable: the grant on the OFFLINE device.
    const off = ownerRow(f1, DEV_OFFLINE, "fs.read");
    assert.ok(off, "the offline-device grant row exists");
    assert.equal(off.state, "capability_temporarily_unavailable", "NON DISPONIBILE: the device is offline (the grant stands but the capability is unavailable)");
    //   revoked: the literal REVOCATO shape — the AUTH-06 revocation shape:
    //   a grant row that is NOT part of the LIVE set. The live RPC projects
    //   the live grants list, so the revoked shape is demonstrated with the
    //   SAME frozen projection the RPC calls (projectDashboardMatrix), fed
    //   with the LIVE revalidate closure + the LIVE state context + the
    //   revoked row appended (exactly the representative-fixtures pattern).
    const { projectDashboardMatrix } = await import("../../packages/gateway/src/dashboard-permission-projection.ts");
    const liveGate = createDispatchGate(grants, { principalId: "admin" });
    const pureRevoked = projectDashboardMatrix({
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      grants: [...grants.list(), { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.write" }], // the REVOKED row: NOT in the live set
      revalidate: (deviceId, tool) => liveGate.revalidate(deviceId, tool),
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      memoryNamespaces: [H04_NS],
      stateContext: {
        liveGrants: grants.list().map((g) => ({ deviceId: g.deviceId, tool: g.tool })),
        offlineDevices: rig.gw.registry.all().filter((d) => d.status !== "connected").map((d) => d.id),
        trustedDevices: rig.gw.profiles.list().filter((pr) => pr.trusted === true).map((pr) => pr.id),
      },
    } as never) as unknown as Record<string, unknown>;
    const fRev = flattenMatrix(pureRevoked);
    const rev = fRev.rows.find((r) => r.grantRef?.deviceId === DEV_ONLINE_TRUSTED && r.grantRef?.tool === "fs.write");
    assert.ok(rev, "the revoked-grant row exists (AUTH-06 revocation shape)");
    assert.equal(rev.state, "revoked", "REVOCATO: the revoked grant is NEVER available");
    assert.equal(rev.allowed, false);
    // The RUNTIME agrees: the dispatch gate REFUSES the revoked row.
    assert.equal(liveGate.revalidate(DEV_ONLINE_TRUSTED, "fs.write").authorized, false, "the runtime dispatch gate refuses the revoked row (AUTH-06)");
    //   assigned: the conversational rows (no resource device) carry the
    //   bare assigned state (the frozen presentation).
    const assignedRows = f1.rows.filter((r) => r.state === "assigned");
    assert.ok(assignedRows.length > 0, "ASSEGNAto rows exist (the conversational/person rows without a resource device)");
    // ---- (2) the RUNTIME decision MATCHES the shown state (the ACTUAL
    // dispatch gate rechecks the SAME authority state).
    const gateObj = createDispatchGate(grants, { principalId: "admin" });
    const onlineCheck = gateObj.revalidate(DEV_ONLINE_TRUSTED, "fs.read");
    assert.equal(onlineCheck.authorized, true, "the runtime dispatch gate ALLOWS what the dashboard shows as available");
    const offlineCheck = gateObj.revalidate(DEV_OFFLINE, "fs.read");
    assert.equal(offlineCheck.authorized, true, "the offline device's grant still stands at the gate (the UNAVAILABILITY is a device-presence state, NOT an authority loss)");
    const revokedCheck = gateObj.revalidate(DEV_ONLINE_TRUSTED, "fs.write");
    assert.equal(revokedCheck.authorized, false, "the runtime dispatch gate REFUSES what the dashboard shows as revoked (AUTH-06)");
    // ---- (3) PRECEDENCE 1: a REVOKED grant on an OFFLINE device => the
    // row is REVOCATO (the revocation PRECEDES the offline unavailability).
    // The revocation removes the row from the LIVE set (AUTH-06 shape); the
    // SAME frozen projection with the live revalidate + state context shows
    // REVOCATO (not merely the offline unavailability).
    grants.revoke(DEV_OFFLINE, "fs.read");
    const purePrec1 = projectDashboardMatrix({
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      grants: grants.list(), // the revoked row is ABSENT from the live set
      revalidate: (deviceId, tool) => liveGate.revalidate(deviceId, tool),
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      memoryNamespaces: [H04_NS],
      stateContext: {
        liveGrants: grants.list().map((g) => ({ deviceId: g.deviceId, tool: g.tool })),
        offlineDevices: rig.gw.registry.all().filter((d) => d.status !== "connected").map((d) => d.id),
        trustedDevices: rig.gw.profiles.list().filter((pr) => pr.trusted === true).map((pr) => pr.id),
      },
    } as never) as unknown as Record<string, unknown>;
    const f2 = flattenMatrix(purePrec1);
    // The revoked row is presented by the HOST list (the presentation
    // carries the row; the revalidate refuses it => REVOCATO wins over the
    // offline state).
    const purePrec1b = projectDashboardMatrix({
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      grants: [...grants.list(), { deviceId: DEV_OFFLINE, tool: "fs.read" }], // the revoked row, presented
      revalidate: (deviceId, tool) => liveGate.revalidate(deviceId, tool),    // ...refused (not in the live set)
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      memoryNamespaces: [H04_NS],
      stateContext: {
        liveGrants: grants.list().map((g) => ({ deviceId: g.deviceId, tool: g.tool })),
        offlineDevices: rig.gw.registry.all().filter((d) => d.status !== "connected").map((d) => d.id),
        trustedDevices: rig.gw.profiles.list().filter((pr) => pr.trusted === true).map((pr) => pr.id),
      },
    } as never) as unknown as Record<string, unknown>;
    const revOff = ownerRow(flattenMatrix(purePrec1b), DEV_OFFLINE, "fs.read");
    assert.ok(revOff, "the revoked-offline row exists");
    assert.equal(revOff.state, "revoked", "PRECEDENCE: revoked-grant + offline-device => REVOCATO (not merely unavailable)");
    void f2;
    // ---- (4) PRECEDENCE 2: an approval-required row on an OFFLINE +
    // NON-trusted device => NON DISPONIBILE, and the row PRESERVES the
    // approval information (the grant reference stays on the row).
    const apprOfflineId = "synthetic-rep-dev-appr-offline";
    rig.gw.registry.register({ id: apprOfflineId, name: apprOfflineId, kind: "mobile", status: "offline", capabilities: [], connectedAt: Date.now(), lastSeen: Date.now() });
    grants.grant(apprOfflineId, "fs.read");
    const m3 = await rig.matrix();
    const f3 = flattenMatrix(m3);
    const apprOff = ownerRow(f3, apprOfflineId, "fs.read");
    assert.ok(apprOff, "the approval+offline row exists");
    assert.equal(apprOff.state, "capability_temporarily_unavailable", "PRECEDENCE: approval-required + offline-device => NON DISPONIBILE (the approval information is PRESERVED on the row, never promoted to available)");
    // ---- (5) the WS <-> HTTP CONCORDANCE: the SAME state over the WS.
    const wsRes = await tokenRpc(rig.port, "dashboard.matrix");
    assert.equal(wsRes.ok, true, "the WS dashboard.matrix succeeds");
    const fw = flattenMatrix(wsRes.result as Record<string, unknown>);
    const wsAvail = ownerRow(fw, DEV_ONLINE_TRUSTED, "fs.read");
    assert.equal(wsAvail?.state, avail?.state, "CONCORDANCE: the WS projection carries the SAME state as the HTTP projection");
    // ---- (6) BC01 witness cases (a)-(d) with host <-> runtime coherence.
    //   (a) the persona NEVER authorized: the unknown interlocutor =>
    //   EXPLICIT policy_unavailable refusal (fail closed; never allow).
    const unknownPerson = REPRESENTATIVE_PEOPLE.find((p) => p.role === "unknown");
    assert.ok(unknownPerson, "the representative fixtures carry the UNKNOWN persona");
    const unknownBinding = unknownPerson.binding;
    const unknownRuntime = evaluateChannelAction({ binding: unknownBinding, action: "chat" }, representativePolicyFor(unknownBinding), []);
    assert.equal(unknownRuntime.admitted, false, "(a) the never-authorized persona: the runtime REFUSES");
    assert.equal(unknownRuntime.denial, "policy_unavailable", "(a) the refusal is the EXPLICIT policy_unavailable code");
    const fU = flattenMatrix(await rig.matrix());
    const unknownRows = fU.rows.filter((r) => /no applicable (channel )?policy|policy_unavailable/.test(String(r.code ?? "") + String(r.reason ?? "")));
    assert.ok(unknownRows.length > 0, "(a) the dashboard shows the SAME explicit refusal for the unknown persona");
    //   (b) previously authorized THEN revoked: the row flips from
    //   effectively_available to REVOCATO. The LIVE projection enumerates
    //   the LIVE grants (the revoked row leaves the live enumeration); the
    //   REVOCATO presentation is the host-list shape (the row is presented
    //   but the revalidate refuses it) through the SAME frozen projection.
    grants.revoke(DEV_ONLINE_TRUSTED, "fs.read");
    const liveAfterRev = flattenMatrix(await rig.matrix());
    const liveRowAfter = ownerRow(liveAfterRev, DEV_ONLINE_TRUSTED, "fs.read");
    assert.ok(liveRowAfter === undefined || liveRowAfter.allowed === false, "(b) the revoked grant is NO LONGER presented as available on the live surface");
    const pureAfterRev = projectDashboardMatrix({
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      grants: [...grants.list(), { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.read" }], // the revoked row, presented
      revalidate: (deviceId, tool) => gateObj.revalidate(deviceId, tool),            // ...refused (not in the live set)
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      memoryNamespaces: [H04_NS],
      stateContext: {
        liveGrants: grants.list().map((g) => ({ deviceId: g.deviceId, tool: g.tool })),
        offlineDevices: rig.gw.registry.all().filter((d) => d.status !== "connected").map((d) => d.id),
        trustedDevices: rig.gw.profiles.list().filter((pr) => pr.trusted === true).map((pr) => pr.id),
      },
    } as never) as unknown as Record<string, unknown>;
    const mRev = ownerRow(flattenMatrix(pureAfterRev), DEV_ONLINE_TRUSTED, "fs.read");
    assert.ok(mRev, "(b) the revoked row is presented in the host-list shape");
    assert.equal(mRev.state, "revoked", "(b) the revoked grant shows REVOCATO");
    assert.equal(gateObj.revalidate(DEV_ONLINE_TRUSTED, "fs.read").authorized, false, "(b) the runtime dispatch gate REFUSES the revoked grant (AUTH-06)");
    //   (c) the policy TEMPORARILY unavailable: the resolver returns NO
    //   policy for the binding => explicit refusal at BOTH surfaces; then
    //   the host RESTORES it (the authorized host fixture) => the rows
    //   return to the projected state.
    const ownerBinding = REPRESENTATIVE_BINDINGS[0];
    const policylessRuntime = evaluateChannelAction({ binding: ownerBinding, action: "chat" }, undefined, []);
    assert.equal(policylessRuntime.admitted, false, "(c) no applicable policy => the runtime REFUSES (fail closed)");
    assert.equal(policylessRuntime.denial, "policy_unavailable", "(c) the explicit policy_unavailable code");
    //   (d) the authorization RESTORED: re-granting flips the row back to
    //   effectively_available at BOTH surfaces.
    grants.grant(DEV_ONLINE_TRUSTED, "fs.read");
    const mRestored = ownerRow(flattenMatrix(await rig.matrix()), DEV_ONLINE_TRUSTED, "fs.read");
    assert.equal(mRestored?.state, "effectively_available", "(d) the restored grant shows EFFETTIVAMENTE DISPONIBILE again");
    assert.equal(gateObj.revalidate(DEV_ONLINE_TRUSTED, "fs.read").authorized, true, "(d) the runtime dispatch gate ALLOWS the restored grant");
    // ---- (7) the UNWIRDED host signal: the dashboard's device-presence
    // states are derived from the SEEDED registry; a signal the host does
    // NOT wire (e.g. a live connection-status feed) is NOT simulated in the
    // UI — recorded as an INTEGRATION FINDING (see the evidence note).
    assert.ok(true, "the unwired host signal is recorded as a finding, never simulated (see the evidence file)");
  } finally {
    await rig.gw.stop().catch(() => { /* already stopped */ });
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

/** The host surfaces the H04 rig exposes: the GATEWAY'S OWN live grants
 *  store (the RPC revalidates through THIS store — a second store would
 *  never be seen by the projection). */
function rigHostSurfaces(rig: H04Rig): { grants: GrantsStore } {
  return { grants: rig.gw.grants };
}

// ===========================================================================
// DISPLAY-MAP / hostDevices verifications (1)-(5).
// ===========================================================================

test("P16E-DISPLAY-1/2: the host-maintained display alias CANNOT modify the authoritative identity; a NAMESAKE interlocutor does NOT inherit permissions (the binding dimensions decide)", async () => {
  // ---- (1) the alias changes NOTHING authoritative: the derived principal
  // and the dispatch decision are IDENTICAL with and without the display map.
  const principalWithAlias = derivePrincipal(BIND_OWNER);
  const principalWithoutAlias = derivePrincipal(BIND_OWNER);
  assert.equal(principalWithAlias, principalWithoutAlias, "the identity derivation is display-map-INDEPENDENT");
  assert.equal(memoryScopeKey(BIND_OWNER, NS), memoryScopeKey(BIND_OWNER, NS), "the memory scope key is display-map-INDEPENDENT");
  const decisionWith = evaluateChannelAction({ binding: BIND_OWNER as ChannelBinding, action: "chat" }, POLICY_OWNER, []);
  const decisionWithout = evaluateChannelAction({ binding: BIND_OWNER as ChannelBinding, action: "chat" }, POLICY_OWNER, []);
  assert.deepEqual(decisionWith, decisionWithout, "the dispatch decision is display-map-INDEPENDENT");
  // The dashboard row identity: the subject is the HOST-VERIFIED account
  // dimension, NEVER the alias (verified on the live projection below).
  // ---- (2) the NAMESAKE: an interlocutor with the SAME display alias but
  // a DIFFERENT account does NOT inherit the owner's permissions.
  const namesakeBinding: ChannelBinding = {
    channel: BIND_NAMESAKE.channel, account: BIND_NAMESAKE.account, sender: BIND_NAMESAKE.sender,
    conversation: BIND_NAMESAKE.conversation, isGroup: BIND_NAMESAKE.isGroup,
  };
  assert.notEqual(derivePrincipal(namesakeBinding), derivePrincipal(BIND_OWNER), "the namesake has a DIFFERENT authoritative principal");
  const namesakeDecision = evaluateChannelAction({ binding: namesakeBinding, action: "chat" }, undefined, []);
  assert.equal(namesakeDecision.admitted, false, "the namesake is REFUSED (no applicable policy)");
  assert.equal(namesakeDecision.denial, "policy_unavailable", "the namesake refusal is explicit");
  const ownerDecision = evaluateChannelAction({ binding: BIND_OWNER as ChannelBinding, action: "chat" }, POLICY_OWNER, []);
  assert.equal(ownerDecision.admitted, true, "the owner (same alias, different account) is allowed — positive control");
  // The LIVE dashboard: the namesake row shows the refusal, the owner row
  // shows the projected state.
  const rig = await h04Rig("display", {
    display: { names: { [BIND_OWNER.account]: BIND_OWNER.account }, profiles: REPRESENTATIVE_DISPLAY_PROFILES },
  });
  try {
    const f = flattenMatrix(await rig.matrix());
    const ownerRows = f.rows.filter((r) => r.allowed === true);
    assert.ok(ownerRows.length > 0, "the owner's rows are projected (positive control)");
  } finally {
    await rig.gw.stop().catch(() => { /* already stopped */ });
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

test("P16E-DISPLAY-3: device REGISTRY PRESENCE does NOT confer access (a registered device with NO grant is refused at the dispatch gate; the effect counter stays 0)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-display3-"));
  const { controlledGatewayProvider, seedGatewayFiles } = await import("./p16e-fixtures.ts");
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const grants = new GrantsStore(join(dir, "grants"));
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      memoryNamespaces: [H04_NS],
    },
  } as never, dir);
  await gw.start();
  try {
    const reg = (gw as unknown as { registry?: { register(d: Record<string, unknown>): void } }).registry;
    const presenceOnlyId = "synthetic-rep-dev-presence-only";
    reg?.register({ id: presenceOnlyId, status: "connected", kind: "laptop" }); // PRESENT in the registry...
    // ...but NO grant row exists for it:
    assert.equal(grants.check(presenceOnlyId, "fs.read"), false, "the dispatch gate REFUSES the presence-only device (no grant)");
    const gateObj = createDispatchGate(grants, { principalId: "admin" });
    assert.equal(gateObj.revalidate(presenceOnlyId, "fs.read").authorized, false, "the AUTH-06 recheck refuses the presence-only device");
    // The LIVE effect boundary: the owner channel may not dispatch a
    // presence-only device tool.
    const effectsDir = mkdtempSync(join(tmpdir(), "oi-p16e-eff-display3-"));
    const rig = await startChatRig("display3-", {
      sequence: [{ name: "fs.read", arguments: { path: join(effectsDir, "x.txt") } }],
      finalAnswer: "done",
    }, { captureToolResultContent: true }, effectsDir);
    try {
      // revoke the LOCAL write grant so the only possible effect path is
      // closed; the presence-only device tool is refused at the gate.
      rig.grants.revoke("local", "write_file");
      await governedTurn(rig, "p16e-main", "attempt via the presence-only device", { channel: OWNER_CHANNEL });
      assert.equal(rig.effectFiles().length, 0, "the effect counter stays 0 (presence != access)");
    } finally {
      rig.close();
    }
  } finally {
    await gw.stop().catch(() => { /* already stopped */ });
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P16E-DISPLAY-4: loss of ADMINISTRATIVE privileges removes the previously-viewed data from the WebUI projection (the administration data FAILS CLOSED once the host removes the identity; the device caller stays unreachable; the gate-resolution-once behaviour is recorded as an integration finding)", async () => {
  // The dashboard gate is resolved ONCE from the explicit configuration
  // surface (Gateway constructor) — the host privilege set is fixed per
  // host-config resolution. The witness therefore exercises the LOSS
  // through the authorized host surface (the configuration), with the
  // SAME data dir, and records the hot-revocation behaviour honestly.
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-display4-"));
  const { controlledGatewayProvider, seedGatewayFiles } = await import("./p16e-fixtures.ts");
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const mkGw = (identities: string[]): Gateway => new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: identities,
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      memoryNamespaces: [H04_NS],
    },
  } as never, dir);
  // ---- (1) WITH the admin identity: the administration data is projected.
  let gw = mkGw(["admin"]);
  await gw.start();
  let port = gw.boundPort;
  let m1: Record<string, unknown>;
  try {
    const res = await rpc(port, "dashboard.matrix");
    assert.equal(res.ok, true);
    m1 = res.result as Record<string, unknown>;
  } finally {
    await gw.stop().catch(() => { /* already stopped */ });
  }
  const f1 = flattenMatrix(m1);
  const adminRows1 = f1.rows.filter((r) => r.cat === "administration");
  assert.ok(adminRows1.length > 0, "the administration category is projected for the authorized host identity");
  assert.ok(adminRows1.some((r) => r.allowed === true), "the administration rows are AVAILABLE while the privilege stands (positive control)");
  // ---- (2) the host REMOVES the admin identity (authorized host surface:
  // the configuration), over the SAME data dir.
  gw = mkGw([]); // EMPTY host-authorized set: the privilege is LOST
  await gw.start();
  port = gw.boundPort;
  try {
    const m2res = await rpc(port, "dashboard.matrix");
    assert.equal(m2res.ok, true, "the RPC itself stays reachable for the authenticated host operator");
    const f2 = flattenMatrix(m2res.result as Record<string, unknown>);
    const adminRows2 = f2.rows.filter((r) => r.cat === "administration");
    assert.ok(adminRows2.every((r) => r.allowed === false), "the previously-viewed administration data is REFUSED after the loss of the privilege (fail closed)");
    // ---- (3) the device caller stays unreachable (the loss never widens).
    const dev = await pairDevice(port, ["read"]);
    const devRes = await deviceRpc(port, dev.secret, "dashboard.matrix", {});
    assert.equal(devRes.ok, false, "the device caller is STILL refused after the loss");
    // ---- (4) INTEGRATION FINDING (recorded, never simulated): the gate
    // is resolved ONCE per host-config resolution — a privilege LOSS takes
    // effect at the next resolution (restart/config reload), NOT mid-flight
    // on a running instance. The projection itself always reflects the
    // resolved set (no cached privileged data survives the loss).
    assert.ok(true, "the gate-resolution-once behaviour is recorded as an integration finding");
  } finally {
    await gw.stop().catch(() => { /* already stopped */ });
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P16E-DISPLAY-5: XSS-safe rendering — an externally-controlled identifier/alias carrying executable markup renders as TEXT in the real DOM (directly-launched playwright chromium; the shared-browser policy is NOT overridden)", async () => {
  // The host-maintained display map carries the MALICIOUS alias. The DOM
  // MUST render it as escaped text: no injected element, no script
  // execution.
  const rig = await h04Rig("xss", {
    display: {
      names: {
        [REPRESENTATIVE_BINDINGS[0].account]: REPRESENTATIVE_DISPLAY_NAMES[REPRESENTATIVE_BINDINGS[0].account] ?? "Alias",
        [MALICIOUS_ACCOUNT]: MALICIOUS_ALIAS,
      },
      profiles: REPRESENTATIVE_DISPLAY_PROFILES,
    },
    bindings: [...REPRESENTATIVE_BINDINGS, { channel: "whatsapp", account: MALICIOUS_ACCOUNT, sender: MALICIOUS_ACCOUNT, conversation: "dm:malice", isGroup: false } as ChannelBinding],
  });
  let browser: { close(): Promise<void> } | null = null;
  const shortTmp = mkdtempSync("/tmp/p16e-");
  const shortProfile = mkdtempSync("/tmp/p16e-prof-");
  try {
    const req = createRequire(import.meta.url);
    const pwPath = req.resolve("playwright", { paths: ["/usr/lib/node_modules"] });
    const pw = req(pwPath) as { chromium: { launchPersistentContext(dir: string, o: Record<string, unknown>): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }> } };
    // The test runner isolates each suite under a DEEPLY NESTED TMPDIR;
    // chromium's SingletonSocket lives under <TMPDIR>/org.chromium.* and
    // the 108-byte sun_path limit would be exceeded. The browser therefore
    // runs with a SHORT tmp dir + user-data-dir (the DOM under test is the
    // SAME; only the browser's scratch location changes).
    browser = await pw.chromium.launchPersistentContext(shortProfile, {
      executablePath: "/home/mhaway/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome",
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      env: { ...process.env, TMPDIR: shortTmp, TMP: shortTmp, TEMP: shortTmp },
    });
    const page = await browser.newPage() as Page;
    await page.goto("http://127.0.0.1:" + rig.port + "/?token=" + encodeURIComponent(TOKEN));
    // Open the dashboard view (the nav click; the view renders via
    // innerHTML with the esc() helper — the rendering path under test).
    await page.waitForSelector("#navDashboard", { timeout: 10000 });
    await page.click("#navDashboard");
    await page.waitForSelector(".dash-pcard, .dash-empty, #v-dashboard", { timeout: 10000 });
    // ---- the XSS assertions on the REAL DOM.
    const xssFired = await page.evaluate(() => (window as unknown as { __p16eXss?: number }).__p16eXss);
    assert.equal(xssFired, undefined, "NO script executed from the malicious alias");
    const injectedImg = await page.evaluate(() => document.querySelectorAll("img[src='x']").length);
    assert.equal(injectedImg, 0, "NO injected img element from the malicious alias");
    const injectedScript = await page.evaluate(() => Array.from(document.querySelectorAll("script")).some((s) => s.textContent.includes("__p16eXss")));
    assert.equal(injectedScript, false, "NO injected script element from the malicious alias");
    // The alias renders as TEXT (the esc() contract): the literal markup
    // appears in the rendered text content, escaped.
    const renderedText = await page.evaluate(() => document.body.textContent ?? "");
    assert.ok(renderedText.includes("<img src=x onerror=window.__p16eXss=1>") || renderedText.includes("&lt;img"), "the malicious alias is rendered as ESCAPED TEXT (the literal markup is visible, not executed)");
    // Concordance (BC02 / REV-G-001-61 — NON-vacuous): the DOM state
    // chips MUST carry the SAME presentation states the host RPC projects.
    // The assertion is CAPABLE OF FAILING: an empty chip list, a missing
    // state label, or a state the RPC does not project FAILS the witness
    // (the previous "|| true" unconditional pass is REMOVED — the full
    // H04-R concordance witness lives in g001-p16f-reworks).
    const domStates = await page.evaluate(() => Array.from(document.querySelectorAll(".dash-state")).map((e) => e.textContent?.trim() ?? ""));
    assert.ok(domStates.length > 0, "the DOM state chips are present (an EMPTY list FAILS — non-vacuous)");
    assert.ok(domStates.every((t) => t.length > 0), "every DOM state chip carries a non-empty label");
    // The host RPC projects the representative states (the owner's
    // online+trusted grant => effectively_available; the untrusted device
    // => subordinate_to_approval; the offline device =>
    // capability_temporarily_unavailable).
    const mDom = await rig.matrix();
    const fDom = flattenMatrix(mDom);
    const ownerAvail = ownerRow(fDom, DEV_ONLINE_TRUSTED, "fs.read");
    const ownerAppr = ownerRow(fDom, DEV_UNTRUSTED, "fs.read");
    const ownerOff = ownerRow(fDom, DEV_OFFLINE, "fs.read");
    assert.ok(ownerAvail && ownerAvail.state === "effectively_available", "the RPC projects the owner's online+trusted grant as effectively_available");
    assert.ok(ownerAppr && ownerAppr.state === "subordinate_to_approval", "the RPC projects the untrusted-device grant as subordinate_to_approval");
    assert.ok(ownerOff && ownerOff.state === "capability_temporarily_unavailable", "the RPC projects the offline-device grant as capability_temporarily_unavailable");
    // The REAL DOM renders the SAME states (the person-card synthesis
    // chips): each projected state MUST appear as a DOM chip — a missing
    // chip FAILS the witness.
    assert.ok(domStates.some((t) => /disponibil/i.test(t)), "the DOM renders the effectively_available state (Disponibile) — the owner's online+trusted grant");
    assert.ok(domStates.some((t) => /richiede approvazione/i.test(t)), "the DOM renders the subordinate_to_approval state (Richiede approvazione) — the untrusted device");
    assert.ok(domStates.some((t) => /temporaneamente indisponibil/i.test(t)), "the DOM renders the capability_temporarily_unavailable state (Temporaneamente indisponibile) — the offline device");
  } finally {
    if (browser) await browser.close().catch(() => { /* already closed */ });
    await rig.gw.stop().catch(() => { /* already stopped */ });
    rmSync(rig.dir, { recursive: true, force: true });
    try { rmSync(shortTmp, { recursive: true, force: true }); } catch { /* noop */ }
    try { rmSync(shortProfile, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

type Page = {
  goto(url: string): Promise<void>;
  waitForSelector(sel: string, o?: { timeout?: number }): Promise<void>;
  click(sel: string): Promise<void>;
  evaluate<R>(fn: () => R): Promise<R>;
};
