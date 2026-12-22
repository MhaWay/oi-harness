// G-001 / G-R05 — governed-first central witness with the REAL Gateway RPC surface.
// The provider is not required for admission/supervision; any launch failure is
// disclosed and never converted into synthetic success evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore } from "@o-harness/core";
import { AssistantIdentityStore } from "../src/ordis-identity.ts";
import { Gateway } from "../src/gateway.ts";

const tmps: string[] = [];
test.after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

async function scopedGateway(dir: string) {
  const preSessions = new SessionsStore(dir);
  const anchor = preSessions.create("g001 core anchor", undefined, "core");
  const preIdentity = new AssistantIdentityStore({ dataDir: join(dir, "ordis"), sessions: preSessions });
  const created = preIdentity.createIdentity({ assistantId: "ordis", coreSessionId: anchor.id });
  assert.ok(created.ok || String(created.reason ?? "").includes("already exists"), "identity pre-seed: " + (created.ok ? "" : created.reason));
  const gw = new Gateway({
    port: 0,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    presenceGoverned: true,
    ordisGoverned: true,
    presenceOwnerAuthorizations: ["fs.read"],
    presencePrincipalPolicy: ["fs.read"],
    ordisDelegationRemit: ["fs.read"],
  }, dir);
  await gw.start();
  gw.grants.grant("local", "fs.read");
  return gw;
}

test("G001 governed central witness: admission, WebUI supervision, restart and revocation", async () => {
  const dir = tmpDir("oi-g001-central-");
  const gw = await scopedGateway(dir);
  try {
    const boot = await gw.rpc.call("ordis.bootstrap", {}, { admin: true });
    assert.equal(boot.ok, true, "bootstrap: " + JSON.stringify(boot));
    const admitted = await gw.ordis!.delegate("admin", { task: "g001 central task", idempotencyKey: "g001-central" });
    assert.equal(admitted.ok, true, "delegation admitted: " + JSON.stringify(admitted));
    const missionId = admitted.reference.missionId;
    assert.ok(missionId);

    const supervision = await gw.rpc.call("ordis.supervise", { kind: "mission", id: missionId }, { admin: true });
    assert.equal(supervision.ok, true, "WebUI/RPC supervision: " + JSON.stringify(supervision));
    assert.equal(supervision.result.schemaVersion, "supervision-result-v1");
    assert.deepEqual(supervision.result.subject, { kind: "mission", id: missionId });
    assert.equal(supervision.result.scopeVerified, true, "the supervision scope was positively verified");

    await gw.stop();
    const gw2 = await scopedGateway(dir);
    try {
      const recovered = await gw2.rpc.call("ordis.getreference", { handle: missionId }, { admin: true });
      assert.equal(recovered.ok, true, "reference recovered after restart: " + JSON.stringify(recovered));
      assert.equal(recovered.value.schemaVersion, "mission-reference-v1");
      assert.equal(recovered.value.missionId, missionId, "the recovered mission identity is exact");
      assert.equal(recovered.value.admissionId, admitted.reference.admissionId, "the recovered admission identity is exact");
      assert.equal(recovered.value.ownerPrincipalId, "admin", "the recovered owner principal is exact");
      const revoked = gw2.ordis!.principalBindings.revoke("admin", { revokedBy: "admin", authorityRef: "g001-revoke" });
      assert.equal(revoked.ok, true, "revocation: " + JSON.stringify(revoked));
      const refused = await gw2.ordis!.delegate("admin", { task: "must be refused", idempotencyKey: "g001-revoked" });
      assert.equal(refused.ok, false, "revoked principal must be refused: " + JSON.stringify(refused));
      assert.equal(refused.ok ? "" : refused.code, "d001_principal_unbound");
    } finally {
      await gw2.stop();
    }
  } finally {
    await gw.stop();
  }
});
