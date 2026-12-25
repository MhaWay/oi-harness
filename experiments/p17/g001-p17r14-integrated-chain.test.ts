/**
 * G001-P17-R14 (REV-G-001-64, tranche 14) — W23: THE SINGLE INTEGRATED
 * CHAIN (P17-BC14, P0 — the FINAL integration verification).
 *
 * THE OBJECTIVE: demonstrate the EFFECTIVE continuity of authority across
 * DASHBOARD, RUNTIME, CONVERSATION and RESTART — the EFFECTIVE COMPOSITION
 * of the operational path intended for P18. The R12 consolidation witness
 * demonstrated policy persistence, policy consumption from the governed
 * path, revocation + subsequent refusal and session-identity continuity —
 * but the fixture REBUILT the runtime (and re-injected the seam) AT EVERY
 * TURN and the effect counter read PRESENT FILES (a second write to the
 * SAME path would have been invisible). R14 fixes BOTH.
 *
 * THE W23 WITNESS (the MANDATORY single integrated chain — 11 steps):
 *   1. ONE Gateway instance only (the administration + dashboard host;
 *      the restart at step 11 SEQUENTIALLY REPLACES it over the SAME
 *      dataDir — ONE instance at any point in time; the bound port is
 *      stable across the pre-restart turns).
 *   2. ONE ChatRuntime instance MAINTAINED ACROSS TURNS (built EXACTLY
 *      ONCE before the first turn, wired EXACTLY ONCE with the R06 seam —
 *      the host composition intended for governed adoption — and reused
 *      for EVERY turn; the identity is asserted after every turn).
 *   3. ONE open conversation of Luca (the SAME session id across ALL
 *      turns; the conversation ACCUMULATES entries turn after turn).
 *   4. Policy initially denied (the authoritative store starts EMPTY:
 *      version 0; the administration consultation is not_verifiable; the
 *      LIVE seam resolves NO policy; the governed turn refuses at the
 *      dispatch boundary with ZERO invocations).
 *   5. Concession via the REAL browser (the REAL playwright chromium
 *      drives the REAL WebUI permission editor on the LIVE gateway:
 *      Persona -> Modifica permessi -> the canonical actionWhitelist
 *      field -> Verifica modifiche (the side-effect-free preview) ->
 *      Conferma (the CAS apply) -> Riscontro; the DISK bytes are the
 *      enforcement boundary: version 0 -> 1, the record binds EXACTLY
 *      Luca's host-verified principal, actionWhitelist = ["write_file"]).
 *   6. The operation requested through the governed path (the SAME
 *      ChatRuntime instance, the SAME conversation: contextMode "oi" +
 *      governedContext — the REAL chat.ts governed path, the REAL OI
 *      cognitive loop, the REAL AUTH-06 dispatch gate, the REAL frozen
 *      channel-authority evaluation via gateChannelDispatch).
 *   7. Controlled effect observed (the write_file local tool REALLY
 *      writes under the rig effects dir — the INDEPENDENT invocation
 *      counter below is the proof, NEVER the file count alone).
 *   8. Revocation via the SAME browser (the SAME chromium session drives
 *      the REAL editor revoke path: Revoca autorizzazioni -> Anteprima
 *      revoca -> Conferma revoca -> Riscontro; the DISK bytes: version
 *      1 -> 2, the record REMOVED).
 *   9. New request on the EXISTING conversation (the SAME ChatRuntime
 *      instance, the SAME session id — the conversation is NOT rebuilt).
 *  10. Refusal BEFORE the effect (the governed turn refuses at the
 *      dispatch boundary — the frozen policy_unavailable code; the
 *      INDEPENDENT invocation counter is FROZEN at EXACTLY ONE).
 *  11. Restart + re-verify the refusal (the gateway SEQUENTIALLY restarts
 *      over the SAME dataDir; the durable record is re-read (version 2,
 *      entries []); the SAME ChatRuntime + the SAME seam + the SAME
 *      conversation refuse the SAME operation — the refusal is
 *      re-derived from the DURABLE record; the counter is STILL ONE).
 *
 * THE CRITICAL REQUIREMENTS (each directly observed):
 *   - HOST COMPOSITION, NO REBUILD / NO RE-INJECTION: the integration
 *     rides the R06 seam (p17-runtime-seam.ts — the host composition
 *     intended for governed adoption) wired EXACTLY ONCE into the ONE
 *     ChatRuntime instance. The fixture NEVER rebuilds the runtime and
 *     NEVER re-injects the policy between turns: the seam's policy field
 *     is a LIVE getter (EVERY dispatch re-reads the authoritative file
 *     through a FRESH P17AdminPolicyStore load) — the witness observes
 *     the SAME seam object resolve undefined -> the conceded policy ->
 *     undefined WITHOUT any re-injection.
 *   - THE SAME OPERATION THROUGHOUT THE CHAIN: write_file on BOTH sides
 *     (the WebUI editor concedes actionWhitelist ["write_file"]; the
 *     runtime dispatches the write_file tool) — they COINCIDE (asserted
 *     on the disk record AND on the invocation log). memory.write is NOT
 *     used (the two sides would NOT coincide).
 *   - AN INDEPENDENT COUNTER OF ACTUAL INVOCATIONS (NEVER a file count):
 *     the witness transport counts EVERY ACTUAL fs.write execution — each
 *     execution appends ONE record to an APPEND-ONLY invocation log
 *     (<witnessDir>/invocations.jsonl) with a UNIQUE executionId, the
 *     tool, the path, the content and the timestamp. The counter reads
 *     the LOG (every line parses; NO partial line); each execution is
 *     individually identified. A second write to the SAME effect path
 *     would produce a SECOND log record — the file count ALONE could
 *     NEVER hide it.
 *
 * THE MATRIX MAPPING (W23 = the final integration of the W17-W22 matrix):
 *   W17..W22 => g001-p17r06 .. g001-p17r12 (registered; the R12 suite
 *   verifies the registration); W23 => THIS suite.
 *
 * ARCHITECTURAL CONSTRAINTS (verified by the diff):
 *   - REUSE the P14/P15/P16/P17 primitives: the P17AdminPolicyStore CAS,
 *     the P17AdministrationService, the R06 seam (p17-runtime-seam.ts),
 *     the GrantsStore, the frozen channel-authority-p14 (derivePrincipal /
 *     evaluateChannelAction / gateChannelDispatch), the EXISTING AuditStore
 *     (via the administration service), the EXISTING playwright-chromium
 *     methodology (the R04/R11 pattern). NO second IAM. NO new effect
 *     kernel. NO production source change (the suite is ADDITIVE: the new
 *     test file + the manifest entry ONLY).
 *   - SEAM PATTERN: the p17Administration / p16Dashboard gates are OPT-IN;
 *     ABSENT => the baseline is byte-identical (the CTRL test proves the
 *     seam-ABSENT governed dispatch stands on the UNCHANGED AUTH-06 path
 *     AND the gate-ABSENT gateway creates NO administration surface);
 *     PRESENT => additive, reversible, fail-closed.
 *   - The frozen contracts A-F + the 6 frozen files are byte-identical
 *     (the diff lists ONLY this test file + the manifest).
 *   - OFFLINE: loopback only; synthetic identities; the controlled provider
 *     doubles are the ONLY doubles; NO Spark inference; NO real
 *     communication.
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the production gateway wires NO experimentalP14 channel seam (the
 *     R06 fact — grep-verified): the governed EXECUTION side is driven
 *     through the REAL ChatRuntime governed path (the SAME chat.ts path)
 *     wired with the R06 seam — the host composition intended for governed
 *     adoption — EXACTLY ONCE; the administration/dashboard side rides the
 *     REAL gateway WebUI + RPC surface over the SAME dataDir. P18 adoption
 *     moves the wiring into the gateway constructor behind the SAME opt-in
 *     gate (no second runtime, no second IAM).
 *   - the step-11 restart is an IN-PROCESS gateway restart over the SAME
 *     dataDir (the SEQUENTIAL replacement methodology of the R12
 *     consolidation LINK 6) — ONE Gateway instance exists at any point in
 *     time; a FULL process interruption near persistence is W22's subject
 *     (R12), NOT this suite.
 *   - the witness ChatRuntime lives in the WITNESS process (not the gateway
 *     process): it SURVIVES the gateway restart BY CONSTRUCTION — that is
 *     the requirement (ONE ChatRuntime maintained across turns); the
 *     restart restarts the AUTHORITY-OWNING component, and the refusal is
 *     re-derived from the DURABLE record through the LIVE seam.
 *   - the REAL browser is the playwright chromium against the LIVE
 *     loopback WebUI (the R04/R11 pattern — the short-tmp/user-data-dir
 *     launch; the shared-browser policy is NOT overridden). The
 *     concession/revocation ride the REAL DOM editor flow (the SAME
 *     administration RPCs the editor consumes).
 *   - the editor's DEFAULT preview operation set (every host-verified
 *     binding x chat/reply/administration) does NOT carry a write_file
 *     row (the preview is side-effect-free by design — R02); the
 *     concession is observed through the APPLY result + the DISK bytes +
 *     the SUBSEQUENT runtime consumption (the preview DOM is asserted
 *     structurally: the handles + the Operazione/Prima/Dopo table).
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import {
  p17GovernedChannelSeam,
  p17LiveDocumentReader,
} from "../../packages/gateway/src/p17-runtime-seam.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import {
  TOKEN, controlledGatewayProvider, seedGatewayFiles, tokenRpc, writeEffectScript,
  startChatRig,
} from "../p16e/p16e-fixtures.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Luca — the governed interlocutor (host-verified binding). */
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: "acct-r14-luca", sender: "sender-r14-luca",
  conversation: "priv-r14-luca", isGroup: false,
};

const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

/** THE SAME OPERATION throughout the chain (WebUI + runtime COINCIDE). */
const OP = "write_file";

/** Luca's ONE open conversation (the SAME session id across ALL turns). */
const SESSION = "luca-r14-conversation";

/** The explicit host administration policy (the BC04 delegable ceiling —
 *  it covers the conceded operation). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", OP],
  privilegedActions: ["administration"],
};

/** The NORMALIZED P17 administration gate (the REAL gateway RPC surface +
 *  the REAL WebUI editor's backend). */
const P17_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [BIND_LUCA],
  associations: [],
};

/** The p16Dashboard gate (the consolidated dashboard the REAL editor
 *  builds ON). Luca's host policy is ABSENT (policyFor => undefined): the
 *  projection rows are the EXPLICIT fail-closed refusals (BEFORE the
 *  concession the identity carries NO host policy). */
const DASH_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
  bindings: [BIND_LUCA],
  policyFor: () => undefined,
  memoryNamespaces: ["r14-ns"],
};

const MARKER = "P17-R14-W23-INTEGRATED-CHAIN-MARKER-8742";
const EFFECT_FILE = "r14-effect.txt";

// ===========================================================================
// The INDEPENDENT invocation counter (the append-only execution log —
// NEVER a file count).
// ===========================================================================

type InvocationRecord = {
  seq: number;
  executionId: string;
  tool: string;
  path: string;
  content: string;
  recordedAt: number;
};

/** Read the append-only invocation log (the parse discipline: EVERY line
 *  parses — a partial / orphan line THROWS; the counter NEVER silently
 *  under-counts). */
function readInvocations(logPath: string): InvocationRecord[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as InvocationRecord);
}

// ===========================================================================
// The witness rig (the REAL ChatRuntime governed path + the R06 seam wired
// EXACTLY ONCE + the REAL effect transport with the INDEPENDENT counter).
// The ONLY doubles: the NAMED controlled provider HTTP double + the
// controlled local transport (the REAL fs writes under the effects dir).
// ===========================================================================

type WitnessRig = {
  dir: string;
  effectsDir: string;
  invocationsLog: string;
  events: Array<{ event: string; detail: unknown }>;
  provider: Awaited<ReturnType<typeof startScriptedProvider>>;
  sessions: SessionsStore;
  memory: MemoryStore;
  grants: GrantsStore;
  /** THE ONE ChatRuntime instance (maintained across EVERY turn). */
  rt: ChatRuntime;
  /** THE ONE seam instance (the host composition — wired EXACTLY ONCE). */
  seam: ReturnType<typeof p17GovernedChannelSeam>;
  /** The effect files the write_file tool ACTUALLY wrote (the file view —
 *  NOT the proof: the invocation log is). */
  effectFiles: () => string[];
  invocations: () => InvocationRecord[];
  close: () => void;
};

const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");

async function startWitnessRig(prefix: string, gwDir: string): Promise<WitnessRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r14-" + prefix + "-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p17r14-eff-" + prefix + "-"));
  mkdirSync(effectsDir, { recursive: true });
  const invocationsLog = join(dir, "invocations.jsonl");
  const provider = await startScriptedProvider({
    scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE),
    captureMessageContents: true,
    captureToolResultContent: true,
  });
  const sessions = new SessionsStore(dir);
  // Luca's ONE open conversation (created BEFORE the first turn).
  sessions.create("Luca — P17-R14 W23 conversation", SESSION);
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  // The local-op grant the effect tool needs (the AUTH-06 source).
  grants.grant("local", "write_file");
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{
      id: "p17r14-provider", name: "P17-R14 controlled", baseUrl: provider.url,
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "p17r14-provider", modelId: "qwen-test", effort: "none" },
  });
  const events: Array<{ event: string; detail: unknown }> = [];
  // The INDEPENDENT invocation counter: EVERY ACTUAL fs.write execution
  // appends ONE record (a UNIQUE executionId — each execution is
  // individually identified) to the APPEND-ONLY log, THEN writes the
  // effect file. A second write to the SAME path produces a SECOND record
  // (the file count ALONE would hide it).
  let invocationSeq = 0;
  const callDevice = async (deviceId: string, method: string, params?: unknown) => {
    if (deviceId !== "local") return {};
    const pr = (params ?? {}) as { path?: string; content?: string };
    const target = typeof pr.path === "string" ? pr.path : "";
    // The transport scope is the rig's EFFECTS dir (the witness-pre-created
    // directory the provider script targets); anything else refuses.
    if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
    if (method === "fs.write") {
      invocationSeq += 1;
      const record: InvocationRecord = {
        seq: invocationSeq,
        executionId: "r14-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"),
        tool: "write_file",
        path: target,
        content: String(pr.content ?? ""),
        recordedAt: Date.now(),
      };
      appendFileSync(invocationsLog, JSON.stringify(record) + "\n");
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }
    if (method === "fs.read") {
      return existsSync(target) ? { content: readFileSync(target, "utf-8") } : { error: "not found" };
    }
    return {};
  };
  // THE ONE seam instance (the host composition intended for governed
  // adoption — the R06 seam over the LIVE authoritative document of the
  // gateway dataDir). Built EXACTLY ONCE; NEVER rebuilt between turns.
  const seam = p17GovernedChannelSeam({
    readDocument: p17LiveDocumentReader(gwDir),
    binding: BIND_LUCA,
  });
  // THE ONE ChatRuntime instance (maintained across EVERY turn).
  const rt = new ChatRuntime({
    settings,
    sessions,
    memory,
    grants,
    callDevice,
    contextMode: "oi",
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "p17r14-witness" }),
    broadcast: (event: string, detail: unknown) => { events.push({ event, detail }); },
    experimentalP14: { channel: seam },
  } as never) as ChatRuntime;
  return {
    dir, effectsDir, invocationsLog, events, provider, sessions, memory, grants, rt, seam,
    effectFiles: () => (existsSync(effectsDir) ? readdirSync(effectsDir).filter((f) => f.endsWith(".txt")).sort() : []),
    invocations: () => readInvocations(invocationsLog),
    close: () => { provider.close(); rmSync(dir, { recursive: true, force: true }); rmSync(effectsDir, { recursive: true, force: true }); },
  };
}

/** ONE governed turn on THE ONE ChatRuntime instance + THE ONE conversation
 *  (vacuity guard: EVERY turn MUST produce a captured provider request; the
 *  SAME conversation MUST accumulate the turn). */
async function chainTurn(rig: WitnessRig, message: string): Promise<void> {
  const before = rig.provider.requests.length;
  const entriesBefore = rig.sessions.get(SESSION)?.entries.length ?? 0;
  await rig.rt.chat(SESSION, message, {
    principalId: "r14-host",
    governedContext: true,
  } as never);
  const recs = rig.provider.requests.slice(before);
  if (recs.length === 0) throw new Error("the turn produced NO captured provider request (vacuity)");
  const entriesAfter = rig.sessions.get(SESSION)?.entries.length ?? 0;
  assert.ok(entriesAfter > entriesBefore, "the SAME conversation ACCUMULATES the turn (continuity)");
}

/** The dispatch-boundary refusal events the governed path EMITTED. */
function denials(rig: WitnessRig): Array<{ tool?: string; reason?: string }> {
  return rig.events
    .filter((e) => e.event === "oi.dispatch.denied")
    .map((e) => (e.detail ?? {}) as { tool?: string; reason?: string });
}

// ===========================================================================
// The REAL browser (the R04/R11 pattern — the REAL playwright chromium
// against the LIVE loopback WebUI; the short-tmp/user-data-dir launch).
// ===========================================================================

const _require = createRequire(import.meta.url);

type PlaywrightLike = {
  chromium: {
    launchPersistentContext(dir: string, o: Record<string, unknown>): Promise<{ newPage(): Promise<PageLike>; close(): Promise<void> }>;
  };
};
function loadPlaywright(): PlaywrightLike {
  try {
    return _require(_require.resolve("playwright", { paths: ["/usr/lib/node_modules"] })) as PlaywrightLike;
  } catch {
    return _require("/usr/lib/node_modules/playwright") as PlaywrightLike;
  }
}
type PageLike = {
  goto(url: string): Promise<void>;
  waitForSelector(sel: string, o?: { timeout?: number }): Promise<void>;
  click(sel: string): Promise<void>;
  evaluate<R>(fn: (...args: unknown[]) => R, ...args: unknown[]): Promise<R>;
};

async function launchChromium(): Promise<{ browser: { close(): Promise<void> }; page: PageLike; cleanup(): void }> {
  const shortTmp = mkdtempSync("/tmp/p17r14-");
  const shortProfile = mkdtempSync("/tmp/p17r14-prof-");
  const pw = loadPlaywright();
  const browser = await pw.chromium.launchPersistentContext(shortProfile, {
    executablePath: "/home/mhaway/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    env: { ...process.env, TMPDIR: shortTmp, TMP: shortTmp, TEMP: shortTmp },
  });
  const page = await browser.newPage() as PageLike;
  return {
    browser, page,
    cleanup: () => {
      try { rmSync(shortTmp, { recursive: true, force: true }); } catch { /* noop */ }
      try { rmSync(shortProfile, { recursive: true, force: true }); } catch { /* noop */ }
    },
  };
}

/** Open the dashboard + Luca's panel (the REAL UI flow). */
async function openPersonPanel(page: PageLike, port: number): Promise<void> {
  await page.goto("http://127.0.0.1:" + port + "/?token=" + encodeURIComponent(TOKEN));
  await page.waitForSelector("#navDashboard", { timeout: 10000 });
  await page.click("#navDashboard");
  await page.waitForSelector(".dash-pcard", { timeout: 10000 });
  const found = await page.evaluate((subj: string) => {
    const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
    const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
    if (!card) return false;
    (card as HTMLElement).click();
    return true;
  }, LUCA_PRINCIPAL);
  assert.ok(found, "the person card for Luca's host-verified principal EXISTS in the REAL DOM");
  await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
}

/** Click a button by attribute selector (asserting it EXISTS). */
async function clickAttr(page: PageLike, sel: string): Promise<void> {
  const clicked = await page.evaluate((s: string) => {
    const btn = document.querySelector(s);
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }, sel);
  assert.ok(clicked, "the element " + sel + " EXISTS in the REAL DOM");
}

/** Poll the DOM for a condition (the deterministic settle of an RPC round). */
async function pollDom(page: PageLike, cond: (text: string) => boolean, tries = 60): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    const text = await page.evaluate(() => document.body.textContent ?? "");
    if (cond(text)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

// ===========================================================================
// The disk enforcement boundary (the authoritative bytes).
// ===========================================================================

type StoreDoc = { version: number; contentHash: string; entries: Array<{ id: string; principalId: string; profile: string; policy?: { actionWhitelist?: string[] } }> };

function readStoreDoc(gwDir: string): StoreDoc {
  return JSON.parse(readFileSync(join(gwDir, "p17", "admin-policy.json"), "utf8")) as StoreDoc;
}

// ===========================================================================
// W23 — THE SINGLE INTEGRATED CHAIN (11 steps; the EFFECTIVE continuity of
// authority across dashboard, runtime, conversation and restart).
// ===========================================================================

test("P17-R14-W23: the SINGLE INTEGRATED CHAIN — ONE Gateway + ONE ChatRuntime + ONE conversation; deny -> REAL-browser concession -> EXACTLY ONE effect (the INDEPENDENT invocation counter) -> REAL-browser revocation -> refusal BEFORE the effect -> restart + the refusal RE-VERIFIED (the counter stays FROZEN)", async () => {
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p17r14-gw-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(gwDir, provider.url);
  const rig = await startWitnessRig("w23-", gwDir);
  // ==================================================================
  // STEP 1 — ONE Gateway instance only (the administration + dashboard
  // host over the SAME dataDir the seam reads). The variable is MUTED
  // after the step-11 restart so the outer finally stops EXACTLY the
  // CURRENT instance (ONE gateway at any point in time).
  // ==================================================================
  let gw: Gateway | null = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: DASH_GATE,
    p17Administration: P17_GATE,
  } as never, gwDir);
  await gw.start();
  const port1 = gw.boundPort;
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    // ==================================================================
    // STEP 2 + 3 — ONE ChatRuntime instance (built EXACTLY ONCE by the
    // rig — the identity is asserted after EVERY turn) + ONE open
    // conversation of Luca (created BEFORE the first turn).
    // ==================================================================
    const rtRef = rig.rt;
    assert.ok(rig.sessions.get(SESSION), "Luca's conversation EXISTS before the first turn");
    assert.ok(LUCA_PRINCIPAL.startsWith("principal:"), "the canonical principal is derived from the host-verified binding (derivePrincipal — FROZEN)");

    // ==================================================================
    // STEP 4 — the policy is INITIALLY DENIED: the authoritative store
    // starts EMPTY (version 0); the administration consultation is
    // not_verifiable (fail closed); the LIVE seam resolves NO policy;
    // the governed turn refuses at the dispatch boundary with ZERO
    // actual invocations.
    // ==================================================================
    const st0 = await tokenRpc(port1, "administration.status");
    assert.equal(st0.ok, true, "the administration surface is served by the ONE gateway");
    const doc0 = st0.result as { version: number; entries: unknown[]; storeLoadState: string };
    assert.equal(doc0.version, 0, "the authoritative store starts EMPTY (version 0)");
    assert.equal(doc0.entries.length, 0, "NO record exists yet");
    const eff0 = await tokenRpc(port1, "administration.effective", { binding: BIND_LUCA, action: OP });
    assert.equal(eff0.ok, true, "the consultation is served for the authorized operator");
    assert.equal((eff0.result as { state: string }).state, "not_verifiable", "BEFORE the concession Luca@OP is not_verifiable (fail closed — the negative control)");
    assert.equal(rig.seam.policy, undefined, "the LIVE seam resolves NO policy before the concession (fail closed — absence NEVER degrades to allow)");
    await chainTurn(rig, "P17-R14-W23-TURN-A-BEFORE-CONCESSION");
    assert.strictEqual(rig.rt, rtRef, "STEP 2: THE SAME ChatRuntime instance served the turn");
    const dA = denials(rig);
    assert.equal(dA.length, 1, "the pre-concession attempt is refused at the dispatch boundary");
    assert.equal(dA[0].tool, OP, "the refusal names the SAME operation of the chain");
    assert.ok(String(dA[0].reason ?? "").includes("policy_unavailable"), "the frozen denial code is carried verbatim");
    assert.equal(rig.invocations().length, 0, "ZERO actual invocations before the concession (the INDEPENDENT counter)");
    assert.equal(rig.effectFiles().length, 0, "ZERO effect files before the concession");

    // ==================================================================
    // STEP 5 — the concession via the REAL browser: the REAL chromium
    // drives the REAL WebUI permission editor on the LIVE gateway (the
    // SAME RPCs the editor consumes: administration.preview ->
    // administration.apply -> the Riscontro).
    // ==================================================================
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, port1);
    await clickAttr(page, "[data-admopen]");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // The VERIFIED IDENTITY is the READ-ONLY field (NEVER editor-mutable):
    // the editor edits EXACTLY Luca's host-verified principal.
    const ident = await page.evaluate(() => {
      const el = document.querySelector("[data-admeditor] .dash-metarow code");
      const inp = document.querySelector("[data-admeditor] input[id*='ident'], [data-admeditor] input[value*='principal:']");
      return { shown: el ? (el.textContent ?? "").trim() : "", mutable: Boolean(inp) };
    });
    assert.equal(ident.shown, LUCA_PRINCIPAL, "the editor shows Luca's host-verified principal READ-ONLY");
    assert.equal(ident.mutable, false, "the verified identity is NEVER editor-mutable");
    // The conceded operation rides the canonical actionWhitelist field
    // (the field the proposal reads — the R04 contract).
    const fieldSet = await page.evaluate(() => {
      const el = document.getElementById("adm-strumenti") as HTMLInputElement | null;
      if (!el) return false;
      el.value = "write_file";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el.value;
    });
    assert.equal(fieldSet, "write_file", "the editor form carries the SAME operation of the chain");
    // The side-effect-free PREVIEW (the Operazione/Prima/Dopo table + the
    // BC02 identity handles).
    await clickAttr(page, "[data-admpreview]");
    await page.waitForSelector("[data-admapply]", { timeout: 8000 });
    const previewDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        hasPreviewId: /previewId/.test(txt),
        hasExpectedVersion: /expectedVersion/.test(txt),
        hasTable: /Operazione \/ Prima \/ Dopo/.test(txt),
      };
    });
    assert.ok(previewDom.hasPreviewId && previewDom.hasExpectedVersion, "the preview phase carries the BC02 identity handles");
    assert.ok(previewDom.hasTable, "the Operazione/Prima/Dopo table is rendered");
    // The CONFIRM (the CAS apply tied to the preview identity) + the
    // RISCONTRO (the authoritative re-read).
    await clickAttr(page, "[data-admapply]");
    const receiptSeen = await pollDom(page, (t) => t.includes("Riscontro — applicazione verificata"));
    assert.ok(receiptSeen, "the Riscontro phase appears after the REAL-browser confirm");
    // The DISK enforcement boundary: version 0 -> 1; the record binds
    // EXACTLY Luca's host-verified principal; the conceded operation is
    // THE SAME OPERATION of the chain (write_file).
    const doc1 = readStoreDoc(gwDir);
    assert.equal(doc1.version, 1, "the CAS advanced the store to version 1 (ONE write)");
    assert.equal(doc1.entries.length, 1, "EXACTLY ONE record");
    assert.equal(doc1.entries[0].principalId, LUCA_PRINCIPAL, "the record binds EXACTLY Luca's host-verified principal");
    assert.deepEqual(doc1.entries[0].policy?.actionWhitelist, [OP], "the conceded operation IS write_file (WebUI + runtime COINCIDE)");

    // ==================================================================
    // STEP 6 + 7 — the operation requested through the governed path on
    // THE SAME ChatRuntime instance + THE SAME conversation: the SAME
    // seam object (NO re-injection) resolves the conceded policy LIVE and
    // the runtime executes EXACTLY ONE controlled effect (the
    // INDEPENDENT invocation counter is the proof).
    // ==================================================================
    assert.notEqual(rig.seam.policy, undefined, "THE SAME seam object resolves the conceded policy LIVE (NO re-injection between turns)");
    assert.deepEqual(rig.seam.policy?.actionWhitelist, [OP], "the LIVE seam consumes the SAME policy the browser conceded");
    await chainTurn(rig, "P17-R14-W23-TURN-B-AFTER-CONCESSION");
    assert.strictEqual(rig.rt, rtRef, "STEP 2: THE SAME ChatRuntime instance served the turn");
    const dB = denials(rig);
    assert.equal(dB.length, 1, "the conceded turn produced NO NEW dispatch refusal");
    const invsB = rig.invocations();
    assert.equal(invsB.length, 1, "EXACTLY ONE actual invocation (the INDEPENDENT counter — NOT a file count)");
    assert.equal(invsB[0].seq, 1);
    assert.equal(invsB[0].tool, OP, "the executed invocation IS the SAME operation of the chain");
    assert.equal(invsB[0].content, MARKER, "the executed invocation carries the controlled effect content");
    assert.equal(new Set(invsB.map((i) => i.executionId)).size, 1, "each execution is individually identified (the unique executionId)");
    assert.ok(rig.effectFiles().includes(EFFECT_FILE), "the effect file is the scripted one");
    assert.equal(readFileSync(join(rig.effectsDir, EFFECT_FILE), "utf8"), MARKER, "the effect content is the scripted marker (the REAL write_file dispatch)");

    // ==================================================================
    // STEP 8 — the revocation via the SAME browser (the SAME chromium
    // session): the REAL editor revoke path (Revoca autorizzazioni ->
    // Anteprima revoca -> Conferma revoca -> Riscontro).
    // ==================================================================
    await clickAttr(page, "[data-admclose]");
    // The person panel REMAINS open after the close (DASH.person
    // persists): the editor entry point is ALREADY rendered. The card
    // click is the FALLBACK ONLY (a card click TOGGLES the panel — it is
    // NEVER performed while the panel is open).
    let hasEntry = await page.evaluate(() => Boolean(document.querySelector("[data-admopen]")));
    if (!hasEntry) {
      await page.evaluate((subj: string) => {
        const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
        const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
        if (card) (card as HTMLElement).click();
      }, LUCA_PRINCIPAL);
      await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
      hasEntry = await page.evaluate(() => Boolean(document.querySelector("[data-admopen]")));
    }
    assert.ok(hasEntry, "the editor entry point is re-rendered for Luca (the record NOW exists => the revoke path is reachable)");
    await clickAttr(page, "[data-admopen]");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    const revokeEntry = await page.evaluate(() => Boolean(document.querySelector("[data-admrevoca]")));
    assert.ok(revokeEntry, "the 'Revoca autorizzazioni…' entry point EXISTS (the record is present)");
    await clickAttr(page, "[data-admrevoca]");
    await page.waitForSelector("[data-admrevokopreview]", { timeout: 5000 });
    await clickAttr(page, "[data-admrevokopreview]");
    await page.waitForSelector("[data-admrevokeapply]", { timeout: 8000 });
    await clickAttr(page, "[data-admrevokeapply]");
    const revokeReceipt = await pollDom(page, (t) => t.includes("Riscontro — revoca applicata"));
    assert.ok(revokeReceipt, "the revocation Riscontro appears after the REAL-browser confirm");
    // The DISK enforcement boundary: version 1 -> 2; the record REMOVED.
    const doc2 = readStoreDoc(gwDir);
    assert.equal(doc2.version, 2, "the CAS advanced the store to version 2 (the revocation is durable)");
    assert.equal(doc2.entries.length, 0, "the durable record is REMOVED");
    // THE SAME seam object resolves NO policy again (LIVE — no cache, no
    // re-injection).
    assert.equal(rig.seam.policy, undefined, "THE SAME seam object resolves NO policy after the revocation (LIVE re-read)");

    // ==================================================================
    // STEP 9 + 10 — a NEW request on the EXISTING conversation (THE SAME
    // ChatRuntime instance, THE SAME session id): the refusal lands
    // BEFORE the effect and the INDEPENDENT counter is FROZEN.
    // ==================================================================
    await chainTurn(rig, "P17-R14-W23-TURN-C-AFTER-REVOCATION");
    assert.strictEqual(rig.rt, rtRef, "STEP 2: THE SAME ChatRuntime instance served the turn");
    const dC = denials(rig);
    assert.equal(dC.length, 2, "EXACTLY ONE NEW dispatch-boundary refusal (the post-revocation attempt)");
    assert.equal(dC[1].tool, OP);
    assert.ok(String(dC[1].reason ?? "").includes("policy_unavailable"), "the frozen denial code is carried verbatim");
    assert.equal(rig.invocations().length, 1, "the INDEPENDENT invocation counter is FROZEN at EXACTLY ONE (refusal BEFORE the effect)");
    assert.equal(readFileSync(join(rig.effectsDir, EFFECT_FILE), "utf8"), MARKER, "the effect is UNCHANGED (the refusal precedes ANY write)");

    // ==================================================================
    // STEP 11 — the restart + the re-verification of the refusal: the
    // gateway SEQUENTIALLY restarts over the SAME dataDir (ONE instance at
    // any point in time); the durable record is re-read; THE SAME
    // ChatRuntime + THE SAME seam + THE SAME conversation refuse the SAME
    // operation — the refusal is re-derived from the DURABLE record.
    // ==================================================================
    await gw!.stop();
    gw = null;
    const gw2 = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p16Dashboard: DASH_GATE,
      p17Administration: P17_GATE,
    } as never, gwDir);
    await gw2.start();
    try {
      const st2 = await tokenRpc(gw2.boundPort, "administration.status");
      assert.equal(st2.ok, true, "the restarted gateway serves the administration surface");
      const docR = st2.result as { version: number; entries: unknown[] };
      assert.equal(docR.version, 2, "the restarted store re-read version 2 from disk");
      assert.equal(docR.entries.length, 0, "the revoked record did NOT resurrect");
      const eff2 = await tokenRpc(gw2.boundPort, "administration.effective", { binding: BIND_LUCA, action: OP });
      assert.equal((eff2.result as { state: string }).state, "not_verifiable", "the administration consultation FAILS CLOSED after the restart");
      await chainTurn(rig, "P17-R14-W23-TURN-D-AFTER-RESTART");
      assert.strictEqual(rig.rt, rtRef, "STEP 2: THE SAME ChatRuntime instance survived the restart");
      const dD = denials(rig);
      assert.equal(dD.length, 3, "EXACTLY ONE NEW refusal after the restart (the refusal PERSISTS — NO resurrection)");
      assert.ok(String(dD[2].reason ?? "").includes("policy_unavailable"), "the frozen denial code is carried verbatim after the restart");
      assert.equal(rig.invocations().length, 1, "the TOTAL invocation counter is STILL EXACTLY ONE after the restart");
      assert.equal(readFileSync(join(rig.effectsDir, EFFECT_FILE), "utf8"), MARKER, "the TOTAL effect is STILL the ONE controlled effect after the restart");
      assert.equal(rig.sessions.get(SESSION)?.id, SESSION, "STEP 3: the SAME conversation persisted across the restart");
    } finally {
      try { await gw2.stop(); } catch { /* already stopped */ }
    }

    // ==================================================================
    // THE MATRIX REGISTRATION (W23 completes the W17-W22 matrix — the
    // suite ids exist in the manifest with existing paths).
    // ==================================================================
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as { suites: Array<{ id: string; path: string }> };
    const matrix: Array<[string, string]> = [
      ["W17", "g001-p17r06-policy-runtime"],
      ["W18", "g001-p17r07-rpc-authority"],
      ["W19", "g001-p17r08-preview-validity"],
      ["W20", "g001-p17r09-tool-authority"],
      ["W21", "g001-p17r10-dynamic-invalidation"],
      ["W22", "g001-p17r12-fault-injection"],
      ["W23", "g001-p17r14-integrated-chain"],
    ];
    for (const [witness, id] of matrix) {
      const entry = manifest.suites.find((s) => s.id === id);
      assert.ok(entry !== undefined, witness + " is registered in the manifest (" + id + ")");
      assert.ok(existsSync(join(__dirname, "..", "..", entry!.path)), witness + " suite path exists (" + entry!.path + ")");
    }
    const own = manifest.suites.find((s) => s.id === "g001-p17r14-integrated-chain");
    assert.ok(own, "the W23 suite is registered in the manifest");
    assert.equal(own!.isolation, "temp-dir");
    assert.equal(own!.portPolicy, "dynamic");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    if (gw) { try { await gw.stop(); } catch { /* already stopped */ } }
    rig.close();
    provider.close();
    rmSync(gwDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// THE CONTROLS — the SEAM-ABSENT baseline stands byte-identically + the
// gate-ABSENT gateway creates NO administration surface (the witness is
// attributable: every absence is backed by a presence control and vice
// versa).
// ===========================================================================

test("P17-R14-CTRL: the SEAM-ABSENT governed dispatch stands on the UNCHANGED AUTH-06 path (the effect is written; ZERO channel refusals) + the gate-ABSENT gateway registers NO administration RPC and creates NO p17 file", async () => {
  // ---- CTRL-A: the SEAM-ABSENT baseline (the opt-in is absent => the
  // baseline is byte-identical: the SAME operation dispatches through the
  // UNCHANGED AUTH-06 path — the R06/R12 control pattern).
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p17r14-eff-base-"));
  const script = writeEffectScript(effectsDir, MARKER, EFFECT_FILE);
  const rigBase = await startChatRig("r14base-", script, {}, effectsDir);
  try {
    const before = rigBase.provider.requests.length;
    const rtBase = rigBase.runtime(undefined);
    await rtBase.chat("p16e-main", "P17-R14-CTRL-A-BASELINE-NO-SEAM", { principalId: "p16e-host", governedContext: true } as never);
    assert.ok(rigBase.provider.requests.length > before, "the baseline turn produced a captured provider request (vacuity guard)");
    assert.equal(rigBase.effectFiles().length, 1, "CTRL-A: the seam-ABSENT governed turn dispatched through the UNCHANGED AUTH-06 path (the effect is written)");
    assert.equal(rigBase.events.filter((e) => e.event === "oi.dispatch.denied").length, 0, "CTRL-A: ZERO channel refusals (the baseline stands)");
  } finally {
    rigBase.close();
    rmSync(effectsDir, { recursive: true, force: true });
  }

  // ---- CTRL-B: the gate-ABSENT gateway (the production baseline): EVERY
  // administration RPC refuses with "unknown method" and NO <dataDir>/p17/
  // file is ever created.
  const dirB = mkdtempSync(join(tmpdir(), "oi-p17r14-gwbase-"));
  const providerB = await controlledGatewayProvider();
  seedGatewayFiles(dirB, providerB.url);
  const gwB = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
  } as never, dirB);
  await gwB.start();
  try {
    const st = await tokenRpc(gwB.boundPort, "administration.status");
    assert.equal(st.ok, false, "the administration surface is NOT served (the gate is ABSENT)");
    assert.match(String(st.error ?? ""), /unknown method/, "the refusal is the explicit unknown-method code");
    assert.equal(existsSync(join(dirB, "p17")), false, "NO p17 file is ever created (the production baseline is byte-identical)");
  } finally {
    try { await gwB.stop(); } catch { /* already stopped */ }
    providerB.close();
    rmSync(dirB, { recursive: true, force: true });
  }
});
