/**
 * G001-P17-R19 (REV-G-001-66 — the FINAL integration intervention,
 * authorized OFFLINE) — W27: the GATEWAY ADOPTION witness (the conclusive
 * integration proof of the DURABLE operator revocation at the GATEWAY
 * configuration surface — the R19-A wiring).
 *
 * THE R19-A CHANGE (the ONLY governed-file change — ADDITIVE + GATED):
 * the gateway `p17Administration` config type carries the new optional
 * field `durableOperatorRevocation?: boolean` and the service construction
 * passes it through (`...(gate.durableOperatorRevocation !== undefined ?
 * { durableOperatorRevocation: gate.durableOperatorRevocation } : {})`).
 * The R15 SERVICE seam already resolves the composition
 * (`#durableOperatorRevocation = opts.durableOperatorRevocation === true &&
 * this.#dynamicOperatorRevocation`), so the wiring is PURELY ADDITIVE:
 *   - ABSENT => the R10-R18 baseline stands BYTE-IDENTICALLY (the
 *     revocation overlay is HOST-SIDE RUNTIME state; a restart re-derives
 *     the base set from the host configuration — the documented R10 honest
 *     limit);
 *   - PRESENT (strictly true) AND the R10 `dynamicOperatorRevocation` seam
 *     ALSO strictly true => the revocation DECISION is persisted through
 *     the EXISTING authoritative primitive (the P17AdminPolicyStore CAS —
 *     the R15 reserved marker record inside the SAME versioned document;
 *     NO second IAM, NO parallel registry) and a RESTART on the SAME
 *     dataDir RE-DERIVES the revocation set from the DURABLE document.
 *     The ACTUAL available capacity is EXPLICIT: the durable revocation
 *     requires BOTH seams (durable WITHOUT dynamic is INERT). The governed
 *     administrative mode can NEVER declare a permanent revocation through
 *     the VOLATILE overlay ALONE.
 *
 * THE DOCUMENTED LIMIT (the directive: "Se la superficie Gateway attuale
 * riconosce unicamente un'identità amministrativa indistinta, documentare
 * il limite e proporre la minima composizione host-verificata necessaria.
 * Non fabbricare due operatori semplicemente cambiando un identificatore
 * fornito dal client."):
 *   - the CURRENT gateway RPC surface resolves the administrative operator
 *     from the runtime AuthCtx ONLY (P17AdministrationService.operatorFrom):
 *     the token holder => "admin"; a paired device => its deviceId — BUT
 *     every administration.* / dashboard.matrix RPC is UNMAPPED in
 *     SCOPE_FOR_METHOD ("*" fail-closed), so a device caller NEVER reaches
 *     them. The live RPC surface therefore recognizes ONE indistinct
 *     administrative identity ("admin") — two LIVE concurrent admin
 *     callers cannot be distinguished through it.
 *   - THE MINIMAL HOST-VERIFIED COMPOSITION (implemented here, NO new
 *     surface): the host-authorized identity set
 *     `hostAuthorizedIdentities: ["admin", "admin-beta"]` (host-maintained;
 *     NO second IAM) carries the genuine distinction — A = "admin" (the
 *     identity the surface actually authenticates: the token holder) and
 *     B = "admin-beta" (the second HOST-CONFIGURED identity). The witness
 *     NEVER fabricates an operator by changing a client-provided
 *     identifier: B's identity is a HOST configuration fact; the revocation
 *     target is validated by the service against the CURRENT effective set
 *     (a successful revocation DIRECTLY proves B was host-authorized).
 *   - B's authority rows are verified at the boundaries the SAME host set
 *     feeds: the service reconstruction (the EXACT construction the gateway
 *     performs — a FRESH P17AdminPolicyStore load + a FRESH
 *     P17AdministrationService over the SAME dataDir), the DURABLE CAS
 *     document re-read from DISK, the REAL gateway restart, and the REAL
 *     RPC surface (administration.revokeOperator). The honest residual
 *     limit: the gateway surface does NOT yet expose an
 *     administration.restoreOperator RPC — the restoration runs through
 *     the service's EXCLUSIVE restoreOperator entry (the R15 composition);
 *     the minimal future composition would be an RPC handler under the
 *     SAME gate + SAME seam (recorded here, NEVER fabricated).
 *
 * THE W27 WITNESS (the 10 directive steps — every step reaches the ACTUAL
 * enforcement boundary with a DIRECTLY-OBSERVED outcome; NEVER a vacuous
 * assertion, NEVER a textual reply as proof):
 *   W27-1  A and B are authorized administrators => BOTH operational
 *          (A: the REAL RPC administration.status — operator "admin";
 *          B: the host set membership — the service reconstruction over
 *          the SAME dataDir authorizes B + issues B's preview handle);
 *   W27-2  B's authority covers the dashboard + preview data (the REAL
 *          WebUI row: the REAL playwright chromium against the LIVE
 *          gateway — the dashboard projection is VISIBLE, the editor
 *          opens, and the W23 COMPLEMENTARY CONTROL selects the capability
 *          through the VISIBLE checkbox ONLY — a REAL click on
 *          #adm-ck-chat ("Messaggi in chat", a capability of the
 *          SYNTHETIC catalog), the canonical field sync is OBSERVED
 *          read-only, the preview renders the rows; the DOM is NEVER
 *          altered directly);
 *   W27-3  A revokes B through the REAL RPC (administration.revokeOperator
 *          { target: "admin-beta" }) => the DURABLE decision: the R15
 *          reserved marker is persisted through the CAS (re-read from
 *          DISK) + the open connection receives the
 *          administration.invalidated push (reason "operator_privilege_
 *          loss", the effective-set SIZE 1 — NEVER the set);
 *   W27-4  B keeps the connection => NEW privileged operations REFUSED
 *          (the service reconstruction — the gateway's OWN construction —
 *          authorizes NO administration for B: administration_not_
 *          authorized on authorizeOperator + preview);
 *   W27-5  B attempts the PREVIOUS confirmation (the handle issued while
 *          B was operational) => REFUSED (administration_not_authorized —
 *          the authority step lands FIRST) + ZERO store-version movement;
 *   W27-6  the dashboard.matrix perimeter: the authenticated host operator
 *          reaches the projection; a PAIRED DEVICE caller is REFUSED (the
 *          "*" fail-closed perimeter — the privileged projection is NEVER
 *          exposed to an unauthorized principal; the revoked identity has
 *          NO live caller);
 *   W27-7  the REAL gateway RESTART on the SAME dataDir => the revocation
 *          is PRESERVED (the marker survives the re-read; the LOAD-BEARING
 *          row: a SECOND revokeOperator { target: "admin-beta" } through
 *          the REAL RPC is REFUSED with revocation_target_unknown — B is
 *          NOT in the effective set; under the R19-A wiring ABSENT the
 *          SAME call would SUCCEED — W27-MUT proves the contrast);
 *   W27-8  B reconnects => the admin authority is STILL absent (a FRESH
 *          authorization for B: administration_not_authorized);
 *   W27-9  A operates => SUCCESS on the RESTARTED gateway (the REAL RPC
 *          administration.preview -> administration.apply — the CAS lands
 *          Luca's record beside the durable marker);
 *   W27-10 A explicitly RESTORES B => the authority is restored (the
 *          EXCLUSIVE service restoreOperator — the marker is REMOVED
 *          through the SAME CAS; a FRESH reconstruction authorizes B; the
 *          restoration is DURABLE: a THIRD gateway re-derives B as
 *          authorized — the revocation probe succeeds again).
 *
 * THE LAST-ADMIN PROTECTION is PRESERVED (W27-7b): after B's revocation
 * the effective set is [A]; A attempting to remove the LAST admin (A
 * itself) is REFUSED (last_admin_operator_removal) + A RETAINS the access.
 * The marker is UNTOUCHABLE through the policy-proposal path (a proposal
 * targeting the marker id is refused proposal_invalid — deleting a P17
 * record can NEVER accidentally restore a revoked operator).
 *
 * THE MUTATION CHECK (W27-MUT — capable of FAILING): the SAME chain is
 * run on a gateway wired WITHOUT the R19-A field (`dynamicOperator
 * Revocation:true, durableOperatorRevocation:false` — the pre-R19
 * composition): the restart RE-ENABLES B (the second revocation SUCCEEDS
 * — the implicit re-enablement the durable seam fixes). The W27-7
 * refusal row FAILS under the mutation => the R19-A wiring is LOAD-BEARING
 * and the witness is NEVER vacuous.
 *
 * THE SEAM PATTERN: ABSENT => the production baseline is byte-identical
 * (W27-BASELINE: the gate-ABSENT gateway registers NO administration RPC
 * and creates NO p17 file; the dynamic:false + durable:true composition
 * leaves administration.revokeOperator UNREGISTERED — the R15 service
 * resolution is fail-closed). PRESENT => additive, reversible, fail-closed.
 * NO second IAM / NO parallel registry / NO new effect kernel: the EXISTING
 * P17AdminPolicyStore CAS + the P17AdministrationService + the GrantsStore
 * + the EXISTING gateway RPC surface are REUSED.
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the single-identity live RPC surface (the documented limit above);
 *   - the restart is the REAL in-process sequential gateway restart over
 *     the SAME dataDir (the R14 step-11 methodology — a FULL process
 *     interruption is the R12 SIGKILL subject, NOT this suite);
 *   - the restoration has NO gateway RPC yet (the minimal future
 *     composition recorded above);
 *   - the WebUI row is the LIVE-surface grounding (the dashboard + the
 *     editor + the checkbox control ride the REAL chromium); the B-specific
 *     authority rows are at the authority boundary the host set feeds
 *     (the reconstruction + the CAS + the restart).
 *
 * OFFLINE: loopback only; synthetic identities; NO Spark inference; NO
 * real communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { GrantsStore } from "../../packages/core/src/index.ts";
import {
  P17AdministrationService,
  P17_REVOCATION_ID_PREFIX,
  P17_REVOCATION_NOTE,
  isP17RevocationMarker,
} from "../../packages/gateway/src/p17-administration.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyDocument, P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import {
  REPRESENTATIVE_PEOPLE, REPRESENTATIVE_DEVICES, REPRESENTATIVE_GRANTS,
  REPRESENTATIVE_DISPLAY_NAMES, REPRESENTATIVE_DISPLAY_PROFILES,
  representativePolicyFor,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, tokenRpc, deviceRpc, pairDevice, controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic identities (OFFLINE — synthetic ONLY; NO real credentials).
// The MINIMAL HOST-VERIFIED COMPOSITION (the documented limit above):
// A = the host identity the gateway RPC surface ACTUALLY authenticates
// (the token holder => operatorFrom "admin"); B = the SECOND host-
// configured identity of the SAME host-maintained set. NO operator is
// fabricated by changing a client-provided identifier.
// ===========================================================================

const ALPHA = "admin";
const BETA = "admin-beta";
const HOST_IDENTITIES: readonly string[] = [ALPHA, BETA];

/** Luca — the host-verified interlocutor of the witness perimeter (the
 *  REPRESENTATIVE synthetic dataset; clearly labelled SYNTHETIC). */
const LUCA = REPRESENTATIVE_PEOPLE.find((p) => p.id === "collab-readonly")!;
const BINDING: ChannelBinding = LUCA.binding;
const LUCA_PRINCIPAL = derivePrincipal(BINDING);

/** The explicit host administration policy (the BC04 delegable ceiling —
 *  it covers EVERY capability the witness proposals delegate). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat"],
  privilegedActions: ["administration"],
};

/** The dashboard gate's own policy (the R14/R16 pattern). */
const DASH_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration"],
  privilegedActions: ["administration"],
};

/** The witness-side proposal (the unit of B's "previous preview" + the
 *  post-restart authority rows). */
const RIG_PROPOSAL = {
  target: "rec-witness",
  principalId: "principal:whatsapp:acct-witness:sender:snd-witness",
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat"], authorizedRecipients: ["conv-witness"] },
};

/** The REAL-RPC proposal of A's step-9 operation ( Luca's host-verified
 *  principal; the capability rides the delegable ceiling). */
const RPC_PROPOSAL = {
  target: "rec-r19-luca",
  principalId: LUCA_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat"], authorizedRecipients: [BINDING.conversation as string] },
};

// ===========================================================================
// The rig helpers: the REAL gateway (the R15/R16 pattern) + the service
// reconstruction (the EXACT construction the gateway performs) + the DISK
// enforcement boundary + the WS event capture.
// ===========================================================================

const _require = createRequire(import.meta.url);
interface WSLike { send(data: string): void; close(): void; on(event: string, handler: (arg: never) => void): void }
const WsCtor = (_require(_require.resolve("ws", { paths: [fileURLToPath(new URL("../../packages/gateway/", import.meta.url))] })) as { WebSocket: new (url: string) => WSLike }).WebSocket;

type StreamEvent = { topic: string; data: Record<string, unknown> };

/** The WS event capture on an OPEN connection (the "B keeps the connection"
 *  observation: the invalidation push arrives on the live connection). */
function openEventStream(port: number): { events: StreamEvent[]; waitFor: (topic: string, timeoutMs: number) => Promise<StreamEvent | undefined>; close: () => void } {
  const events: StreamEvent[] = [];
  const ws = new WsCtor("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(TOKEN));
  ws.on("message", (raw: unknown) => {
    try {
      const m = JSON.parse(String(raw)) as { type?: string; topic?: string; data?: Record<string, unknown> };
      if (m && m.type === "event" && typeof m.topic === "string") events.push({ topic: m.topic, data: m.data ?? {} });
    } catch { /* an unparseable frame NEVER breaks the capture */ }
  });
  const waitFor = async (topic: string, timeoutMs: number): Promise<StreamEvent | undefined> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = events.find((e) => e.topic === topic);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    return undefined;
  };
  return { events, waitFor, close: () => { try { ws.close(); } catch { /* noop */ } } };
}

type ServiceRig = {
  service: P17AdministrationService;
  auditEvents: Array<{ event: string; meta?: Record<string, unknown> }>;
  invalidationEvents: Array<Record<string, unknown>>;
};

/** The service reconstruction over the SAME dataDir — the EXACT
 *  construction the gateway performs (a FRESH P17AdminPolicyStore load + a
 *  FRESH P17AdministrationService). The R15/R16 rig pattern. */
function buildServiceRig(dataDir: string, opts: { dynamic?: boolean; durable?: boolean } = {}): ServiceRig {
  const store = new P17AdminPolicyStore({ dataDir });
  const auditEvents: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const invalidationEvents: Array<Record<string, unknown>> = [];
  const service = new P17AdministrationService({
    store,
    hostAuthorizedIdentities: () => [...HOST_IDENTITIES],
    administrationPolicy: ADMIN_POLICY,
    grants: new GrantsStore(dataDir),
    devices: { all: () => [] },
    audit: { note: (event, meta) => { auditEvents.push({ event, meta }); } },
    pushInvalidation: (ev) => { invalidationEvents.push(ev as Record<string, unknown>); },
    ...(opts.dynamic !== undefined ? { dynamicOperatorRevocation: opts.dynamic } : {}),
    ...(opts.durable !== undefined ? { durableOperatorRevocation: opts.durable } : {}),
  });
  return { service, auditEvents, invalidationEvents };
}

/** Read the authoritative document from DISK (the enforcement boundary —
 *  NEVER a client-side echo). */
function readDoc(dataDir: string): P17PolicyDocument {
  return JSON.parse(readFileSync(join(dataDir, "p17", "admin-policy.json"), "utf8")) as P17PolicyDocument;
}

/** The refusal code of a failed Result ("" when ok). */
function codeOf(r: { ok: boolean; code?: string }): string {
  return r.ok ? "" : String(r.code ?? "");
}

/** The REAL gateway config (the R19-A wiring: the durable field rides the
 *  gate ONLY when PRESENT — the ABSENT composition keeps the R10-R18
 *  baseline byte-identically). */
function gatewayConfig(opts: { dynamic: boolean; durable: boolean }): Record<string, unknown> {
  const p17: Record<string, unknown> = {
    enabled: true,
    hostAuthorizedIdentities: [...HOST_IDENTITIES],
    administrationPolicy: ADMIN_POLICY,
    bindings: [BINDING],
    policyFor: representativePolicyFor,
    dynamicOperatorRevocation: opts.dynamic,
  };
  if (opts.durable !== undefined) p17.durableOperatorRevocation = opts.durable;
  return {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: [ALPHA],
      administrationPolicy: DASH_POLICY,
      bindings: [BINDING],
      policyFor: representativePolicyFor,
      memoryNamespaces: ["oi.rep"],
      display: { names: REPRESENTATIVE_DISPLAY_NAMES, profiles: REPRESENTATIVE_DISPLAY_PROFILES },
    },
    p17Administration: p17,
  };
}

/** Seed the EXISTING host surfaces (the SAME registry/profiles/grants the
 *  dashboard + editor project — NO new store; the R11 editorRig pattern). */
function seedHostSurfaces(gw: Gateway): void {
  const now = Date.now();
  for (const d of REPRESENTATIVE_DEVICES) {
    gw.registry.register({
      id: d.id, name: d.alias, kind: "mobile", status: d.online ? "connected" : "offline",
      capabilities: [], connectedAt: now, lastSeen: now,
    });
    gw.profiles.save(d.id, { trusted: d.trusted, alias: d.alias });
  }
  for (const g of REPRESENTATIVE_GRANTS) gw.grants.grant(g.deviceId, g.tool);
}

// ===========================================================================
// The REAL browser (the R04/R11/R14 pattern — the REAL playwright chromium
// against the LIVE loopback WebUI; the short-tmp/user-data-dir launch).
// ===========================================================================

type PlaywrightLike = {
  chromium: {
    launchPersistentContext(dir: string, o: Record<string, unknown>): Promise<{ newPage(): Promise<PageLike>; close(): Promise<void> }>;
  };
};
type PageLike = {
  goto(url: string): Promise<void>;
  waitForSelector(sel: string, o?: { timeout?: number }): Promise<void>;
  click(sel: string): Promise<void>;
  evaluate<R>(fn: (...args: unknown[]) => R, ...args: unknown[]): Promise<R>;
};
function loadPlaywright(): PlaywrightLike {
  try {
    return _require(_require.resolve("playwright", { paths: ["/usr/lib/node_modules"] })) as PlaywrightLike;
  } catch {
    return _require("/usr/lib/node_modules/playwright") as PlaywrightLike;
  }
}

async function launchChromium(): Promise<{ browser: { close(): Promise<void> }; page: PageLike; cleanup(): void }> {
  const shortTmp = mkdtempSync("/tmp/p17r19-");
  const shortProfile = mkdtempSync("/tmp/p17r19-prof-");
  const pw = loadPlaywright();
  const browser = await pw.chromium.launchPersistentContext(shortProfile, {
    executablePath: "/home/mhaway/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    env: { ...process.env, TMPDIR: shortTmp, TMP: shortTmp, TEMP: shortTmp },
    viewport: { width: 1440, height: 900 },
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

/** Open the dashboard + Luca's person panel (the REAL UI flow — the
 *  established R14 pattern). */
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

// ===========================================================================
// W27 — THE CONCLUSIVE INTEGRATION CHAIN (the 10 directive steps).
// ===========================================================================

test("W27: the GATEWAY ADOPTION — A + B host-authorized (BOTH operational) -> B's dashboard + preview data visible (the REAL WebUI + the W23 complementary checkbox control) -> A revokes B through the REAL RPC (the DURABLE CAS decision + the open-connection invalidation) -> B's new operations + the previous confirmation REFUSED -> the dashboard.matrix perimeter -> the REAL gateway RESTART preserves the revocation (the second revocation REFUSED — revocation_target_unknown) -> B reconnects WITHOUT authority -> A operates on the restarted gateway -> A explicitly restores B (the durable restoration)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p17r19-w27-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dataDir, provider.url);
  let gw: Gateway | null = new Gateway(gatewayConfig({ dynamic: true, durable: true }) as never, dataDir);
  await gw.start();
  seedHostSurfaces(gw);
  const port1 = gw.boundPort;
  let stream: ReturnType<typeof openEventStream> | null = null;
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    // ==================================================================
    // W27-1 — A and B are authorized administrators => BOTH OPERATIONAL.
    //   A: the REAL RPC surface (the token holder => operator "admin").
    //   B: the SECOND host-configured identity of the SAME host-maintained
    //      set — the service reconstruction (the gateway's OWN construction)
    //      authorizes B + issues B's preview handle (the "previous"
    //      confirmation of W27-5).
    // ==================================================================
    const st1 = await tokenRpc(port1, "administration.status");
    assert.ok(st1.ok, "W27-1: A (the host operator) is served by administration.status over the REAL RPC: " + String(st1.error ?? ""));
    const st1Val = st1.result as { version: number; entries: unknown[]; operator: string };
    assert.equal(st1Val.operator, "admin", "W27-1: the RPC surface authenticates the operator as the host identity 'admin' (operatorFrom — the documented single-identity surface)");
    assert.equal(st1Val.version, 0, "W27-1: the authoritative store starts EMPTY (version 0)");
    assert.equal(st1Val.entries.length, 0, "W27-1: NO record exists yet");

    const rigPre = buildServiceRig(dataDir, { dynamic: true, durable: true });
    assert.ok(rigPre.service.authorizeOperator(ALPHA).ok, "W27-1: A is operational (the reconstruction authorizes A)");
    const authB1 = rigPre.service.authorizeOperator(BETA);
    assert.ok(authB1.ok, "W27-1: B is operational (B is a member of the HOST-authorized identity set — the reconstruction authorizes B): " + (authB1.ok ? "" : authB1.reason));
    const pvBetaPre = rigPre.service.preview(RIG_PROPOSAL, BETA);
    assert.ok(pvBetaPre.ok, "W27-1: B's preview is issued WHILE B is operational: " + (pvBetaPre.ok ? "" : pvBetaPre.reason));
    if (!pvBetaPre.ok) throw new Error("unreachable");
    const betaPreview = pvBetaPre.value;

    // ==================================================================
    // W27-2 — B's authority covers the dashboard + preview data (the REAL
    //   WebUI row). The W23 COMPLEMENTARY CONTROL: the capability selection
    //   rides the VISIBLE checkbox ONLY (a REAL click — NOT page.evaluate
    //   on el.value; the DOM is NEVER altered directly).
    // ==================================================================
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, port1);
    // The dashboard projection is VISIBLE (the host person card + panel).
    const panelVisible = await page.evaluate(() => {
      const panel = document.querySelector(".dash-panel[data-dashpanel]");
      return { present: Boolean(panel), text: panel ? (panel.textContent ?? "").slice(0, 400) : "" };
    });
    assert.ok(panelVisible.present, "W27-2: the person panel is rendered (the dashboard data is visible)");
    assert.ok(panelVisible.text.length > 0, "W27-2: the panel carries the projected host state (non-empty)");
    // The editor opens through the REAL entry point.
    await page.click("[data-admopen]");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // ---- THE W23 COMPLEMENTARY CONTROL (the visible checkbox ONLY).
    const ckBefore = await page.evaluate(() => {
      const ck = document.getElementById("adm-ck-chat") as HTMLInputElement | null;
      return ck ? { present: true, checked: ck.checked } : { present: false, checked: null };
    });
    assert.ok(ckBefore.present && ckBefore.checked === false, "W27-2: the 'Messaggi in chat' checkbox EXISTS and starts UNCHECKED (the editor opens WITHOUT implicit changes)");
    // The REAL click on the VISIBLE checkbox (a genuine user interaction —
    // the capability of the SYNTHETIC catalog; NO DOM alteration).
    await page.click("#adm-ck-chat");
    const ckAfter = await page.evaluate(() => {
      const ck = document.getElementById("adm-ck-chat") as HTMLInputElement | null;
      const field = document.getElementById("adm-strumenti") as HTMLInputElement | null;
      return { checked: ck ? ck.checked : null, fieldValue: field ? field.value : null };
    });
    assert.equal(ckAfter.checked, true, "W27-2 (W23 complementary): the REAL click CHECKS the visible checkbox (the capability is selected through the visible user control)");
    assert.ok(typeof ckAfter.fieldValue === "string" && ckAfter.fieldValue.split(",").map((s) => s.trim()).includes("chat"), "W27-2 (W23 complementary): the checkbox -> canonical-field sync carries the SAME capability (the field is OBSERVED read-only — NEVER set through page.evaluate)");
    // The preview renders the rows (the data is visible; the confirmation
    // entry point appears).
    await page.click("[data-admpreview]");
    await page.waitForSelector("[data-admapply]", { timeout: 8000 });
    const previewDom = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      return {
        hasSummary: Boolean(ed && ed.querySelector("[data-admsum]")),
        hasApply: Boolean(ed && ed.querySelector("[data-admapply]")),
        summaryText: ed && ed.querySelector("[data-admsum]") ? (ed.querySelector("[data-admsum]").textContent ?? "") : "",
        hasUnchangedSection: Boolean(ed && ed.querySelector("[data-adm-unchanged]")),
        unchangedOpen: (() => { const d = ed ? ed.querySelector("[data-adm-unchanged]") : null; return d ? (d as HTMLDetailsElement).open : null; })(),
      };
    });
    assert.ok(previewDom.hasSummary && previewDom.hasApply, "W27-2: the preview phase renders the summary + the confirmation entry point (the data is visible)");
    assert.ok(previewDom.summaryText.includes("Modifiche ai permessi di Luca"), "W27-2: the preview summary names the edited identity (the REAL WebUI data)");
    assert.ok(previewDom.hasUnchangedSection, "W27-2: the unchanged-ops section EXISTS");
    assert.equal(previewDom.unchangedOpen, false, "W27-2 (R19-D/W26): the unchanged-ops section is CLOSED by DEFAULT in the ordinary interface");
    await ch.browser.close().catch(() => { /* already closed */ });
    ch.cleanup();
    ch = null;

    // ==================================================================
    // W27-3 — A revokes B through the REAL RPC => the DURABLE decision
    //   (the R15 reserved marker persisted through the CAS — re-read from
    //   DISK) + the open-connection invalidation push.
    // ==================================================================
    stream = openEventStream(port1);
    await new Promise((r) => setTimeout(r, 200)); // let the stream settle
    const rev = await tokenRpc(port1, "administration.revokeOperator", { target: BETA });
    assert.ok(rev.ok, "W27-3: A revokes B through the REAL RPC (the success DIRECTLY proves B was in the CURRENT effective host-authorized set): " + String(rev.error ?? ""));
    const revVal = rev.result as { revoked: boolean; invalidated: boolean };
    assert.equal(revVal.revoked, true, "W27-3: the revocation reports revoked:true");
    // The DISK enforcement boundary: the R15 reserved marker through the CAS.
    const docRev = readDoc(dataDir);
    assert.equal(docRev.version, 1, "W27-3: the CAS advanced the store to version 1 (ONE write)");
    const markers = docRev.entries.filter(isP17RevocationMarker);
    assert.equal(markers.length, 1, "W27-3: the DURABLE revocation decision is persisted as EXACTLY ONE reserved marker record");
    assert.equal(markers[0].principalId, BETA, "W27-3: the marker binds EXACTLY B's host-configured identity");
    assert.equal(markers[0].id, P17_REVOCATION_ID_PREFIX + BETA, "W27-3: the marker carries the RESERVED id");
    assert.equal(markers[0].note, P17_REVOCATION_NOTE, "W27-3: the marker carries the RESERVED note");
    // The open connection receives the invalidation push (the existing
    // host-authenticated direction; the event carries the effective-set
    // SIZE — NEVER the set).
    const invEvent = await stream.waitFor("administration.invalidated", 5000);
    assert.ok(invEvent, "W27-3: the OPEN connection receives the administration.invalidated push");
    assert.equal(invEvent.data.reason, "operator_privilege_loss", "W27-3: the invalidation carries the EXISTING reason vocabulary");
    assert.equal(invEvent.data.gateIdentities, 1, "W27-3: the event carries the re-resolved effective-set SIZE (1 — A remains), NEVER the set");
    // The LAST-ADMIN protection + the marker's untouchability (the
    // recovery-path discipline — PRESERVED).
    const rigPost = buildServiceRig(dataDir, { dynamic: true, durable: true });
    const revLast = rigPost.service.revokeOperator(ALPHA, ALPHA);
    assert.ok(!revLast.ok, "W27-3b: A attempting to remove the LAST admin (A itself) is REFUSED");
    assert.equal(codeOf(revLast), "last_admin_operator_removal", "W27-3b: the refusal carries the EXPLICIT last_admin_operator_removal code (the protection is PRESERVED)");
    assert.ok(rigPost.service.authorizeOperator(ALPHA).ok, "W27-3b: A RETAINS the access (the refusal preceded any mutation)");
    const docForMarkerProbe = readDoc(dataDir);
    const markerProbe = rigPost.service.validateProposal(
      { target: P17_REVOCATION_ID_PREFIX + BETA, principalId: BETA, profile: "contact", policy: { actionWhitelist: ["chat"] } },
      ALPHA, docForMarkerProbe,
    );
    assert.ok(!markerProbe.ok, "W27-3b: a proposal targeting the DURABLE marker is REFUSED");
    assert.equal(codeOf(markerProbe), "proposal_invalid", "W27-3b: deleting a P17 record can NEVER accidentally restore a revoked operator (proposal_invalid)");

    // ==================================================================
    // W27-4 + W27-5 — B keeps the connection => NEW privileged operations
    //   REFUSED; B attempts the PREVIOUS confirmation => REFUSED + ZERO
    //   store-version movement. (The authority boundary the host set feeds:
    //   the reconstruction = the gateway's OWN construction; the live RPC
    //   surface recognizes ONE indistinct identity — the documented limit.)
    // ==================================================================
    const authB2 = rigPost.service.authorizeOperator(BETA);
    assert.ok(!authB2.ok, "W27-4: B's administration authority is REFUSED after the revocation");
    assert.equal(codeOf(authB2), "administration_not_authorized", "W27-4: the refusal carries administration_not_authorized");
    const pvB2 = rigPost.service.preview(RIG_PROPOSAL, BETA);
    assert.ok(!pvB2.ok, "W27-4: B's NEW privileged operation (the preview) is REFUSED");
    assert.equal(codeOf(pvB2), "administration_not_authorized", "W27-4: the preview refusal carries administration_not_authorized");
    // The PREVIOUS confirmation (the handle issued in W27-1 while B was
    // operational) is REFUSED — the authority step lands FIRST.
    const versionBeforeApply = readDoc(dataDir).version;
    const applyB = rigPost.service.apply(RIG_PROPOSAL, betaPreview, BETA);
    assert.ok(!applyB.ok, "W27-5: B's PREVIOUS confirmation is REFUSED");
    assert.equal(codeOf(applyB), "administration_not_authorized", "W27-5: the apply refusal carries administration_not_authorized (the authority step lands FIRST)");
    assert.equal(readDoc(dataDir).version, versionBeforeApply, "W27-5: ZERO store-version movement across the refused confirmation");
    // The live surface of the CURRENTLY authorized operator is UNAFFECTED
    // (A remains served over the REAL RPC — the open connection stays).
    const stAfterRev = await tokenRpc(port1, "administration.status");
    assert.ok(stAfterRev.ok, "W27-4: the CURRENTLY authorized operator (A) is STILL served over the REAL RPC (the revocation targeted B ONLY)");

    // ==================================================================
    // W27-6 — the dashboard.matrix perimeter: the authenticated host
    //   operator reaches the projection; a PAIRED DEVICE caller is REFUSED
    //   (the "*" fail-closed perimeter — the privileged projection is NEVER
    //   exposed to an unauthorized principal; the revoked identity has NO
    //   live caller on this surface).
    // ==================================================================
    const matrix = await tokenRpc(port1, "dashboard.matrix", {});
    assert.ok(matrix.ok, "W27-6: the authenticated host operator reaches the dashboard.matrix projection: " + String(matrix.error ?? ""));
    const dev = await pairDevice(port1, ["read"]);
    const devMatrix = await deviceRpc(port1, dev.secret, "dashboard.matrix", {});
    assert.ok(!devMatrix.ok, "W27-6: a paired device caller is REFUSED on dashboard.matrix (the admin-only perimeter)");
    assert.match(String(devMatrix.error ?? ""), /lacks scope/, "W27-6: the device refusal names the missing scope (the fail-closed perimeter)");
    const devStatus = await deviceRpc(port1, dev.secret, "administration.status", {});
    assert.ok(!devStatus.ok, "W27-6: a paired device caller is REFUSED on administration.status (the admin-only perimeter)");

    // ==================================================================
    // W27-7 — the REAL gateway RESTART on the SAME dataDir => the
    //   revocation is PRESERVED (the R14 step-11 in-process sequential
    //   restart — ONE instance at any point in time). The LOAD-BEARING row:
    //   a SECOND revokeOperator { target: B } through the REAL RPC is
    //   REFUSED (B is NOT in the effective set — the durable revocation
    //   survived the restart; NO implicit re-enablement).
    // ==================================================================
    stream.close();
    stream = null;
    await gw!.stop();
    gw = null;
    gw = new Gateway(gatewayConfig({ dynamic: true, durable: true }) as never, dataDir);
    await gw.start();
    seedHostSurfaces(gw);
    const port2 = gw.boundPort;
    const st2 = await tokenRpc(port2, "administration.status");
    assert.ok(st2.ok, "W27-7: the RESTARTED gateway serves the administration surface: " + String(st2.error ?? ""));
    const st2Val = st2.result as { version: number; entries: P17PolicyEntry[] };
    assert.equal(st2Val.version, 1, "W27-7: the restarted store re-read version 1 from DISK (the durable state)");
    const markersAfterRestart = st2Val.entries.filter(isP17RevocationMarker);
    assert.equal(markersAfterRestart.length, 1, "W27-7: the durable revocation marker SURVIVES the restart (the RPC re-read)");
    assert.equal(markersAfterRestart[0].principalId, BETA, "W27-7: the surviving marker binds B");
    const docRestart = readDoc(dataDir);
    assert.equal(docRestart.entries.filter(isP17RevocationMarker).length, 1, "W27-7: the DISK re-read carries the surviving marker");
    // THE LOAD-BEARING ROW: the second revocation of B is REFUSED (B is NOT
    // in the effective set). Under the R19-A wiring ABSENT (W27-MUT) the
    // SAME call SUCCEEDS (the implicit re-enablement) => the contrast proves
    // the wiring is load-bearing and the witness is NOT vacuous.
    const revAgain = await tokenRpc(port2, "administration.revokeOperator", { target: BETA });
    assert.ok(!revAgain.ok, "W27-7: the SECOND revocation of B is REFUSED (B is NOT in the effective set after the restart — the revocation is PRESERVED)");
    assert.match(String(revAgain.error ?? ""), /revocation_target_unknown/, "W27-7: the refusal is the UNIFORM target refusal (revocation_target_unknown — B is absent from the effective set; NO oracle about the base configuration)");

    // ==================================================================
    // W27-8 — B reconnects => the admin authority is STILL absent (a FRESH
    //   authorization for B over the SAME durable state).
    // ==================================================================
    const rigReconnect = buildServiceRig(dataDir, { dynamic: true, durable: true });
    const authB3 = rigReconnect.service.authorizeOperator(BETA);
    assert.ok(!authB3.ok, "W27-8: B's NEW authentication (the reconnection) carries NO admin authority");
    assert.equal(codeOf(authB3), "administration_not_authorized", "W27-8: the fresh authorization is refused with administration_not_authorized");
    const pvB3 = rigReconnect.service.preview(RIG_PROPOSAL, BETA);
    assert.ok(!pvB3.ok, "W27-8: B CANNOT administer over the reconnected session (the preview is refused)");

    // ==================================================================
    // W27-9 — A operates => SUCCESS on the RESTARTED gateway (the REAL RPC
    //   preview -> apply: the CAS lands Luca's record BESIDE the durable
    //   marker — the marker is UNTOUCHABLE by the policy path).
    // ==================================================================
    const pvRpc = await tokenRpc(port2, "administration.preview", { proposal: RPC_PROPOSAL });
    assert.ok(pvRpc.ok, "W27-9: A's preview is served over the REAL RPC on the restarted gateway: " + String(pvRpc.error ?? ""));
    const pvVal = pvRpc.result as { previewId: string; identity: { proposalHash: string }; expectedVersion: number };
    assert.equal(pvVal.expectedVersion, 1, "W27-9: the preview expects version 1 (the durable state)");
    const apRpc = await tokenRpc(port2, "administration.apply", {
      proposal: RPC_PROPOSAL,
      preview: { previewId: pvVal.previewId, identity: pvVal.identity },
    });
    assert.ok(apRpc.ok, "W27-9: A's apply succeeds over the REAL RPC (A operates => SUCCESS): " + String(apRpc.error ?? ""));
    const apVal = apRpc.result as { applied: boolean; version: number; entries: P17PolicyEntry[] };
    assert.equal(apVal.applied, true, "W27-9: the apply reports applied:true");
    assert.equal(apVal.version, 2, "W27-9: the CAS advanced the store to version 2");
    assert.equal(apVal.entries.filter(isP17RevocationMarker).length, 1, "W27-9: the durable marker is UNTOUCHED by the policy apply");
    const lucaRec = apVal.entries.find((e) => e.principalId === LUCA_PRINCIPAL);
    assert.ok(lucaRec, "W27-9: Luca's record landed (the DISK boundary)");
    assert.ok((lucaRec.policy?.actionWhitelist ?? []).includes("chat"), "W27-9: Luca's durable record carries the conceded capability");
    const docStep9 = readDoc(dataDir);
    assert.equal(docStep9.version, 2, "W27-9: the DISK document carries version 2");
    assert.equal(docStep9.entries.filter(isP17RevocationMarker).length, 1, "W27-9: the DISK document still carries the durable marker");

    // ==================================================================
    // W27-10 — A explicitly RESTORES B => the authority is restored (the
    //   EXCLUSIVE service restoreOperator — the CURRENTLY authorized operator
    //   removes the durable revocation through the SAME CAS; the gateway
    //   surface exposes NO restore RPC yet — the documented residual limit).
    //   The restoration is DURABLE: a THIRD gateway re-derives B as
    //   AUTHORIZED (the revocation probe succeeds again).
    // ==================================================================
    const rigRestore = buildServiceRig(dataDir, { dynamic: true, durable: true });
    const restore = rigRestore.service.restoreOperator(BETA, ALPHA);
    assert.ok(restore.ok, "W27-10: A explicitly restores B (the CURRENTLY authorized operator): " + (restore.ok ? "" : restore.reason));
    assert.ok(rigRestore.auditEvents.some((a) => a.event === "p17.operator_restored"), "W27-10: the restoration audits through the EXISTING sink");
    const docRestored = readDoc(dataDir);
    assert.equal(docRestored.entries.filter(isP17RevocationMarker).length, 0, "W27-10: the durable marker is REMOVED by the restoration (the restoration is durable too)");
    assert.equal(docRestored.version, 3, "W27-10: the CAS advanced the store to version 3 (the restoration wrote ONCE)");
    const rigBRestored = buildServiceRig(dataDir, { dynamic: true, durable: true });
    assert.ok(rigBRestored.service.authorizeOperator(BETA).ok, "W27-10: B's authority is RESTORED (a FRESH reconstruction authorizes B)");
    // The DURABLE restoration through the REAL gateway: the THIRD gateway
    // re-derives B as AUTHORIZED (the revocation probe succeeds again — the
    // restoration SURVIVES the restart).
    await gw!.stop();
    gw = null;
    gw = new Gateway(gatewayConfig({ dynamic: true, durable: true }) as never, dataDir);
    await gw.start();
    const port3 = gw.boundPort;
    const revProbe = await tokenRpc(port3, "administration.revokeOperator", { target: BETA });
    assert.ok(revProbe.ok, "W27-10: the restored B is BACK in the effective host-authorized set after a THIRD gateway (the restoration is durable — the revocation probe succeeds again): " + String(revProbe.error ?? ""));
  } finally {
    if (stream) { try { stream.close(); } catch { /* noop */ } }
    if (gw) { try { await gw.stop(); } catch { /* already stopped */ } }
    if (ch) { try { await ch.browser.close(); } catch { /* noop */ } ch.cleanup(); }
    provider.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W27-MUT — THE MUTATION CHECK (capable of FAILING): the SAME chain on a
// gateway wired WITHOUT the R19-A field (`dynamicOperatorRevocation:true,
// durableOperatorRevocation:false` — the pre-R19 composition). The restart
// RE-ENABLES B (the second revocation SUCCEEDS — the implicit re-enablement
// the durable seam fixes). The W27-7 refusal row FAILS under the mutation
// => the R19-A wiring is LOAD-BEARING and the W27 witness is NEVER vacuous.
// ===========================================================================

test("W27-MUT: the R19-A wiring is LOAD-BEARING — WITHOUT the durable field the restart RE-ENABLES B (the second revocation SUCCEEDS — the W27-7 refusal row would FAIL); WITH it the revocation SURVIVES the restart (the second revocation is REFUSED) => reverting the mutation restores the pass", async () => {
  const dirMutated = mkdtempSync(join(tmpdir(), "oi-p17r19-mut-"));
  const dirDurable = mkdtempSync(join(tmpdir(), "oi-p17r19-dur-"));
  const providerMut = await controlledGatewayProvider();
  seedGatewayFiles(dirMutated, providerMut.url);
  const providerDur = await controlledGatewayProvider();
  seedGatewayFiles(dirDurable, providerDur.url);
  let gwMut: Gateway | null = null;
  let gwDur: Gateway | null = null;
  try {
    // ---- THE MUTATION DIRECTION (the R19-A field ABSENT — the R10-R18
    //      baseline at the gateway level): the revocation is RUNTIME-ONLY.
    gwMut = new Gateway(gatewayConfig({ dynamic: true, durable: false }) as never, dirMutated);
    await gwMut.start();
    const revM1 = await tokenRpc(gwMut.boundPort, "administration.revokeOperator", { target: BETA });
    assert.ok(revM1.ok, "W27-MUT: the runtime revocation works under the mutation (the setup): " + String(revM1.error ?? ""));
    // NO durable marker: the decision lives ONLY on the runtime overlay
    // (the CAS document is NEVER created — the volatile overlay alone).
    assert.ok(!existsSync(join(dirMutated, "p17", "admin-policy.json")), "W27-MUT: the mutable composition persists NO marker (the CAS document is NEVER created — the decision is VOLATILE: the runtime overlay alone)");
    // The restart: B is RE-ENABLED from the base host configuration.
    await gwMut.stop();
    gwMut = null;
    gwMut = new Gateway(gatewayConfig({ dynamic: true, durable: false }) as never, dirMutated);
    await gwMut.start();
    const revM2 = await tokenRpc(gwMut.boundPort, "administration.revokeOperator", { target: BETA });
    assert.ok(revM2.ok, "W27-MUT (the durable field ABSENT): the restart RE-ENABLES B (the SECOND revocation SUCCEEDS — the W27-7 refusal row FAILS under the mutation: the implicit re-enablement the R19-A wiring fixes)");
    assert.equal((revM2.result as { revoked: boolean }).revoked, true, "W27-MUT: the re-enabled B is revoked again (the base set stands verbatim)");

    // ---- THE DURABLE DIRECTION (the R19-A wiring PRESENT): the revocation
    //      SURVIVES the restart (the second revocation is REFUSED — the
    //      W27-7 row PASSES).
    gwDur = new Gateway(gatewayConfig({ dynamic: true, durable: true }) as never, dirDurable);
    await gwDur.start();
    const revD1 = await tokenRpc(gwDur.boundPort, "administration.revokeOperator", { target: BETA });
    assert.ok(revD1.ok, "W27-MUT: the durable revocation works (the setup): " + String(revD1.error ?? ""));
    const docDur = readDoc(dirDurable);
    assert.equal(docDur.entries.filter(isP17RevocationMarker).length, 1, "W27-MUT: the durable composition persists the marker through the CAS");
    await gwDur.stop();
    gwDur = null;
    gwDur = new Gateway(gatewayConfig({ dynamic: true, durable: true }) as never, dirDurable);
    await gwDur.start();
    const revD2 = await tokenRpc(gwDur.boundPort, "administration.revokeOperator", { target: BETA });
    assert.ok(!revD2.ok, "W27-MUT (the R19-A wiring PRESENT): the restart KEEPS B revoked (the SECOND revocation is REFUSED — the W27-7 durability row PASSES)");
    assert.match(String(revD2.error ?? ""), /revocation_target_unknown/, "W27-MUT: the post-restart refusal is the UNIFORM target refusal");
  } finally {
    if (gwMut) { try { await gwMut.stop(); } catch { /* already stopped */ } }
    if (gwDur) { try { await gwDur.stop(); } catch { /* already stopped */ } }
    providerMut.close();
    providerDur.close();
    rmSync(dirMutated, { recursive: true, force: true });
    rmSync(dirDurable, { recursive: true, force: true });
  }
});

// ===========================================================================
// W27-BASELINE — the SEAM PATTERN at the gateway level: the gate-ABSENT
// gateway registers NO administration RPC and creates NO p17 file (the
// production baseline is byte-identical); the `dynamic:false + durable:true`
// composition leaves administration.revokeOperator UNREGISTERED (the R15
// service resolution — durable WITHOUT dynamic is INERT — fail closed).
// ===========================================================================

test("W27-BASELINE: the gate-ABSENT gateway registers NO administration RPC and creates NO p17 file (the production baseline is byte-identical); dynamic:false + durable:true => administration.revokeOperator is UNREGISTERED (durable WITHOUT dynamic is INERT — fail closed)", async () => {
  const dirAbsent = mkdtempSync(join(tmpdir(), "oi-p17r19-absent-"));
  const dirInert = mkdtempSync(join(tmpdir(), "oi-p17r19-inert-"));
  const providerAbsent = await controlledGatewayProvider();
  seedGatewayFiles(dirAbsent, providerAbsent.url);
  const providerInert = await controlledGatewayProvider();
  seedGatewayFiles(dirInert, providerInert.url);
  let gwAbsent: Gateway | null = null;
  let gwInert: Gateway | null = null;
  try {
    // ---- THE GATE-ABSENT gateway (the production baseline).
    gwAbsent = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN } as never, dirAbsent);
    await gwAbsent.start();
    const absentRev = await tokenRpc(gwAbsent.boundPort, "administration.revokeOperator", { target: BETA });
    assert.ok(!absentRev.ok, "W27-BASELINE gate-ABSENT: administration.revokeOperator is NOT registered (the router refuses)");
    assert.match(String(absentRev.error ?? ""), /unknown method/, "W27-BASELINE gate-ABSENT: the router refuses with 'unknown method'");
    assert.ok(!existsSync(join(dirAbsent, "p17")), "W27-BASELINE gate-ABSENT: NO p17 file is ever created (the production baseline is byte-identical)");

    // ---- THE INERT COMPOSITION (dynamic:false + durable:true): the
    //      revokeOperator handler is registered ONLY behind the dynamic
    //      sub-seam => UNREGISTERED; the service itself would resolve the
    //      durable seam INERT (durable WITHOUT dynamic).
    const cfg = gatewayConfig({ dynamic: false, durable: true });
    gwInert = new Gateway(cfg as never, dirInert);
    await gwInert.start();
    const inertRev = await tokenRpc(gwInert.boundPort, "administration.revokeOperator", { target: BETA });
    assert.ok(!inertRev.ok, "W27-BASELINE inert: administration.revokeOperator is UNREGISTERED (the handler rides the dynamic sub-seam ONLY)");
    assert.match(String(inertRev.error ?? ""), /unknown method/, "W27-BASELINE inert: the router refuses with 'unknown method' (durable WITHOUT dynamic is INERT)");
    // The service-level resolution (the SAME fail-closed discipline).
    const rigInert = buildServiceRig(dirInert, { dynamic: false, durable: true });
    const revInert = rigInert.service.revokeOperator(BETA, ALPHA);
    assert.ok(!revInert.ok, "W27-BASELINE inert: the service entry refuses (the dynamic seam ABSENT => the revocation entry is INERT)");
    assert.equal(codeOf(revInert), "revocation_not_enabled", "W27-BASELINE inert: the refusal carries revocation_not_enabled (fail closed)");
  } finally {
    if (gwAbsent) { try { await gwAbsent.stop(); } catch { /* already stopped */ } }
    if (gwInert) { try { await gwInert.stop(); } catch { /* already stopped */ } }
    providerAbsent.close();
    providerInert.close();
    rmSync(dirAbsent, { recursive: true, force: true });
    rmSync(dirInert, { recursive: true, force: true });
  }
});
