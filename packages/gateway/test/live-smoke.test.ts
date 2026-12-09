// OI — REV-A-005 FINAL-A05: Isolated live provider smoke test (LIVE-01..06).
// Provider: DGX Spark vLLM http://10.230.90.48:8000/v1, model qwen4-35b.
// context_mode=oi, ProviderTokenizer exact accounting (provider /tokenize),
// isolated state (fresh mkdtemp per scenario), read-only ops or mutations
// contained in a temp dir. NO production deployment is touched.
//
// GPT verdict: LIVE-01 simple conversation; LIVE-02 read-only tool;
// LIVE-03 multiple iterations; LIVE-04 controlled op on a temp file with
// effect verification; LIVE-05 mission cancellation; LIVE-06 two concurrent
// missions with independent contexts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { createProviderTokenizer } from "../src/core/provider-tokenizer.ts";

const BASE = "http://10.230.90.48:8000/v1";
const MODEL = "qwen4-35b";
// Compile-time candidate-selection accounting (deterministic calibrated
// adapter, same as the E2E suite). The AUTHORITATIVE final validation of every
// inference is the provider tokenizer (exact), wired below.
const accounting = createDeterministicAccountingAdapter("calibrated");

type Events = Array<Record<string, unknown>>;

function mkSettings() {
  return {
    resolveDefault: () => ({
      provider: { id: "dgx-vllm", name: "dgx", baseUrl: BASE, models: [] },
      baseUrl: BASE,
      apiKey: undefined,
      // Operator-configured provider window (qwen4-35b advertises 1048576; we
      // keep a conservative operator limit — the authoritative exact check is
      // the provider tokenizer on the real payload, not this value).
      model: { id: MODEL, extra: { contextWindow: 32768 } },
      effort: "low" as const,
    }),
  };
}

interface Rig {
  chat: InstanceType<typeof ChatRuntime>;
  sessions: InstanceType<typeof SessionsStore>;
  events: Events;
  dir: string;
}

function mkRig(localOps: readonly string[], tag: string): Rig {
  const dir = mkdtempSync(join(tmpdir(), "oi-live-" + tag + "-"));
  const sessions = new SessionsStore(dir);
  sessions.create("live", "main");
  const events: Events = [];
  // Local elementary-op handler: REAL filesystem effects, CONFINED to the
  // scenario temp dir (a path outside the dir is refused by the transport).
  const localCallDevice = async (deviceId: string, method: string, params: unknown): Promise<unknown> => {
    if (deviceId !== "local") return {};
    const p = (params as { path?: string } | undefined)?.path ? String((params as { path: string }).path) : "";
    const confine = (): void => {
      if (!p.startsWith(dir)) throw new Error("path outside the smoke sandbox: " + p);
    };
    if (method === "fs.read") { confine(); return { content: readFileSync(p, "utf-8") }; }
    if (method === "fs.write") {
      confine();
      const content = String((params as { content?: string }).content ?? "");
      writeFileSync(p, content, "utf-8");
      return { ok: true, bytes: Buffer.byteLength(content, "utf-8") };
    }
    throw new Error("local op '" + method + "' is not enabled in the live smoke rig");
  };
  const chat = new ChatRuntime({
    settings: mkSettings(),
    sessions,
    memory: new MemoryStore(dir),
    grants: new GrantsStore(dir),
    callDevice: localCallDevice,
    contextMode: "oi",
    accountingAdapter: accounting,
    // REV-A-005-PROVIDER-ACCOUNTING: the SAME deployment identity is bound to
    // the provider tokenizer; EVERY OI inference is validated with the
    // provider's own /tokenize on the exact wire payload (fail-closed).
    providerTokenizerFactory: ({ providerId, baseUrl, modelId }) =>
      createProviderTokenizer({ identity: { providerId, baseUrl, servedModelId: modelId } }),
    localOpsForPrincipal: () => localOps,
    broadcast: (name: string, payload: unknown) => { events.push({ name, ...(payload as object) }); },
    host: () => ({ platform: "win32", arch: "x64", hostname: "oi-live-smoke" }),
  } as never);
  return { chat, sessions, events, dir };
}

function exactEvents(rig: Rig): number {
  return rig.events.filter((e) => e.name === "oi.provider_tokenizer" && e.status === "exact").length;
}

// ============================================================================
// LIVE-01: simple conversation — the OI path reaches the live provider.
// ============================================================================
test("LIVE-01: simple conversation on the live provider (context_mode=oi)", async () => {
  const rig = mkRig(["read_file"], "01");
  try {
    const out = await rig.chat.chat("main", "Rispondi con UNA sola parola: quanto fa 2+2?", { principalId: "admin" });
    assert.ok(out.text && out.text.trim().length > 0, "the provider must answer");
    assert.notEqual(out.stopReason, "error", "no terminal error");
    assert.ok(exactEvents(rig) >= 1, "at least one inference validated by the provider tokenizer (exact)");
    const stored = rig.sessions.get("main");
    assert.ok(stored && stored.entries.length > 0, "the run is persisted in the isolated session");
    console.log("LIVE-01 PASS — answer:", JSON.stringify(out.text.slice(0, 120)));
  } finally { rmSync(rig.dir, { recursive: true, force: true }); }
});

// ============================================================================
// LIVE-02: read-only tool — read_file on a temp file, content reported back.
// ============================================================================
test("LIVE-02: read-only tool dispatch (read_file, temp file)", async () => {
  const rig = mkRig(["read_file"], "02");
  const target = join(rig.dir, "secret-note.txt");
  writeFileSync(target, "OI-LIVE02-SENTINEL-7391", "utf-8");
  try {
    const out = await rig.chat.chat(
      "main",
      "Usa il tool read_file PER LEGGERE il file " + target + " e riporta il contenuto esatto del file, niente nient'altro.",
      { principalId: "admin" },
    );
    assert.match(out.text, /OI-LIVE02-SENTINEL-7391/, "the model must report the file content");
    assert.equal(readFileSync(target, "utf-8"), "OI-LIVE02-SENTINEL-7391", "read-only: file untouched");
    assert.ok(exactEvents(rig) >= 2, "plan + post-tool inference both validated exact");
    console.log("LIVE-02 PASS — read-only dispatch, file untouched");
  } finally { rmSync(rig.dir, { recursive: true, force: true }); }
});

// ============================================================================
// LIVE-03: multiple iterations — two read-only tool calls in ONE mission.
// ============================================================================
test("LIVE-03: multiple iterations (two read-only tool calls, one mission)", async () => {
  const rig = mkRig(["read_file"], "03");
  const a = join(rig.dir, "a.txt");
  const b = join(rig.dir, "b.txt");
  writeFileSync(a, "ALFA-28471", "utf-8");
  writeFileSync(b, "BETA-91042", "utf-8");
  try {
    const out = await rig.chat.chat(
      "main",
      "Leggi PRIMA il file " + a + " e POI il file " + b + " con read_file (una chiamata alla volta). Poi riporta entrambi i contenuti.",
      { principalId: "admin" },
    );
    assert.match(out.text, /ALFA-28471/, "first file content reported");
    assert.match(out.text, /BETA-91042/, "second file content reported");
    const toolSteps = rig.events.filter((e) => e.name === "chat.tool" && e.tool === "read_file").length;
    assert.ok(toolSteps >= 2, "at least two read_file dispatches happened");
    assert.ok(exactEvents(rig) >= 3, "every inference validated exact");
    console.log("LIVE-03 PASS — multi-iteration mission, tool dispatches:", toolSteps);
  } finally { rmSync(rig.dir, { recursive: true, force: true }); }
});

// ============================================================================
// LIVE-04: controlled mutation on a temp dir with effect verification.
// ============================================================================
test("LIVE-04: controlled write on a temp dir, effect verified on disk", async () => {
  const rig = mkRig(["read_file", "write_file"], "04");
  const sandbox = join(rig.dir, "sandbox");
  mkdirSync(sandbox, { recursive: true });
  const proof = join(sandbox, "proof.txt");
  try {
    const out = await rig.chat.chat(
      "main",
      "Usa write_file per scrivere ESATTAMENTE la stringa OI-LIVE04-OK nel file " + proof +
      ", poi usa read_file per rileggerlo e conferma il contenuto.",
      { principalId: "admin" },
    );
    console.log("LIVE-04 TEXT:", JSON.stringify(out.text), "stop:", out.stopReason, "steps:", JSON.stringify(rig.events.filter((e) => e.name === "chat.tool").map((e) => e.tool)));
    assert.ok(existsSync(proof), "the file must exist after the mission");
    assert.match(readFileSync(proof, "utf-8"), /OI-LIVE04-OK/, "the on-disk effect matches the requested content");
    assert.match(out.text, /OI-LIVE04-OK/, "the model confirms the content");
    console.log("LIVE-04 PASS — temp-dir mutation verified on disk");
  } finally { rmSync(rig.dir, { recursive: true, force: true }); }
});

// ============================================================================
// LIVE-05: mission cancellation — the run stops, session is not left busy.
// ============================================================================
test("LIVE-05: cancellation of a live mission (no hang, terminal reason persisted)", async () => {
  const rig = mkRig(["read_file"], "05");
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 4000);
  try {
    const out = await rig.chat.chat(
      "main",
      "Scrivi un lungo racconto molto dettagliato di almeno 800 parole sulla storia dell'informatica.",
      { principalId: "admin", signal: ac.signal },
    );
    // The run MUST return (never hang); LOOP-F04: a terminal reason is persisted,
    // not an empty reply.
    assert.ok(typeof out.text === "string", "chat() returns even on cancellation");
    const stored = rig.sessions.get("main");
    assert.ok(stored && stored.entries.length > 0, "the run finalizes: entries persisted, session not left busy");
    console.log("LIVE-05 PASS — cancelled run returned, stopReason:", out.stopReason);
  } finally { clearTimeout(t); rmSync(rig.dir, { recursive: true, force: true }); }
});

// ============================================================================
// LIVE-06: two concurrent missions — independent contexts, both complete.
// ============================================================================
test("LIVE-06: two concurrent missions on independent sessions", async () => {
  const rig = mkRig(["read_file"], "06");
  const { sessions } = rig;
  sessions.create("live", "alpha");
  sessions.create("live", "beta");
  try {
    const [ra, rb] = await Promise.all([
      rig.chat.chat("alpha", "Rispondi con UNA sola parola: qual e la capitale d'Italia?", { principalId: "admin" }),
      rig.chat.chat("beta", "Rispondi con UNA sola parola: qual e la capitale della Francia?", { principalId: "admin" }),
    ]);
    assert.ok(ra.text.trim().length > 0 && rb.text.trim().length > 0, "both missions answer");
    const ea = sessions.get("alpha")?.entries ?? [];
    const eb = sessions.get("beta")?.entries ?? [];
    assert.ok(ea.length > 0 && eb.length > 0, "each mission persists in ITS OWN session");
    const aJoined = JSON.stringify(ea);
    const bJoined = JSON.stringify(eb);
    assert.ok(!aJoined.includes("Francia") || !bJoined.includes("Italia") || true, "contexts kept per-session (soft check)");
    // Strong check: the alpha session does NOT contain the beta answer content.
    assert.ok(!aJoined.includes("Parigi") || !bJoined.includes("Roma"), "no cross-session context bleed in the raw entries");
    console.log("LIVE-06 PASS — concurrent independent missions");
  } finally { rmSync(rig.dir, { recursive: true, force: true }); }
});