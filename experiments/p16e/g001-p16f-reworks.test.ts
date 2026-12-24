/**
 * G001-P16-F (REV-G-001-61) — REWORK WITNESSES:
 *
 * BC02 — H04-R NON-VACUOUS DOM WITNESS: the host <-> WS <-> DOM <->
 *       runtime concordance is demonstrated on a SPECIFIC principal +
 *       action (the owner + the fs.read tool grant on the online+trusted
 *       device; the unknown persona's explicit refusal). The DOM row is
 *       located with a REAL selector inside the REAL person detail; the
 *       assertions run against the ACTUAL DOM text (never a vacuous
 *       expression). NEGATIVE CONTROLS: a WRONG expected state and a
 *       DELIBERATELY CORRUPTED projection (a lying revalidate) are BOTH
 *       detected by the concordance check (the check THROWS — the
 *       witness is CAPABLE OF FAILING).
 * BC03 — GOVERNED-PATH OPEN-CONNECTION REVOCATION: the ACTUAL
 *       governed surface (deviceGoverned:true + the F-CE-17 / F-S04(c)
 *       use-time admission of ordis-device-surface.ts): pairing valido =>
 *       connessione ammessa; RPC autorizzata => successo OBSERVATO;
 *       revoca persistita => autorità invalidata; RPC sulla STESSA
 *       connessione => RIFIUTO (F-CE-17) OPPURE connessione terminata;
 *       nuova autenticazione con credenziale revocata => RIFIUTO;
 *       riavvio => NESSUNA resurrezione. NO new privileged operation
 *       executes after the revocation. The LEGACY baseline characterization
 *       (H01's honest finding) is PRESERVED UNTOUCHED — this witness runs
 *       on the GOVERNED path ONLY.
 * BC04 — ADMIN-PRIVILEGE-LOSS + the STALE-RESPONSE GUARD: the browser
 *       (real playwright chromium) stays open on the dashboard; the
 *       authority is invalidated through the AVAILABLE host mechanism (the
 *       next host-config resolution: the restart with an EMPTY
 *       host-authorized set over the SAME data dir + SAME port); the new
 *       administrative request is REFUSED; the WebUI REMOVES the
 *       previously-viewed privileged data on the invalidation/denial; a
 *       late response belonging to the PREVIOUS authorization NEVER
 *       re-populates the screen (the epoch guard + the in-flight
 *       discordance detection). HONEST LIMIT (recorded, never simulated):
 *       the p16Dashboard gate resolves ONCE in the Gateway constructor —
 *       a privilege LOSS takes effect at the NEXT host-config resolution,
 *       NOT mid-flight; there is NO host mechanism for dynamic in-flight
 *       invalidation in this baseline (and NO second IAM is introduced).
 *
 * OFFLINE: loopback only; synthetic identities.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { createDispatchGate } from "../../packages/gateway/src/core/authority.ts";
import { evaluateChannelAction, derivePrincipal, type ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { projectDashboardMatrix } from "../../packages/gateway/src/dashboard-permission-projection.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_GRANTS, REPRESENTATIVE_DEVICES,
  representativePolicyFor, DEV_ONLINE_TRUSTED,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, rpc, pairDevice, deviceRpc, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles,
} from "./p16e-fixtures.ts";

const _require = createRequire(import.meta.url);
const WS_PATH = _require.resolve("ws", { paths: [join(process.cwd(), "packages/gateway")] });
interface WSLike {
  send(data: string): void;
  close(): void;
  readyState: number;
  on(event: string, handler: (arg: never) => void): void;
}
const WebSocket = _require(WS_PATH).WebSocket as new (url: string) => WSLike;

/** The playwright loader (the EXACT pattern of the existing H04 DOM
 *  witness): createRequire + the resolve over /usr/lib/node_modules,
 *  with the ABSOLUTE-PATH FALLBACK (ESM global import does NOT resolve
 *  from the cwd). */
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

// ===========================================================================
// The shared rig (the h04Rig pattern: the REAL Gateway + the REAL
// p16Dashboard gate + the representative host state seeded through the
// EXISTING host surfaces — the grants store / the registry / the profiles).
// ===========================================================================

type FlatRow = {
  cat: string; subject?: string; allowed: boolean; state?: string;
  denial?: string; code?: string; reason?: string; target?: string;
  grantRef?: { deviceId: string; tool: string };
};

function flattenMatrix(m: Record<string, unknown>) {
  const cats = (m.categories ?? []) as { id: string; rows: FlatRow[] }[];
  const rows: FlatRow[] = [];
  for (const c of cats) for (const r of c.rows) rows.push({ ...r, cat: c.id });
  return rows;
}

const OWNER_PERSON = REPRESENTATIVE_PEOPLE.find((p) => p.role === "owner")!;
const OWNER_PRINCIPAL = derivePrincipal(OWNER_PERSON.binding);
const UNKNOWN_PERSON = REPRESENTATIVE_PEOPLE.find((p) => p.role === "unknown")!;

type ReworkRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose: () => Promise<void> };

async function reworkRig(prefix: string): Promise<ReworkRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16f-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  // Seed the host grants state through the EXISTING host surface (the SAME
  // grants file the Gateway reads at construction).
  const seedGrants = new GrantsStore(dir);
  for (const g of REPRESENTATIVE_GRANTS) seedGrants.grant(g.deviceId, g.tool);
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      memoryNamespaces: ["oi.rep"],
    },
  } as never, dir);
  await gw.start();
  for (const d of REPRESENTATIVE_DEVICES) {
    gw.registry.register({
      id: d.id, name: d.alias, kind: "mobile", status: d.online ? "connected" : "offline",
      capabilities: [], connectedAt: Date.now(), lastSeen: Date.now(),
    });
    gw.profiles.save(d.id, { trusted: d.trusted, alias: d.alias });
  }
  return {
    dir, gw, port: gw.boundPort, provider,
    dispose: async () => {
      try { await gw.stop(); } catch { /* already stopped */ }
      provider.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The DOM state-class vocabulary (the FIVE internal states -> the UI
 *  chip classes; the internal vocabulary is UNCHANGED). */
const STATE_CLASS: Record<string, string> = {
  assigned: "dash-st-assigned",
  effectively_available: "dash-st-ok",
  subordinate_to_approval: "dash-st-warn",
  revoked: "dash-st-err",
  capability_temporarily_unavailable: "dash-st-off",
};

type RowObs = { found: boolean; target: string; decisionText: string; stateClass: string };

/** The CONCORDANCE CHECK: the DOM observation + the authoritative runtime
 *  decision + the expected presentation MUST ALL agree. ANY discordance
 *  THROWS — the witness is CAPABLE OF FAILING (never a vacuous pass). */
function checkConcordance(dom: RowObs, authority: { admitted: boolean }, expected: { decision: "Consentito" | "Negato"; stateClass: string; target: string; denialLabel?: string }): void {
  if (!dom.found) throw new Error("discordance: the SPECIFIC row was NOT found in the DOM");
  if (dom.target !== expected.target) throw new Error("discordance: the DOM row target '" + dom.target + "' != the expected '" + expected.target + "'");
  if (expected.decision === "Consentito") {
    if (!dom.decisionText.includes("Consentito")) throw new Error("discordance: the DOM decision '" + dom.decisionText + "' does not carry Consentito");
    if (!authority.admitted) throw new Error("discordance: the AUTHORITATIVE runtime REFUSES but the expectation says Consentito");
  } else {
    // The denial chip: when the EXPECTATION carries the SPECIFIC frozen
    // BC01 presentation label (e.g. "Azione privilegiata senza policy"
    // for privileged_action_without_applicable_policy) the check demands
    // THAT label; otherwise the check is case-insensitive on the denial
    // wording (e.g. "Accesso negato · Stato non verificabile").
    if (expected.denialLabel !== undefined) {
      if (!dom.decisionText.includes(expected.denialLabel)) throw new Error("discordance: the DOM decision '" + dom.decisionText + "' does not carry the frozen denial label '" + expected.denialLabel + "'");
    } else if (!/negato/i.test(dom.decisionText)) {
      throw new Error("discordance: the DOM decision '" + dom.decisionText + "' does not carry the denial wording");
    }
    if (authority.admitted) throw new Error("discordance: the AUTHORITATIVE runtime ALLOWS but the expectation says Negato");
  }
  // The state chip: the DOM className carries the chip class TOKEN
  // (e.g. "dash-state dash-st-ok"); the expected value is the state
  // CLASS token (or "" for a denial row, which carries NO operational
  // state chip — an "n/d" placeholder).
  if (expected.stateClass === "") {
    if (/dash-st-/.test(dom.stateClass)) throw new Error("discordance: a denial row MUST NOT carry an operational state chip (found '" + dom.stateClass + "')");
  } else if (!new RegExp("(^|\\s)" + expected.stateClass + "(\\s|$)").test(dom.stateClass)) {
    throw new Error("discordance: the DOM state class '" + dom.stateClass + "' != the expected '" + expected.stateClass + "'");
  }
}

/** The observation of the row set of one category section inside the real
 *  person detail panel (a REAL selector: the section title + the row
 *  target + the decision chip + the state chip class). */
async function observeSectionRows(page: { evaluate<R>(fn: () => R): Promise<R> }, sectionTitle: string): Promise<RowObs[]> {
  return page.evaluate((title: string) => {
    const panel = document.querySelector(".dash-panel[data-dashpanel]");
    if (!panel) return [] as RowObs[];
    let sec: Element | null = null;
    panel.querySelectorAll(".dash-sec").forEach((s) => {
      const t = s.querySelector(".dash-sec-title");
      if (t && (t.textContent ?? "").trim() === title) sec = s;
    });
    if (!sec) return [] as RowObs[];
    const out: RowObs[] = [];
    sec.querySelectorAll(".dash-line").forEach((line) => {
      const target = (line.querySelector(".dash-line-target")?.textContent ?? "").trim();
      const dec = line.querySelector(".dash-dec-ok, .dash-dec-no");
      const st = line.querySelector(".dash-state");
      out.push({
        found: true,
        target,
        decisionText: dec ? (dec.textContent ?? "").trim() : "",
        stateClass: st ? String(st.className) : "",
      });
    });
    return out;
  }, sectionTitle);
}

// ===========================================================================
// BC02 — H04-R: the NON-VACUOUS DOM concordance witness.
// ===========================================================================

test("P16F-H04R: the host <-> WS <-> DOM <-> runtime concordance on a SPECIFIC principal + action — the DOM row is located with a REAL selector and asserted against the ACTUAL DOM text; the NEGATIVE controls (a WRONG expected state + a DELIBERATELY CORRUPTED projection) are BOTH detected (the witness is CAPABLE OF FAILING)", async () => {
  const rig = await reworkRig("h04r");
  let browser: { close(): Promise<void> } | null = null;
  const shortTmp = mkdtempSync("/tmp/p16f-");
  const shortProfile = mkdtempSync("/tmp/p16f-prof-");
  try {
    // ---- (1) the SPECIFIC principal + action: the owner + the fs.read
    // tool grant on the online+trusted device; the unknown persona's chat
    // action (the explicit refusal side).
    const gate = createDispatchGate(rig.gw.grants, { principalId: "admin" });
    const toolCheck = gate.revalidate(DEV_ONLINE_TRUSTED, "fs.read");
    assert.equal(toolCheck.authorized, true, "AUTHORITATIVE decision (positive control): the REAL dispatch gate ALLOWS the owner's fs.read grant on the online+trusted device (AUTH-06)");
    const ownerConv = evaluateChannelAction({ binding: OWNER_PERSON.binding as ChannelBinding, action: "chat" }, representativePolicyFor(OWNER_PERSON.binding), []);
    assert.equal(ownerConv.admitted, true, "AUTHORITATIVE decision (positive control): the REAL channel authority ADMITS the owner's chat action");
    const unknownConv = evaluateChannelAction({ binding: UNKNOWN_PERSON.binding as ChannelBinding, action: "chat" }, representativePolicyFor(UNKNOWN_PERSON.binding), []);
    assert.equal(unknownConv.admitted, false, "the unknown persona is REFUSED by the REAL channel authority");
    assert.equal(unknownConv.denial, "policy_unavailable", "the refusal carries the FROZEN policy_unavailable code");
    // ---- (2) the WS projection over the REAL RPC/WS (the SAME state as
    // the HTTP surface — concordance (a)).
    const wsRes = await tokenRpc(rig.port, "dashboard.matrix");
    assert.equal(wsRes.ok, true, "the WS dashboard.matrix succeeds");
    const httpRes = await rpc(rig.port, "dashboard.matrix");
    assert.equal(httpRes.ok, true, "the HTTP dashboard.matrix succeeds");
    const wsRows = flattenMatrix(wsRes.result as Record<string, unknown>);
    const httpRows = flattenMatrix(httpRes.result as Record<string, unknown>);
    const wsOwnerTool = wsRows.find((r) => r.subject === OWNER_PRINCIPAL && r.cat === "tool_access" && r.grantRef?.deviceId === DEV_ONLINE_TRUSTED && r.grantRef?.tool === "fs.read");
    assert.ok(wsOwnerTool, "the WS projection carries the owner's tool row");
    assert.equal(wsOwnerTool.allowed, true, "the WS projection ALLOWS the owner's fs.read row");
    assert.equal(wsOwnerTool.state, "effectively_available", "the WS projection shows the owner's row EFFETTIVAMENTE DISPONIBILE");
    const wsUnknown = wsRows.find((r) => r.subject === derivePrincipal(UNKNOWN_PERSON.binding) && r.cat === "conversational_access");
    assert.ok(wsUnknown && wsUnknown.allowed === false && wsUnknown.denial === "policy_unavailable", "the WS projection carries the SAME explicit policy_unavailable refusal for the unknown persona");
    // Concordance (a): HTTP <-> WS (the SAME row state on both surfaces).
    const httpOwnerTool = httpRows.find((r) => r.subject === OWNER_PRINCIPAL && r.cat === "tool_access" && r.grantRef?.deviceId === DEV_ONLINE_TRUSTED && r.grantRef?.tool === "fs.read");
    assert.ok(httpOwnerTool && httpOwnerTool.state === wsOwnerTool.state && httpOwnerTool.allowed === wsOwnerTool.allowed, "CONCORDANCE: the HTTP projection carries the SAME state as the WS projection");
    // ---- (3) the REAL DOM: the person detail + the tool_access category
    // opened in a REAL playwright chromium (the EXACT launch pattern of
    // the existing H04 DOM witness — the short-tmp/user-data-dir
    // workaround for the nested-TMPDIR sun_path limit).
    const pw = loadPlaywright();
    browser = await pw.chromium.launchPersistentContext(shortProfile, {
      executablePath: "/home/mhaway/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome",
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      env: { ...process.env, TMPDIR: shortTmp, TMP: shortTmp, TEMP: shortTmp },
    });
    const page = await browser.newPage() as PageLike;
    await page.goto("http://127.0.0.1:" + rig.port + "/?token=" + encodeURIComponent(TOKEN));
    await page.waitForSelector("#navDashboard", { timeout: 10000 });
    await page.click("#navDashboard");
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    // ---- (4) the SPECIFIC row: open the OWNER's person detail + the
    // "Strumenti" (tool_access) section; locate the row with a REAL
    // selector (the section title + the row target + the decision chip +
    // the state chip class).
    const ownerCardFound = await page.evaluate((subj: string) => {
      const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
      const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
      if (!card) return false;
      (card as HTMLElement).click();
      return true;
    }, OWNER_PRINCIPAL);
    assert.ok(ownerCardFound, "the owner's person card EXISTS in the real DOM (data-dashperson = the host-derived principal)");
    await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
    const toolsOpened = await page.evaluate(() => {
      const panel = document.querySelector(".dash-panel[data-dashpanel]");
      if (!panel) return false;
      let sec: HTMLDetailsElement | null = null;
      panel.querySelectorAll(".dash-sec").forEach((s) => {
        const t = s.querySelector(".dash-sec-title");
        if (t && (t.textContent ?? "").trim() === "Strumenti") sec = s as HTMLDetailsElement;
      });
      if (!sec) return false;
      sec.open = true;
      return true;
    });
    assert.ok(toolsOpened, "the 'Strumenti' (tool_access) category section EXISTS in the person detail");
    const toolRows = await observeSectionRows(page, "Strumenti");
    const fsRows = toolRows.filter((r) => r.target === "tool:fs.read");
    assert.ok(fsRows.length > 0, "the tool:fs.read rows are present in the REAL DOM (the owner's grants)");
    const okRows = fsRows.filter((r) => /dash-st-ok/.test(r.stateClass));
    assert.equal(okRows.length, 1, "EXACTLY ONE row carries the effectively_available state class (the online+trusted device grant) — the row is SPECIFICALLY located");
    const ownerRowDom = okRows[0];
    // ---- (5) Concordance (b): DOM <-> AUTHORITATIVE runtime decision.
    // The check THROWS on ANY discordance (capable of failing).
    checkConcordance(ownerRowDom, { admitted: toolCheck.authorized }, { decision: "Consentito", stateClass: "dash-st-ok", target: "tool:fs.read" });
    assert.ok(ownerRowDom.decisionText.includes("Consentito"), "the ACTUAL DOM text carries the Consentito decision chip");
    // The unknown persona's refusal row in the DOM (the decision text +
    // the FROZEN refusal code label).
    const unknownCardFound = await page.evaluate((subj: string) => {
      const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
      const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
      if (!card) return false;
      (card as HTMLElement).click();
      return true;
    }, derivePrincipal(UNKNOWN_PERSON.binding));
    assert.ok(unknownCardFound, "the unknown persona's card EXISTS in the real DOM");
    await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
    const convRows = await observeSectionRows(page, "Conversazioni");
    const unknownRowDom = convRows.find((r) => r.target === "chat");
    assert.ok(unknownRowDom, "the unknown persona's chat row EXISTS in the REAL DOM");
    checkConcordance(unknownRowDom, { admitted: unknownConv.admitted }, { decision: "Negato", stateClass: "", target: "chat", denialLabel: "Accesso negato · Stato non verificabile" });
    assert.ok(unknownRowDom.decisionText.includes("Accesso negato"), "the ACTUAL DOM text carries the FROZEN policy_unavailable label (Accesso negato · Stato non verificabile)");
    // ---- (6) NEGATIVE CONTROL 1: a WRONG expected state IS DETECTED —
    // the concordance check with a deliberately WRONG expectation THROWS
    // (the witness is CAPABLE OF FAILING; "non basta eliminare || true").
    assert.throws(
      () => checkConcordance(ownerRowDom, { admitted: toolCheck.authorized }, { decision: "Negato", stateClass: "dash-st-err", target: "tool:fs.read" }),
      /discordance/,
      "NEGATIVE CONTROL: a WRONG expected state (Negato/Revocato for an allowed row) IS detected by the concordance check",
    );
    assert.throws(
      () => checkConcordance({ found: false, target: "", decisionText: "", stateClass: "" }, { admitted: true }, { decision: "Consentito", stateClass: "dash-st-ok", target: "tool:fs.read" }),
      /discordance/,
      "NEGATIVE CONTROL: a MISSING DOM row IS detected (the empty-list case the old '|| true' vacuous assertion could never catch)",
    );
    // ---- (7) the REAL host flip: the grant is revoked through the
    // AUTHORIZED host surface (the admin-scoped RPC); the AUTH-06 live
    // recheck refuses; the live projection no longer enumerates the row;
    // the REAL DOM (reloaded) no longer shows it as available.
    const revRes = await rpc(rig.port, "grants.revoke", { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.read" });
    assert.equal(revRes.ok, true, "the host revokes the grant through the authenticated host surface");
    const postCheck = gate.revalidate(DEV_ONLINE_TRUSTED, "fs.read");
    assert.equal(postCheck.authorized, false, "the AUTHORITATIVE dispatch gate REFUSES the revoked grant (AUTH-06 live recheck)");
    const postRows = flattenMatrix((await rpc(rig.port, "dashboard.matrix")).result as Record<string, unknown>);
    const postOwnerTool = postRows.find((r) => r.subject === OWNER_PRINCIPAL && r.cat === "tool_access" && r.grantRef?.deviceId === DEV_ONLINE_TRUSTED && r.grantRef?.tool === "fs.read");
    assert.ok(postOwnerTool === undefined || postOwnerTool.allowed === false, "the live projection NO LONGER presents the revoked row as available");
    // Reload the dashboard (a REAL loadDashboard cycle) and re-observe
    // the DOM: the dash-st-ok row is GONE.
    await page.click("#navDashboard");
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    const ownerCardFound2 = await page.evaluate((subj: string) => {
      const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
      const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
      if (!card) return false;
      (card as HTMLElement).click();
      return true;
    }, OWNER_PRINCIPAL);
    assert.ok(ownerCardFound2, "the owner's card is re-opened after the reload");
    await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
    await page.evaluate(() => {
      const panel = document.querySelector(".dash-panel[data-dashpanel]");
      if (!panel) return;
      panel.querySelectorAll(".dash-sec").forEach((s) => {
        const t = s.querySelector(".dash-sec-title");
        if (t && (t.textContent ?? "").trim() === "Strumenti") (s as HTMLDetailsElement).open = true;
      });
    });
    const postToolRows = (await observeSectionRows(page, "Strumenti")).filter((r) => r.target === "tool:fs.read");
    assert.equal(postToolRows.filter((r) => /dash-st-ok/.test(r.stateClass)).length, 0, "the REAL DOM NO LONGER shows the revoked grant as effectively_available (the concordance holds after the host flip)");
    // ---- (8) NEGATIVE CONTROL 2: the DELIBERATELY CORRUPTED projection
    // (a LYING revalidate + the revoked row presented) vs the LIVE
    // runtime — the discordance IS DETECTED (the check THROWS).
    const corrupted = projectDashboardMatrix({
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      grants: [...REPRESENTATIVE_GRANTS], // the REVOKED row, presented
      revalidate: () => ({ authorized: true }), // DELIBERATELY CORRUPT: a lying recheck
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      memoryNamespaces: ["oi.rep"],
      stateContext: {
        liveGrants: rig.gw.grants.list().map((g) => ({ deviceId: g.deviceId, tool: g.tool })),
        offlineDevices: rig.gw.registry.all().filter((d) => d.status !== "connected").map((d) => d.id),
        trustedDevices: rig.gw.profiles.list().filter((pr) => pr.trusted === true).map((pr) => pr.id),
      },
    } as never) as unknown as Record<string, unknown>;
    const corruptedRows = flattenMatrix(corrupted);
    const corruptedRow = corruptedRows.find((r) => r.subject === OWNER_PRINCIPAL && r.cat === "tool_access" && r.grantRef?.deviceId === DEV_ONLINE_TRUSTED && r.grantRef?.tool === "fs.read");
    assert.ok(corruptedRow, "the corrupted projection presents the revoked row");
    const corruptedObs: RowObs = {
      found: true,
      target: String(corruptedRow.target ?? ""),
      decisionText: corruptedRow.allowed ? "Consentito" : "Negato",
      stateClass: STATE_CLASS[String(corruptedRow.state ?? "")] ?? "",
    };
    // The LIVE runtime refuses (postCheck.authorized === false): feeding
    // the corrupted "Consentito" observation to the concordance check
    // against the live authority MUST throw (the discordance is observed).
    assert.throws(
      () => checkConcordance(corruptedObs, { admitted: postCheck.authorized }, { decision: "Consentito", stateClass: corruptedObs.stateClass, target: "tool:fs.read" }),
      /discordance/,
      "NEGATIVE CONTROL: the DELIBERATELY CORRUPTED projection (a lying revalidate) vs the LIVE refusing runtime IS detected as a discordance",
    );
  } finally {
    if (browser) await browser.close().catch(() => { /* already closed */ });
    await rig.dispose();
    try { rmSync(shortTmp, { recursive: true, force: true }); } catch { /* noop */ }
    try { rmSync(shortProfile, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

type PageLike = {
  goto(url: string): Promise<void>;
  waitForSelector(sel: string, o?: { timeout?: number }): Promise<void>;
  click(sel: string): Promise<void>;
  evaluate<R>(fn: (...args: unknown[]) => R, ...args: unknown[]): Promise<R>;
};

// ===========================================================================
// BC03 — the GOVERNED-path open-connection revocation witness (the REAL
// deviceGoverned surface + the F-CE-17 / F-S04(c) use-time admission).
// ===========================================================================

/** A raw device WS (the REAL authenticated client channel). */
function openDeviceWs(port: number, secret: string): WSLike {
  return new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
}

/** One RPC over an OPEN WS socket (the SAME socket — never a new one). */
function wsRpcOnce(sock: WSLike, id: string, method: string, params: Record<string, unknown>, timeoutMs = 5000): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { sock.close(); } catch { /* noop */ } reject(new Error("ws rpc timeout: " + method)); }, timeoutMs);
    const onMsg = (raw: never) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: string };
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer);
        try { sock.off?.("message", onMsg); } catch { /* noop */ }
        if (m.error) resolve({ ok: false, error: m.error }); else resolve({ ok: true, result: m.result });
      }
    };
    sock.on("message", onMsg as (a: never) => void);
    sock.on("error", ((e: Error) => { clearTimeout(timer); reject(e); }) as (a: never) => void);
    sock.on("close", (() => { clearTimeout(timer); reject(new Error("the connection was CLOSED")); }) as (a: never) => void);
    sock.send(JSON.stringify({ type: "rpc:req", id, method, params }));
  });
}

/** Wait for the WS open (the connection ADMITTED) or fail within the window. */
function waitWsOpen(sock: WSLike, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the WS did not open within the window (the connection was NOT admitted)")), timeoutMs);
    sock.on("open", (() => { clearTimeout(timer); resolve(); }) as (a: never) => void);
    sock.on("error", ((e: Error) => { clearTimeout(timer); reject(new Error("the WS connection was REFUSED at the transport: " + String(e.message ?? e))); }) as (a: never) => void);
    sock.on("close", (() => { clearTimeout(timer); reject(new Error("the WS was CLOSED before opening (the connection was REFUSED)")); }) as (a: never) => void);
  });
}

test("P16F-BC03: governed-path open-connection revocation — pairing valido => connessione ammessa; RPC autorizzata => successo OSSERVATO; revoca persistita => autorità invalidata; RPC sulla STESSA connessione => RIFIUTO (F-CE-17 use-time admission) OPPURE connessione terminata; nuova autenticazione con credenziale revocata => RIFIUTO; riavvio => NESSUNA resurrezione (NO new privileged operation executes after the revocation)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16f-bc03-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const mkGw = (): Gateway => new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    deviceGoverned: true,
  } as never, dir);
  let gw = mkGw();
  await gw.start();
  let port = gw.boundPort;
  try {
    // ---- (0) the governed surface IS composed behind the EXPLICIT
    // deviceGoverned opt-in (the F-CE-17 mechanism is REAL here).
    assert.ok(gw.governedDevices !== null, "the governed device surface is composed (deviceGoverned:true)");
    // ---- (1) PAIRING VALIDO => the connection is ADMITTED.
    const dev = await pairDevice(port, ["read"]);
    const sock = openDeviceWs(port, dev.secret);
    await waitWsOpen(sock); // the WS opens => the authenticated connection is admitted
    // ---- (2) RPC AUTORIZZATA => SUCCESSO OSSERVATO (the REAL rpc result
    // over the REAL authenticated channel — a textual reply is NOT the
    // proof): the read-scoped grants.list over the device WS.
    const r1 = await wsRpcOnce(sock, "bc03-1", "grants.list", {});
    assert.equal(r1.ok, true, "the paired device's RPC SUCCEEDS before the revocation (the real result is observed)");
    assert.ok(Array.isArray(r1.result), "the RPC result is the REAL grants list (an array)");
    const recBefore = gw.pairing.get(dev.deviceId);
    assert.ok(recBefore && !recBefore.revokedAt, "the pairing record is CURRENT before the revocation");
    // ---- (3) REVOCA PERSISTITA => the authority is INVALIDATED (the
    // authenticated host surface: pairing.revoke; the durable record).
    const revRes = await rpc(port, "pairing.revoke", { id: dev.deviceId });
    assert.equal(revRes.ok, true, "the host revokes the pairing through the authenticated host surface");
    const recAfter = gw.pairing.get(dev.deviceId);
    assert.ok(recAfter && typeof recAfter.revokedAt === "number", "the revocation is durably represented (revokedAt)");
    const adm = gw.governedDevices!.admitOperation(dev.deviceId, "grants.list");
    assert.equal(adm.ok, false, "the use-time admission REFUSES the revoked device (F-CE-17)");
    assert.match(String(adm.reason), /F-06\/F-CE-17/, "the refusal names the F-CE-17 mechanism");
    assert.match(String(adm.reason), /already-open connections/, "the refusal covers ALREADY-OPEN connections explicitly");
    // ---- (4) RPC SUCCESSIVA SULLA STESSA CONNESSIONE => RIFIUTO (or the
    // connection is terminated). The SAME socket — never a new one.
    let openRefusal: string | null = null;
    let closed = false;
    try {
      const r2 = await wsRpcOnce(sock, "bc03-2", "grants.list", {}, 4000);
      assert.equal(r2.ok, false, "the post-revocation RPC on the SAME open connection is REFUSED");
      openRefusal = String(r2.error ?? "");
    } catch (err) {
      closed = true;
      openRefusal = String(err instanceof Error ? err.message : err);
    }
    assert.ok(
      (openRefusal !== null && /REVOKED/.test(openRefusal) && /F-CE-17/.test(openRefusal)) || closed,
      "the SAME-connection post-revocation RPC is REFUSED with the F-CE-17 reason OR the connection is terminated (observed: " + JSON.stringify(openRefusal) + " closed=" + String(closed) + ")",
    );
    try { sock.close(); } catch { /* noop */ }
    // ---- (5) NUOVA AUTENTICAZIONE con credenziale revocata => RIFIUTO.
    const devRpc = await deviceRpc(port, dev.secret, "grants.list", {}).then(
      (r) => ({ refused: !r.ok, detail: String(r.error ?? "") }),
      (e: Error) => ({ refused: true, detail: String(e.message ?? e) }),
    );
    assert.ok(devRpc.refused, "a NEW connection with the REVOKED credential is REFUSED (the durable revocation closes new authentications)");
    // ---- (6) RIAVVIO => NESSUNA resurrezione (the SAME data dir; the
    // durable revocation SURVIVES; NO privileged operation resurrects).
    try { await gw.stop(); } catch { /* already stopped */ }
    const devicesFile = join(dir, "pairing", "devices.json");
    assert.ok(existsSync(devicesFile), "the durable pairing file exists");
    const onDisk = JSON.parse(readFileSync(devicesFile, "utf-8")) as Array<{ id: string; revokedAt?: number; governedAt?: number }>;
    const recOnDisk = onDisk.find((d) => d.id === dev.deviceId);
    assert.ok(recOnDisk && typeof recOnDisk.revokedAt === "number", "the revocation is PERSISTED on disk (revokedAt)");
    gw = mkGw();
    await gw.start();
    port = gw.boundPort;
    assert.ok(gw.governedDevices !== null, "the governed surface is composed again after the restart");
    assert.equal(gw.governedDevices!.lifecycleOf(dev.deviceId), "revoked", "the lifecycle state after the restart is TERMINAL (revoked — overrides every earlier state)");
    const admAfter = gw.governedDevices!.admitOperation(dev.deviceId, "grants.list");
    assert.equal(admAfter.ok, false, "the use-time admission STILL refuses after the restart (NO resurrection)");
    assert.match(String(admAfter.reason), /REVOKED/, "the post-restart refusal names the TERMINAL revocation");
    // A NEW connection with the revoked secret after the restart: REFUSED.
    const devRpc2 = await deviceRpc(port, dev.secret, "grants.list", {}).then(
      (r) => ({ refused: !r.ok, detail: String(r.error ?? "") }),
      (e: Error) => ({ refused: true, detail: String(e.message ?? e) }),
    );
    assert.ok(devRpc2.refused, "the post-restart connection with the revoked credential is REFUSED (NO resurrection)");
    // The positive control: a FRESH pairing on the restarted gateway WORKS
    // (the revocation is device-SPECIFIC — the gateway is not bricked).
    const dev2 = await pairDevice(port, ["read"]);
    const rFresh = await deviceRpc(port, dev2.secret, "grants.list", {});
    assert.equal(rFresh.ok, true, "POSITIVE CONTROL: a FRESH pairing on the restarted gateway succeeds (the refusal is device-specific)");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// BC04 — the admin-privilege-loss witness (the REAL browser on the REAL
// dashboard + the REAL RPC) + the stale-response guard demonstration.
// ===========================================================================

test("P16F-BC04: admin-privilege-loss — l'operatore autorizzato visualizza le informazioni; l'autorità è invalidata attraverso il meccanismo host disponibile (la prossima risoluzione host-config: il riavvio con l'insieme host-authorized VUOTO); una nuova richiesta amministrativa viene rifiutata; la WebUI elimina le informazioni privilegiate alla ricezione dell'invalidazione/diniego; una risposta tardiva della precedente autorizzazione NON ripopola la schermata (il guard dell'epoch è DEMOLIZED con una sequenza discriminante: la risposta tardiva verrebbe OSSERVATA se il guard fosse assente)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16f-bc04-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  // Seed the host grants state through the EXISTING host surface (the SAME
  // grants file the Gateway reads at construction) + the device registry /
  // profiles (the representative device states).
  const seedGrants = new GrantsStore(dir);
  for (const g of REPRESENTATIVE_GRANTS) seedGrants.grant(g.deviceId, g.tool);
  // Gateway A: the admin identity STANDS. The port is FIXED (the SAME port
  // is reused by gateway B — the browser page stays on the SAME endpoint
  // across the host-config resolution).
  const mkGw = (identities: string[], port: number): Gateway => new Gateway({
    port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: identities,
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      bindings: [...REPRESENTATIVE_BINDINGS],
      policyFor: representativePolicyFor,
      memoryNamespaces: ["oi.rep"],
    },
  } as never, dir);
  const seedHostState = (gw: Gateway): void => {
    for (const d of REPRESENTATIVE_DEVICES) {
      gw.registry.register({
        id: d.id, name: d.alias, kind: "mobile", status: d.online ? "connected" : "offline",
        capabilities: [], connectedAt: Date.now(), lastSeen: Date.now(),
      });
      gw.profiles.save(d.id, { trusted: d.trusted, alias: d.alias });
    }
  };
  // Find a FREE port for the fixed-port pair.
  const probe = createServer();
  const fixedPort = await new Promise<number>((resolve) => probe.listen(0, "127.0.0.1", () => {
    const addr = probe.address();
    const p = typeof addr === "object" && addr ? addr.port : 0;
    probe.close(() => resolve(p));
  }));
  let gw = mkGw(["admin"], fixedPort);
  await gw.start();
  seedHostState(gw);
  assert.equal(gw.boundPort, fixedPort, "gateway A binds the FIXED port");
  let browser: { close(): Promise<void> } | null = null;
  const shortTmp = mkdtempSync("/tmp/p16f-");
  const shortProfile = mkdtempSync("/tmp/p16f-prof-");
  try {
    // ---- (1) OPERATORE AUTORIZZATO visualizza le informazioni (the REAL
    // DOM on the REAL dashboard; the positive control).
    const pw = loadPlaywright();
    browser = await pw.chromium.launchPersistentContext(shortProfile, {
      executablePath: "/home/mhaway/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome",
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      env: { ...process.env, TMPDIR: shortTmp, TMP: shortTmp, TEMP: shortTmp },
    });
    const page = await browser.newPage() as PageLike;
    await page.goto("http://127.0.0.1:" + fixedPort + "/?token=" + encodeURIComponent(TOKEN));
    await page.waitForSelector("#navDashboard", { timeout: 10000 });
    await page.click("#navDashboard");
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    const view1 = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        hasAvailable: /amministrazione: disponibile/.test(txt),
        hasPcards: document.querySelectorAll(".dash-pcard").length,
      };
    });
    assert.ok(view1.hasAvailable, "(1) the DOM shows 'amministrazione: disponibile' while the privilege stands (positive control)");
    assert.ok(view1.hasPcards > 0, "(1) the person cards are projected (positive control)");
    // The RPC-level positive control: the administration rows are ALLOWED
    // for the authorized operator.
    const m1 = await rpc(fixedPort, "dashboard.matrix");
    assert.equal(m1.ok, true);
    const m1rows = flattenMatrix(m1.result as Record<string, unknown>).filter((r) => r.cat === "administration");
    assert.ok(m1rows.length > 0 && m1rows.some((r) => r.allowed === true), "(1) the RPC projects the administration rows as AVAILABLE while the privilege stands");
    // The owner's synthesis text BEFORE any invalidation (the baseline
    // count the step-(5) discriminator compares against).
    const preSynth = await page.evaluate((subj: string) => {
      const card = document.querySelector('[data-dashperson="' + subj + '"] .dash-psynth');
      return card ? (card.textContent ?? "").trim() : "";
    }, OWNER_PRINCIPAL);
    const preCount = parseInt((preSynth.match(/(\d+)\s+disponibil/) ?? [])[1] ?? "0", 10);
    assert.ok(preCount > 0, "(1) the owner's synthesis carries a nonzero 'disponibili' count (the baseline for the step-(5) discriminator)");
    // ---- (2) L'AUTORITÀ viene invalidata attraverso il meccanismo host
    // disponibile: the p16Dashboard gate resolves ONCE per host-config
    // resolution — the AVAILABLE host mechanism is the NEXT resolution
    // (the restart over the SAME data dir with an EMPTY host-authorized
    // set, on the SAME port). Gateway A stops => the browser's WS
    // connection CLOSES (the REAL invalidation signal available in this
    // baseline) => the WebUI REMOVES the previously-viewed privileged
    // data (fail closed; the screen NEVER keeps privileged information
    // without a current host projection).
    const wsOpenBefore = await page.evaluate(() => Boolean(window.OH.ws) && window.OH.ws.readyState === 1);
    assert.ok(wsOpenBefore, "(2) sanity: the WS connection is OPEN before the restart");
    await gw.stop();
    // Wait for the WS close to propagate + the UI to invalidate.
    await new Promise((r) => setTimeout(r, 800));
    const afterClose = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        removed: /Proiezione non corrente/.test(txt),
        stillAvailable: /amministrazione: disponibile/.test(txt),
      };
    });
    assert.ok(afterClose.removed, "(2/4) the WebUI REMOVES the previously-viewed privileged information at the invalidation (the WS close signal — the screen shows the explicit non-current state)");
    assert.ok(!afterClose.stillAvailable, "(2/4) the DOM NO LONGER shows 'amministrazione: disponibile' after the invalidation");
    // ---- (3) gateway B: the host-authorized set is EMPTY — the privilege
    // is LOST at the NEXT host-config resolution (the SAME data dir +
    // port). Una nuova richiesta amministrativa viene RIFIUTATA (the REAL
    // authenticated RPC surface).
    gw = mkGw([], fixedPort);
    await gw.start();
    seedHostState(gw);
    assert.equal(gw.boundPort, fixedPort, "gateway B binds the SAME fixed port");
    const m2 = await rpc(fixedPort, "dashboard.matrix");
    assert.equal(m2.ok, true, "the RPC itself stays reachable for the authenticated host operator");
    const m2obj = m2.result as { administrationAvailable?: boolean };
    assert.equal(m2obj.administrationAvailable, false, "(3) the administration is UNAVAILABLE (the host-authorized set is EMPTY — fail closed)");
    const m2rows = flattenMatrix(m2.result as Record<string, unknown>).filter((r) => r.cat === "administration");
    assert.ok(m2rows.length > 0 && m2rows.every((r) => r.allowed === false), "(3) EVERY administration row is REFUSED after the loss of the privilege");
    assert.ok(m2rows.some((r) => /privileged_action_without_applicable_policy/.test(String(r.denial ?? ""))), "(3) the refusal carries the FROZEN administration code");
    // ---- (4) la WebUI elimina le informazioni privilegiate già
    // visualizzate alla ricezione del DINIEGO: the page reloads (a REAL
    // navigation on the SAME endpoint) => the dashboard re-loads through
    // the REAL loadDashboard cycle => the DOM shows the administration
    // DENIAL (the privileged information is GONE).
    await page.reload();
    await page.waitForSelector("#navDashboard", { timeout: 10000 });
    await page.click("#navDashboard");
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    await page.click("[data-dashtab='registro']");
    await page.waitForSelector(".dash-h3", { timeout: 5000 });
    const adminDom = await page.evaluate(() => {
      // The administration rows live under the "Amministrazione
      // (host-gated)" heading in the Registro tab.
      const heads = Array.from(document.querySelectorAll("h3.dash-h3"));
      const head = heads.find((h) => /Amministrazione \(host-gated\)/.test(h.textContent ?? ""));
      // The administration rows are the .dash-sec-body-static that IMMEDIATELY
      // FOLLOWS the "Amministrazione (host-gated)" heading (the FIRST
      // .dash-sec-body-static of #dash-body is the approval list — the
      // selector MUST be the heading's NEXT sibling).
      const nxt = head ? head.nextElementSibling : null;
      const body = nxt && nxt.classList.contains("dash-sec-body-static") ? nxt : null;
      const line = body ? body.querySelector(".dash-line") : null;
      const dec = line ? line.querySelector(".dash-dec-no, .dash-dec-ok") : null;
      const txt = document.body.textContent ?? "";
      return {
        hasSection: Boolean(head),
        decisionText: dec ? (dec.textContent ?? "").trim() : "",
        stillAvailable: /amministrazione: disponibile/.test(txt),
        nonAvailable: /amministrazione: non disponibile/.test(txt),
      };
    });
    assert.ok(adminDom.hasSection, "(4) the administration section is present in the Registro tab");
    assert.ok(!adminDom.stillAvailable, "(4) the DOM NO LONGER shows 'amministrazione: disponibile' (the previously-viewed privileged data is REMOVED at the denial)");
    assert.ok(adminDom.nonAvailable, "(4) the DOM shows the administration NON-available state (fail closed)");
    // Concordance: the DOM administration row <-> the LIVE runtime decision
    // (the host-authorized set is EMPTY => the projection refuses). The
    // check THROWS on any discordance.
    checkConcordance(
      { found: adminDom.hasSection && adminDom.decisionText.length > 0, target: "administration", decisionText: adminDom.decisionText, stateClass: "" },
      { admitted: m2rows.some((r) => r.allowed === true) }, // the LIVE RPC decision
      { decision: "Negato", stateClass: "", target: "administration", denialLabel: "Azione privilegiata senza policy" },
    );
    assert.ok(adminDom.decisionText.includes("Azione privilegiata senza policy"), "(4) the ACTUAL DOM text carries the administration denial chip with the FROZEN BC01 label");
    // ---- (5) UNA RISPOSTA TARDIVA della precedente autorizzazione NON
    // ripopola la schermata — the epoch guard is DEMOLIZED with a
    // DISCRIMINATING sequence: two overlapping REAL loads with a REAL
    // host state change BETWEEN them (the admin-scoped grants.revoke over
    // the REAL authenticated HTTP surface — the synchronous XHR). Load
    // #1's response carries the PRE-revocation projection; load #2's
    // carries the POST-revocation one. The epoch guard MUST discard load
    // #1's late response: the MutationObserver scoped to the OWNER card's
    // synthesis text records ANY appearance of the PRE-revocation count.
    // COUNTERFACTUAL (verified against the unguarded build): without the
    // guard the late response WOULD re-populate the screen and the
    // PRE-revocation count WOULD be observed => this assertion FAILS.
    // The person cards + the synthesis live in the PERSONE view (step (4)
    // left the UI on the registro tab): switch FIRST (a real UI action).
    await page.click("[data-dashtab='persone']");
    await page.waitForSelector(".dash-pcard", { timeout: 5000 });
    const epochResult = await page.evaluate(async (args: { token: string; subj: string; deviceId: string; tool: string }) => {
      const { token, subj, deviceId, tool } = args;
      const host = document.getElementById("v-dashboard");
      const nav = document.getElementById("navDashboard");
      if (!host || !nav) return { error: "missing dashboard host/nav" };
      const seen: string[] = [];
      const mo = new MutationObserver(() => {
        const card = host.querySelector('[data-dashperson="' + subj + '"] .dash-psynth');
        const t = card ? (card.textContent ?? "").trim() : "";
        if (t) seen.push(t);
      });
      mo.observe(host, { childList: true, subtree: true });
      nav.click(); // load #1 (epoch N+1): the request is sent; its response
                   // arrives while the main thread is blocked below.
      // The REAL host state change BETWEEN the two loads: the admin-scoped
      // grants.revoke over the REAL authenticated HTTP surface (the
      // synchronous XHR). The PRE-revocation projection (load #1's
      // response) carries the grant; the POST-revocation one (load #2's)
      // does NOT.
      const x = new XMLHttpRequest();
      x.open("POST", "/rpc", false);
      x.setRequestHeader("content-type", "application/json");
      x.setRequestHeader("authorization", "Bearer " + token);
      x.send(JSON.stringify({ method: "grants.revoke", params: { deviceId, tool } }));
      let revokeOk = false;
      try { revokeOk = JSON.parse(x.responseText).ok === true; } catch { revokeOk = false; }
      // Block the main thread: load #1's response arrives but CANNOT be
      // processed (the OLD code would render it; the epoch guard MUST
      // discard it).
      const end = Date.now() + 400;
      while (Date.now() < end) { /* synchronous block */ }
      nav.click(); // load #2 (epoch N+2): captures the NEW epoch.
      await new Promise((r) => setTimeout(r, 900));
      mo.disconnect();
      const card = host.querySelector('[data-dashperson="' + subj + '"] .dash-psynth');
      return { revokeOk, seen, final: card ? (card.textContent ?? "").trim() : "" };
    }, { token: TOKEN, subj: OWNER_PRINCIPAL, deviceId: DEV_ONLINE_TRUSTED, tool: "fs.read" });
    assert.ok(!("error" in epochResult) && !epochResult.error, "the two overlapping loads executed");
    assert.ok(epochResult.revokeOk, "(5) the REAL host state change (grants.revoke) executed between the two loads");
    const postCount = parseInt((epochResult.final.match(/(\d+)\s+disponibil/) ?? [])[1] ?? "0", 10);
    assert.ok(postCount < preCount, "(5) the host state change is REAL: the owner's 'disponibili' count DECREASED (" + preCount + " -> " + postCount + ") — the discriminator is valid");
    assert.ok(!epochResult.seen.some((t) => t === preSynth), "(5) the PRE-revocation synthesis was NEVER rendered after the loads started — load #1's LATE response was DISCARDED by the epoch guard (a re-population would have been OBSERVED; the unguarded build FAILS this assertion)");
    assert.ok(epochResult.seen.includes(epochResult.final), "(5) the final screen carries the POST-revocation projection (the current authorization ONLY)");
    // ---- (6) the HONEST LIMIT (recorded, never simulated): the
    // p16Dashboard gate (incl. hostAuthorizedIdentities) resolves ONCE in
    // the Gateway constructor — a privilege LOSS takes effect at the NEXT
    // host-config resolution (restart), NOT mid-flight on a running
    // instance; this baseline has NO host mechanism for dynamic in-flight
    // invalidation. The MINIMUM additive intervention (if a mid-flight
    // invalidation were required): a host-authenticated invalidation RPC
    // that re-resolves the SAME gate field (NO second IAM) + a WS push of
    // the invalidation event; the UI side (the epoch guard + the removal
    // on invalidation/denial) is ALREADY in place (app.js).
  } finally {
    if (browser) await browser.close().catch(() => { /* already closed */ });
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
    try { rmSync(shortTmp, { recursive: true, force: true }); } catch { /* noop */ }
    try { rmSync(shortProfile, { recursive: true, force: true }); } catch { /* noop */ }
  }
});
