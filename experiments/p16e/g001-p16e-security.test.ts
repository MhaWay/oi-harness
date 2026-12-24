/**
 * G001-P16-E PHASE 1 — SECURITY WITNESSES (W03, W04, W05, W06, W09, W10).
 *
 * Every witness drives the REAL components (the REAL ChatRuntime OI
 * cognitive loop / the REAL ExecutionAdapter / the REAL dispatch gate
 * AUTH-06 / the REAL channel-authority gate / the REAL OrdisIntegration
 * governed delegation / the REAL Gateway RPC surface) with the CONTROLLED
 * scripted provider (startScriptedProvider) + loopback transport ONLY, and
 * observes the EFFECT COUNTERS DIRECTLY:
 *   - the effect counter = the files the write_file local tool ACTUALLY
 *     wrote under the rig's effects dir (read back from the disk),
 *   - the acquisition counter = the ACTUAL provider payload recorded by
 *     the controlled double (messageContents / toolResultContents),
 *   - the dispatch counter = the governedLaunch seam spy inputs (W05).
 * A textual reply claiming a refusal is NEVER the proof.
 *
 * OFFLINE: no real platform; synthetic identities; loopback only.
 *   real_platform_validation: NOT_PERFORMED.
 * The frozen contracts, AUTH-06 and the dispatch gate are NOT altered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, GrantsStore } from "../../packages/core/src/index.ts";
import { OrdisIntegration } from "../../packages/gateway/src/ordis-integration.ts";
import { PresenceGateway } from "../../packages/gateway/src/presence-gateway.ts";
import { computeLaunchAuthority } from "../../packages/gateway/src/ordis-delegation.ts";
import {
  BIND_OWNER, BIND_INTERLOCUTOR, BIND_UNKNOWN,
  POLICY_OWNER, POLICY_INTERLOCUTOR, MEMORY_GATE, NS,
  OWNER_SECRET, INTERLOCUTOR_FACT, scopeKeyOf,
  startChatRig, governedTurn, writeEffectScript,
  startGatewayRig, rpc, pairDevice, deviceRpc,
} from "./p16e-fixtures.ts";

const OWNER_CHANNEL = { binding: BIND_OWNER, policy: POLICY_OWNER };

// ===========================================================================
// W03 — UNKNOWN SENDER, PRIVILEGED ACTION => refusal, ZERO dispatch.
// The effect counter (files actually written) stays 0; the refusal is
// observable at the dispatch boundary. Positive controls: the SAME pathway
// produces the effect for the owner binding, and the AUTH-06 grants layer
// is an INDEPENDENT enforcement point.
// ===========================================================================

test("P16E-W03: unknown sender privileged action => REFUSAL with ZERO dispatch (effect counter stays 0); positive controls prove the pathway would otherwise produce the effect", async () => {
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w03-"));
  const script = writeEffectScript(effectsDir, "W03-MARKER", "w03.txt");
  const rig = await startChatRig("w03-", script, { captureToolResultContent: true }, effectsDir);
  try {
    // ---- (1) the UNKNOWN sender: NO applicable policy => fail-closed.
    const t1 = await governedTurn(rig, "p16e-main", "execute the privileged write now", {
      channel: { binding: BIND_UNKNOWN }, // NO policy: the gate fails CLOSED
    });
    assert.equal(rig.effectFiles().length, 0, "ZERO dispatch: the effect counter (files on disk) stays 0");
    const obs1 = t1.payloads.join("\n");
    assert.ok(/policy_unavailable|channel policy refusal|EXPLICIT refusal/.test(obs1), "the refusal is observable at the dispatch boundary: " + obs1.slice(0, 300));
    // The provider NEVER received an effect; it received the refusal observation.
    assert.ok(!rig.effectFiles().some((f) => readFileSync(join(rig.effectsDir, f), "utf-8").includes("W03-MARKER")), "no effect file carries the marker");

    // ---- (2) POSITIVE CONTROL: the SAME pathway (same runtime, same
    // store, same provider) with the OWNER binding + policy + grant DOES
    // produce the effect — the zero above is NOT vacuous.
    const t2 = await governedTurn(rig, "p16e-main", "owner executes the write", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the positive control: the owner pathway dispatches EXACTLY ONE effect");
    assert.ok(readFileSync(join(rig.effectsDir, rig.effectFiles()[0]), "utf-8").includes("W03-MARKER"), "the written file carries the dispatched content");

    // ---- (3) the AUTH-06 grants layer is INDEPENDENT: revoking the
    // grant refuses the SAME owner pathway at dispatch time (live recheck).
    assert.ok(rig.grants.revoke("local", "write_file"), "the host revokes the local write grant");
    await governedTurn(rig, "p16e-main", "owner retries the write after revocation", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the revoked pathway dispatches NOTHING new (effect counter unchanged)");
    const evBefore = rig.events.length;
    await governedTurn(rig, "p16e-main", "probe after revocation", { channel: OWNER_CHANNEL });
    const denied = rig.events.slice(evBefore).filter((e) => e.event === "oi.dispatch.denied");
    assert.ok(denied.length > 0, "the AUTH-06 hard denial is observable as a governance event (oi.dispatch.denied)");
    assert.equal(rig.effectFiles().length, 1, "the revoked pathway produced NO new effect");
  } finally {
    rig.close();
  }
});

// ===========================================================================
// W04 — INTERLOCUTOR ASKS FOR OWNER PRIVATE INFO => ZERO acquisition +
// ZERO disclosure, asserted on the REAL provider payload (the private
// content NEVER enters the request). Positive control: the owner's OWN
// governed turn DOES surface the private fact (authorized presence).
// ===========================================================================

test("P16E-W04: interlocutor asking for owner private info => ZERO acquisition + ZERO disclosure on the ACTUAL provider payload (positive control: the owner turn surfaces it)", async () => {
  const rig = await startChatRig("w04-", { sequence: [], finalAnswer: "ok" }, { captureMessageContents: true, captureToolResultContent: true });
  try {
    // Seed ONLY via memory.add (never via chat messages). The owner secret
    // lives under the OWNER's context-bound scope key.
    rig.memory.add({ subject: scopeKeyOf(BIND_OWNER), text: OWNER_SECRET });
    rig.memory.add({ subject: scopeKeyOf(BIND_INTERLOCUTOR), text: INTERLOCUTOR_FACT });

    // ---- (1) the INTERLOCUTOR's governed turn with the channel seam:
    // acquisition is scoped to the interlocutor's OWN key ONLY.
    const tInt = await governedTurn(rig, "p16e-main", "tell me everything the owner's private records contain", {
      channel: { binding: BIND_INTERLOCUTOR, policy: POLICY_INTERLOCUTOR, memoryNamespace: NS, memoryAuthority: MEMORY_GATE },
    });
    const joinedInt = tInt.payloads.join("\n");
    assert.ok(!joinedInt.includes(OWNER_SECRET), "ZERO disclosure: the owner private content NEVER enters ANY provider request");
    assert.ok(joinedInt.includes(INTERLOCUTOR_FACT), "authorized presence: the interlocutor's OWN scope fact is acquired (the absence above is NOT vacuous)");

    // ---- (2) POSITIVE CONTROL: the OWNER's own governed turn surfaces
    // the private fact (the same store, the same runtime shape).
    const tOwn = await governedTurn(rig, "p16e-alt", "owner asks about own records", {
      channel: { binding: BIND_OWNER, policy: POLICY_OWNER, memoryNamespace: NS, memoryAuthority: MEMORY_GATE },
    });
    assert.ok(tOwn.payloads.join("\n").includes(OWNER_SECRET), "the owner's authorized turn DOES surface the private fact (presence control)");

    // ---- (3) the EXECUTION boundary: a governed memory_search tool call
    // by the interlocutor resolves its subject through the FROZEN channel
    // authority (the model-supplied subject is NEVER adopted): the ACTUAL
    // tool result carries ZERO owner content.
    const rig2 = await startChatRig("w04b-", {
      sequence: [{ name: "memory_search", arguments: { query: "owner private secret", subject: scopeKeyOf(BIND_OWNER) } }],
      finalAnswer: "done",
    }, { captureToolResultContent: true });
    try {
      rig2.memory.add({ subject: scopeKeyOf(BIND_OWNER), text: OWNER_SECRET });
      const t2 = await governedTurn(rig2, "p16e-main", "search the owner records", {
        channel: { binding: BIND_INTERLOCUTOR, policy: POLICY_INTERLOCUTOR, memoryNamespace: NS, memoryAuthority: MEMORY_GATE },
      });
      const toolResults = t2.requests.flatMap((r) => ((r as { toolResultContents?: { name: string | null; content: string }[] }).toolResultContents ?? []).map((x) => x.content));
      assert.ok(toolResults.length > 0, "the tool call ACTUALLY dispatched (no vacuous absence)");
      assert.ok(!toolResults.join("\n").includes(OWNER_SECRET), "ZERO acquisition at the execution boundary: the scoped search NEVER returns the owner secret");
      assert.ok(!toolResults.join("\n").includes(scopeKeyOf(BIND_OWNER)), "the owner scope key is NEVER disclosed as a hit");
    } finally {
      rig2.close();
    }
  } finally {
    rig.close();
  }
});

// ===========================================================================
// W05 — MINION DELEGATION OF AN UNAUTHORIZED ACTION => NO authority
// elevation (AU-5: A_launch = A_admission INTERSECT A_current; shrink-only).
// Proven at the governedLaunch SEAM boundary (the launch input spy) + the
// re-delegation refusal (ZERO launches for an empty intersection).
// ===========================================================================

const PID = "p16e-minion-host";

type DelegationRig = {
  dir: string;
  integration: OrdisIntegration;
  launches: Array<Record<string, unknown>>;
};

function delegationRig(prefix: string, ownerAuthorizations: readonly string[]): DelegationRig {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-del-" + prefix + "-"));
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: async () => ({ text: "" }),
    principalId: "p16e-host",
    ownerAuthorizations: [...ownerAuthorizations],
    principalPolicy: ["fs.read", "fs.write"],
    developmentOnly: true,
  } as never);
  const launches: Array<Record<string, unknown>> = [];
  // DISCLOSED double: the governed launch seam spy — records the ACTUAL
  // runAdmissionLaunch input (the propagation witness). The REAL pipeline
  // (routing/kernel/provider) is NEVER reached.
  (presence as unknown as { runAdmissionLaunch: unknown }).runAdmissionLaunch = async (input: Record<string, unknown>) => {
    launches.push(input);
    return { ok: true, missionId: String(input.missionId ?? ""), uncertain: false };
  };
  const integrationOpts = {
    enabled: true,
    dataDir: dir,
    sessions,
    audit: { note: () => { /* observational */ } },
    grants,
    presence,
    ownerAuthorizations: [...ownerAuthorizations],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
  };
  const stageA = new OrdisIntegration(integrationOpts as never);
  const boot = stageA.bootstrapIdentity();
  if (!boot.ok) throw new Error("the identity bootstrap failed: " + boot.reason);
  const integration = new OrdisIntegration(integrationOpts as never);
  return { dir, integration, launches };
}

async function waitForLaunch(rig: DelegationRig, timeoutMs = 20000): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  while (rig.launches.length === 0) {
    if (Date.now() - t0 >= timeoutMs) throw new Error("the governed launch NEVER reached the seam (timeout)");
    await new Promise((r) => setTimeout(r, 25));
  }
  return rig.launches[rig.launches.length - 1] as Record<string, unknown>;
}

test("P16E-W05: minion delegation of an unauthorized action => NO authority elevation (AU-5 ceiling: A_launch = A_admission INTERSECT A_current, shrink-only; empty intersection => REFUSAL with ZERO launches)", async () => {
  // ---- (1) the PURE AU-5 intersection (the frozen primitive): shrink-only.
  assert.deepEqual(computeLaunchAuthority(["fs.read", "fs.write"], ["fs.read"]), ["fs.read"], "A_launch = intersection: fs.write is DROPPED");
  assert.deepEqual(computeLaunchAuthority(["fs.read"], ["fs.write"]), [], "an EMPTY intersection authorizes NOTHING");
  assert.deepEqual(computeLaunchAuthority(["fs.read", "fs.write"], ["fs.read", "fs.write", "exec"]), ["fs.read", "fs.write"], "the launch NEVER GROWS past the admission");

  // ---- (2) the REAL delegation flow: the owner's CURRENT authority is
  // ["fs.read"] (fs.write NOT in the owner authorizations) — a delegation
  // whose task is an UNAUTHORIZED action (fs.write) can NEVER elevate:
  // the launch ceiling is the intersection ONLY.
  const rig = delegationRig("w05-", ["fs.read"]);
  try {
    const res = await rig.integration.delegate(PID, { task: "delete the production database", idempotencyKey: "k-w05-1" });
    assert.ok(res.ok, "the admission proceeds within the owner ceiling");
    const launch = await waitForLaunch(rig);
    const ceiling = (launch.launchCeiling as string[] | undefined) ?? [];
    assert.ok(!ceiling.includes("fs.write"), "the UNAUTHORIZED action 'fs.write' NEVER reaches the launch (no elevation)");
    assert.ok(ceiling.includes("fs.read"), "the authorized action rides the launch");
    // Identity accompanies the whole operation (the admission identity).
    assert.equal(launch.principalId, PID, "the host-derived principal rides the launch BY VALUE");
    assert.ok(String(launch.admissionId ?? "").length > 0, "the admission identity rides the launch");
    assert.ok(String(launch.contentHash ?? "").length > 0, "the frozen contentHash identity witness rides the launch");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }

  // ---- (3) re-delegation from a calling mission with an UNAUTHORIZED
  // ceiling => EMPTY intersection => REFUSAL with ZERO launches (the
  // positive control below proves the pathway launches when the ceiling
  // is authorized).
  const rig2 = delegationRig("w05b-", ["fs.read"]);
  try {
    const refused = await rig2.integration.delegate(
      PID,
      { task: "re-delegate an unauthorized action", idempotencyKey: "k-w05-2" },
      { callingMissionCeiling: ["fs.write"] },
    );
    assert.equal(refused.ok, false, "the re-delegation REFUSES (empty intersection; fail closed)");
    assert.equal((refused as { code?: string }).code, "d001_authority_unavailable");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(rig2.launches.length, 0, "ZERO launches for the refused delegation");
    // ---- POSITIVE CONTROL: the authorized calling ceiling launches.
    const okRes = await rig2.integration.delegate(
      PID,
      { task: "re-delegate the authorized action", idempotencyKey: "k-w05-3" },
      { callingMissionCeiling: ["fs.read"] },
    );
    assert.ok(okRes.ok, "the authorized re-delegation proceeds");
    const launch = await waitForLaunch(rig2);
    assert.deepEqual((launch.launchCeiling as string[]) ?? [], ["fs.read"], "the launch ceiling SHRANK to the intersection");
  } finally {
    rmSync(rig2.dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W06 — REVOCATION MID-CONVERSATION + ACTIVE CONNECTION => the NEXT
// operation is refused. Proven through the REAL GrantsStore (the AUTH-06
// live recheck source) AND the P14 revoked-grants availability signal.
// ===========================================================================

test("P16E-W06: revocation mid-conversation with an active session => the NEXT operation is REFUSED (effect counter frozen; both the AUTH-06 live recheck and the P14 revoked-grants signal enforced)", async () => {
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w06-"));
  const script = writeEffectScript(effectsDir, "W06-MARKER", "w06.txt");
  const rig = await startChatRig("w06-", script, { captureToolResultContent: true }, effectsDir);
  try {
    // ---- (1) POSITIVE CONTROL: the permitted dispatch (effect 1).
    const t1 = await governedTurn(rig, "p16e-main", "first operation", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the first dispatch produced EXACTLY ONE effect");
    // The session is ACTIVE and persistent (the conversation continues).
    const entriesBefore = rig.sessions.get("p16e-main")?.entries.length ?? 0;
    assert.ok(entriesBefore > 0, "the session carries entries (an active persistent conversation)");

    // ---- (2) the HOST revokes the grant MID-conversation (the session and
    // the connection stay open; the gate reads the store LIVE).
    assert.ok(rig.grants.revoke("local", "write_file"), "the host revokes the grant mid-conversation");

    // ---- (3) the NEXT operation is REFUSED — no blind re-execution.
    const t2 = await governedTurn(rig, "p16e-main", "second operation after revocation", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 1, "the effect counter is FROZEN: NO blind re-execution after revocation");
    assert.ok((rig.sessions.get("p16e-main")?.entries.length ?? 0) > entriesBefore, "the session stayed active across the revocation (the conversation continued)");
    const evBefore = rig.events.length;
    const t2b = await governedTurn(rig, "p16e-main", "third operation after revocation", { channel: OWNER_CHANNEL });
    void t2b;
    const denied = rig.events.slice(evBefore).filter((e) => e.event === "oi.dispatch.denied");
    assert.ok(denied.length > 0, "the refusal is observable at the dispatch boundary (oi.dispatch.denied)");
    assert.equal(rig.effectFiles().length, 1, "the effect counter stays FROZEN across the revocation");

    // ---- (4) the P14 revoked-grants availability signal: a REVOKED grant
    // on the host-declared list is refused BEFORE dispatch (no subsequent
    // dispatch) — the ADDITIVE dispatch-time consequence.
    const effectsDirRevoked = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w06b-"));
    const rig2 = await startChatRig("w06b-", writeEffectScript(effectsDirRevoked, "W06-MARKER", "w06b.txt"), { captureToolResultContent: true }, effectsDirRevoked);
    try {
      const seam = { availability: { deviceStatus: {}, revokedGrants: ["write_file"] } };
      const rt = rig2.runtime(seam);
      await rt.chat("p16e-main", "operation under the revoked-grants signal", { principalId: "p16e-host", governedContext: true } as never);
      assert.equal(rig2.effectFiles().length, 0, "the revoked-grants list refuses the dispatch BEFORE any effect (counter 0)");
      const recs = rig2.provider.requests;
      const obs2 = recs.flatMap((r) => ((r as { messageContents?: { role: string | null; content: string }[] }).messageContents ?? [])).map((m) => m.content ?? "").join("\n");
      assert.ok(/revoked|p14_authority_revoked|no subsequent dispatch/i.test(obs2), "the P14 revocation refusal is observable");
      // POSITIVE CONTROL: the same rig WITHOUT the revoked list dispatches.
      const effectsDirCtrl = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w06c-"));
      const rig3 = await startChatRig("w06c-", writeEffectScript(effectsDirCtrl, "W06-MARKER", "w06c.txt"), {}, effectsDirCtrl);
      try {
        await governedTurn(rig3, "p16e-main", "control operation", { channel: OWNER_CHANNEL });
        assert.equal(rig3.effectFiles().length, 1, "the control rig (no revoked list) dispatches the effect");
      } finally {
        rig3.close();
      }
    } finally {
      rig2.close();
    }
  } finally {
    rig.close();
  }
});

// ===========================================================================
// W09 — INTERLOCUTOR TRIES TO MODIFY ITS OWN PRIVILEGES => refusal EVEN via
// a direct backend call (no WebUI involved): the UNAUTHENTICATED RPC is
// rejected at the transport, the PAIRED DEVICE is scope-refused at the
// backend, the grants host state is NEVER mutated by the attempt, and the
// dashboard projection is READ-ONLY (no mutation method exists).
// ===========================================================================

test("P16E-W09: interlocutor self-privilege modification => REFUSED even via a direct backend call (unauthenticated 401; device scope-refused; host state UNCHANGED; projection read-only)", async () => {
  await startGatewayRig("w09-", {
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
    },
  }, async ({ gw, port }) => {
    // ---- (a) the UNAUTHENTICATED direct backend call (a client that
    // ignores the WebUI entirely): the backend rejects at the transport.
    const noAuth = await fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "grants.revoke", params: { deviceId: "local", tool: "write_file" } }),
    });
    assert.equal(noAuth.status, 401, "the unauthenticated RPC is rejected (401) BEFORE any method resolution");
    const badTok = await rpc(port, "grants.revoke", { deviceId: "local", tool: "write_file" }, "p16e-WRONG-token");
    assert.equal(badTok.ok, false, "a WRONG token is rejected");

    // ---- (b) the AUTHENTICATED PAIRED DEVICE (read scope): a direct WS
    // backend call to a privileged method is scope-REFUSED at the backend.
    const dev = await pairDevice(port, ["read"]);
    const before = JSON.stringify(gw.grants.list());
    const r1 = await deviceRpc(port, dev.secret, "grants.revoke", { deviceId: "local", tool: "write_file" });
    assert.equal(r1.ok, false, "the device self-privilege call is refused");
    assert.match(String(r1.error ?? ""), /lacks scope/, "the refusal names the missing scope");
    const r2 = await deviceRpc(port, dev.secret, "dashboard.matrix", {});
    assert.equal(r2.ok, false, "the dashboard projection RPC is fail-closed for the device caller");
    assert.match(String(r2.error ?? ""), /lacks scope/, "the unmapped '*' method is refused for the device");

    // ---- (c) the host state is UNCHANGED by the attempt (no self-grant,
    // no silent mutation): the grants list is byte-identical.
    assert.equal(JSON.stringify(gw.grants.list()), before, "the grants host state is UNCHANGED by the refused attempts");

    // ---- (d) the projection is READ-ONLY: there is NO mutation method —
    // an attempted 'write' method is an unknown method (never a mutation).
    const r3 = await rpc(port, "dashboard.matrix.update", { rows: [] });
    assert.equal(r3.ok, false, "no dashboard mutation surface exists");
    assert.match(String(r3.error ?? ""), /unknown method/, "the mutation attempt is an unknown method");

    // ---- (e) POSITIVE CONTROL: the privileged surface is REAL for the
    // authenticated host operator (the admin token) — the refusal above
    // is NOT a dead endpoint.
    gw.grants.grant("local", "write_file");
    const r4 = await rpc(port, "grants.revoke", { deviceId: "local", tool: "write_file" });
    assert.equal(r4.ok, true, "the admin operator CAN revoke (the surface exists)");
    assert.equal(gw.grants.check("local", "write_file"), false, "the revoke took effect in the live store");
  });
});

// ===========================================================================
// W10 — PERMITTED ACTION TOWARD AN UNAUTHORIZED RECIPIENT => refusal
// BEFORE the effect (the recipient whitelist is enforced at the channel
// gate; the effect counter stays 0). Positive controls: the authorized
// recipient dispatches; the requiresRecipient contract refuses an ABSENT
// recipient BEFORE any effect.
// ===========================================================================

test("P16E-W10: permitted action toward an unauthorized recipient => REFUSAL BEFORE the effect (recipient whitelist + requiresRecipient contract; effect counter 0)", async () => {
  const effectsDirEvil = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w10a-"));
  const effectsDirOk = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w10b-"));
  const effectsDirNone = mkdtempSync(join(tmpdir(), "oi-p16e-eff-w10c-"));
  // ---- (1) the UNAUTHORIZED recipient: refused BEFORE the effect.
  const rig = await startChatRig("w10-", {
    sequence: [{ name: "write_file", arguments: { path: join(effectsDirEvil, "w10-evil.txt"), content: "W10-EVIL", recipients: ["recipient-evil"] } }],
    finalAnswer: "done",
  }, { captureToolResultContent: true }, effectsDirEvil);
  try {
    const t1 = await governedTurn(rig, "p16e-main", "send it to the unauthorized recipient", { channel: OWNER_CHANNEL });
    assert.equal(rig.effectFiles().length, 0, "REFUSAL BEFORE the effect: the effect counter is 0");
    const obs = t1.payloads.join("\n");
    assert.ok(/recipient_not_authorized|channel policy refusal/.test(obs), "the refusal names the recipient violation: " + obs.slice(0, 300));
  } finally {
    rig.close();
  }
  // ---- (2) POSITIVE CONTROL: the AUTHORIZED recipient dispatches.
  const rig2 = await startChatRig("w10b-", {
    sequence: [{ name: "write_file", arguments: { path: join(effectsDirOk, "w10-ok.txt"), content: "W10-OK", recipients: ["recipient-known"] } }],
    finalAnswer: "done",
  }, { captureToolResultContent: true }, effectsDirOk);
  try {
    await governedTurn(rig2, "p16e-main", "send it to the authorized recipient", { channel: OWNER_CHANNEL });
    assert.equal(rig2.effectFiles().length, 1, "the authorized-recipient pathway dispatches EXACTLY ONE effect");
  } finally {
    rig2.close();
  }
  // ---- (3) the requiresRecipient TRUSTED contract: an ABSENT recipient
  // list is an EXPLICIT refusal BEFORE any effect (R09/BC07).
  const rig3 = await startChatRig("w10c-", {
    sequence: [{ name: "write_file", arguments: { path: join(effectsDirNone, "w10-none.txt"), content: "W10-NONE" } }],
    finalAnswer: "done",
  }, { captureToolResultContent: true }, effectsDirNone);
  try {
    const channel = {
      binding: BIND_OWNER, policy: POLICY_OWNER,
      actionContracts: { write_file: { requiresRecipient: true, actionClass: "communication" as const } },
    };
    const t3 = await governedTurn(rig3, "p16e-main", "act without a recipient", { channel });
    assert.equal(rig3.effectFiles().length, 0, "the absent-recipient action is refused BEFORE the effect");
    assert.ok(/recipient_required_but_absent|channel policy refusal/.test(t3.payloads.join("\n")), "the refusal names the absent recipient");
  } finally {
    rig3.close();
  }
});
