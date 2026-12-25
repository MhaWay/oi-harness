/**
 * G001-P17-R11 — EDITOR + ANTEPRIMA REDESIGN witnesses (REV-G-001-63
 * tranche 11, P17-BC12).
 *
 * THE CAPABILITY: "Manu possa configurare un interlocutore senza
 * conoscere actionWhitelist, readableMemory, authorizedGroups o
 * qualsiasi identificatore del runtime."
 *
 * The R04 editor reintroduced problems the dashboard had already solved
 * (findings UI-09..UI-16). The R11 redesign is ADDITIVE + GATED: the
 * editor section renders ONLY when ADM.on === true (a successful
 * administration.status probe); the R04 contract (the phases, the
 * data-adm* actions, the canonical field ids, the epoch discipline) is
 * PRESERVED byte-compatibly; the presentation is REBUILT:
 *
 *   W-R11-01 (UI-09 + UI-11): the full technical principal + the
 *            internal terminology are CONFINED to the expandable
 *            diagnostics — the REAL DOM foreground (innerText) carries
 *            the host-maintained name + the channel/profile/verified
 *            chips and NEVER the principal / the canonical field names
 *            / the internal codes; the principal stays READ-ONLY inside
 *            the CLOSED diagnostics (the R04 contract) + the OPEN
 *            positive control reveals it.
 *   W-R11-02 (UI-10 + UI-14): the ordinary flow rides CHECKBOXES over
 *            options derived from the authorized host resources (the
 *            projection rows) — NO CSV in the ordinary flow (the
 *            canonical fields live in the CLOSED diagnostics); the
 *            checkbox -> canonical-field -> proposal -> DISK boundary is
 *            observed through the REAL apply (the record bytes); the
 *            desktop form uses the available width (auto-fit grid —
 *            side-by-side groups at 1440px).
 *   W-R11-03 (UI-12): NO horizontal overflow at 360/390/768/1440px
 *            (scrollWidth vs clientWidth on the document, the dashboard
 *            host AND the editor, form + preview phases); the mobile
 *            preview is VERTICAL (the operation rows stack at 390px;
 *            the side-by-side desktop layout at 1440px).
 *   W-R11-04 (UI-15): the banner is CONSISTENT with the actual
 *            administration mode — the gate PRESENT => the «Sola
 *            lettura» claim is REPLACED by the explicit preview ->
 *            confirm -> receipt mode (NO contradiction with the
 *            «Modifica permessi» button); the gate ABSENT (the default
 *            baseline) => the exact «Sola lettura» text + NO editor
 *            entry point + the administration RPCs unknown.
 *   W-R11-05 (UI-16): the ABSENCE of a P17 record NEVER auto-produces a
 *            restrictive proposal without an EXPLICIT consequence — the
 *            editor renders the notice (a new record SOSTITUISCE the
 *            host policy; a restrictive selection RIDUCE the effective
 *            permissions) for a record-less subject (incl. the OWNER)
 *            and the preview demonstrates the consequence per operation
 *            (Prima Concesso -> Dopo Negato); a SEEDED record carries NO
 *            notice (the negative control).
 *   W-R11-06: the revocation is DISTINCT from the ordinary modification
 *            (a separate entry point / phase / preview handle / receipt
 *            + the record REMOVED from disk) + the graphic-direction
 *            buttons ([Annulla][Verifica modifiche] / [Torna alla
 *            modifica][Conferma modifiche]).
 *
 * Every witness reaches the ACTUAL enforcement boundary (the REAL DOM
 * innerText / the overflow measurements / the disk bytes / the RPC
 * refusals) with DIRECTLY observed evidence + positive AND negative
 * controls CAPABLE OF FAILING. NEVER a vacuous assertion; NEVER a
 * textual reply as proof.
 *
 * OFFLINE: loopback only; synthetic identities; no Spark inference;
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_GRANTS, REPRESENTATIVE_DEVICES,
  representativePolicyFor,
  REPRESENTATIVE_DISPLAY_NAMES, REPRESENTATIVE_DISPLAY_PROFILES,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

const _require = createRequire(import.meta.url);

// ===========================================================================
// The shared fixtures (OFFLINE — synthetic identities only).
// ===========================================================================

const person = (id: string) => REPRESENTATIVE_PEOPLE.find((p) => p.id === id)!;
const LUCA = person("collab-readonly");
const LUCA_PRINCIPAL = derivePrincipal(LUCA.binding);
const MARCO = person("contact-1");
const MARCO_PRINCIPAL = derivePrincipal(MARCO.binding);
const OWNER = person("owner");
const OWNER_PRINCIPAL = derivePrincipal(OWNER.binding);

/** The explicit host administration policy (the delegable ceiling). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", "reply"],
  privilegedActions: ["administration"],
};

/** The p16Dashboard gate WITH the host-maintained display maps (the
 *  editor header rides the host names — "Modifica permessi di Luca"). */
const DASH_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
  bindings: [...REPRESENTATIVE_BINDINGS],
  policyFor: representativePolicyFor,
  memoryNamespaces: ["oi.rep"],
  display: { names: REPRESENTATIVE_DISPLAY_NAMES, profiles: REPRESENTATIVE_DISPLAY_PROFILES },
};

/** The p17Administration gate (the editor's RPC surface). */
const ADMIN_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [...REPRESENTATIVE_BINDINGS],
  policyFor: representativePolicyFor,
  associations: [],
};

// ===========================================================================
// The gateway-level rig (the REAL Gateway over loopback with BOTH gates;
// the dynamic port; the temp dir — the SAME shape as the R04/R10 rigs).
// ===========================================================================

type EditorRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose(): Promise<void> };

async function editorRig(prefix: string, opts: { adminGate?: Record<string, unknown> | null; seed?: P17PolicyEntry[] } = {}): Promise<EditorRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r11-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const seedGrants = new GrantsStore(dir);
  for (const g of REPRESENTATIVE_GRANTS) seedGrants.grant(g.deviceId, g.tool);
  if (opts.seed !== undefined) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "p17"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "p17", "admin-policy.json"), JSON.stringify({
      version: 0,
      contentHash: canonicalHash(opts.seed),
      entries: opts.seed,
      updatedAt: 0,
      updatedBy: "",
    }, null, 2), { mode: 0o600 });
  }
  const cfg: Record<string, unknown> = {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: DASH_GATE,
  };
  if (opts.adminGate !== null) {
    cfg.p17Administration = opts.adminGate === undefined ? ADMIN_GATE : opts.adminGate;
  }
  const gw = new Gateway(cfg as never, dir);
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

// ===========================================================================
// The REAL browser (the established playwright pattern — the R04/R10
// chromium loaders: launchPersistentContext + a SHORT tmp dir).
// ===========================================================================

type PageLike = {
  goto(url: string): Promise<void>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  waitForSelector(sel: string, o?: { timeout?: number }): Promise<void>;
  click(sel: string): Promise<void>;
  evaluate<R>(fn: (...args: unknown[]) => R, ...args: unknown[]): Promise<R>;
};

function loadPlaywright(): { chromium: { launchPersistentContext(dir: string, o: Record<string, unknown>): Promise<{ newPage(): Promise<PageLike>; close(): Promise<void> }> } } {
  try {
    return _require(_require.resolve("playwright", { paths: ["/usr/lib/node_modules"] })) as never;
  } catch {
    return _require("/usr/lib/node_modules/playwright") as never;
  }
}

async function launchChromium(): Promise<{ browser: { close(): Promise<void> }; page: PageLike; cleanup(): void }> {
  const shortTmp = mkdtempSync("/tmp/p17r11-");
  const shortProfile = mkdtempSync("/tmp/p17r11-prof-");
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

/** Open the dashboard + a person's panel + the editor (the REAL UI flow). */
async function openEditor(page: PageLike, port: number, subject: string): Promise<void> {
  await page.goto("http://127.0.0.1:" + port + "/?token=" + encodeURIComponent(TOKEN));
  await page.waitForSelector("#navDashboard", { timeout: 10000 });
  const navClicked = await page.evaluate(() => {
    const btn = document.getElementById("navDashboard") as HTMLElement | null;
    if (!btn) return false;
    btn.click();
    return true;
  });
  assert.ok(navClicked, "the dashboard nav entry point EXISTS");
  await page.waitForSelector(".dash-pcard", { timeout: 10000 });
  const found = await page.evaluate((subj: string) => {
    const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
    const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
    if (!card) return false;
    (card as HTMLElement).click();
    return true;
  }, subject);
  assert.ok(found, "the person card for '" + subject + "' EXISTS in the REAL DOM");
  await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
  const opened = await page.evaluate(() => {
    const btn = document.querySelector("[data-admopen]");
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  });
  assert.ok(opened, "the 'Modifica permessi' entry point EXISTS and opens the editor");
  await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
}

/** Click an editor button by its data attribute (the REAL DOM click). */
async function clickEditorBtn(page: PageLike, attr: string): Promise<boolean> {
  return page.evaluate((a: string) => {
    const btn = document.querySelector("[" + a + "]");
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }, attr);
}

/** Poll the body text until a pattern appears (the deterministic poll). */
async function pollBody(page: PageLike, pattern: RegExp, tries = 40): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const seen = await page.evaluate((src: string) => {
      const txt = document.body.textContent ?? "";
      return new RegExp(src).test(txt);
    }, pattern.source);
    if (seen) return true;
  }
  return false;
}

/** The REAL overflow measurement (scrollWidth vs clientWidth on the
 *  document, the dashboard host AND the editor — the UI-12 boundary). */
type Overflow = { docScroll: number; docClient: number; dashScroll: number; dashClient: number; edScroll: number; edClient: number };
async function measureOverflow(page: PageLike): Promise<Overflow> {
  return page.evaluate(() => {
    const de = document.documentElement;
    const dash = document.getElementById("v-dashboard");
    const ed = document.querySelector("[data-admeditor]");
    return {
      docScroll: de.scrollWidth, docClient: de.clientWidth,
      dashScroll: dash ? dash.scrollWidth : -1, dashClient: dash ? dash.clientWidth : -1,
      edScroll: ed ? ed.scrollWidth : -1, edClient: ed ? ed.clientWidth : -1,
    };
  });
}
function assertNoOverflow(o: Overflow, where: string): void {
  assert.ok(o.docScroll <= o.docClient + 1, where + ": NO document horizontal overflow (" + o.docScroll + " <= " + o.docClient + ")");
  if (o.dashClient > 0) assert.ok(o.dashScroll <= o.dashClient + 1, where + ": NO dashboard-host horizontal overflow (" + o.dashScroll + " <= " + o.dashClient + ")");
  if (o.edClient > 0) assert.ok(o.edScroll <= o.edClient + 1, where + ": NO editor horizontal overflow (" + o.edScroll + " <= " + o.edClient + ")");
}

// ===========================================================================
// W-R11-01 — UI-09 + UI-11: the technical identifiers + the internal
// terminology are CONFINED to the expandable diagnostics.
// ===========================================================================

test("W-R11-01: UI-09/UI-11 — the REAL DOM foreground carries the host-maintained name + the chips and NEVER the full principal / the canonical field names / the internal codes; the principal stays READ-ONLY inside the CLOSED diagnostics + the OPEN positive control reveals it", async () => {
  const rig = await editorRig("techconf");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openEditor(page, rig.port, LUCA_PRINCIPAL);
    // ---- (1) the REAL foreground (innerText — the RENDERED text; the
    //         closed diagnostics content is NOT rendered).
    const fg = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      if (!ed) return { error: "missing editor" };
      const name = ed.querySelector(".dash-panel-name");
      const chips = Array.from(ed.querySelectorAll(".adm-chip")).map((c) => (c.textContent ?? "").trim());
      const verified = ed.querySelector(".dash-verified");
      const txt = ed.innerText ?? "";
      return {
        name: name ? (name.textContent ?? "").trim() : "",
        chips,
        verified: verified ? (verified.textContent ?? "").trim() : "",
        hasFieldNames: /actionWhitelist|readableMemory|writableMemory|authorizedGroups|authorizedDevices|authorizedRecipients/.test(txt),
        hasInternalCodes: /BC0\d|W13|\bCAS\b|previewId|expectedVersion|derivePrincipal/.test(txt),
        txt,
      };
    });
    assert.ok(!("error" in fg) && !fg.error, "the editor is rendered");
    assert.equal(fg.name, "Modifica permessi di Luca", "the header carries the HOST-MAINTAINED name (the graphic direction: «Modifica permessi di Luca»)");
    assert.ok(fg.chips.includes("WhatsApp"), "the channel chip rides the header (WhatsApp)");
    assert.ok(fg.chips.some((c) => c.includes("Collaboratore")), "the host profile label chip rides the header");
    assert.equal(fg.verified, "✓ Identità verificata", "the verified-identity chip rides the header");
    // UI-09: the full technical principal is NEVER in the foreground.
    const lucaPrincipal = LUCA_PRINCIPAL;
    assert.ok(!fg.txt.includes(lucaPrincipal), "UI-09: the full technical principal NEVER appears in the editor foreground (innerText)");
    // UI-11: the internal terminology + the canonical field names are
    // NEVER in the foreground.
    assert.ok(!fg.hasFieldNames, "UI-11: the canonical field names (actionWhitelist / readableMemory / authorizedGroups / …) NEVER appear in the foreground");
    assert.ok(!fg.hasInternalCodes, "UI-11: the internal terminology (BC0x / W13 / CAS / previewId / expectedVersion / derivePrincipal) NEVER appears in the foreground");
    // ---- (2) the R04 contract PRESERVED: the full principal is the
    //         FIRST .dash-metarow code inside the editor, READ-ONLY, and
    //         CONFINED to the CLOSED diagnostics section.
    const confinement = await page.evaluate((principal: string) => {
      const ed = document.querySelector("[data-admeditor]");
      if (!ed) return { error: "missing editor" };
      const code = ed.querySelector(".dash-metarow code");
      const det = code ? code.closest("details") : null;
      const identInput = ed.querySelector("input[id*='ident'], input[value*='principal:']");
      return {
        firstCode: code ? (code.textContent ?? "").trim() : "",
        inDetails: Boolean(det),
        detailsClosed: det ? det.open === false : false,
        identityMutable: Boolean(identInput),
      };
    }, lucaPrincipal);
    assert.ok(!("error" in confinement) && !confinement.error, "the confinement probe executed");
    assert.equal(confinement.firstCode, lucaPrincipal, "the R04 contract: the full principal remains the FIRST .dash-metarow code (READ-ONLY)");
    assert.ok(confinement.inDetails && confinement.detailsClosed, "UI-09: the principal is CONFINED to the expandable diagnostics (the section is CLOSED by default)");
    assert.equal(confinement.identityMutable, false, "the verified identity is NEVER editor-mutable (no input carries it)");
    // ---- (3) the POSITIVE CONTROL: opening the diagnostics REVEALS the
    //         principal (the honest diagnostic disclosure — the witness is
    //         CAPABLE OF FAILING: an editor WITHOUT the diagnostics would
    //         fail this step; an ALWAYS-foreground editor would have
    //         failed step (1)).
    const revealed = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      if (!ed) return { error: "missing editor" };
      const code = ed.querySelector(".dash-metarow code");
      const det = code ? code.closest("details") : null;
      if (!det) return { error: "missing diagnostics" };
      (det as HTMLDetailsElement).open = true;
      return { nowVisible: (ed.innerText ?? "").includes(code ? (code.textContent ?? "") : "\u0000") };
    });
    assert.ok(!("error" in revealed) && !revealed.error, "the diagnostics section exists and opens");
    assert.ok(revealed.nowVisible, "the POSITIVE CONTROL: opening the diagnostics REVEALS the technical identifier (the confinement is a real presentation boundary, not missing data)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R11-02 — UI-10 + UI-14: the checkboxes over the authorized host
// resources (NO CSV in the ordinary flow) + the checkbox -> proposal ->
// DISK boundary + the desktop density.
// ===========================================================================

test("W-R11-02: UI-10/UI-14 — the ordinary flow rides CHECKBOXES over options derived from the host resources (the canonical CSV fields stay in the CLOSED diagnostics); the checkbox selections reach the DISK record through the REAL preview -> confirm; the desktop form uses the available width", async () => {
  const rig = await editorRig("checks");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page, rig.port, LUCA_PRINCIPAL);
    // ---- (1) the ORDINARY flow: the checkboxes exist; the canonical CSV
    //         fields exist in the DOM but are CONFINED to the CLOSED
    //         diagnostics (UI-10: NO CSV in the ordinary flow).
    const formDom = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      if (!ed) return { error: "missing editor" };
      const has = (id: string) => Boolean(document.getElementById(id));
      const tech = ed.querySelector("details[data-admtech]");
      const csvInTech = (id: string) => {
        const el = document.getElementById(id);
        const d = el ? el.closest("details") : null;
        return d === tech && tech ? (tech as HTMLDetailsElement).open === false : false;
      };
      const ck = (id: string) => {
        const el = document.getElementById(id) as HTMLInputElement | null;
        return el ? { present: true, checked: el.checked } : { present: false, checked: false };
      };
      return {
        chat: ck("adm-ck-chat"),
        reply: ck("adm-ck-reply"),
        ownconv: ck("adm-ck-ownconv"),
        strumentiClosed: csvInTech("adm-strumenti"),
        destinatariClosed: csvInTech("adm-destinatari"),
        memClosed: csvInTech("adm-mem-r") && csvInTech("adm-mem-w"),
        txt: ed.innerText ?? "",
        hasHumanLabels: /Messaggi in chat/.test(ed.innerText ?? "") && /Risposte/.test(ed.innerText ?? ""),
      };
    });
    assert.ok(!("error" in formDom) && !formDom.error, "the editor form is rendered");
    assert.ok(formDom.chat.present && !formDom.chat.checked, "the 'Messaggi in chat' checkbox EXISTS (unchecked — the editor opens WITHOUT implicit changes)");
    assert.ok(formDom.reply.present && !formDom.reply.checked, "the 'Risposte' checkbox EXISTS (unchecked — the editor opens WITHOUT implicit changes)");
    assert.ok(formDom.ownconv.present, "the 'Questa conversazione' checkbox EXISTS (the option rides the host-verified conversation)");
    assert.ok(formDom.strumentiClosed && formDom.destinatariClosed && formDom.memClosed, "UI-10: the canonical CSV fields are CONFINED to the CLOSED diagnostics (NO CSV in the ordinary flow)");
    assert.ok(formDom.hasHumanLabels, "UI-10: the ordinary flow shows the human-readable labels (Messaggi in chat / Risposte)");
    // ---- (2) UI-14: the desktop form uses the available width — the
    //         auto-fit grid places the groups SIDE-BY-SIDE at 1440px.
    const grid = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      const gridEl = ed ? ed.querySelector(".adm-grid") : null;
      if (!gridEl) return { columns: 0, sameRow: false };
      const kids = Array.from(gridEl.children).filter((k) => (k as HTMLElement).offsetParent !== null);
      const tops = kids.map((k) => (k as HTMLElement).offsetTop);
      return { columns: kids.length, sameRow: tops.length >= 2 && tops.every((t) => t === tops[0]) };
    });
    assert.ok(grid.columns >= 2 && grid.sameRow, "UI-14: at 1440px the section groups render SIDE-BY-SIDE (the auto-fit grid uses the available width — NO wasted space)");
    // ---- (3) the checkbox -> canonical-field sync (the REAL clicks).
    await page.evaluate(() => {
      const el = document.getElementById("adm-ck-chat") as HTMLInputElement | null;
      if (el) el.click();
    });
    const afterChat = await page.evaluate(() => (document.getElementById("adm-strumenti") as HTMLInputElement | null)?.value ?? "");
    assert.ok(afterChat.split(",").map((s) => s.trim()).includes("chat"), "checking 'Messaggi in chat' writes the canonical token (chat) into the field the proposal reads");
    await page.evaluate(() => {
      const el = document.getElementById("adm-ck-reply") as HTMLInputElement | null;
      if (el) el.click();
    });
    const afterReply = await page.evaluate(() => (document.getElementById("adm-strumenti") as HTMLInputElement | null)?.value ?? "");
    assert.ok(afterReply.split(",").map((s) => s.trim()).includes("reply"), "checking 'Risposte' adds the canonical token (reply)");
    // The memory implication: checking the read namespace adds the
    // canonical memory.read action token; unchecking removes it (the
    // group state is the source of truth).
    const memrId = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      const ck = ed ? ed.querySelector("[data-admck-group='memr']") : null;
      return ck ? ck.id : "";
    });
    assert.ok(memrId, "the host projects a memory-read namespace option for Luca (oi.rep)");
    await page.evaluate((id: string) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (el) el.click();
    }, memrId);
    const afterMem = await page.evaluate(() => ({
      memr: (document.getElementById("adm-mem-r") as HTMLInputElement | null)?.value ?? "",
      strat: (document.getElementById("adm-strumenti") as HTMLInputElement | null)?.value ?? "",
    }));
    assert.ok(afterMem.memr.includes("oi.rep"), "checking the read namespace writes it into the canonical readableMemory field");
    assert.ok(afterMem.strat.split(",").map((s) => s.trim()).includes("memory.read"), "the implication: the read namespace adds the canonical memory.read action token");
    await page.evaluate((id: string) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (el) el.click();
    }, memrId);
    const afterUnmem = await page.evaluate(() => (document.getElementById("adm-strumenti") as HTMLInputElement | null)?.value ?? "");
    assert.ok(!afterUnmem.split(",").map((s) => s.trim()).includes("memory.read"), "unchecking the ONLY read namespace REMOVES the implied memory.read token (the group state rules)");
    // The own-conversation checkbox writes the recipient whitelist.
    await page.evaluate(() => {
      const el = document.getElementById("adm-ck-ownconv") as HTMLInputElement | null;
      if (el) el.click();
    });
    const afterConv = await page.evaluate(() => (document.getElementById("adm-destinatari") as HTMLInputElement | null)?.value ?? "");
    assert.ok(afterConv.includes(LUCA.binding.conversation), "checking 'Questa conversazione' writes the host-verified conversation into the recipient whitelist");
    // ---- (4) the REAL preview -> confirm: the checkbox selections reach
    //         the DISK record (the enforcement boundary).
    const previewClicked = await clickEditorBtn(page, "data-admpreview");
    assert.ok(previewClicked, "'Verifica modifiche' EXISTS");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    await clickEditorBtn(page, "data-admapply");
    const receiptSeen = await pollBody(page, /Riscontro — applicazione verificata/);
    assert.ok(receiptSeen, "the confirm applies (the receipt rides the authoritative re-read)");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    const rec = onDisk.entries.find((e) => e.principalId === LUCA_PRINCIPAL);
    assert.ok(rec, "the saved record binds the SAME host-verified principal the editor showed");
    assert.equal(rec.profile, "contact", "the saved profile matches the editor's template selection");
    const wl = rec.policy?.actionWhitelist ?? [];
    assert.ok(wl.includes("chat") && wl.includes("reply"), "the DISK record carries the checkbox-selected actions (chat + reply) — the ordinary flow produced the real record WITHOUT any CSV knowledge");
    assert.ok(!(rec.policy?.actionWhitelist ?? []).includes("memory.read"), "the unchecked memory implication NEVER lands (the uncheck removed the token)");
    assert.deepEqual(rec.policy?.authorizedRecipients, [LUCA.binding.conversation], "the recipient whitelist matches the checked conversation");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R11-03 — UI-12: NO horizontal overflow at 360/390/768/1440px + the
// VERTICAL mobile preview.
// ===========================================================================

test("W-R11-03: UI-12 — NO horizontal overflow at 360/390/768/1440px (scrollWidth vs clientWidth on the document / the dashboard host / the editor, form + preview phases); the mobile preview is VERTICAL (the rows stack at 390px; the side-by-side desktop layout at 1440px)", async () => {
  const rig = await editorRig("overflow");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    const widths = [360, 390, 768, 1440];
    for (const w of widths) {
      await page.setViewportSize({ width: w, height: 800 });
      await openEditor(page, rig.port, LUCA_PRINCIPAL);
      // ---- the FORM phase at this width.
      const formOv = await measureOverflow(page);
      assertNoOverflow(formOv, w + "px form phase");
      // ---- the PREVIEW phase at this width.
      await clickEditorBtn(page, "data-admpreview");
      await page.waitForSelector("[data-admapply]", { timeout: 5000 });
      const prevOv = await measureOverflow(page);
      assertNoOverflow(prevOv, w + "px preview phase");
      // ---- P17-R19 (W26 definitive correction): the unchanged-ops
      //      section is CLOSED by DEFAULT in the ordinary interface. The
      //      layout witness EXPLICITLY OPENS the section before verifying
      //      its content (a test/layout constraint NEVER permanently
      //      determines the ordinary user experience).
      const unchangedSection = await page.evaluate(() => {
        const det = document.querySelector("[data-adm-unchanged]");
        if (!det) return { present: false, open: null as boolean | null };
        return { present: true, open: (det as HTMLDetailsElement).open };
      });
      assert.ok(unchangedSection.present, "the unchanged-ops section EXISTS in the preview phase");
      assert.equal(unchangedSection.open, false, "P17-R19/W26: the unchanged-ops section is CLOSED by DEFAULT (the ordinary interface)");
      await page.evaluate(() => {
        const det = document.querySelector("[data-adm-unchanged]") as HTMLDetailsElement | null;
        if (det) det.open = true;
      });
      // ---- the VERTICAL mobile preview (390px): the operation rows STACK
      //      (the target ABOVE the chips). At 1440px the SAME rows render
      //      SIDE-BY-SIDE (the desktop layout — the contrast).
      if (w === 390 || w === 1440) {
        const layout = await page.evaluate(() => {
          const ed = document.querySelector("[data-admeditor]");
          const rows = ed ? Array.from(ed.querySelectorAll(".adm-opline")) : [];
          if (!rows.length) return { error: "no preview rows" };
          let stacked = 0;
          let sideBySide = 0;
          rows.forEach((row) => {
            const target = row.querySelector(".dash-line-target");
            const chips = row.querySelector(".dash-line-chips");
            if (!target || !chips) return;
            const tr = target.getBoundingClientRect();
            const cr = chips.getBoundingClientRect();
            if (cr.top >= tr.bottom - 2) stacked += 1;
            else if (cr.left >= tr.right - 2 || Math.abs(cr.top - tr.top) < 4) sideBySide += 1;
          });
          return { rows: rows.length, stacked, sideBySide };
        });
        assert.ok(!("error" in layout) && !layout.error, "the preview rows are rendered");
        if (w === 390) {
          assert.ok(layout.stacked === layout.rows && layout.rows > 0, "UI-12: at 390px EVERY preview row is VERTICAL (the target stacks above the chips — " + layout.stacked + "/" + layout.rows + ")");
        } else {
          assert.ok(layout.sideBySide === layout.rows && layout.rows > 0, "the desktop layout (1440px) keeps the rows side-by-side (" + layout.sideBySide + "/" + layout.rows + ")");
        }
      }
      // Back to the form for the next width (the epoch discipline: a NEW
      // editor action supersedes the in-flight preview).
      await clickEditorBtn(page, "data-admbackform");
      await page.waitForSelector("[data-admpreview]", { timeout: 5000 });
    }
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R11-04 — UI-15: the banner is CONSISTENT with the actual
// administration mode (+ the seam ABSENT-by-default at the WebUI level).
// ===========================================================================

test("W-R11-04: UI-15 — the gate PRESENT => the banner DROPS the «Sola lettura» claim (consistent with the «Modifica permessi» entry point); the gate ABSENT (the default baseline) => the exact «Sola lettura» text + NO editor + the administration RPCs unknown", async () => {
  // ---- (1) the gate PRESENT (the administration mode ACTIVE).
  const rig = await editorRig("banner-on");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await page.goto("http://127.0.0.1:" + rig.port + "/?token=" + encodeURIComponent(TOKEN));
    await page.waitForSelector("#navDashboard", { timeout: 10000 });
    await page.evaluate(() => {
      const btn = document.getElementById("navDashboard") as HTMLElement | null;
      if (btn) btn.click();
    });
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    await page.evaluate((subj: string) => {
      const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
      const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
      if (card) (card as HTMLElement).click();
    }, LUCA_PRINCIPAL);
    await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
    const banner = await page.evaluate(() => {
      const b = document.querySelector(".dash-banner-txt");
      return {
        txt: b ? (b.textContent ?? "") : "",
        admButtons: document.querySelectorAll("[data-admopen]").length,
      };
    });
    assert.ok(!banner.txt.includes("Sola lettura"), "UI-15: with the administration surface AVAILABLE the banner NEVER claims «Sola lettura» (NO contradiction with the «Modifica permessi» button)");
    assert.ok(/Modifica permessi: anteprima/.test(banner.txt), "UI-15: the banner states the ACTUAL mode (anteprima -> conferma -> riscontro)");
    assert.ok(banner.admButtons >= 1, "the «Modifica permessi» entry point is rendered (the mode is real)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
  // ---- (2) the gate ABSENT (the DEFAULT baseline): the banner keeps the
  //         EXACT «Sola lettura» text + NO editor + the RPCs unknown.
  const rig2 = await editorRig("banner-off", { adminGate: null });
  let ch2: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch2 = await launchChromium();
    const page2 = ch2.page;
    await page2.goto("http://127.0.0.1:" + rig2.port + "/?token=" + encodeURIComponent(TOKEN));
    await page2.waitForSelector("#navDashboard", { timeout: 10000 });
    await page2.evaluate(() => {
      const btn = document.getElementById("navDashboard") as HTMLElement | null;
      if (btn) btn.click();
    });
    await page2.waitForSelector(".dash-pcard", { timeout: 10000 });
    const banner2 = await page2.evaluate(() => {
      const b = document.querySelector(".dash-banner-txt");
      return {
        txt: b ? (b.textContent ?? "") : "",
        admButtons: document.querySelectorAll("[data-admopen]").length,
        editorNodes: document.querySelectorAll("[data-admeditor]").length,
      };
    });
    assert.ok(banner2.txt.includes("Sola lettura"), "the DEFAULT baseline keeps the exact «Sola lettura» text (the baseline banner stands byte-identical)");
    assert.equal(banner2.admButtons, 0, "the gate ABSENT => NO editor entry point");
    assert.equal(banner2.editorNodes, 0, "the gate ABSENT => NO editor node");
    const st = await tokenRpc(rig2.port, "administration.status", {});
    assert.equal(st.ok, false, "the gate ABSENT => the administration RPCs are unknown (the baseline stands)");
  } finally {
    if (ch2) { await ch2.browser.close().catch(() => { /* already closed */ }); ch2.cleanup(); }
    await rig2.dispose();
  }
});

// ===========================================================================
// W-R11-05 — UI-16: the ABSENCE of a P17 record NEVER auto-produces a
// restrictive proposal without an EXPLICIT consequence.
// ===========================================================================

test("W-R11-05: UI-16 — a record-less subject (incl. the OWNER) carries the EXPLICIT consequence notice (a new record SOSTITUISCE the host policy; a restrictive selection RIDUCE the effective permissions); the preview DEMONSTRATES the consequence per operation (Prima Concesso -> Dopo Negato); a SEEDED record carries NO notice (the negative control)", async () => {
  // ---- rig A: NO record for any subject.
  const rig = await editorRig("norecord");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    // ---- (1) the record-less contact (Marco): the notice is EXPLICIT and
    //         present in the FORM phase (BEFORE any preview — the
    //         consequence is evident at selection time).
    await openEditor(page, rig.port, MARCO_PRINCIPAL);
    const notice = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      const n = ed ? ed.querySelector("[data-adm-norecord]") : null;
      return { present: Boolean(n), txt: n ? (n.textContent ?? "") : "" };
    });
    assert.ok(notice.present, "UI-16: the record-less subject carries the EXPLICIT consequence notice in the FORM phase (before any preview)");
    assert.ok(notice.txt.includes("Nessun record di amministrazione"), "the notice names the absence of the record");
    assert.ok(notice.txt.includes("SOSTITUISCE"), "the notice states the consequence: a new record SOSTITUISCE the host policy");
    assert.ok(notice.txt.includes("RIDUCE"), "the notice states the consequence: a restrictive selection RIDUCE the effective permissions");
    // ---- (2) the OWNER without a P17 record: the SAME explicit notice
    //         (the absence of a record NEVER silently replaces the owner's
    //         host-derived permissions).
    await openEditor(page, rig.port, OWNER_PRINCIPAL);
    const ownerNotice = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      const n = ed ? ed.querySelector("[data-adm-norecord]") : null;
      return { present: Boolean(n), name: ed && ed.querySelector(".dash-panel-name") ? (ed.querySelector(".dash-panel-name") as HTMLElement).textContent ?? "" : "" };
    });
    assert.ok(ownerNotice.present, "UI-16: the OWNER without a record carries the SAME explicit notice");
    assert.ok(ownerNotice.name.includes("Sofia"), "the owner header carries the host-maintained name (Sofia)");
    // ---- (3) the preview DEMONSTRATES the restrictive consequence: check
    //         ONLY «Messaggi in chat» => the reply row for the edited
    //         identity flips Prima Concesso -> Dopo Negato (the BEFORE
    //         state rides the host policy; the AFTER state rides the new
    //         restrictive record — the consequence is OBSERVED per
    //         operation, never simulated).
    await openEditor(page, rig.port, MARCO_PRINCIPAL);
    await page.evaluate(() => {
      const el = document.getElementById("adm-ck-chat") as HTMLInputElement | null;
      if (el && !el.checked) el.click();
    });
    await clickEditorBtn(page, "data-admpreview");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    const demo = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      if (!ed) return { error: "missing editor" };
      const rows = Array.from(ed.querySelectorAll(".adm-opline"));
      const replyRow = rows.find((r) => {
        const t = r.querySelector(".dash-line-target");
        return t && /Marco/.test(t.textContent ?? "") && /Risposte/.test(t.textContent ?? "");
      });
      if (!replyRow) return { error: "missing reply row", rows: rows.length };
      const chips = Array.from(replyRow.querySelectorAll(".dash-state")).map((c) => (c.getAttribute("aria-label") ?? "").trim());
      const noticeStill = Boolean(ed.querySelector("[data-adm-norecord]"));
      return { chips, noticeStill, txt: ed.innerText ?? "" };
    });
    assert.ok(!("error" in demo) && !demo.error, "the preview carries the reply row for the edited identity: " + JSON.stringify(demo));
    assert.deepEqual(demo.chips, ["Concesso", "Negato"], "UI-16: the restrictive selection DEMONSTRATES the consequence per operation (Prima Concesso -> Dopo Negato — the new record REPLACES the host policy)");
    assert.ok(!demo.noticeStill, "the notice is the FORM-phase consequence disclosure; the preview phase carries the per-operation demonstration");
    // The NEGATIVE control (RPC boundary): the proposal with ONLY chat is
    // genuinely evaluated (the reply denial is the FROZEN code — not a
    // simulation).
    const fresh = await tokenRpc(rig.port, "administration.preview", {
      proposal: { target: "rec-" + MARCO_PRINCIPAL, principalId: MARCO_PRINCIPAL, profile: "contact", policy: { actionWhitelist: ["chat"] } },
    });
    assert.equal(fresh.ok, true, "the restrictive proposal previews through the REAL RPC boundary");
    const rows = (fresh.result as { rows: Array<{ operation: string; before: { state: string }; after: { state: string; denial?: string } }> }).rows;
    const replyRow = rows.find((r) => r.operation.includes(" @ reply") && r.operation.startsWith(MARCO_PRINCIPAL));
    assert.ok(replyRow, "the RPC preview carries the reply row for the edited principal");
    assert.equal(replyRow.before.state, "granted", "the BEFORE state rides the host policy (reply granted)");
    assert.equal(replyRow.after.state, "denied", "the AFTER state is the EXPLICIT denial of the restrictive record");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
  // ---- rig B (the NEGATIVE CONTROL): a SEEDED record carries NO notice
  //         (an ordinary modification of an EXISTING record NEVER shows
  //         the replacement consequence — the witness is CAPABLE OF
  //         FAILING: an always-on notice would fail here).
  const rig2 = await editorRig("withrecord", {
    seed: [{ id: "rec-" + MARCO_PRINCIPAL, principalId: MARCO_PRINCIPAL, profile: "contact", policy: { actionWhitelist: ["chat", "reply"] } }],
  });
  let ch2: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch2 = await launchChromium();
    const page2 = ch2.page;
    await openEditor(page2, rig2.port, MARCO_PRINCIPAL);
    const notice2 = await page2.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      return {
        notices: ed ? ed.querySelectorAll("[data-adm-norecord]").length : -1,
        recordShown: ed ? /presente \(profilo contact/.test(ed.textContent ?? "") : false,
      };
    });
    assert.equal(notice2.notices, 0, "UI-16: a subject WITH a record carries NO replacement notice (the absence-driven notice is record-specific)");
    assert.ok(notice2.recordShown, "the diagnostics show the PRESENT record (the ordinary modification of an existing record)");
  } finally {
    if (ch2) { await ch2.browser.close().catch(() => { /* already closed */ }); ch2.cleanup(); }
    await rig2.dispose();
  }
});

// ===========================================================================
// W-R11-06: the revocation is DISTINCT from the ordinary modification +
// the graphic-direction buttons.
// ===========================================================================

test("W-R11-06: the revocation is DISTINCT from the ordinary modification (a separate entry point / phase / preview handle / receipt + the record REMOVED from disk); the graphic-direction buttons ([Annulla][Verifica modifiche] / [Torna alla modifica][Conferma modifiche])", async () => {
  const seed: P17PolicyEntry[] = [{
    id: "rec-" + MARCO_PRINCIPAL,
    principalId: MARCO_PRINCIPAL,
    profile: "contact",
    policy: { actionWhitelist: ["chat", "reply"] },
  }];
  const rig = await editorRig("distinct", { seed });
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openEditor(page, rig.port, MARCO_PRINCIPAL);
    // ---- (1) the graphic-direction buttons on the FORM phase.
    const formBtns = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      if (!ed) return { error: "missing editor" };
      const btn = (attr: string) => {
        const all = Array.from(ed.querySelectorAll("[" + attr + "]"));
        const b = all[all.length - 1];
        return b ? (b.textContent ?? "").trim() : "";
      };
      return {
        annulla: btn("data-admclose"),
        verifica: btn("data-admpreview"),
        revoca: btn("data-admrevoca"),
      };
    });
    assert.ok(!("error" in formBtns) && !formBtns.error, "the editor is rendered");
    assert.ok(/Annulla/.test(formBtns.annulla), "the [Annulla] button exists (the graphic direction)");
    assert.ok(/Verifica modifiche/.test(formBtns.verifica), "the [Verifica modifiche] button exists (the graphic direction)");
    assert.ok(/Revoca autorizzazioni/.test(formBtns.revoca), "the revocation entry point EXISTS (the record is present) and is DISTINCT from the ordinary modification");
    // ---- (2) the PREVIEW phase buttons.
    await clickEditorBtn(page, "data-admpreview");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    const prevBtns = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      if (!ed) return { error: "missing editor" };
      const btn = (attr: string) => {
        const b = ed.querySelector("[" + attr + "]");
        return b ? (b.textContent ?? "").trim() : "";
      };
      return { back: btn("data-admbackform"), conferma: btn("data-admapply") };
    });
    assert.ok(!("error" in prevBtns) && !prevBtns.error, "the preview phase is rendered");
    assert.ok(/Torna alla modifica/.test(prevBtns.back), "the [Torna alla modifica] button exists (the graphic direction)");
    assert.ok(/Conferma modifiche/.test(prevBtns.conferma), "the [Conferma modifiche] button exists (the graphic direction)");
    // ---- (3) the REVOCATION path is a DISTINCT flow: its OWN entry
    //         point, its OWN consequences phase, its OWN preview handle
    //         and its OWN receipt; the record is REMOVED from disk.
    await clickEditorBtn(page, "data-admbackform");
    await page.waitForSelector("[data-admrevoca]", { timeout: 5000 });
    await clickEditorBtn(page, "data-admrevoca");
    await page.waitForSelector("[data-admrevokopreview]", { timeout: 5000 });
    const consTxt = await page.evaluate(() => {
      const ed = document.querySelector("[data-admeditor]");
      return ed ? (ed.textContent ?? "") : "";
    });
    assert.ok(/Connessioni attive/.test(consTxt) && /DISTINTA dalla modifica ordinaria/.test(consTxt), "the revocation phase explains the P17-D consequences + states the revocation is DISTINCT from the ordinary modification");
    await clickEditorBtn(page, "data-admrevokopreview");
    await page.waitForSelector("[data-admrevokeapply]", { timeout: 5000 });
    await clickEditorBtn(page, "data-admrevokeapply");
    const receiptSeen = await pollBody(page, /Riscontro — revoca applicata/);
    assert.ok(receiptSeen, "the revocation receipt is rendered (the DISTINCT flow settles through the authoritative re-read)");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1, "the store version advanced by ONE (the revoke wrote ONCE)");
    assert.equal(onDisk.entries.filter((e) => e.principalId === MARCO_PRINCIPAL).length, 0, "the revoked record is GONE from the durable document");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});
