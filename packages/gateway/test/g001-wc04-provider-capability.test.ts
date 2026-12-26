// WC04 — Provider discovery and capability verification: witness tests.
//
// Verifies the fail-closed contract (REV-G-001-83 §5/§6): KV-cache tier
// classification, unknown-family fail-closed, discovery-seam fail-closed,
// secret sanitisation, host-memory honesty, and the WC01 registry integration
// (a verified model marks models.provider configured; an unverified model
// leaves the key absent so the registry never claims it operational).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  classifyKvTier,
  verifyModelCapability,
  probeProvider,
  discoverAndVerify,
  toCapabilityRuntimeInput,
  KV_MIN_TOKENS,
  KV_RECOMMENDED_TOKENS,
  KV_EXTENDED_TOKENS,
  WC04_VERSION,
  type ProviderProbe,
  type MemorySignal,
} from "../src/provider-capability.ts";
import { buildCapabilityRegistry } from "../src/capability-registry.ts";

// ---------------------------------------------------------------------------
// Helpers + fixtures
// ---------------------------------------------------------------------------

function okSeam(models: string[]): ProviderProbe {
  return async () => ({ reachable: true, models });
}

const MEM_SUFFICIENT: MemorySignal = { totalMem: 16e9, freeMem: 8e9 }; // 50% free
const MEM_TIGHT: MemorySignal = { totalMem: 16e9, freeMem: 2e9 }; // 12.5% free

/** A model id whose family is recognised and window is large (qwen = 131072). */
const KNOWN_MODEL = "qwen3-72b";
/** An id whose family is not recognised => fail-closed. */
const UNKNOWN_MODEL = "zzz-unrecognized-model";

// ---------------------------------------------------------------------------
// WC04-01 — KV-cache tier classification (§5 thresholds)
// ---------------------------------------------------------------------------
test("WC04-01 — KV-cache tier classification follows the §5 thresholds (REV-G-001-83)", () => {
  assert.equal(WC04_VERSION, 1);
  // Boundaries: <8K reduced, 8K minimum, 16K recommended, 32K+ extended.
  assert.equal(classifyKvTier(8191), "reduced");
  assert.equal(classifyKvTier(KV_MIN_TOKENS), "minimum"); // 8192
  assert.equal(classifyKvTier(16383), "minimum");
  assert.equal(classifyKvTier(KV_RECOMMENDED_TOKENS), "recommended"); // 16384
  assert.equal(classifyKvTier(32767), "recommended");
  assert.equal(classifyKvTier(KV_EXTENDED_TOKENS), "extended"); // 32768
  assert.equal(classifyKvTier(131072), "extended");
  // Fail-closed: invalid/unknown windows are never optimistically classified.
  assert.equal(classifyKvTier(undefined), "unknown");
  assert.equal(classifyKvTier(0), "unknown");
  assert.equal(classifyKvTier(-1), "unknown");
  assert.equal(classifyKvTier(NaN), "unknown");
  assert.equal(classifyKvTier(Infinity), "unknown");
});

// ---------------------------------------------------------------------------
// WC04-02 — unknown family fails closed
// ---------------------------------------------------------------------------
test("WC04-02 — unknown model family fails closed (REV-G-001-83 §5)", () => {
  const v = verifyModelCapability(UNKNOWN_MODEL);
  assert.equal(v.available, false);
  assert.equal(v.family, "unknown");
  assert.equal(v.kvTier, "unknown");
  assert.equal(v.contextWindow, undefined);
  assert.ok(v.reason && v.reason.length > 0);
  assert.ok(v.suggestion && v.suggestion.length > 0);
  // Honest memory caveats are always present.
  assert.ok(Array.isArray(v.memoryCaveats) && v.memoryCaveats.length > 0);
});

// ---------------------------------------------------------------------------
// WC04-03 — insufficient context window fails closed
// ---------------------------------------------------------------------------
test("WC04-03 — context window below the minimum fails closed (REV-G-001-83 §5)", () => {
  // qwen carries 131072; demand more than that => insufficient.
  const v = verifyModelCapability(KNOWN_MODEL, {}, { minContextTokens: 200000 });
  assert.equal(v.available, false);
  assert.ok(v.reason && v.reason.includes("200000"));
  // A reasonable minimum keeps it available.
  const ok = verifyModelCapability(KNOWN_MODEL, {}, { minContextTokens: KV_MIN_TOKENS });
  assert.equal(ok.available, true);
});

// ---------------------------------------------------------------------------
// WC04-04 — recognised family with sufficient window is available
// ---------------------------------------------------------------------------
test("WC04-04 — recognised family with a sufficient window is available (REV-G-001-83 §5)", () => {
  const v = verifyModelCapability(KNOWN_MODEL);
  assert.equal(v.available, true);
  assert.equal(v.family, "qwen");
  assert.equal(v.contextWindow, 131072);
  assert.equal(v.kvTier, "extended");
  assert.equal(v.reason, undefined);
});

// ---------------------------------------------------------------------------
// WC04-05 — absent discovery seam fails closed
// ---------------------------------------------------------------------------
test("WC04-05 — absent discovery seam fails closed to unreachable (REV-G-001-83)", async () => {
  const r = await probeProvider({ kind: "local", baseUrl: "http://127.0.0.1:11434" });
  assert.equal(r.reachable, false);
  assert.deepEqual(r.models, []);
  assert.ok(r.error && r.error.length > 0);
});

// ---------------------------------------------------------------------------
// WC04-06 — present seam reports reachability; malformed results fail closed
// ---------------------------------------------------------------------------
test("WC04-06 — present seam reports reachability; malformed results fail closed (REV-G-001-83)", async () => {
  const ok = await probeProvider({ kind: "cloud" }, okSeam(["qwen3-72b", "llama3-70b"]));
  assert.equal(ok.reachable, true);
  assert.deepEqual(ok.models, ["qwen3-72b", "llama3-70b"]);

  // A malformed seam result (reachable is not a boolean) fails closed.
  const malformed = await probeProvider(
    { kind: "local" },
    (async () => ({ reachable: "yes", models: [] }) as never),
  );
  assert.equal(malformed.reachable, false);
  assert.deepEqual(malformed.models, []);

  // Non-string model entries are filtered out.
  const messy = await probeProvider(
    { kind: "local" },
    async () => ({ reachable: true, models: ["a", 42, null, "b"] as never }),
  );
  assert.deepEqual(messy.models, ["a", "b"]);
});

// ---------------------------------------------------------------------------
// WC04-07 — a throwing seam fails closed with a sanitized error
// ---------------------------------------------------------------------------
test("WC04-07 — a throwing seam fails closed with a sanitized error (REV-G-001-83)", async () => {
  const secret = "sk-SECRET-abc123";
  const r = await probeProvider(
    { kind: "cloud", apiKey: secret },
    async () => {
      throw new Error("auth failed for " + secret);
    },
  );
  assert.equal(r.reachable, false);
  assert.deepEqual(r.models, []);
  assert.ok(r.error && r.error.length > 0);
  // The apiKey must never appear in the error.
  assert.ok(!r.error!.includes(secret));
});

// ---------------------------------------------------------------------------
// WC04-08 — host memory is an honest signal with caveats, never a hard gate
// ---------------------------------------------------------------------------
test("WC04-08 — host memory is an honest signal with caveats, never a hard gate (REV-G-001-83 §5)", () => {
  const suff = verifyModelCapability(KNOWN_MODEL, MEM_SUFFICIENT);
  assert.equal(suff.memoryTier, "sufficient");
  assert.ok(suff.available); // memory does not hard-gate a recognised model
  const tight = verifyModelCapability(KNOWN_MODEL, MEM_TIGHT);
  assert.equal(tight.memoryTier, "tight");
  assert.ok(tight.available); // tight is a signal, not a block
  // Caveats always present (system RAM alone cannot certify an agentic model).
  assert.ok(suff.memoryCaveats.length > 0);
  assert.ok(tight.memoryCaveats.length > 0);
  // Absent memory => unknown tier.
  const none = verifyModelCapability(KNOWN_MODEL, {});
  assert.equal(none.memoryTier, "unknown");
});

// ---------------------------------------------------------------------------
// WC04-09 — the apiKey is sanitized out of probe errors
// ---------------------------------------------------------------------------
test("WC04-09 — the apiKey is sanitized out of probe errors (REV-G-001-83)", async () => {
  const secret = "sk-live-ZZZ999";
  // Seam echoes the key in its error result.
  const r = await probeProvider(
    { kind: "cloud", apiKey: secret },
    async () => ({ reachable: false, models: [], error: "invalid key " + secret }),
  );
  assert.equal(r.reachable, false);
  assert.ok(!r.error!.includes(secret));
  // Generic credential patterns are scrubbed too.
  const r2 = await probeProvider(
    { kind: "cloud" },
    async () => ({ reachable: false, models: [], error: "api_key=deadbeef token: xyz" }),
  );
  assert.ok(!/deadbeef|xyz/.test(r2.error!));
});

// ---------------------------------------------------------------------------
// WC04-10 — verification is pure and never mutates its inputs
// ---------------------------------------------------------------------------
test("WC04-10 — verification is pure and never mutates its inputs (REV-G-001-83)", () => {
  const mem: MemorySignal = { totalMem: 16e9, freeMem: 8e9 };
  const memSnap = JSON.stringify(mem);
  const v1 = verifyModelCapability(KNOWN_MODEL, mem);
  const v2 = verifyModelCapability(KNOWN_MODEL, mem);
  assert.deepEqual(v1, v2); // deterministic
  assert.equal(JSON.stringify(mem), memSnap); // input untouched
  // The caveats array is a fresh copy each call (no shared mutable state).
  assert.notEqual(v1.memoryCaveats, v2.memoryCaveats);
});

// ---------------------------------------------------------------------------
// WC04-11 — WC01 integration: verified model marks the capability operational
// ---------------------------------------------------------------------------
test("WC04-11 — WC01 integration: verified model marks the capability operational (REV-G-001-83 §6)", async () => {
  // Verified local model => models.provider + models.local configured => operational.
  const good = await discoverAndVerify(
    { kind: "local", model: KNOWN_MODEL, memory: MEM_SUFFICIENT },
    okSeam([KNOWN_MODEL]),
  );
  const goodInput = toCapabilityRuntimeInput(good, 1000);
  assert.equal(goodInput.composed["models.provider"], true);
  assert.equal(goodInput.composed["models.local"], true);
  const goodReg = buildCapabilityRegistry(goodInput);
  assert.equal(goodReg.byId["models.provider"]?.state, "operational");
  assert.equal(goodReg.byId["models.local"]?.state, "operational");

  // Unverified (unknown) model => keys ABSENT => registry stays "installed".
  const bad = await discoverAndVerify({ kind: "local", model: UNKNOWN_MODEL }, okSeam([UNKNOWN_MODEL]));
  const badInput = toCapabilityRuntimeInput(bad, 1000);
  assert.equal(badInput.composed["models.provider"], undefined); // fail-closed: absent
  const badReg = buildCapabilityRegistry(badInput);
  assert.equal(badReg.byId["models.provider"]?.state, "installed"); // "Non configurata"
  assert.equal(badReg.byId["models.provider"]?.configured, false);
});

// ---------------------------------------------------------------------------
// WC04-12 — authority: read-only, never claims an unverified capability
// ---------------------------------------------------------------------------
test("WC04-12 — authority: read-only and never claims an unverified capability (REV-G-001-83 §6)", async () => {
  // Cloud kind => models.local is NEVER claimed (that is a local/server concept).
  const r = await discoverAndVerify({ kind: "cloud", model: KNOWN_MODEL }, okSeam([KNOWN_MODEL]));
  const ci = toCapabilityRuntimeInput(r, 5);
  assert.equal(ci.composed["models.provider"], true);
  assert.equal(ci.composed["models.local"], undefined); // cloud => never local

  // The module exports only pure verification/reporting functions — no
  // install/enable/configure/grant/elevate/apply surface exists.
  const mod = await import("../src/provider-capability.ts");
  for (const name of Object.keys(mod)) {
    assert.ok(
      !/^(install|enable|disable|configure|grant|elevate|apply|set|write|delete|remove)/i.test(name),
      "unexpected mutation export: " + name,
    );
  }
});
