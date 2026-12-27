// g001-pkg-bc04-export-exclusions — PKG-BC04 witness: the doctor export
// NEVER carries secrets NOR personal data. Recognizable synthetic secrets
// (config token, provider apiKey, auth header) are redacted; conversation
// content, personal memory, chronologies and device credentials seeded in
// the data dir are structurally EXCLUDED (the export carries ONLY doctor
// checks). The exported ARTIFACT content is verified directly: serialize +
// parse back exactly like the CLI file write (mode 0o600), then assert the
// raw text contains none of the synthetic values.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportDoctorDiagnostics } from "../src/doctor.ts";

const SYNTH = {
  token: "SYNTH-TOKEN-ExportCheck-9f3a7c2e11",
  apiKey: "sk-synthetic-ExportCheck-b41e88d2aa",
  header: "synthetic-header-value-77aa12cc",
  convo: "SYNTH-CONVO-CONTENT private conversation text",
  memory: "SYNTH-MEMORY-CONTENT personal memory entry",
  chrono: "SYNTH-CHRONOLOGY-CONTENT chronology record",
  device: "SYNTH-DEVICE-CRED device pairing secret",
};

test("PKG-BC04 — export excludes secrets + personal data (direct artifact verification)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc04-"));
  try {
    // Seed the data dir: REAL config + settings with recognizable synthetic
    // secrets, plus personal-data stores (conversations, memory, chronologies,
    // device credentials) that the export must NEVER touch.
    writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 18999, token: SYNTH.token, plugins: [] }), { mode: 0o600 });
    writeFileSync(join(dir, "settings.json"), JSON.stringify({
      providers: [{ id: "p1", name: "Synthetic", baseUrl: "http://127.0.0.1:9/v1", apiKey: SYNTH.apiKey, headers: { Authorization: "Bearer " + SYNTH.header }, models: [{ id: "m1" }] }],
      default: { providerId: "p1", modelId: "m1" },
    }), { mode: 0o600 });
    mkdirSync(join(dir, "sessions"), { recursive: true });
    writeFileSync(join(dir, "sessions", "main.json"), JSON.stringify({ messages: [{ role: "user", content: SYNTH.convo }] }));
    mkdirSync(join(dir, "memory"), { recursive: true });
    writeFileSync(join(dir, "memory", "store.json"), JSON.stringify({ entries: [SYNTH.memory] }));
    mkdirSync(join(dir, "chronologies"), { recursive: true });
    writeFileSync(join(dir, "chronologies", "c1.json"), JSON.stringify({ record: SYNTH.chrono }));
    mkdirSync(join(dir, "devices"), { recursive: true });
    writeFileSync(join(dir, "devices", "node-1.json"), JSON.stringify({ secret: SYNTH.device }));

    const exp = await exportDoctorDiagnostics({ dataDir: dir });
    // Direct artifact verification: exactly what the CLI writes to the file.
    const artifact = JSON.stringify(exp, null, 2);
    const parsed = JSON.parse(artifact);
    assert.equal(parsed.redaction, "active", "redaction banner present");
    assert.ok(Array.isArray(parsed.checks) && parsed.checks.length > 0, "doctor checks ran");
    for (const [label, value] of Object.entries(SYNTH)) {
      assert.ok(!artifact.includes(value), `exported artifact must NOT contain ${label} (${value})`);
    }
    // The secret VALUES are redacted even where the check detail could echo
    // configuration context (defensive: known-secret removal ran).
    assert.ok(!artifact.includes(SYNTH.token) && !artifact.includes(SYNTH.apiKey), "secret values absent");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);
