/**
 * G001-P16-A (REV-G-001-55) — CONTROLLED GATEWAY WIRING of the governed
 * conversation-scoped path. The P14 + P15-A/B primitives are integrated
 * into the gateway through an EXPLICIT, REVERSIBLE, DEFAULT-DISABLED
 * configuration gate (GatewayConfig.p16GovernedConversationScoping).
 *
 * THE GATE (production diff, additive + reversible + opt-in):
 *  - The gate is READ at EXACTLY ONE place: Gateway.#resolveGoverned-
 *    PrincipalContext — the single resolution point BOTH the chat.send
 *    governed RPC pre-resolution AND the SHARED governed composition
 *    (#runGovernedConversationalTurn) ride. GATE ABSENT (the default)
 *    => ensurePrincipalContext is called WITHOUT scope EXACTLY as the
 *    pre-P16-A composition (BYTE-IDENTICAL baseline: no scope derived,
 *    no new refusal path reachable). GATE PRESENT (enabled:true) =>
 *    conversation-scoped resolution from the HOST-VERIFIED binding.
 *  - THE MANDATORY RESERVATION (REV-G-001-54 §3): the requested principal
 *    MUST coincide with derivePrincipal(binding) OR an explicitly
 *    authorized association (the FROZEN PrincipalAssociation vocabulary)
 *    must exist. A principal that is merely runtime-resolvable is NOT
 *    proof of belonging to the current sender. Mismatch => REFUSAL (fail
 *    closed) with ZERO session creation and ZERO store mutation (the
 *    refusal happens BEFORE any context resolution).
 *  - Conversation-kind consistency: an existing scoped record of the
 *    principal with a DIFFERENT conversation kind (private vs group)
 *    REFUSES the turn — no private/group cross-contamination.
 *  - Session resolution REUSES the P15-B scoped resolver (the derived
 *    scope governs; a revoked scope is TERMINAL — never silently
 *    re-bound). NO second IAM / execution kernel / cognitive runtime /
 *    message broker is built; the frozen contracts A–F, AUTH-06 and
 *    E001 are UNCHANGED.
 *
 * THE WITNESS (7 tests — A-W00..A-W06; the verdict-named cases (REV-G-001-55) VERBATIM
 * + the seam cases), driven through the REAL Gateway over the REAL
 * authenticated chat.send governed RPC (the E-BC03 central-witness rig
 * pattern; the ONLY double is the NAMED provider HTTP double):
 *  A-W00 config ABSENT => the per-principal baseline is byte-identical
 *       (the unscoped session is used; NO scoped record exists; the
 *       structural grep rows pin the gated call sites).
 *  A-W01 Alice's authenticated binding with a requested principal of
 *       Manu => REFUSAL (principal != derivePrincipal(binding)); ZERO
 *       session creation, ZERO store mutation; the provider NEVER sees
 *       the message.
 *  A-W02 the explicitly authorized association admits the turn and the
 *       CONVERSATION-SCOPED session is derived (the association branch
 *       of the reservation).
 *  A-W03 a group binding with a pre-existing private session => REFUSAL
 *       (no private/group cross-contamination); ZERO session creation,
 *       ZERO store mutation; the provider NEVER sees the group message.
 *  A-W04 a revoked binding with a new-session request => TERMINAL
 *       refusal (never silently re-bound); the revoked record is
 *       RETAINED; ZERO new session, ZERO new mutation.
 *  A-W05 config PRESENT + a valid host-verified binding => the
 *       conversation-scoped session is DERIVED: the same perimeter =>
 *       the SAME session id; a different perimeter => a DIFFERENT
 *       session id (presence control: every message reaches the
 *       provider).
 *  A-W06 config PRESENT but binding/scope unresolvable => REFUSAL (NO
 *       governed turn without its protections): the absent binding
 *       source, the unresolvable binding and the invalid perimeter ALL
 *       refuse; enabled!==true keeps the gate INERT (baseline).
 *
 * SEEDING DISCIPLINE: nothing is seeded via synthetic success — the
 * provider double emits the scripted answer ONLY for requests that
 * ACTUALLY arrive; every absence assertion is backed by a presence
 * control (the admitted turns provably reach the provider). One mkdtemp
 * data dir + ONE dynamic OS-assigned port per scenario.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { deriveConversationScopeKey } from "../src/ordis-integration.ts";
import { derivePrincipal, type ChannelBinding } from "../src/core/channel-authority-p14.ts";

// ===========================================================================
// CONFIRMED FIXTURES (the P15-B pattern). BIND_PRIV / BIND_PRIV2 / BIND_GRP
// carry the IDENTICAL channel/account/sender — derivePrincipal is EQUAL for
// all three, so every separation / refusal proved below is
// CONVERSATION-scoped, never principal-scoped.
// ===========================================================================

const TOKEN = "p16a-token";
const CH = "whatsapp";
const BIND_PRIV = { channel: CH, account: "acct-manu", conversation: "priv-1", isGroup: false, sender: "manu-wa" };
const BIND_PRIV2 = { channel: CH, account: "acct-manu", conversation: "priv-2", isGroup: false, sender: "manu-wa" };
const BIND_GRP = { channel: CH, account: "acct-manu", conversation: "grp-1", isGroup: true, sender: "manu-wa" };
const DERIVED = derivePrincipal(BIND_PRIV);
// The FROZEN association vocabulary: the runtime-authenticated host principal
// ("admin" — the real auth context of the token) explicitly associated with
// the channel-derived principal. THIS is the ONLY path by which the requested
// principal may differ from derivePrincipal(binding).
const ASSOC = [{ principal: "admin", associated: [DERIVED] }];

/** The derived scope key of a binding (the derivation must succeed for the
 *  confirmed fixtures — a failure here is a fixture error). */
function keyOf(binding: unknown): string {
  const r = deriveConversationScopeKey(binding as ChannelBinding);
  if (!r.ok) throw new Error("fixture derivation refused: " + r.reason);
  return r.value;
}

// ===========================================================================
// The provider HTTP double (DISCLOSED: transport-level double ONLY — the
// SAME pattern the E-BC03 central witness uses). It records the RAW request
// body of EVERY inference (the witness evidence: a refused turn NEVER
// reaches it) and answers with a deterministic scripted reply.
// ===========================================================================

function controlledProviderHttp(): Promise<{ url: string; close: () => void; requests: Array<{ body: string }> }> {
  const requests: Array<{ body: string }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "p16a-model", max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        if (/\/v1\/chat\/completions\/?$/.test(urlPath)) {
          requests.push({ body });
          const stream = /"stream"\s*:\s*true/.test(body);
          const content = "P16-ANSWER";
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n");
          res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

/** Seed the persisted gateway files (the E-BC03 pattern): the provider
 *  seed points the REAL chat stack at the controlled transport double. */
function seedGatewayFiles(dir: string, providerUrl: string): void {
  const settings = {
    providers: [{
      id: "p16aprov",
      name: "p16aprov",
      baseUrl: providerUrl,
      models: [{ id: "p16a-model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "p16aprov", modelId: "p16a-model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

// ===========================================================================
// The authenticated HTTP RPC helper (the REAL authenticated surface; the
// SAME pattern the existing central witnesses use). The token-authenticated
// caller IS the runtime-authenticated host principal "admin".
// ===========================================================================

async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN };
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; error?: string };
      return { ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
    } catch (err) {
      lastErr = err;
      const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? "";
      if (code !== "ECONNRESET" && code !== "ECONNREFUSED" && code !== "EPIPE") throw err;
    }
  }
  throw lastErr;
}

/** The ZERO-mutation snapshot: the SESSION store (the sessions dir file
 *  set) + the principal-context BINDING store file (the SAME atomic file
 *  the P15-B scoped records live in — the doubled ordis/ordis/ layout). */
function storeSnapshot(dir: string): { sessionFiles: string; binding: string | null } {
  const sessionsDir = join(dir, "sessions");
  const files = existsSync(sessionsDir) ? readdirSync(sessionsDir).filter((f) => f.endsWith(".json")).sort() : [];
  const bindingFile = join(dir, "ordis", "ordis", "principal-context-bindings.json");
  const binding = existsSync(bindingFile) ? readFileSync(bindingFile, "utf-8") : null;
  return { sessionFiles: files.join("\n"), binding };
}

/** The STABILIZED snapshot: the gateway's OWN housekeeping creates its
 *  sessions (e.g. "alerts") asynchronously right after start — the
 *  snapshot is taken only AFTER the sessions dir listing is STABLE across
 *  two consecutive polls (bounded), so the before/after comparison proves
 *  the refusal's ZERO mutation and NEVER trips on the gateway's own
 *  startup housekeeping. */
async function stableStoreSnapshot(dir: string, timeoutMs = 15000): Promise<{ sessionFiles: string; binding: string | null }> {
  const t0 = Date.now();
  let prev = "";
  for (;;) {
    const cur = storeSnapshot(dir).sessionFiles;
    if (prev !== "" && cur === prev) return storeSnapshot(dir);
    prev = cur;
    if (Date.now() - t0 >= timeoutMs) return storeSnapshot(dir);
    await new Promise((r) => setTimeout(r, 50));
  }
}

type Harness = {
  gw: Gateway;
  dir: string;
  port: number;
  provider: { url: string; close: () => void; requests: Array<{ body: string }> };
};

/** The REAL Gateway rig (the E-BC03 central-witness pattern): the REAL
 *  composition + the REAL ChatRuntime + the REAL stores; the ONLY double
 *  is the NAMED provider HTTP double above. DYNAMIC port (config port 0;
 *  the OS-assigned port is read back — no fixed-port collision). */
async function rig(prefix: string, gate: unknown, fn: (h: Harness) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16a-" + prefix + "-"));
  const provider = await controlledProviderHttp();
  seedGatewayFiles(dir, provider.url);
  const gw = new Gateway({
    port: 0,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: TOKEN,
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16-a-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    ...(gate !== undefined ? { p16GovernedConversationScoping: gate as Record<string, unknown> } : {}),
  }, dir);
  gw.registry.register({
    id: "local",
    name: "p16a-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: () => ({ ok: true, output: "controlled-local-effect" }),
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  const port = gw.boundPort;
  try {
    // The REAL identity bootstrap (the SAME authenticated RPC the E-BC03
    // rig uses) — the binding stores require the assistant identity.
    const boot = await rpc(port, "ordis.bootstrap");
    assert.equal(boot.ok, true, "the REAL authenticated bootstrap RPC succeeds");
    await fn({ gw, dir, port, provider });
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** ONE governed chat.send turn on the REAL authenticated surface. */
async function sendGoverned(port: number, message: string): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return rpc(port, "chat.send", { message, governed: true });
}

/** The gate PRESENT helper (enabled:true + the optional binding source +
 *  the FROZEN associations). */
function gatePresent(bindingFor?: (req: { principalId: string; bindingChannelId?: string; channelKind?: string }) => ChannelBinding | undefined, associations: unknown = ASSOC): Record<string, unknown> {
  return {
    enabled: true,
    ...(bindingFor ? { bindingFor } : {}),
    associations,
  };
}

// ===========================================================================
// A-W00 — CONFIG ABSENT (the default): the per-principal baseline is
// BYTE-IDENTICAL (the unscoped ensurePrincipalContext path; NO scope
// derived; NO scoped record; the structural grep rows pin the gated
// call sites).
// ===========================================================================

test("P16A-A-W00: config ABSENT (the default) — the governed turn rides the BYTE-IDENTICAL per-principal baseline (the unscoped session; NO scoped record; the gate-absent call site is the unscoped ensurePrincipalContext)", async () => {
  await rig("w00-", undefined, async (h) => {
    const res = await sendGoverned(h.port, "P16A-BASE-1");
    assert.equal(res.ok, true, "the governed turn SUCCEEDS on the baseline (the gate is ABSENT)");
    // Presence control: the message ACTUALLY reached the provider.
    assert.ok(h.provider.requests.some((r) => r.body.includes("P16A-BASE-1")), "the baseline turn reached the REAL provider (no vacuity)");
    const ordis = h.gw.ordis;
    assert.ok(ordis, "the REAL OrdisIntegration is constructed");
    // The unscoped per-principal record is the ONE record: NO scoped record
    // exists (no scope key was derived).
    const legacy = ordis.principalBindings.getBinding("admin");
    assert.ok(legacy, "the per-principal (legacy) binding record EXISTS (the baseline path ran)");
    assert.equal(ordis.principalBindings.listScopedBindings().length, 0, "NO scoped record exists — the gate ABSENT derived NO scope");
    const scoped = ordis.principalBindings.getScopedBinding("admin", keyOf(BIND_PRIV));
    assert.equal(scoped, null, "the scoped lookup is empty (the baseline never touched the scoped map)");
    // The baseline session IS the per-principal core-context session.
    const baseline = ordis.ensurePrincipalContext("admin");
    assert.ok(baseline.ok, "the unscoped baseline resolution succeeds");
    if (baseline.ok) {
      assert.equal(baseline.value.coreContextSessionId, legacy.coreContextSessionId, "the turn used the per-principal session (idempotent baseline)");
    }
    // STRUCTURAL grep rows (the production-grep evidence, asserted from
    // the ACTUAL source file): the gate-absent branch IS the unscoped
    // call, and BOTH governed call sites ride the gated resolver.
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "gateway.ts"), "utf-8");
    assert.ok(src.includes("if (!gate) return ordis.ensurePrincipalContext(principalId);"), "the gate-ABSENT branch calls ensurePrincipalContext WITHOUT scope (byte-identical baseline)");
    assert.ok(src.includes("#resolveGovernedPrincipalContext(principalId, input.channelAuthority)"), "the SHARED governed composition rides the gated resolver");
    assert.ok(src.includes("#resolveGovernedPrincipalContext(hostPrincipal)"), "the chat.send governed pre-resolution rides the gated resolver");
  });
});

// ===========================================================================
// A-W01 — THE MANDATORY RESERVATION (the verdict case VERBATIM): Alice's
// authenticated binding with a requested principal of Manu => REFUSAL
// (principal != derivePrincipal(binding)); ZERO session creation, ZERO
// store mutation; the provider NEVER sees the message.
// ===========================================================================

test("P16A-A-W01: the requested principal does NOT coincide with derivePrincipal(binding) and NO association exists => REFUSAL with ZERO session creation and ZERO store mutation (fail closed; the provider NEVER sees the message)", async () => {
  await rig("w01-", gatePresent(() => BIND_PRIV as ChannelBinding, []), async (h) => {
    const before = await stableStoreSnapshot(h.dir);
    const res = await sendGoverned(h.port, "P16A-MISMATCH-1");
    assert.equal(res.ok, false, "the turn is REFUSED (fail closed)");
    assert.match(String(res.error ?? ""), /P16-A/, "the refusal is the P16-A reservation refusal");
    assert.match(String(res.error ?? ""), /does NOT coincide/, "the refusal names the principal/binding mismatch");
    assert.match(String(res.error ?? ""), /ZERO session creation, ZERO store mutation/, "the refusal states the zero-mutation guarantee");
    // The provider NEVER saw the refused message (the refusal is BEFORE
    // cognitive acquisition).
    assert.ok(!h.provider.requests.some((r) => r.body.includes("P16A-MISMATCH-1")), "the provider NEVER saw the refused message");
    // ZERO session creation + ZERO store mutation (the session store +
    // the binding store are UNCHANGED, byte-for-byte).
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation (the session store is unchanged)");
    assert.equal(after.binding, before.binding, "ZERO store mutation (the binding store is unchanged)");
    // And NO binding record was created for the mismatched principal.
    assert.equal(h.gw.ordis!.principalBindings.getBinding("admin"), null, "no per-principal record was created");
    assert.equal(h.gw.ordis!.principalBindings.listScopedBindings().length, 0, "no scoped record was created");
  });
});

// ===========================================================================
// A-W02 — the explicitly authorized association ADMITS the turn and the
// CONVERSATION-SCOPED session is DERIVED (the association branch of the
// reservation — the ONLY path by which the requested principal may differ
// from derivePrincipal(binding)).
// ===========================================================================

test("P16A-A-W02: the explicitly authorized association admits the governed turn and the CONVERSATION-SCOPED session is derived (the derived scope key governs the record)", async () => {
  await rig("w02-", gatePresent(() => BIND_PRIV as ChannelBinding), async (h) => {
    const res = await sendGoverned(h.port, "P16A-ASSOC-1");
    assert.equal(res.ok, true, "the turn SUCCEEDS through the authorized association");
    assert.equal((res.result as { text?: string } | undefined)?.text, "P16-ANSWER", "the reply is the model's REAL answer");
    assert.ok(h.provider.requests.some((r) => r.body.includes("P16A-ASSOC-1")), "the admitted turn reached the REAL provider (presence control)");
    const ordis = h.gw.ordis!;
    const rec = ordis.principalBindings.getScopedBinding("admin", keyOf(BIND_PRIV));
    assert.ok(rec, "the CONVERSATION-SCOPED record exists (the derived scope key governs)");
    assert.ok(rec!.coreContextSessionId.length > 0, "the derived session id is non-empty");
    assert.ok(existsSync(join(h.dir, "sessions", rec!.coreContextSessionId + ".json")), "the derived session EXISTS in the session store");
  });
});

// ===========================================================================
// A-W03 — THE DIRECTIVE CASE: a group binding with a pre-existing private
// session => REFUSAL (no private/group cross-contamination). ZERO session
// creation, ZERO store mutation; the provider NEVER sees the group
// message.
// ===========================================================================

test("P16A-A-W03: a group binding with a pre-existing private session => REFUSAL (no private/group cross-contamination); ZERO session creation, ZERO store mutation", async () => {
  const holder: { binding: ChannelBinding } = { binding: BIND_PRIV as ChannelBinding };
  await rig("w03-", gatePresent(() => holder.binding), async (h) => {
    // ---- (1) the private perimeter establishes the private scoped session.
    const resPriv = await sendGoverned(h.port, "P16A-PRIV-1");
    assert.equal(resPriv.ok, true, "the private turn SUCCEEDS (the presence control: the scoped derivation WORKS)");
    assert.ok(h.gw.ordis!.principalBindings.getScopedBinding("admin", keyOf(BIND_PRIV)), "the private scoped record exists");
    const before = await stableStoreSnapshot(h.dir);
    // ---- (2) the GROUP binding arrives while the private session exists.
    // The reservation PASSES (the group binding derives the SAME principal
    // — identical channel/account/sender — and the association covers the
    // requested principal), so the refusal PROVES the kind-consistency
    // rule: no private/group cross-contamination.
    holder.binding = BIND_GRP as ChannelBinding;
    const resGrp = await sendGoverned(h.port, "P16A-GRP-1");
    assert.equal(resGrp.ok, false, "the group turn is REFUSED (fail closed)");
    assert.match(String(resGrp.error ?? ""), /kind/, "the refusal names the conversation-kind inconsistency");
    assert.ok(!h.provider.requests.some((r) => r.body.includes("P16A-GRP-1")), "the provider NEVER saw the group message");
    // ZERO session creation + ZERO store mutation (the private record and
    // the session store are UNCHANGED, byte-for-byte).
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation (no group session was created)");
    assert.equal(after.binding, before.binding, "ZERO store mutation (the private scoped record is untouched)");
  });
});

// ===========================================================================
// A-W04 — a revoked binding with a new-session request => TERMINAL refusal
// (never silently re-bound); the revoked record is RETAINED; ZERO new
// session, ZERO new mutation.
// ===========================================================================

test("P16A-A-W04: a revoked binding with a new-session request => TERMINAL refusal (never silently re-bound); the revoked record is RETAINED; ZERO new session, ZERO new mutation", async () => {
  await rig("w04-", gatePresent(() => BIND_PRIV as ChannelBinding), async (h) => {
    const ordis = h.gw.ordis!;
    const key = keyOf(BIND_PRIV);
    // ---- (1) the legitimate scoped derivation (the presence control).
    const res1 = await sendGoverned(h.port, "P16A-REV-1");
    assert.equal(res1.ok, true, "the first governed turn SUCCEEDS (the scoped derivation WORKS)");
    assert.ok(ordis.principalBindings.getScopedBinding("admin", key), "the scoped record exists");
    // ---- (2) the HOST revokes the scoped binding (durable record).
    const rev = ordis.principalBindings.revokeScoped("admin", key, { revokedBy: "p16-a-host" });
    assert.ok(rev.ok, "the host revocation succeeds");
    const afterRevocation = await stableStoreSnapshot(h.dir);
    // ---- (3) a NEW-session request under the revoked binding => TERMINAL.
    const res2 = await sendGoverned(h.port, "P16A-REV-2");
    assert.equal(res2.ok, false, "the revoked-scope turn is REFUSED (TERMINAL)");
    assert.match(String(res2.error ?? ""), /REVOKED/, "the refusal names the TERMINAL revocation");
    assert.ok(!h.provider.requests.some((r) => r.body.includes("P16A-REV-2")), "the provider NEVER saw the refused message");
    // ZERO new session + ZERO new mutation; the revoked record is RETAINED
    // (revocation is not deletion; never silently re-bound).
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, afterRevocation.sessionFiles, "ZERO new session after the revocation");
    assert.equal(after.binding, afterRevocation.binding, "ZERO store mutation after the revocation (the record is RETAINED)");
    const retained = ordis.principalBindings.getScopedBinding("admin", key);
    assert.ok(retained !== null, "the revoked record is RETAINED in the store");
    assert.ok(retained!.revocation !== undefined, "the revocation is DURABLY represented (revokedAt + revokedBy)");
    // A re-binding attempt is refused (the scope stays TERMINAL).
    const reEnsure = ordis.ensurePrincipalContext("admin", { binding: BIND_PRIV as ChannelBinding });
    assert.equal(reEnsure.ok, false, "re-binding the revoked scope is REFUSED (TERMINAL; never silently re-bound)");
  });
});

// ===========================================================================
// A-W05 — config PRESENT + a valid host-verified binding => the
// conversation-scoped session is DERIVED: the same perimeter => the SAME
// session id; a different perimeter => a DIFFERENT session id.
// ===========================================================================

test("P16A-A-W05: config PRESENT + a valid host-verified binding — the same perimeter resolves the SAME session id; a different perimeter resolves a DIFFERENT session id (presence control: every message reaches the provider)", async () => {
  const holder: { binding: ChannelBinding } = { binding: BIND_PRIV as ChannelBinding };
  await rig("w05-", gatePresent(() => holder.binding), async (h) => {
    const ordis = h.gw.ordis!;
    // ---- turn 1: perimeter PRIV-1.
    const r1 = await sendGoverned(h.port, "P16A-PERIM-1");
    assert.equal(r1.ok, true, "turn 1 succeeds");
    const s1 = ordis.principalBindings.getScopedBinding("admin", keyOf(BIND_PRIV))?.coreContextSessionId;
    assert.ok(s1, "the PRIV-1 scoped session was derived");
    // ---- turn 2: the SAME perimeter => the SAME session id (continuity).
    const r2 = await sendGoverned(h.port, "P16A-PERIM-2");
    assert.equal(r2.ok, true, "turn 2 succeeds");
    const s1b = ordis.principalBindings.getScopedBinding("admin", keyOf(BIND_PRIV))?.coreContextSessionId;
    assert.equal(s1b, s1, "the SAME perimeter resolves the SAME session id (restart-stable derivation)");
    // ---- turn 3: a DIFFERENT perimeter => a DIFFERENT session id.
    holder.binding = BIND_PRIV2 as ChannelBinding;
    const r3 = await sendGoverned(h.port, "P16A-PERIM-3");
    assert.equal(r3.ok, true, "turn 3 succeeds");
    const s2 = ordis.principalBindings.getScopedBinding("admin", keyOf(BIND_PRIV2))?.coreContextSessionId;
    assert.ok(s2, "the PRIV-2 scoped session was derived");
    assert.notEqual(s2, s1, "a DIFFERENT perimeter resolves a DIFFERENT session id");
    // Presence control: EVERY message reached the provider (no vacuity).
    for (const marker of ["P16A-PERIM-1", "P16A-PERIM-2", "P16A-PERIM-3"]) {
      assert.ok(h.provider.requests.some((r) => r.body.includes(marker)), "the message " + marker + " reached the REAL provider");
    }
  });
});

// ===========================================================================
// A-W06 — config PRESENT but binding/scope unresolvable => REFUSAL (NO
// governed turn without its protections): the absent binding source, the
// unresolvable binding and the invalid perimeter ALL refuse; and
// enabled!==true keeps the gate INERT (the baseline stands).
// ===========================================================================

test("P16A-A-W06: config PRESENT but binding/scope unresolvable => REFUSAL (the absent source, the unresolvable binding and the invalid perimeter ALL refuse with ZERO mutation); enabled!==true keeps the gate INERT", async () => {
  // ---- (a) the gate ENABLED but the binding source ABSENT => REFUSE.
  await rig("w06a-", gatePresent(undefined), async (h) => {
    const before = await stableStoreSnapshot(h.dir);
    const res = await sendGoverned(h.port, "P16A-NOSRC-1");
    assert.equal(res.ok, false, "the turn REFUSES (no governed turn without its protections)");
    assert.match(String(res.error ?? ""), /NO host-verified binding source/, "the refusal names the absent binding source");
    assert.ok(!h.provider.requests.some((r) => r.body.includes("P16A-NOSRC-1")), "the provider NEVER saw the refused message");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
  });
  // ---- (b) the binding source returns NOTHING (unresolvable) => REFUSE.
  await rig("w06b-", gatePresent(() => undefined), async (h) => {
    const before = await stableStoreSnapshot(h.dir);
    const res = await sendGoverned(h.port, "P16A-NORESV-1");
    assert.equal(res.ok, false, "the turn REFUSES (the binding is unresolvable)");
    assert.match(String(res.error ?? ""), /UNRESOLVABLE/, "the refusal names the unresolvable binding");
    assert.ok(!h.provider.requests.some((r) => r.body.includes("P16A-NORESV-1")), "the provider NEVER saw the refused message");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
  });
  // ---- (c) an INVALID perimeter (the scope derivation refuses) => REFUSE.
  await rig("w06c-", gatePresent(() => ({ ...BIND_PRIV, conversation: "" }) as ChannelBinding), async (h) => {
    const before = await stableStoreSnapshot(h.dir);
    const res = await sendGoverned(h.port, "P16A-BADSCOPE-1");
    assert.equal(res.ok, false, "the turn REFUSES (the invalid perimeter)");
    assert.match(String(res.error ?? ""), /P15-B/, "the refusal carries the P15-B scope-derivation refusal (the frozen derivation is REUSED)");
    assert.ok(!h.provider.requests.some((r) => r.body.includes("P16A-BADSCOPE-1")), "the provider NEVER saw the refused message");
    const after = await stableStoreSnapshot(h.dir);
    assert.equal(after.sessionFiles, before.sessionFiles, "ZERO session creation");
    assert.equal(after.binding, before.binding, "ZERO store mutation");
  });
  // ---- (d) enabled!==true => the gate is INERT (the baseline stands;
  // the scoped path is NEVER partially activated).
  await rig("w06d-", { enabled: false, bindingFor: () => BIND_PRIV as ChannelBinding, associations: ASSOC }, async (h) => {
    const res = await sendGoverned(h.port, "P16A-INERT-1");
    assert.equal(res.ok, true, "the turn SUCCEEDS on the baseline (the gate is INERT — enabled!==true NEVER activates the scoped path)");
    assert.ok(h.provider.requests.some((r) => r.body.includes("P16A-INERT-1")), "the baseline turn reached the REAL provider (presence control)");
    const ordis = h.gw.ordis!;
    assert.equal(ordis.principalBindings.listScopedBindings().length, 0, "NO scoped record exists (the INERT gate derived NO scope)");
    assert.ok(ordis.principalBindings.getBinding("admin"), "the per-principal baseline record EXISTS");
  });
});
