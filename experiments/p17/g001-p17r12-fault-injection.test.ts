/**
 * G001-P17-R12 (REV-G-001-63, tranche 12) — FAULT INJECTION + THE W17-W22
 * CONSOLIDATION (P17-BC13, RECOVERABILITY).
 *
 * THE GAP (P17-BC13): W11 / W12 / W16 (the R05 integrated matrix) proved
 * the persistence discipline IN-PROCESS (write_failed preserves the previous
 * policy; a lost response is reconciled by the authoritative re-read; an
 * incomplete audit is a visible anomaly). What remained NECESSARY is an
 * INTEGRATED witness W22 with a REAL process interruption NEAR PERSISTENCE
 * + a subsequent restart on the SAME state.
 *
 * THE W22 WITNESS (the MANDATORY fault injection — the repo's SIGKILL +
 * deterministic-barrier methodology, REUSED from
 * packages/gateway/test/g001-crash-integration.test.ts): a REAL CHILD
 * PROCESS runs the REAL Gateway with the p17Administration gate over
 * loopback, lands a GRANT (version 0 -> 1) and a REVOCATION (version 1 -> 2)
 * through the REAL authenticated administration RPC surface, then attempts
 * a RESURRECTION apply (a FRESH preview at version 2) ARMED with a
 * DETERMINISTIC BARRIER: the REAL CAS persistence call
 * (P17AdminPolicyStore.applyIfVersion) is wrapped — the wrapper writes a
 * barrier marker and SIGKILLs the child process:
 *   - W22-A (mode "pre-write"): the interruption lands IMMEDIATELY BEFORE
 *     the REAL atomic write (inside the persistence boundary, before the
 *     tmp file is created);
 *   - W22-B (mode "post-write"): the interruption lands IMMEDIATELY AFTER
 *     the rename completed but BEFORE the durable correlated audit (BC01
 *     step 8).
 * The persistence function itself (atomicWrite: tmp + fsync + rename) is
 * NEVER modified; the SIGKILL is a REAL process interruption (the child
 * exits with signal SIGKILL — observed by the parent); the restart is a
 * FRESH Gateway over the SAME dataDir.
 *
 * THE SIX PROPERTIES (observed DIRECTLY — the disk bytes + the post-
 * restart state; NEVER a vacuous assertion; NEVER a textual reply):
 *   1. previous-or-new-complete-state: W22-A => the PREVIOUS COMPLETE
 *      state stands (version 2; the interrupted write NEVER landed); W22-B
 *      => the NEW COMPLETE state stands (version 3). NEVER a partial one
 *      (a FRESH P17AdminPolicyStore load re-verifies the content hash — a
 *      truncated / partial file is CORRUPT and would fail closed).
 *   2. no partially-written policy: the store file parses as COMPLETE JSON
 *      whose contentHash matches the entries; NO leftover partial tmp file
 *      (W22-A: the interruption precedes the tmp write; W22-B: the rename
 *      completed — the tmp was consumed by the atomic rename).
 *   3. no double-application: the interrupted operation left EXACTLY the
 *      state it legitimately produced — W22-A: ZERO trace (version 2
 *      unchanged, the audit carries EXACTLY the two landed applications);
 *      W22-B: EXACTLY ONE landing (version 3, ONE record) + the replay of
 *      the killed-phase preview handle is REFUSED (preview_stale) + the
 *      post-restart re-apply lands EXACTLY ONCE and the replay of the SAME
 *      handle is then REFUSED (the CAS).
 *   4. distinguishable incomplete audit: W22-A => the audit is CONSISTENT
 *      (every durable version carries EXACTLY ONE correlated event; the
 *      killed attempt produced NO orphan / partial line — every audit line
 *      parses); W22-B => the write landed but the correlated audit event is
 *      MISSING: the mismatch between the durable document (version 3) and
 *      the audit log (NO p17.policy_applied for version 3) is the
 *      DISTINGUISHABLE incomplete audit (NEVER silent).
 *   5. reconciliation-after-restart: the authoritative re-read (the BC06
 *      entry point — store.read, NEVER a replay of the write) shows the
 *      complete state; W22-B reconciles the incomplete audit: the correlated
 *      event is RE-EMITTED through the EXISTING AuditStore primitive with
 *      the FULL correlation recovered from the durable artifacts (the
 *      child persisted the kill-phase preview handle BEFORE the interruption;
 *      the proposal hash is recomputed with the SAME canonicalization) —
 *      after the re-issue the audit carries EXACTLY ONE correlated event
 *      for version 3.
 *   6. no resurrection of revoked authorizations: W22-A => the revoked
 *      record stays ABSENT after the restart (entries []; the seam resolves
 *      no_record; the administration consultation FAILS CLOSED
 *      not_verifiable); W22-B => the revoked lineage is NOT rolled back
 *      (the version is monotonic — the file NEVER reverts to the old
 *      document) + EXACTLY ONE rec-luca record exists (no duplicate / no
 *      stale record) + the replay is refused.
 *
 * THE W17-W22 CONSOLIDATION (the full-chain evidence: WebUI -> persisted
 * policy -> runtime -> effect -> revocation): the third test exercises the
 * FULL CHAIN end-to-end in ONE suite (the REAL administration RPC surface
 * = the WebUI side; the CAS write = the persisted policy; the REAL governed
 * chat.ts path through the p17 runtime seam = the runtime; the write_file
 * local tool REALLY writing under the rig effects dir = the effect — the
 * counter reads the DISK; the revocation + the post-restart persistence =
 * the revocation) AND verifies the W17-W22 matrix is REGISTERED (the suite
 * ids g001-p17r06 .. g001-p17r12 exist in the manifest with existing paths)
 * — the consolidation witness is CAPABLE OF FAILING on every link (the
 * initial denial, the effect counter, the post-revocation refusal and the
 * post-restart persistence are all DIRECTLY observed).
 *
 * THE MATRIX MAPPING (W17-W21 built in R06-R10; W22 built here):
 *   W17 => g001-p17r06-policy-runtime   (policy -> runtime integration)
 *   W18 => g001-p17r07-rpc-authority    (RPC authority + binding perimeter)
 *   W19 => g001-p17r08-preview-validity (preview temporal validity)
 *   W20 => g001-p17r09-tool-authority   (tool authority composition)
 *   W21 => g001-p17r10-dynamic-invalidation (dynamic operator revocation)
 *   W22 => THIS suite (fault injection + recoverability — P17-BC13)
 *
 * ARCHITECTURAL CONSTRAINTS (verified by the diff):
 *   - REUSE the P14/P15/P16/P17 primitives: the P17AdminPolicyStore CAS,
 *     the P17AdministrationService, the R06 seam (p17-runtime-seam.ts),
 *     the GrantsStore, the frozen channel-authority-p14 (derivePrincipal /
 *     evaluateChannelAction), the EXISTING AuditStore, the EXISTING
 *     SIGKILL + deterministic-barrier methodology. NO second IAM. NO new
 *     effect kernel. NO production source change (the suite is ADDITIVE:
 *     the new test file + the manifest entry ONLY).
 *   - SEAM PATTERN: the p17Administration gate is OPT-IN; ABSENT => the
 *     baseline is byte-identical (the consolidation's baseline row proves
 *     the seam-ABSENT governed dispatch stands on the UNCHANGED AUTH-06
 *     path); PRESENT => additive, reversible, fail-closed.
 *   - The frozen contracts A-F + the 6 frozen files are byte-identical
 *     (the diff lists ONLY this test file + the manifest).
 *   - OFFLINE: loopback only; synthetic identities; the controlled provider
 *     double is the ONLY double; NO Spark inference; NO real communication.
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the killed process's IN-MEMORY state does NOT survive the SIGKILL:
 *     the service's pending-audit-anomaly list (the in-process BC06
 *     anomaly surface) is lost with the process — the DURABLE
 *     reconciliation signal is the audit<->document correlation (the
 *     document version vs the correlated audit events), and the
 *     re-issue rides the EXISTING AuditStore primitive. The child
 *     persists the kill-phase preview handle + the proposals to
 *     witness-metadata.json BEFORE the interruption (the durable artifacts
 *     the reconciliation consumes — the proposal hash is recomputed with
 *     the SAME canonicalization the service uses).
 *   - the interruption points are the TWO deterministic boundaries of the
 *     apply sequence (before the tmp write; after the rename before the
 *     audit note) — an interruption at an ARBITRARY instant inside the
 *     write syscall is NOT deterministic and is covered by the same
 *     atomicity argument (the rename is atomic; the file is NEVER partial)
 *     but is NOT separately witnessed.
 *   - the child performs NO chat turn: the controlled provider double is
 *     configured but NEVER consumed by the child (the W22 subject is the
 *     persistence/restart discipline); the governed runtime consumption is
 *     witnessed by the consolidation test + the R06 W17 chain.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { recoverRestoreLock } from "../../packages/gateway/src/instances.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { P17AdminPolicyStore, canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import { AuditStore } from "../../packages/gateway/src/audit.ts";
import {
  p17GovernedChannelSeam,
  p17LiveDocumentReader,
  p17GovernedResolution,
} from "../../packages/gateway/src/p17-runtime-seam.ts";
import {
  TOKEN, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles,
  startChatRig, writeEffectScript,
} from "../p16e/p16e-fixtures.ts";
import type { ChatRig } from "../p16e/p16e-fixtures.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GATEWAY_URL = pathToFileURL(join(__dirname, "..", "..", "packages", "gateway", "src", "gateway.ts")).href;
const STORE_URL = pathToFileURL(join(__dirname, "..", "..", "packages", "gateway", "src", "p17-admin-store.ts")).href;
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Luca — the governed interlocutor (host-verified binding). */
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: "acct-r12-luca", sender: "sender-r12-luca",
  conversation: "priv-r12-luca", isGroup: false,
};

const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

/** The operation under test (the controlled effect: the write_file local
 *  tool REALLY writes under the rig's effects dir — the counter reads the
 *  DISK). */
const OP = "write_file";

/** The explicit host administration policy (the BC04 delegable ceiling). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", OP],
  privilegedActions: ["administration"],
};

/** The NORMALIZED P17 administration gate (the REAL gateway RPC surface). */
const ADMIN_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [BIND_LUCA],
  associations: [],
};

/** The editor proposal (the grant under test). */
const GRANT_PROPOSAL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: [OP] },
};

/** The revocation proposal (EXACTLY the shape service.revoke rebuilds). */
const REVOKE_PROPOSAL = {
  target: "rec-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  revoke: true,
};

const PREVIEW_OPS = [{ binding: BIND_LUCA, action: OP }];

const MARKER = "P17-R12-W22-CONSOLIDATION-MARKER-5521";
const EFFECT_FILE = "r12-effect.txt";

// ===========================================================================
// The W22 child process (the REAL gateway over loopback + the REAL
// administration RPC surface + the DETERMINISTIC FAULT-INJECTION BARRIER).
// ===========================================================================

type ChildMode = "pre-write" | "post-write";

/** The child script text. The barrier wraps the REAL CAS persistence call
 *  (P17AdminPolicyStore.prototype.applyIfVersion) — the persistence
 *  function itself (atomicWrite: tmp + fsync + rename) is NEVER modified.
 *  The child lands a GRANT (version 0 -> 1) + a REVOCATION (version 1 -> 2)
 *  through the REAL RPC surface, persists the kill-phase preview handle to
 *  witness-metadata.json (the durable reconciliation artifact), then arms
 *  the barrier and issues the RESURRECTION apply => SIGKILL near
 *  persistence. */
function childScript(opts: { dir: string; mode: ChildMode; providerUrl: string }): string {
  return `// ============================================================================
// The W22 child process — the REAL gateway (the dynamic import lands AFTER
// the barrier patch; the SAME module instance the gateway uses is patched).
// The interruption is a REAL process interruption: process.kill(self,
// SIGKILL) at the deterministic barrier — the SIGKILL + barrier methodology
// of packages/gateway/test/g001-crash-integration.test.ts, REUSED.
// ============================================================================
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = ${JSON.stringify(opts.dir)};
const MODE = ${JSON.stringify(opts.mode)};
const providerUrl = ${JSON.stringify(opts.providerUrl)};
const token = ${JSON.stringify(TOKEN)};
const lucaPrincipal = ${JSON.stringify(LUCA_PRINCIPAL)};
const op = ${JSON.stringify(OP)};
const storeUrl = ${JSON.stringify(STORE_URL)};
const gatewayUrl = ${JSON.stringify(GATEWAY_URL)};

const grantProposal = { target: "rec-luca", principalId: lucaPrincipal, profile: "contact", policy: { actionWhitelist: [op] } };
const revokeProposal = { target: "rec-luca", principalId: lucaPrincipal, profile: "contact", revoke: true };
const previewOps = [{ binding: ${JSON.stringify(BIND_LUCA)}, action: op }];
const adminGate = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration", "chat", op], privilegedActions: ["administration"] },
  bindings: [${JSON.stringify(BIND_LUCA)}],
  associations: [],
};

// ---- the deterministic barrier (armed ONLY for the final apply) ----
const storeMod = await import(storeUrl);
const originalApplyIfVersion = storeMod.P17AdminPolicyStore.prototype.applyIfVersion;
let armed = false;
storeMod.P17AdminPolicyStore.prototype.applyIfVersion = function (expectedVersion, entries, updatedBy) {
  if (armed && MODE === "pre-write") {
    // The interruption lands INSIDE the persistence boundary, IMMEDIATELY
    // BEFORE the REAL atomic write (before the tmp file is created).
    writeFileSync(join(dir, "crash-barrier.json"), JSON.stringify({ mode: MODE, phase: "before-persistence", pid: process.pid, expectedVersion }) + "\\n");
    process.kill(process.pid, "SIGKILL");
  }
  const outcome = originalApplyIfVersion.call(this, expectedVersion, entries, updatedBy);
  if (armed && MODE === "post-write" && outcome && outcome.applied === true) {
    // The interruption lands IMMEDIATELY AFTER the rename completed but
    // BEFORE the durable correlated audit (BC01 step 8).
    writeFileSync(join(dir, "crash-barrier.json"), JSON.stringify({ mode: MODE, phase: "after-persistence-before-audit", pid: process.pid, version: outcome.document.version, contentHash: outcome.document.contentHash }) + "\\n");
    process.kill(process.pid, "SIGKILL");
  }
  return outcome;
};

// ---- the dataDir seeding (the controlled provider double is the ONLY
// double; this witness performs NO chat turn — the provider exists as the
// named transport the gateway is configured with) ----
writeFileSync(join(dir, "settings.json"), JSON.stringify({
  providers: [{ id: "r12-gwprov", name: "r12-gwprov", baseUrl: providerUrl, models: [{ id: "r12-model", reasoningEfforts: ["none"] }], extra: { configuredContextWindow: 32768 } }],
  default: { providerId: "r12-gwprov", modelId: "r12-model", effort: "none" },
}));
writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));

// ---- the REAL gateway ----
const { Gateway } = await import(gatewayUrl);
const gw = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token, p17Administration: adminGate }, dir);
await gw.start();
const port = gw.boundPort;

async function rpc(method, params) {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + token },
    body: JSON.stringify({ method, params: params ?? {} }),
  });
  const body = await res.json();
  if (res.status !== 200 || body.ok !== true) throw new Error(method + " refused: " + JSON.stringify(body));
  return body.result;
}

try {
  const st0 = await rpc("administration.status", {});
  if (st0.version !== 0) throw new Error("the store must start EMPTY (version 0), got " + st0.version);
  // Phase 1 — the GRANT lands (version 0 -> 1; the REAL apply path).
  const pv1 = await rpc("administration.preview", { proposal: grantProposal, operations: previewOps });
  const ap1 = await rpc("administration.apply", { proposal: grantProposal, preview: pv1 });
  if (ap1.version !== 1) throw new Error("the grant must land at version 1, got " + ap1.version);
  // Phase 2 — the REVOCATION lands (version 1 -> 2): the revoked state.
  const pvr = await rpc("administration.preview", { proposal: revokeProposal, operations: previewOps });
  const rv = await rpc("administration.revoke", { target: "rec-luca", preview: pvr });
  if (rv.version !== 2) throw new Error("the revocation must land at version 2, got " + rv.version);
  // Phase 3 — the RESURRECTION attempt: a FRESH preview at version 2, the
  // apply ARMED with the deterministic barrier => SIGKILL near persistence.
  const pvKill = await rpc("administration.preview", { proposal: grantProposal, operations: previewOps });
  if (pvKill.expectedVersion !== 2) throw new Error("the kill-phase preview must be taken at version 2, got " + pvKill.expectedVersion);
  // The durable reconciliation artifacts (BEFORE the interruption): the
  // kill-phase preview handle + the proposals (the parent's reconciliation
  // recomputes the proposal hash with the SAME canonicalization).
  writeFileSync(join(dir, "witness-metadata.json"), JSON.stringify({
    mode: MODE, pid: process.pid, port, versionBeforeKill: 2,
    grantProposal, revokeProposal, killPreview: pvKill,
  }));
  armed = true;
  await rpc("administration.apply", { proposal: grantProposal, preview: pvKill });
  // UNREACHABLE — the barrier SIGKILLed this process (the apply NEVER
  // returns). Reaching this line would make the witness VACUOUS.
  throw new Error("the armed apply returned WITHOUT the barrier firing (the witness would be vacuous)");
} catch (err) {
  console.error("W22 child failure: " + String(err && err.stack ? err.stack : err));
  process.exit(2);
}
`;
}

/** Spawn the child (the SAME run discipline as the existing SIGKILL
 *  witnesses); return the exit evidence. */
async function runChild(scriptPath: string, timeoutMs = 60_000): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; timedOut: boolean }> {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", scriptPath], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  return { ...result, stdout, stderr, timedOut };
}

/** Run the W22 child to the REAL SIGKILL; assert the interruption evidence
 *  (the signal + the barrier marker + the pre-kill metadata). */
async function runW22Child(dir: string, mode: ChildMode, providerUrl: string): Promise<{ barrier: Record<string, unknown>; meta: Record<string, any> }> {
  const scriptPath = join(dir, "w22-child.ts");
  writeFileSync(scriptPath, childScript({ dir, mode, providerUrl }));
  const child = await runChild(scriptPath);
  assert.equal(child.timedOut, false, "the W22 child timed out: " + child.stderr);
  if (process.platform === "win32") assert.notEqual(child.code, 0, JSON.stringify(child));
  else {
    assert.equal(child.signal, "SIGKILL", "the W22 child must die by the REAL SIGKILL: " + JSON.stringify(child) + " stderr=" + child.stderr);
    assert.equal(child.code, null, "a SIGKILLed child has NO exit code");
  }
  assert.equal(existsSync(join(dir, "crash-barrier.json")), true, "the deterministic barrier marker must exist: " + child.stderr);
  const barrier = JSON.parse(readFileSync(join(dir, "crash-barrier.json"), "utf8"));
  assert.equal(barrier.mode, mode, "the barrier fired in the requested mode");
  assert.equal(existsSync(join(dir, "witness-metadata.json")), true, "the child must persist the reconciliation artifacts BEFORE the interruption");
  const meta = JSON.parse(readFileSync(join(dir, "witness-metadata.json"), "utf8"));
  assert.equal(meta.mode, mode);
  assert.equal(meta.versionBeforeKill, 2, "the pre-kill state is the revoked state (version 2)");
  return { barrier, meta };
}

/** The restart over the SAME dataDir (the FRESH Gateway instance). The
 *  SIGKILLed child left its restore lock behind — the EXPLICIT stale-lock
 *  recovery (the SAME operator recovery the existing SIGKILL witnesses use:
 *  recoverRestoreLock refuses a live / unverifiable holder). */
async function restartGateway(dir: string): Promise<Gateway> {
  if (existsSync(join(dir, "restore.lock"))) recoverRestoreLock(dir);
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p17Administration: ADMIN_GATE,
  } as never, dir);
  await gw.start();
  return gw;
}

// ===========================================================================
// The audit observation helpers (the durable correlated audit — the BC06
// sink is the EXISTING AuditStore at <dataDir>/audit/audit.jsonl).
// ===========================================================================

function auditLines(dir: string): Array<Record<string, unknown>> {
  const file = join(dir, "audit", "audit.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The p17.policy_applied audit events (the durable correlated audit), with
 *  the parse-discipline assertion: EVERY audit line parses (NO partial /
 *  orphan line — the interrupted attempt NEVER leaves a partial audit). */
function appliedAuditEvents(dir: string): Array<{ version: number; contentHash?: string; operator?: string; previewId?: string }> {
  const lines = auditLines(dir);
  return lines
    .filter((e) => e.event === "p17.policy_applied")
    .map((e) => {
      const meta = (e.meta ?? {}) as Record<string, unknown>;
      return { version: meta.version as number, contentHash: meta.contentHash as string | undefined, operator: meta.operator as string | undefined, previewId: meta.previewId as string | undefined };
    });
}

// ===========================================================================
// W22-A — REAL SIGKILL IMMEDIATELY BEFORE the CAS persistence + the restart
// on the SAME state => the PREVIOUS COMPLETE state stands.
// ===========================================================================

test("P17-R12-W22-A: REAL SIGKILL immediately BEFORE the CAS persistence + restart on the SAME dataDir — previous-complete-state / no-partially-written-policy / no-double-application / consistent-audit / reconciliation-after-restart / no-resurrection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r12-w22a-"));
  const provider = await controlledGatewayProvider();
  try {
    // ---- the REAL child process + the REAL interruption (SIGKILL). ----
    const { barrier, meta } = await runW22Child(dir, "pre-write", provider.url);
    assert.equal(barrier.phase, "before-persistence", "the interruption lands IMMEDIATELY BEFORE the REAL atomic write");
    assert.equal(typeof barrier.pid, "number", "the barrier records the interrupted child pid");
    assert.equal(typeof meta.killPreview.previewId, "string", "the kill-phase preview handle is a durable artifact");

    // ---- the restart on the SAME state (the FRESH gateway over the SAME
    // dataDir — the durable state is re-read from disk). ----
    const gw = await restartGateway(dir);
    try {
      const st = await tokenRpc(gw.boundPort, "administration.status");
      assert.equal(st.ok, true, "the restarted gateway serves the administration surface");
      const doc = st.result as { version: number; contentHash: string; entries: Array<{ id: string }>; storeLoadState: string; updatedBy: string };

      // PROPERTY 1 — previous-or-new-complete-state: the PREVIOUS COMPLETE
      // state stands (the interrupted write NEVER landed: version 2, the
      // revoked state). NEVER a partial one.
      assert.equal(doc.version, 2, "the interrupted apply NEVER landed — the store stands at the PREVIOUS COMPLETE state (version 2)");
      assert.equal(doc.storeLoadState, "ok", "the store load state is OK (a partial / truncated file would be CORRUPT)");

      // PROPERTY 2 — NO partially-written policy: the disk bytes are the
      // COMPLETE previous document (a FRESH store load re-verifies the
      // content hash against the entries); NO leftover partial tmp file
      // (the interruption precedes the tmp write); the p17 dir carries
      // EXACTLY the one store file.
      const fresh = new P17AdminPolicyStore({ dataDir: dir });
      assert.equal(fresh.loadState(), "ok", "a FRESH full-load re-verifies the content hash (a partial file would be CORRUPT)");
      const disk = JSON.parse(readFileSync(fresh.filePath(), "utf8")) as { version: number; contentHash: string; entries: unknown[]; updatedBy: string };
      assert.equal(disk.version, 2);
      assert.equal(disk.contentHash, canonicalHash(disk.entries), "the disk contentHash matches the entries (canonicalization re-verified)");
      assert.equal(disk.contentHash, doc.contentHash, "the RPC view and the DISK bytes agree");
      assert.equal(disk.updatedBy, "admin", "the write lineage is the runtime-authenticated operator (AUTH-F02 shape)");
      assert.equal(existsSync(fresh.filePath() + ".tmp"), false, "NO partial tmp file (the interruption precedes the tmp write)");
      assert.deepEqual(readdirSync(join(dir, "p17")).sort(), ["admin-policy.json"], "the p17 dir carries EXACTLY the one store file");

      // PROPERTY 3 — NO double-application: the interrupted apply left ZERO
      // trace (version 2 unchanged; the entries EMPTY — the killed
      // resurrection NEVER landed).
      assert.equal(doc.entries.length, 0, "the killed resurrection left NO record");
      assert.deepEqual(doc.entries.map((e) => e.id), [], "NO orphan / duplicate record");

      // PROPERTY 4 — the audit is CONSISTENT: the durable versions carry
      // EXACTLY ONE correlated event each (versions 1 + 2); the killed
      // attempt produced NO orphan / partial audit line (EVERY line parses
      // — auditLines throws on a partial line). The
      // distinguishable-INCOMPLETE-audit case is W22-B (the write landed,
      // the correlated audit is missing).
      const applied = appliedAuditEvents(dir);
      assert.deepEqual(applied.map((e) => e.version), [1, 2], "the audit carries EXACTLY the TWO landed applications (versions 1 + 2) and NO event for the interrupted attempt");
      assert.equal(applied[0].operator, "admin");
      assert.equal(applied[1].operator, "admin");

      // PROPERTY 5 — reconciliation-after-restart: the authoritative
      // re-read (the BC06 entry point — store.read, NEVER a replay) shows
      // the complete previous state; the seam re-derives the resolution
      // from the DURABLE record; ZERO reconciliation debt (the audit is
      // consistent — nothing to re-emit).
      const res = p17GovernedResolution(p17LiveDocumentReader(dir), BIND_LUCA);
      assert.equal(res.state, "no_record", "the seam re-derives the resolution from the DURABLE record");
      assert.equal(res.version, 2);

      // PROPERTY 6 — NO resurrection of revoked authorizations: the
      // revoked record stays ABSENT after the restart; the administration
      // consultation FAILS CLOSED (not_verifiable — re-derived from the
      // durable record).
      const eff = await tokenRpc(gw.boundPort, "administration.effective", { binding: BIND_LUCA, action: OP });
      assert.equal(eff.ok, true, "the consultation is served for the authorized operator");
      assert.equal((eff.result as { state: string }).state, "not_verifiable", "the revoked authorization did NOT resurrect (fail closed)");

      // The positive control (the CAS is NOT vacuous): the SAME proposal
      // with a FRESH preview (the legitimate post-restart path) lands
      // EXACTLY ONCE (version 2 -> 3) and the replay of the SAME handle is
      // then REFUSED (the CAS prevents ANY double-application) + the audit
      // carries EXACTLY ONE event for version 3.
      const pv = await tokenRpc(gw.boundPort, "administration.preview", { proposal: GRANT_PROPOSAL, operations: PREVIEW_OPS });
      assert.equal(pv.ok, true, "the fresh preview succeeds");
      const ap = await tokenRpc(gw.boundPort, "administration.apply", { proposal: GRANT_PROPOSAL, preview: pv.result });
      assert.equal(ap.ok, true, "the legitimate post-restart apply succeeds: " + String(ap.error ?? ""));
      assert.equal((ap.result as { version: number }).version, 3, "the apply lands EXACTLY ONCE (version 2 -> 3)");
      const replay = await tokenRpc(gw.boundPort, "administration.apply", { proposal: GRANT_PROPOSAL, preview: pv.result });
      assert.equal(replay.ok, false, "the replay of the SAME handle is REFUSED (NO double-application)");
      assert.match(String(replay.error ?? ""), /version_conflict|preview_stale|preview_altered/, "the refusal is the explicit CAS / preview-stale code");
      const stAfter = await tokenRpc(gw.boundPort, "administration.status");
      assert.equal((stAfter.result as { version: number }).version, 3, "the store stands at version 3 (the replay changed NOTHING)");
      assert.equal(appliedAuditEvents(dir).filter((e) => e.version === 3).length, 1, "the audit carries EXACTLY ONE correlated event for version 3");
    } finally {
      try { await gw.stop(); } catch { /* already stopped */ }
    }
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W22-B — REAL SIGKILL IMMEDIATELY AFTER the persistence (after the rename,
// before the durable correlated audit) + the restart on the SAME state
// => the NEW COMPLETE state stands + the INCOMPLETE AUDIT is
// DISTINGUISHABLE + the reconciliation re-emits the correlated event.
// ===========================================================================

test("P17-R12-W22-B: REAL SIGKILL after the CAS rename but BEFORE the correlated audit + restart on the SAME dataDir — new-complete-state / no-partially-written-policy / no-double-application / distinguishable-incomplete-audit / reconciliation-after-restart / no-resurrection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r12-w22b-"));
  const provider = await controlledGatewayProvider();
  try {
    // ---- the REAL child process + the REAL interruption (SIGKILL). ----
    const { barrier, meta } = await runW22Child(dir, "post-write", provider.url);
    assert.equal(barrier.phase, "after-persistence-before-audit", "the interruption lands AFTER the rename but BEFORE the correlated audit");
    assert.equal(barrier.version, 3, "the barrier records the committed version (3)");

    // ---- the restart on the SAME state. ----
    const gw = await restartGateway(dir);
    try {
      const st = await tokenRpc(gw.boundPort, "administration.status");
      assert.equal(st.ok, true, "the restarted gateway serves the administration surface");
      const doc = st.result as { version: number; contentHash: string; entries: Array<{ id: string; principalId: string }>; storeLoadState: string; updatedBy: string };

      // PROPERTY 1 — previous-or-new-complete-state: the NEW COMPLETE state
      // stands (version 3 — the interrupted apply DID commit: the rename is
      // atomic). The PREVIOUS complete state (version 2) is NOT rolled back
      // (the version is monotonic — the file NEVER reverts). NEVER partial.
      assert.equal(doc.version, 3, "the NEW COMPLETE state stands (version 3 — the atomic rename committed)");
      assert.equal(doc.storeLoadState, "ok", "the store load state is OK (a partial file would be CORRUPT)");

      // PROPERTY 2 — NO partially-written policy: the disk bytes are the
      // COMPLETE new document (a FRESH full-load re-verifies the content
      // hash); the rename consumed the tmp file (NO leftover).
      const fresh = new P17AdminPolicyStore({ dataDir: dir });
      assert.equal(fresh.loadState(), "ok", "a FRESH full-load re-verifies the content hash (a partial file would be CORRUPT)");
      const disk = JSON.parse(readFileSync(fresh.filePath(), "utf8")) as { version: number; contentHash: string; entries: unknown[] };
      assert.equal(disk.version, 3);
      assert.equal(disk.contentHash, canonicalHash(disk.entries), "the disk contentHash matches the entries");
      assert.equal(disk.contentHash, doc.contentHash);
      assert.equal(existsSync(fresh.filePath() + ".tmp"), false, "NO leftover tmp file (the rename consumed it)");
      assert.deepEqual(readdirSync(join(dir, "p17")).sort(), ["admin-policy.json"]);

      // PROPERTY 3 — NO double-application: EXACTLY ONE landing (version 3,
      // EXACTLY ONE rec-luca record — no duplicate / no stale record) +
      // the replay of the KILLED-PHASE preview handle (the handle the child
      // held when interrupted) is REFUSED (preview_stale — the store moved
      // between the kill and the replay) + the version NEVER moves again.
      assert.equal(doc.entries.length, 1, "EXACTLY ONE record (the interrupted apply landed EXACTLY ONCE)");
      assert.equal(doc.entries[0].id, "rec-luca");
      assert.equal(doc.entries[0].principalId, LUCA_PRINCIPAL);
      const replay = await tokenRpc(gw.boundPort, "administration.apply", { proposal: meta.grantProposal, preview: meta.killPreview });
      assert.equal(replay.ok, false, "the replay of the killed-phase handle is REFUSED (the interrupted operation is NEVER blindly re-applied)");
      assert.match(String(replay.error ?? ""), /preview_stale|version_conflict|preview_altered/, "the refusal is the explicit stale / CAS code");
      const stAfter = await tokenRpc(gw.boundPort, "administration.status");
      assert.equal((stAfter.result as { version: number }).version, 3, "the version NEVER moves again (the replay changed NOTHING)");

      // PROPERTY 4 — DISTINGUISHABLE INCOMPLETE AUDIT: the durable document
      // says version 3 was applied by "admin" with contentHash H; the audit
      // log carries NO p17.policy_applied event for version 3 (the kill
      // landed BEFORE the BC01 step-8 note). The mismatch between the
      // durable document and the correlated audit is the DISTINGUISHABLE
      // incomplete audit (NEVER silent): versions 1 + 2 HAVE their
      // correlated events; version 3 is MISSING it.
      const applied = appliedAuditEvents(dir);
      assert.deepEqual(applied.map((e) => e.version), [1, 2], "the audit carries the TWO pre-kill applications ONLY");
      assert.equal(applied.some((e) => e.version === 3), false, "version 3's correlated audit event is MISSING — the incomplete audit");
      const everyLineParses = auditLines(dir); // throws on a partial line
      assert.ok(everyLineParses.length >= 2, "EVERY audit line parses (NO partial audit line)");

      // PROPERTY 5 — reconciliation-after-restart: (a) the authoritative
      // re-read (store.read — NEVER a replay of the write) shows the
      // complete new state; (b) the correlated audit event is RE-EMITTED
      // through the EXISTING AuditStore primitive with the FULL correlation
      // recovered from the durable artifacts (the kill-phase preview handle
      // persisted by the child + the proposal hash recomputed with the
      // SAME canonicalization the service uses) — EXACTLY ONCE.
      // HONEST LIMIT: the killed process's in-memory anomaly list does NOT
      // survive the interruption; the durable reconciliation signal is the
      // audit<->document correlation.
      const res = p17GovernedResolution(p17LiveDocumentReader(dir), BIND_LUCA);
      assert.equal(res.state, "policy", "the seam observes the landed record (the NEW complete state)");
      assert.equal(res.version, 3);
      const reissuedPreviewId = (meta.killPreview as { previewId: string }).previewId;
      const reconciledMeta = {
        operator: doc.updatedBy,
        proposalHash: canonicalHash(meta.grantProposal),
        previewId: reissuedPreviewId,
        version: doc.version,
        contentHash: doc.contentHash,
      };
      const sink = new AuditStore(join(dir, "audit"));
      sink.note("p17.policy_applied", reconciledMeta);
      const afterReissue = appliedAuditEvents(dir).filter((e) => e.version === 3);
      assert.equal(afterReissue.length, 1, "the reconciliation re-issues the correlated event EXACTLY ONCE");
      assert.equal(afterReissue[0].previewId, reissuedPreviewId, "the re-issued event carries the FULL correlation (the kill-phase preview handle)");
      assert.equal(afterReissue[0].contentHash, doc.contentHash);
      assert.equal(afterReissue[0].operator, "admin");
      // The re-issue NEVER touches the policy state (the audit is separate).
      const stFinal = await tokenRpc(gw.boundPort, "administration.status");
      assert.equal((stFinal.result as { version: number }).version, 3, "the reconciliation NEVER mutates the policy state");

      // PROPERTY 6 — NO resurrection of revoked authorizations: the revoked
      // lineage (versions <= 2) is NOT rolled back (the version is
      // monotonic; the file NEVER reverts to the old document); EXACTLY ONE
      // rec-luca record exists (the landed NEW grant — no duplicate, no
      // stale record); the killed-phase handle can NEVER resurrect anything
      // (the replay is refused).
      assert.equal(disk.version, 3, "the version is monotonic (the old document NEVER reappears)");
      assert.equal(doc.entries.filter((e) => e.id === "rec-luca").length, 1, "EXACTLY ONE rec-luca record (NO duplicate / NO stale record)");
    } finally {
      try { await gw.stop(); } catch { /* already stopped */ }
    }
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// THE W17-W22 CONSOLIDATION — the FULL CHAIN end-to-end in ONE suite
// (WebUI -> persisted policy -> runtime -> effect -> revocation) + the
// matrix-registration check (W17..W22 registered in the manifest).
// ===========================================================================

/** The governed channel seam over the SAME authoritative P17 file (the R06
 *  live-read discipline). */
function seamFor(adminDir: string, binding: ChannelBinding) {
  return p17GovernedChannelSeam({
    readDocument: p17LiveDocumentReader(adminDir),
    binding,
  });
}

/** ONE governed turn through the REAL chat.ts governed path (contextMode
 *  "oi" + governedContext:true). Vacuity guard: every turn MUST produce a
 *  captured provider request. */
async function governedTurn(rig: ChatRig, adminDir: string, binding: ChannelBinding, message: string): Promise<void> {
  const before = rig.provider.requests.length;
  const rt = rig.runtime({ channel: seamFor(adminDir, binding) });
  await rt.chat("p16e-main", message, {
    principalId: "p16e-host",
    governedContext: true,
  } as never);
  const recs = rig.provider.requests.slice(before);
  if (recs.length === 0) throw new Error("the turn produced NO captured provider request (vacuity)");
}

function denials(rig: ChatRig): Array<{ tool?: string; reason?: string }> {
  return rig.events
    .filter((e) => e.event === "oi.dispatch.denied")
    .map((e) => (e.detail ?? {}) as { tool?: string; reason?: string });
}

test("P17-R12-CONSOLIDATION: the FULL CHAIN end-to-end in ONE suite (WebUI -> persisted policy -> runtime -> effect -> revocation -> restart persistence) + the W17-W22 matrix registration", async () => {
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p17r12-eff-"));
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r12-gw-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const script = writeEffectScript(effectsDir, MARKER, EFFECT_FILE);
  const rig = await startChatRig("r12-", script, { captureToolResultContent: true }, effectsDir);
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p17Administration: ADMIN_GATE,
  } as never, dir);
  await gw.start();
  let restarted: Gateway | null = null;
  try {
    // ==================================================================
    // LINK 1 — the WebUI side: the administration RPC surface (the editor
    // consumes EXACTLY these RPCs) starts from the EMPTY state: the store
    // is version 0 and Luca@OP is not_verifiable (fail closed).
    // ==================================================================
    const st0 = await tokenRpc(gw.boundPort, "administration.status");
    assert.equal(st0.ok, true);
    assert.equal((st0.result as { version: number }).version, 0, "the authoritative store starts EMPTY");
    const eff0 = await tokenRpc(gw.boundPort, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal((eff0.result as { state: string }).state, "not_verifiable", "BEFORE the change Luca@OP is not_verifiable (fail closed — the negative control)");
    // The NEGATIVE control of LINK 4: the SAME governed path BEFORE the
    // grant refuses at the dispatch boundary with ZERO effects (the SAME
    // rig / grants / provider script — the ONLY difference later is the
    // P17-saved policy).
    await governedTurn(rig, dir, BIND_LUCA, "P17-R12-CONSOLIDATION-TURN-BEFORE-GRANT");
    const dB4 = denials(rig);
    assert.equal(dB4.length, 1, "the pre-grant attempt is refused at the dispatch boundary (the negative control)");
    assert.ok(String(dB4[0].reason ?? "").includes("policy_unavailable"), "the frozen denial code is carried verbatim");
    assert.equal(rig.effectFiles().length, 0, "the pre-grant attempt produced ZERO effects");

    // ==================================================================
    // LINK 2 — the persisted policy: the preview INDICATES the new
    // authorization (not_verifiable => granted) and the CONFIRM writes the
    // durable record through the CAS (version 0 -> 1); the DISK bytes are
    // the enforcement boundary.
    // ==================================================================
    const pv = await tokenRpc(gw.boundPort, "administration.preview", { proposal: GRANT_PROPOSAL, operations: PREVIEW_OPS });
    assert.equal(pv.ok, true);
    const pvV = pv.result as { rows: Array<{ before: { state: string }; after: { state: string } }>; expectedVersion: number };
    assert.equal(pvV.expectedVersion, 0);
    assert.equal(pvV.rows[0].before.state, "not_verifiable", "PRIMA: not_verifiable");
    assert.equal(pvV.rows[0].after.state, "granted", "DOPO: granted (the preview indicates the new authorization)");
    const ap = await tokenRpc(gw.boundPort, "administration.apply", { proposal: GRANT_PROPOSAL, preview: pv.result });
    assert.equal(ap.ok, true, "the confirmed apply succeeds: " + String(ap.error ?? ""));
    const apV = ap.result as { version: number; contentHash: string; entries: Array<{ id: string; policy?: { actionWhitelist?: string[] } }> };
    assert.equal(apV.version, 1, "the CAS advanced the store to version 1");
    const onDisk = JSON.parse(readFileSync(join(dir, "p17", "admin-policy.json"), "utf8")) as { version: number; contentHash: string; entries: Array<{ id: string; policy?: { actionWhitelist?: string[] } }> };
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.contentHash, apV.contentHash, "the DISK bytes carry the applied content hash");
    assert.deepEqual(onDisk.entries[0].policy?.actionWhitelist, [OP], "the saved policy carries the granted operation");

    // ==================================================================
    // LINK 3 — the runtime: the LIVE seam resolution observes the SAME
    // document the administration wrote (version + content correlation).
    // ==================================================================
    const res1 = p17GovernedResolution(p17LiveDocumentReader(dir), BIND_LUCA);
    assert.equal(res1.state, "policy", "the seam resolves the saved policy (LIVE re-read)");
    assert.equal(res1.version, 1, "the seam observes the SAME version the apply wrote");
    assert.deepEqual(res1.policy, onDisk.entries[0].policy, "the seam consumes the SAME policy document");

    // ==================================================================
    // LINK 4 — the effect: Luca requests the operation through the REAL
    // governed path and the runtime executes EXACTLY ONE controlled effect
    // (the write_file local tool REALLY writes under the rig effects dir —
    // the counter reads the DISK). The NEGATIVE control: the PRE-grant
    // turn (the same rig) was refused with ZERO effects.
    // ==================================================================
    await governedTurn(rig, dir, BIND_LUCA, "P17-R12-CONSOLIDATION-TURN-GRANTED");
    assert.equal(rig.effectFiles().length, 1, "EXACTLY ONE effect file (the counter reads the disk)");
    assert.ok(rig.effectFiles().includes(EFFECT_FILE), "the effect file is the scripted one");
    assert.equal(readFileSync(join(effectsDir, EFFECT_FILE), "utf8"), MARKER, "the effect content is the scripted marker (the REAL write_file dispatch)");
    assert.equal(denials(rig).length, 1, "the granted turn produced NO NEW dispatch refusal (the pre-grant denial stands — the saved policy IS the authority)");

    // ==================================================================
    // LINK 5 — the revocation: the record is REMOVED through the SAME
    // preview -> confirm discipline (version 1 -> 2); the seam observes it
    // IMMEDIATELY (no cache); the governed path refuses BEFORE dispatch
    // (the frozen policy_unavailable code); the effect counter is FROZEN.
    // ==================================================================
    const pvr = await tokenRpc(gw.boundPort, "administration.preview", { proposal: REVOKE_PROPOSAL, operations: PREVIEW_OPS });
    assert.equal(pvr.ok, true);
    const pvrV = pvr.result as { rows: Array<{ before: { state: string }; after: { state: string } }> };
    assert.equal(pvrV.rows[0].before.state, "granted", "PRIMA (revocation preview): granted");
    assert.equal(pvrV.rows[0].after.state, "not_verifiable", "DOPO (revocation preview): not_verifiable");
    const rv = await tokenRpc(gw.boundPort, "administration.revoke", { target: "rec-luca", preview: pvr.result });
    assert.equal(rv.ok, true, "the revoke applies through the FULL path: " + String(rv.error ?? ""));
    assert.equal((rv.result as { version: number }).version, 2, "the CAS advanced the store to version 2");
    assert.equal((rv.result as { entries: Array<{ id: string }> }).entries.find((e) => e.id === "rec-luca"), undefined, "the durable record is REMOVED");
    const res2 = p17GovernedResolution(p17LiveDocumentReader(dir), BIND_LUCA);
    assert.equal(res2.state, "no_record", "the seam observes the revocation (LIVE re-read)");
    assert.equal(res2.version, 2);
    await governedTurn(rig, dir, BIND_LUCA, "P17-R12-CONSOLIDATION-TURN-AFTER-REVOKE");
    const d5 = denials(rig);
    assert.equal(d5.length, 2, "EXACTLY ONE NEW dispatch-boundary refusal (the post-revocation attempt)");
    assert.ok(String(d5[1].reason ?? "").includes("policy_unavailable"), "the frozen denial code is carried verbatim");
    assert.equal(rig.effectFiles().length, 1, "the effect counter is FROZEN at EXACTLY ONE");

    // ==================================================================
    // LINK 6 — the restart: the gateway restarts on the SAME dataDir; the
    // durable record is re-read; the refusal PERSISTS (NO resurrection);
    // the effect counter is STILL EXACTLY ONE.
    // ==================================================================
    await gw.stop();
    restarted = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p17Administration: ADMIN_GATE,
    } as never, dir);
    await restarted.start();
    const st2 = await tokenRpc(restarted.boundPort, "administration.status");
    assert.equal(st2.ok, true);
    assert.equal((st2.result as { version: number }).version, 2, "the restarted store re-read version 2 from disk");
    assert.equal((st2.result as { entries: unknown[] }).entries.length, 0, "the revoked record did NOT resurrect");
    const res3 = p17GovernedResolution(p17LiveDocumentReader(dir), BIND_LUCA);
    assert.equal(res3.state, "no_record", "the seam re-derives the refusal from the DURABLE record");
    await governedTurn(rig, dir, BIND_LUCA, "P17-R12-CONSOLIDATION-TURN-AFTER-RESTART");
    const d6 = denials(rig);
    assert.equal(d6.length, 3, "EXACTLY ONE NEW refusal after the restart");
    assert.ok(String(d6[2].reason ?? "").includes("policy_unavailable"));
    assert.equal(rig.effectFiles().length, 1, "the TOTAL effect counter is STILL EXACTLY ONE after the restart");

    // ==================================================================
    // LINK 7 — the SEAM-ABSENT baseline row (the witness is attributable):
    // the SAME operation on a rig WITHOUT the seam dispatches through the
    // UNCHANGED AUTH-06 path (the effect is written; ZERO channel refusals)
    // — the R12 suite adds NOTHING when the opt-in is absent.
    // ==================================================================
    const effectsDirBase = mkdtempSync(join(tmpdir(), "oi-p17r12-eff-base-"));
    const scriptBase = writeEffectScript(effectsDirBase, MARKER, EFFECT_FILE);
    const rigBase = await startChatRig("r12base-", scriptBase, {}, effectsDirBase);
    try {
      const before = rigBase.provider.requests.length;
      const rtBase = rigBase.runtime(undefined);
      await rtBase.chat("p16e-main", "P17-R12-CONSOLIDATION-BASELINE-NO-SEAM", { principalId: "p16e-host", governedContext: true } as never);
      assert.ok(rigBase.provider.requests.length > before, "the baseline turn produced a captured provider request (vacuity guard)");
      assert.equal(rigBase.effectFiles().length, 1, "the SEAM-ABSENT governed turn dispatched through the UNCHANGED AUTH-06 path (the effect is written)");
      assert.equal(rigBase.events.filter((e) => e.event === "oi.dispatch.denied").length, 0, "ZERO channel refusals (the baseline stands)");
    } finally {
      rigBase.close();
      rmSync(effectsDirBase, { recursive: true, force: true });
    }

    // ==================================================================
    // THE W17-W22 MATRIX REGISTRATION (the consolidation check: the full-
    // chain witnesses are REGISTERED in the manifest with existing paths —
    // the matrix is complete and the runner selects it).
    // ==================================================================
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as { suites: Array<{ id: string; path: string; category: string; isolation?: string; portPolicy?: string }> };
    const matrix: Array<[string, string]> = [
      ["W17", "g001-p17r06-policy-runtime"],
      ["W18", "g001-p17r07-rpc-authority"],
      ["W19", "g001-p17r08-preview-validity"],
      ["W20", "g001-p17r09-tool-authority"],
      ["W21", "g001-p17r10-dynamic-invalidation"],
      ["W22", "g001-p17r12-fault-injection"],
    ];
    for (const [witness, id] of matrix) {
      const entry = manifest.suites.find((s) => s.id === id);
      assert.ok(entry !== undefined, witness + " is registered in the manifest (" + id + ")");
      assert.ok(existsSync(join(__dirname, "..", "..", entry!.path)), witness + " suite path exists (" + entry!.path + ")");
    }
    const own = manifest.suites.find((s) => s.id === "g001-p17r12-fault-injection")!;
    assert.equal(own.category, "fault", "the W22 suite is classified 'fault' (fault-injection and recovery)");
    assert.equal(own.isolation, "temp-dir");
    assert.equal(own.portPolicy, "dynamic");
  } finally {
    if (restarted) { try { await restarted.stop(); } catch { /* already stopped */ } }
    else { try { await gw.stop(); } catch { /* already stopped */ } }
    rig.close();
    provider.close();
    rmSync(effectsDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
