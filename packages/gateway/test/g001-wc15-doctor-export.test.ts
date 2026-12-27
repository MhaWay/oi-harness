// g001-wc15-doctor-export — WC15 witness: exportable diagnostics with
// ACTIVE secret redaction (REV-G-001-88 requirement 5).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redactSecrets, exportDoctorDiagnostics } from "../src/doctor.ts";

describe("WC15 doctor export", () => {
  it("redactSecrets removes known secret values and generic secret patterns", () => {
    const secret = "sk-LOCAL-TEST-9931-abc";
    const out = redactSecrets("provider apiKey sk-LOCAL-TEST-9931-abc on http://x/v1", [secret]);
    assert.ok(!out.includes(secret), "known secret value removed");
    assert.ok(out.includes("[REDACTED]"), "replaced by marker");
    const b = redactSecrets("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig", []);
    assert.ok(!b.includes("eyJhbGciOiJIUzI1NiJ9.payload.sig"), "bearer token redacted");
    const h = redactSecrets("ref deadbeefdeadbeefdeadbeefdeadbeefdead", []);
    assert.ok(!h.includes("deadbeefdeadbeef"), "long hex redacted");
    const kv = redactSecrets("apiKey=SuperSecretValue123", []);
    assert.ok(!kv.includes("SuperSecretValue123"), "key=value secret redacted");
    assert.ok(kv.includes("apiKey=[REDACTED]"));
    // non-secret text survives intact
    assert.equal(redactSecrets("port 18711 healthy", []), "port 18711 healthy");
  });

  it("exportDoctorDiagnostics never leaks config token / provider apiKey / auth header", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oh-wc15-doc-"));
    const token = "TOK-9f3a7c2e-5511-4c6a-9e01-wc15testtoken";
    const apiKey = "AK-77aa12bb-4412-4d0c-88e1-wc15testkey";
    const hdr = "HDR-b8ee31cc-9931-4f77-8211-wc15testhdr";
    writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 18991, token, plugins: [] }), "utf-8");
    writeFileSync(join(dir, "settings.json"), JSON.stringify({
      providers: [{ id: "p1", name: "local", baseUrl: "http://127.0.0.1:9/v1", apiKey, headers: { Authorization: "Bearer " + hdr }, models: [{ id: "m1" }] }],
      default: { providerId: "p1", modelId: "m1" },
    }), "utf-8");
    const doc = await exportDoctorDiagnostics({ dataDir: dir });
    assert.equal(doc.redaction, "active");
    assert.ok(doc.checks.length > 0, "checks present");
    const text = JSON.stringify(doc);
    assert.ok(!text.includes(token), "config token must not appear in export");
    assert.ok(!text.includes(apiKey), "provider apiKey must not appear in export");
    assert.ok(!text.includes(hdr), "auth header value must not appear in export");
  });
});
