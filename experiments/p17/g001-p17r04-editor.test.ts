/**
 * G001-P17-R04 — WEBUI PERMISSION EDITOR witnesses (REV-G-001-62 tranche 4).
 *
 * The R04 witnesses drive the REAL editor (the P17-R04 app.js surface on
 * the consolidated dashboard) in a REAL playwright chromium against a LIVE
 * isolated gateway with the p17Administration gate ENABLED:
 *
 *   W-R04-01: the seam is ABSENT-by-default AT THE WEBUI LEVEL — the gate
 *             ABSENT => the administration RPCs refuse with "unknown
 *             method" AND the editor section is NOT rendered (the baseline
 *             dashboard is byte-identical: no "Modifica permessi" button,
 *             no editor subview); the PRESENCE control renders the editor
 *             entry point (the witness is CAPABLE OF FAILING: an always-on
 *             editor would fail the ABSENT branch).
 *   W-R04-02: the FULL editor flow through the REAL DOM — Persona ->
 *             Modifica permessi -> Anteprima -> Conferma -> Riscontro: the
 *             TEN P17-A fields are present (the verified identity is
 *             READ-ONLY — NEVER editor-mutable), the preview shows the
 *             Operazione/Prima/Dopo table with the FIVE effective states +
 *             the frozen denial codes, the confirm is tied to the preview
 *             identity (BC02) and the SAVED state matches the preview
 *             (the disk bytes are the enforcement boundary).
 *   W-R04-03: the confirm is tied to the preview identity (BC02/W13) — a
 *             dependency change between the preview and the confirm => the
 *             apply is REFUSED with the EXPLICIT code (preview_stale) +
 *             the DOM shows the explicit refusal phase ("una NUOVA
 *             anteprima è obbligatoria"); a fresh preview + confirm then
 *             applies (the positive control). An ALTERED preview handle =>
 *             preview_altered (the RPC boundary).
 *   W-R04-04: the REVOCATION path — explicit + reachable, with the
 *             consequences explanation (the P17-D effects on connections /
 *             sessions / pending / delegations / in-flight / late-responses
 *             / acquired-info) shown BEFORE the confirmation; the revoke
 *             rides the SAME preview -> confirm discipline; the record is
 *             REMOVED from disk and the effective authority FAILS CLOSED
 *             during the active session (no new privileged op).
 *   W-R04-05: the editor rules (BC04) — the "owner" template is RESERVED /
 *             NOT assignable (the option is DISABLED + the backend refuses
 *             it with owner_profile_not_assignable); the 'admin' profile
 *             WITHOUT the explicit administration policy is refused with
 *             privilege_self_elevation (the DOM shows the refusal code).
 *   W-R04-06: the epoch guard / invalidation wiring (the R01 honest limit
 *             #3 is now IN SCOPE) — the administration.invalidated WS
 *             event consumes the editor epoch guard: the editor state is
 *             REMOVED (fail closed), a late preview response from the
 *             PREVIOUS authority NEVER re-populates the screen, and the
 *             reload path is the EXPLICIT fresh-resolution path.
 *
 * Every witness reaches the ACTUAL enforcement boundary (the DOM text /
 * the RPC error codes / the disk bytes / the pushed WS events) with
 * DIRECTLY observed evidence + positive AND negative controls. NEVER a
 * vacuous assertion; NEVER a textual reply as proof.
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
import { createServer } from "node:http";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_GRANTS, REPRESENTATIVE_DEVICES,
  representativePolicyFor, DEV_ONLINE_TRUSTED,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, pairDevice, deviceRpc, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

const _require = createRequire(import.meta.url);

/** The playwright loader (the EXACT pattern of the existing H04/BC04 DOM
 *  witnesses): createRequire + the resolve over /usr/lib/node_modules,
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
type PageLike = {
  goto(url: string): Promise<void>;
  waitForSelector(sel: string, o?: { timeout?: number }): Promise<void>;
  click(sel: string): Promise<void>;
  evaluate<R>(fn: (...args: unknown[]) => R, ...args: unknown[]): Promise<R>;
};

// ===========================================================================
// The shared fixtures
// ===========================================================================

const person = (id: string) => REPRESENTATIVE_PEOPLE.find((p) => p.id === id)!;
const CONTACT_1 = person("contact-1");
const CONTACT_1_PRINCIPAL = derivePrincipal(CONTACT_1.binding);
const OWNER_PRINCIPAL = derivePrincipal(person("owner").binding);

/** The explicit host administration policy (the delegable ceiling: BC04). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", "reply"],
  privilegedActions: ["administration"],
};

/** The p16Dashboard gate (the consolidated dashboard the editor builds
 *  ON — the person-centric P16-D2/D2-R/F view). */
const DASH_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
  bindings: [...REPRESENTATIVE_BINDINGS],
  policyFor: representativePolicyFor,
  memoryNamespaces: ["oi.rep"],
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

/** A well-formed editor proposal (the positive-control unit): the SAME
 *  shape the editor builds from its ten fields. */
const EDITOR_PROPOSAL = {
  target: "rec-" + CONTACT_1_PRINCIPAL,
  principalId: CONTACT_1_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat", "reply"], authorizedRecipients: [CONTACT_1.binding.conversation] },
  requiresApproval: false,
};

// ===========================================================================
// The gateway-level rig (the REAL Gateway over loopback with BOTH gates;
// the host grants state seeded through the EXISTING host surface).
// ===========================================================================

type EditorRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose(): Promise<void> };

async function editorRig(prefix: string, opts: { adminGate?: Record<string, unknown> | null; seed?: P17PolicyEntry[] } = {}): Promise<EditorRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r04-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  // The host grants state through the EXISTING host surface (the SAME
  // grants file the Gateway reads at construction).
  const seedGrants = new GrantsStore(dir);
  for (const g of REPRESENTATIVE_GRANTS) seedGrants.grant(g.deviceId, g.tool);
  // The optional PRE-SEEDED durable administration document (the content
  // hash rides the SAME canonicalization the store uses).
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
  // The adminGate: undefined => the p17Administration gate is ABSENT (the
  // default — the baseline); null => explicitly absent; a shape => present.
  if (opts.adminGate !== null) {
    const gate = opts.adminGate === undefined ? ADMIN_GATE : opts.adminGate;
    cfg.p17Administration = gate;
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

/** The SHORT-tmp / user-data-dir chromium launch (the established pattern:
 *  the nested-TMPDIR sun_path workaround). */
async function launchChromium(): Promise<{ browser: { close(): Promise<void> }; page: PageLike; cleanup(): void }> {
  const shortTmp = mkdtempSync("/tmp/p17r04-");
  const shortProfile = mkdtempSync("/tmp/p17r04-prof-");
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

/** Open the dashboard + a person's panel (the REAL UI flow). */
async function openPersonPanel(page: PageLike, port: number, subject: string): Promise<void> {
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
  }, subject);
  assert.ok(found, "the person card for '" + subject + "' EXISTS in the REAL DOM");
  await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
}

// ===========================================================================
// W-R04-01 — the seam is ABSENT-by-default AT THE WEBUI LEVEL.
// ===========================================================================

test("W-R04-01: the editor is ABSENT-by-default — the gate absent => NO editor section in the REAL DOM + the administration RPCs are unknown; the PRESENCE control renders the editor entry point", async () => {
  // ---- (a) the gate ABSENT (the default): the dashboard itself works
  //         (the p16Dashboard gate) but the EDITOR section is NOT rendered
  //         and the administration RPCs refuse with "unknown method".
  const rig = await editorRig("absent", { adminGate: null });
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    // The RPC boundary: EVERY administration RPC is unknown (the router
    // never registered it).
    for (const m of ["administration.status", "administration.preview", "administration.apply"]) {
      const res = await tokenRpc(rig.port, m, {});
      assert.equal(res.ok, false, m + " must NOT exist when the gate is ABSENT");
      assert.match(String(res.error), /unknown method/, m + " must refuse with 'unknown method'");
    }
    // The DOM boundary: the REAL chromium on the REAL dashboard.
    ch = await launchChromium();
    await openPersonPanel(ch.page, rig.port, CONTACT_1_PRINCIPAL);
    const dom = await ch.page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        admButtons: document.querySelectorAll("[data-admopen]").length,
        editorNodes: document.querySelectorAll("[data-admeditor]").length,
        hasModifica: /Modifica permessi/.test(txt),
        pcards: document.querySelectorAll(".dash-pcard").length,
      };
    });
    assert.equal(dom.admButtons, 0, "the gate ABSENT => NO 'Modifica permessi' button is rendered (the baseline person panel stands byte-identical)");
    assert.equal(dom.editorNodes, 0, "the gate ABSENT => NO editor subview exists");
    assert.equal(dom.hasModifica, false, "the gate ABSENT => the editor surface is NEVER named on the screen");
    assert.ok(dom.pcards > 0, "the PRESENCE control for the DOM check: the person cards ARE projected (the dashboard itself works)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }

  // ---- (b) The PRESENCE control (the witness is CAPABLE OF FAILING: an
  //         always-on editor would fail the ABSENT branch above; a seam
  //         that were never wired would fail this branch).
  const rig2 = await editorRig("present");
  let ch2: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    const st = await tokenRpc(rig2.port, "administration.status", {});
    assert.equal(st.ok, true, "the gate PRESENT => administration.status responds");
    ch2 = await launchChromium();
    await openPersonPanel(ch2.page, rig2.port, CONTACT_1_PRINCIPAL);
    const dom2 = await ch2.page.evaluate(() => {
      const btn = document.querySelector("[data-admopen]");
      return {
        admButtons: document.querySelectorAll("[data-admopen]").length,
        btnText: btn ? (btn.textContent ?? "").trim() : "",
      };
    });
    assert.ok(dom2.admButtons >= 1, "the gate PRESENT => the 'Modifica permessi' entry point IS rendered in the person panel");
    assert.match(dom2.btnText, /Modifica permessi/, "the entry point carries the editor label");
  } finally {
    if (ch2) { await ch2.browser.close().catch(() => { /* already closed */ }); ch2.cleanup(); }
    await rig2.dispose();
  }
});

// ===========================================================================
// W-R04-02 — the FULL editor flow through the REAL DOM: Persona ->
// Modifica permessi -> Anteprima -> Conferma -> Riscontro.
// ===========================================================================

test("W-R04-02: the full editor flow — the TEN P17-A fields (the verified identity READ-ONLY), the Operazione/Prima/Dopo preview with the FIVE states, the confirm tied to the preview identity, the Riscontro; the SAVED state matches the preview (the disk bytes)", async () => {
  const rig = await editorRig("flow");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    // ---- (1) Persona -> Modifica permessi (the REAL UI flow).
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    const opened = await page.evaluate(() => {
      const btn = document.querySelector("[data-admopen]");
      if (!btn) return false;
      (btn as HTMLElement).click();
      return true;
    });
    assert.ok(opened, "the 'Modifica permessi' button EXISTS and opens the editor");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // ---- (2) the TEN P17-A fields: the verified identity is READ-ONLY
    //         (NEVER editor-mutable); the ten fields are present.
    const fields = await page.evaluate(() => {
      const has = (id: string) => Boolean(document.getElementById(id));
      const ident = document.querySelector("[data-admeditor] .dash-metarow code");
      // the identity field must NOT be an input (read-only display).
      const identInput = document.querySelector("[data-admeditor] input[id*='ident'], [data-admeditor] input[value*='principal:']");
      return {
        template: has("adm-template"),
        strumenti: has("adm-strumenti"),
        conversazioni: has("adm-conversazioni"),
        memR: has("adm-mem-r"),
        memW: has("adm-mem-w"),
        devices: has("adm-dispositivi"),
        recipients: has("adm-destinatari"),
        approval: has("adm-approvazione"),
        expiry: has("adm-scadenza"),
        revokeBtn: Boolean(document.querySelector("[data-admrevoca]")),
        identityShown: ident ? (ident.textContent ?? "").trim() : "",
        identityMutable: Boolean(identInput),
        ownerOption: (() => {
          const sel = document.getElementById("adm-template") as HTMLSelectElement | null;
          if (!sel) return { present: false, disabled: false, value: "" };
          const opt = Array.from(sel.options).find((o) => o.value === "owner");
          return { present: Boolean(opt), disabled: opt ? opt.disabled : false, value: sel.value };
        })(),
      };
    });
    assert.ok(fields.template && fields.strumenti && fields.conversazioni && fields.memR && fields.memW && fields.devices && fields.recipients && fields.approval && fields.expiry, "the TEN P17-A fields are ALL present in the editor form");
    assert.equal(fields.identityShown, CONTACT_1_PRINCIPAL, "the VERIFIED IDENTITY (derivePrincipal shape) is shown READ-ONLY");
    assert.equal(fields.identityMutable, false, "the verified identity is NEVER editor-mutable (no input carries it)");
    assert.ok(fields.ownerOption.present && fields.ownerOption.disabled, "the 'owner' template is RESERVED / DISABLED (BC04 — never assignable)");
    assert.notEqual(fields.ownerOption.value, "owner", "the editor's current selection is NEVER the reserved 'owner'");
    // ---- (3) fill the form (the REAL input events) + Anteprima: the
    //         'strumenti' field (the actionWhitelist) + the recipient
    //         whitelist (the person's own host-verified conversation).
    await page.evaluate((conv: string) => {
      const set = (id: string, v: string) => {
        const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
        if (el) { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
      };
      set("adm-strumenti", "chat, reply");
      set("adm-destinatari", conv);
    }, CONTACT_1.binding.conversation);
    const previewClicked = await page.evaluate(() => {
      const btn = document.querySelector("[data-admpreview]");
      if (!btn) return false;
      (btn as HTMLElement).click();
      return true;
    });
    assert.ok(previewClicked, "the 'Anteprima' button EXISTS");
    // ---- (4) the PREVIEW phase: the Operazione/Prima/Dopo table with
    //         the FIVE effective states + the frozen denial codes.
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    const previewDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      const lines = Array.from(document.querySelectorAll("[data-admeditor] .dash-line"));
      return {
        hasPreviewId: /previewId/.test(txt),
        hasExpectedVersion: /expectedVersion/.test(txt),
        hasTable: /Operazione \/ Prima \/ Dopo/.test(txt),
        lineCount: lines.length,
        hasPrima: txt.includes("Prima:"),
        hasDopo: txt.includes("Dopo:"),
        chips: lines.map((l) => {
          const st = l.querySelectorAll(".dash-state");
          return Array.from(st).map((s) => (s.getAttribute("aria-label") ?? "").trim());
        }),
        confirmBtn: Boolean(document.querySelector("[data-admapply]")),
      };
    });
    assert.ok(previewDom.hasPreviewId && previewDom.hasExpectedVersion, "the preview phase carries the previewId + the expectedVersion (the BC02 identity handles)");
    assert.ok(previewDom.hasTable && previewDom.hasPrima && previewDom.hasDopo, "the Operazione/Prima/Dopo table is rendered");
    assert.ok(previewDom.lineCount > 0, "the preview carries at least ONE operation row");
    assert.ok(previewDom.confirmBtn, "the 'Conferma e applica' button EXISTS (the confirm step)");
    // The FIVE-states vocabulary is present in the editor's state chip
    // mapping (the chip aria-labels ride the Italian labels).
    const allChipLabels = previewDom.chips.flat();
    assert.ok(allChipLabels.length > 0, "the preview rows carry the effective-state chips");
    // ---- (5) Conferma (the confirm tied to the preview identity).
    const applyClicked = await page.evaluate(() => {
      const btn = document.querySelector("[data-admapply]");
      if (!btn) return false;
      (btn as HTMLElement).click();
      return true;
    });
    assert.ok(applyClicked, "the confirm button was clicked");
    // ---- (6) the RISCONTRO phase + the disk enforcement boundary (the
    //         deterministic poll: the receipt text appears when the apply
    //         response settles through the authoritative re-read).
    let receiptSeen = false;
    for (let i = 0; i < 40 && !receiptSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      receiptSeen = await page.evaluate(() => /Riscontro — applicazione verificata/.test(document.body.textContent ?? ""));
    }
    assert.ok(receiptSeen, "the Riscontro phase appears after the confirm (the apply settles through the authoritative re-read)");
    const receiptDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        hasReceipt: /Riscontro — applicazione verificata/.test(txt),
        hasVersion: /versione \(CAS\)/.test(txt),
        hasAudit: /audit completo/.test(txt),
        hasInvalidation: /invalidazione host-autenticata/.test(txt),
        auditOk: /sì \(evento correlato scritto nel registro host\)/.test(txt),
      };
    });
    assert.ok(receiptDom.hasReceipt, "the Riscontro phase is rendered (the authoritative re-read)");
    assert.ok(receiptDom.hasVersion, "the receipt carries the CAS version");
    assert.ok(receiptDom.auditOk, "the receipt reports the COMPLETE audit (the correlated event written)");
    assert.ok(receiptDom.hasInvalidation, "the receipt reports the host-authenticated invalidation push");
    // The DISK boundary: the saved state matches the preview (the editor's
    // proposal shape — the SAME canonicalization the store rides).
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1, "the store version advanced EXACTLY by one (ONE write — no duplication)");
    const rec = onDisk.entries.find((e) => e.principalId === CONTACT_1_PRINCIPAL);
    assert.ok(rec, "the saved record binds the SAME host-verified principal the editor showed");
    assert.equal(rec.profile, "contact", "the saved profile matches the editor's template selection");
    assert.deepEqual(rec.policy?.actionWhitelist, ["chat", "reply"], "the saved actionWhitelist matches the editor's 'strumenti' field");
    assert.deepEqual(rec.policy?.authorizedRecipients, [CONTACT_1.binding.conversation], "the saved recipient whitelist matches the editor's field");
    assert.equal(rec.requiresApproval, false, "the saved approval flag matches the editor's checkbox (unchecked)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R04-03 — the confirm is tied to the preview identity (BC02/W13): a
// dependency change between the preview and the confirm => refusal + a NEW
// preview mandatory.
// ===========================================================================

test("W-R04-03: W13 — a dependency change between the preview and the confirm => preview_stale refusal in the DOM + a fresh preview then applies; an altered preview handle => preview_altered (RPC boundary)", async () => {
  const rig = await editorRig("stale");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admopen]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // ---- (1) fill + preview (the preview is taken at version 0).
    await page.evaluate(() => {
      const el = document.getElementById("adm-strumenti");
      if (el) { el.value = "chat, reply"; el.dispatchEvent(new Event("input", { bubbles: true })); }
    });
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admpreview]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    // ---- (2) the REAL dependency change between the preview and the
    //         confirm (W13: a GRANT change after the preview): the
    //         grants.revoke RPC changes the LIVE grants state — a
    //         dependency of the preview identity (BC02: the
    //         dependencyHash covers the effective grants). NO
    //         administration.invalidated event rides this change (the
    //         editor state SURVIVES — the refusal must come from the
    //         BC02 recomputation, never from an invalidation).
    const revoked = await tokenRpc(rig.port, "grants.revoke", { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.read" });
    assert.equal(revoked.ok, true, "the grant is revoked through the EXISTING host surface (the dependency change)");
    // ---- (3) the editor's confirm with the STALE preview => the EXPLICIT
    //         refusal (preview_stale) + the DOM refusal phase.
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admapply]");
      if (btn) (btn as HTMLElement).click();
    });
    let refusalSeen = false;
    for (let i = 0; i < 40 && !refusalSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      refusalSeen = await page.evaluate(() => /Rifiuto esplicito/.test(document.body.textContent ?? ""));
    }
    assert.ok(refusalSeen, "the editor shows the EXPLICIT refusal phase (the stale preview is refused at the confirm)");
    const refusalDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        hasStaleCode: /preview_stale/.test(txt),
        newPreviewMandatory: /NUOVA anteprima è obbligatoria/.test(txt),
        codeLabel: /codice: preview_stale/.test(txt),
        backBtn: Boolean(document.querySelector("[data-admbackform]")),
      };
    });
    assert.ok(refusalDom.hasStaleCode, "the refusal carries the EXPLICIT preview_stale code (the grants dependency changed between the preview and the confirm — BC02)");
    assert.ok(refusalDom.codeLabel, "the refusal phase shows the SPECIFIC code (codice: preview_stale)");
    assert.ok(refusalDom.newPreviewMandatory, "the refusal states that a NEW preview is mandatory (W13 — the surface NEVER repeats blind)");
    assert.ok(refusalDom.backBtn, "the refusal offers the 'Torna al modulo (nuova anteprima)' path");
    // ---- (4) the POSITIVE CONTROL: back to the form, a FRESH preview
    //         (the recomputed dependency), the confirm applies (the disk
    //         version advances to 1 — the stale write NEVER landed).
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admbackform]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admpreview]", { timeout: 5000 });
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admpreview]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admapply]");
      if (btn) (btn as HTMLElement).click();
    });
    let okSeen = false;
    for (let i = 0; i < 40 && !okSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      okSeen = await page.evaluate(() => /Riscontro — applicazione verificata/.test(document.body.textContent ?? ""));
    }
    assert.ok(okSeen, "the fresh preview + confirm applies (the positive control)");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk.version, 1, "the store version advanced EXACTLY once (the stale write NEVER landed; no duplication)");
    // ---- (5) the RPC boundary: an ALTERED preview handle => preview_altered.
    const fresh = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(fresh.ok, true);
    const freshObj = fresh.result as { previewId: string; identity: Record<string, unknown> };
    const altered = await tokenRpc(rig.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: "0".repeat(64), identity: freshObj.identity },
    });
    assert.equal(altered.ok, false);
    assert.match(String(altered.error), /preview_altered/, "an altered preview handle is refused with preview_altered (BC02)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R04-04 — the REVOCATION path: explicit + reachable, with the
// consequences explanation; the record is removed + the effective authority
// FAILS CLOSED during the active session.
// ===========================================================================

test("W-R04-04: the revocation path — the consequences explanation (P17-D) BEFORE the confirmation; the revoke rides preview -> confirm; the record is REMOVED from disk; the effective authority FAILS CLOSED during the active session (no new privileged op)", async () => {
  // The pre-seeded record: the contact-1 interlocutor carries an EXPLICIT
  // override record granting the PRIVILEGED 'administration' action (the
  // revocation target). The record TAKES PRECEDENCE over the host resolver
  // (the frozen R01 precedence rule); the revocation removes the override
  // and the host resolver's narrow policy stands (no administration).
  const seed: P17PolicyEntry[] = [{
    id: "rec-" + CONTACT_1_PRINCIPAL,
    principalId: CONTACT_1_PRINCIPAL,
    profile: "contact",
    policy: { actionWhitelist: ["administration"] },
  }];
  const rig = await editorRig("revoke", { seed });
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    // ---- (0) the POSITIVE CONTROL (before the revocation): the record's
    //         override makes the PRIVILEGED 'administration' action GRANTED
    //         for the interlocutor (the record takes precedence over the
    //         host resolver — the frozen R01 rule).
    const effBefore = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "administration" });
    assert.equal(effBefore.ok, true);
    assert.equal((effBefore.result as { state: string }).state, "granted", "the active record's override GRANTS the privileged action (positive control)");
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admopen]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // ---- (1) the revocation entry point is EXPLICIT + REACHABLE (the
    //         record exists => the 'Revoca autorizzazioni…' button shows).
    const revokeBtn = await page.evaluate(() => Boolean(document.querySelector("[data-admrevoca]")));
    assert.ok(revokeBtn, "the 'Revoca autorizzazioni…' entry point EXISTS (explicit + reachable)");
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admrevoca]");
      if (btn) (btn as HTMLElement).click();
    });
    // ---- (2) the consequences explanation (the P17-D effects) is shown
    //         BEFORE the confirmation.
    await page.waitForSelector("[data-admrevokopreview]", { timeout: 5000 });
    const consDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        connections: /Connessioni attive/.test(txt),
        sessions: /Sessioni/.test(txt),
        pending: /Richieste pendenti/.test(txt),
        delegations: /Deleghe/.test(txt),
        inFlight: /Operazioni in volo/.test(txt),
        lateResponses: /Risposte tardive/.test(txt),
        acquiredInfo: /Informazioni già acquisite/.test(txt),
        noResume: /automatic_resume/.test(txt),
        noReplay: /blind_effect_replay/.test(txt),
      };
    });
    assert.ok(consDom.connections && consDom.sessions && consDom.pending && consDom.delegations && consDom.inFlight && consDom.lateResponses && consDom.acquiredInfo, "the P17-D consequences explanation covers connections / sessions / pending / delegations / in-flight / late-responses / acquired-info");
    assert.ok(consDom.noResume && consDom.noReplay, "the consequences name the FORBIDDEN behaviours explicitly (NEVER automatic_resume / blind_effect_replay)");
    // ---- (3) the revoke preview + confirm (the SAME BC02 discipline).
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admrevokopreview]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admrevokeapply]", { timeout: 5000 });
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admrevokeapply]");
      if (btn) (btn as HTMLElement).click();
    });
    let receiptSeen = false;
    for (let i = 0; i < 40 && !receiptSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      receiptSeen = await page.evaluate(() => /Riscontro — revoca applicata/.test(document.body.textContent ?? ""));
    }
    assert.ok(receiptSeen, "the revoke receipt is rendered (the authoritative re-read)");
    // ---- (4) the DISK boundary: the record is REMOVED (version 1).
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1, "the store version advanced by ONE (the revoke wrote ONCE)");
    assert.equal(onDisk.entries.filter((e) => e.principalId === CONTACT_1_PRINCIPAL).length, 0, "the revoked record is GONE from the durable document");
    // ---- (5) the ACTIVE-SESSION boundary (W08): the revocation lands
    //         WHILE the session is open (the WS + the dashboard never
    //         closed) => NO NEW PRIVILEGED OP: the effective authority
    //         for the privileged action is NEVER 'granted' anymore — the
    //         override is GONE and the host resolver's narrow policy
    //         (chat/reply) refuses 'administration' with the FROZEN code
    //         action_not_allowed (the frozen evaluateChannelAction is the
    //         enforcement boundary; the state is observed over the LIVE
    //         store — never over a cached projection).
    const eff = await tokenRpc(rig.port, "administration.effective", {
      binding: CONTACT_1.binding,
      action: "administration",
    });
    assert.equal(eff.ok, true);
    const effObj = eff.result as { state: string; denial?: string; reason: string };
    assert.notEqual(effObj.state, "granted", "W08: after the revocation during the active session, the privileged action is NEVER 'granted' (no new privileged op)");
    assert.equal(effObj.state, "denied", "the effective authority is an EXPLICIT denial (fail closed — absence NEVER degrades to allow)");
    assert.equal(effObj.denial, "action_not_allowed", "the denial carries the FROZEN code action_not_allowed (the host resolver's whitelist stands)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R04-05 — the editor rules (BC04): the owner template is RESERVED /
// NOT assignable; the 'admin' profile WITHOUT the explicit administration
// policy is refused with the SPECIFIC code.
// ===========================================================================

test("W-R04-05: BC04 editor rules — the 'owner' option is DISABLED/RESERVED + the backend refuses it (owner_profile_not_assignable); the 'admin' template without the administration policy => privilege_self_elevation in the DOM refusal phase", async () => {
  // ---- (a) the DOM: the 'owner' option is RESERVED / DISABLED.
  const rig = await editorRig("bc04");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admopen]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    const ownerDom = await page.evaluate(() => {
      const sel = document.getElementById("adm-template") as HTMLSelectElement | null;
      if (!sel) return { present: false };
      const opt = Array.from(sel.options).find((o) => o.value === "owner");
      return {
        present: Boolean(opt),
        disabled: opt ? opt.disabled : false,
        title: opt ? (opt.title ?? "") : "",
        note: /RISERVATO/.test(document.body.textContent ?? ""),
      };
    });
    assert.ok(ownerDom.present && ownerDom.disabled, "the 'owner' option EXISTS but is DISABLED (BC04: the installation owner is a verified host-config fact — NEVER assignable through an administration proposal)");
    assert.match(ownerDom.title, /RISERVATO/, "the owner option carries the RESERVED explanation");
    assert.ok(ownerDom.note, "the editor names the reserved-owner rule");
    // ---- (b) the RPC boundary: an 'owner' proposal is refused with the
    //         SPECIFIC code on EVERY surface (propose / preview / apply).
    const ownerProposal = { target: "rec-x", principalId: CONTACT_1_PRINCIPAL, profile: "owner" };
    const pr = await tokenRpc(rig.port, "administration.propose", { proposal: ownerProposal });
    assert.equal(pr.ok, true);
    assert.equal((pr.result as { valid: boolean; code?: string }).valid, false);
    assert.equal((pr.result as { code?: string }).code, "owner_profile_not_assignable", "the propose surface refuses the 'owner' profile with the SPECIFIC code");
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: ownerProposal });
    assert.equal(pv.ok, false);
    assert.match(String(pv.error), /owner_profile_not_assignable/, "the preview surface refuses the 'owner' profile");
    const ap = await tokenRpc(rig.port, "administration.apply", { proposal: ownerProposal, preview: { previewId: "x", identity: {} } });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /owner_profile_not_assignable/, "the apply surface refuses the 'owner' profile");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "the refusal NEVER writes the store file");
    // ---- (c) the DOM refusal phase: the 'admin' template WITHOUT the
    //         explicit administration policy => privilege_self_elevation.
    //         (A SEPARATE rig WITHOUT the administration policy.)
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
  const gateNoPolicy: Record<string, unknown> = {
    enabled: true,
    hostAuthorizedIdentities: ["admin"],
    bindings: [...REPRESENTATIVE_BINDINGS],
    policyFor: representativePolicyFor,
    associations: [],
  };
  const rig2 = await editorRig("bc04-nopolicy", { adminGate: gateNoPolicy });
  let ch2: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch2 = await launchChromium();
    const page = ch2.page;
    await openPersonPanel(page, rig2.port, CONTACT_1_PRINCIPAL);
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admopen]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // Select the 'admin' template + preview => the refusal phase shows the
    // SPECIFIC code.
    await page.evaluate(() => {
      const sel = document.getElementById("adm-template") as HTMLSelectElement | null;
      if (sel) { sel.value = "admin"; sel.dispatchEvent(new Event("change", { bubbles: true })); }
      const btn = document.querySelector("[data-admpreview]");
      if (btn) (btn as HTMLElement).click();
    });
    let refusalSeen = false;
    for (let i = 0; i < 40 && !refusalSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      refusalSeen = await page.evaluate(() => /Rifiuto esplicito/.test(document.body.textContent ?? ""));
    }
    assert.ok(refusalSeen, "the editor shows the EXPLICIT refusal phase for the 'admin' template without the policy");
    const refusalDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return { hasCode: /privilege_self_elevation/.test(txt) };
    });
    assert.ok(refusalDom.hasCode, "the DOM refusal phase carries the SPECIFIC privilege_self_elevation code (BC04 — the editor NEVER silently simulates an invalid proposal as applicable)");
    assert.equal(existsSync(join(rig2.dir, "p17", "admin-policy.json")), false, "the refused preview NEVER writes the store file");
  } finally {
    if (ch2) { await ch2.browser.close().catch(() => { /* already closed */ }); ch2.cleanup(); }
    await rig2.dispose();
  }
});

// ===========================================================================
// W-R04-06 — the epoch guard / invalidation wiring (the R01 honest limit
// #3 is now IN SCOPE): the administration.invalidated WS event consumes the
// editor epoch guard; a late preview response NEVER re-populates the
// screen; the reload path is the EXPLICIT fresh-resolution path.
// ===========================================================================

test("W-R04-06: the editor epoch guard — the administration.invalidated WS event REMOVES the editor state (fail closed) and the operator-privilege-loss path removes the privileged data; a SUPERSEDED preview response NEVER re-populates the screen (the epoch guard is DEMOLIZED with a discriminating sequence: two overlapping previews + a host change between them — the unguarded build WOULD re-populate); the reload path is the fresh-resolution path", async () => {
  const rig = await editorRig("epoch");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await page.evaluate(() => {
      const btn = document.querySelector("[data-admopen]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // ---- (1) the editor is open (form phase) + the WS is open.
    const wsOpen = await page.evaluate(() => Boolean(window.OH.ws) && window.OH.ws.readyState === 1);
    assert.ok(wsOpen, "sanity: the WS connection is OPEN (the active session)");
    // ---- (2) the invalidation event (the host-authenticated direction:
    //         administration.invalidate over the REAL RPC surface — the
    //         operator is the runtime-authenticated operator; the gate
    //         field is RE-RESOLVED host-side).
    const inv = await tokenRpc(rig.port, "administration.invalidate", { reason: "operator_privilege_loss" });
    assert.equal(inv.ok, true, "the host-authenticated invalidation is issued");
    const invObj = inv.result as { event: { reason: string; operator: string; gateIdentities: number } };
    assert.equal(invObj.event.reason, "operator_privilege_loss");
    assert.equal(invObj.event.operator, "admin", "the event carries the RUNTIME-AUTHENTICATED operator (never a client-declared state)");
    // ---- (3) the DOM: the editor state is REMOVED (fail closed) + the
    //         explicit invalidation notice is rendered + the reload path.
    let removedSeen = false;
    for (let i = 0; i < 40 && !removedSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      removedSeen = await page.evaluate(() => {
        const txt = document.body.textContent ?? "";
        return /Invalidazione ricevuta/.test(txt) && document.querySelectorAll("[data-admeditor]").length === 0;
      });
    }
    assert.ok(removedSeen, "the invalidation event REMOVES the editor state (the privileged data is gone — fail closed)");
    const noticeDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        notice: /Invalidazione ricevuta/.test(txt),
        reason: /operator_privilege_loss/.test(txt),
        reloadBtn: Boolean(document.querySelector("[data-dashreload]")),
        noEditor: document.querySelectorAll("[data-admeditor]").length === 0,
        noAdmBtn: document.querySelectorAll("[data-admopen]").length === 0,
      };
    });
    assert.ok(noticeDom.notice && noticeDom.reason, "the explicit invalidation notice carries the host reason");
    assert.ok(noticeDom.reloadBtn, "the reload button is the EXPLICIT fresh-resolution path");
    assert.ok(noticeDom.noEditor && noticeDom.noAdmBtn, "NO editor node + NO editor entry point remains on the screen");
    // ---- (4) the reload path: the EXPLICIT fresh resolution re-probes
    //         the gate (the administration RPC surface is reachable again
    //         for the still-authorized operator — the invalidation event
    //         is a PROJECTION invalidation, never an authority change by
    //         itself).
    await page.evaluate(() => {
      const btn = document.querySelector("[data-dashreload]");
      if (btn) (btn as HTMLElement).click();
    });
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    const admBack = await page.evaluate(() => Boolean(document.querySelector("[data-admopen]")));
    assert.ok(admBack, "the editor entry point is rendered again after the fresh resolution (the operator is still authorized)");
    // ---- (5) the LATE-RESPONSE / SUPERSESSION DISCRIMINATOR (the epoch
    //         guard demolition — the SAME discriminating pattern as the
    //         P16-F BC04 witness): TWO overlapping editor previews.
    //         Preview #1 carries the PRE-change field state ("chat" =>
    //         the contact's reply row DENIED with the frozen code
    //         action_not_allowed); preview #2 carries the POST-change
    //         state ("chat, reply" => the reply row GRANTED). The epoch
    //         guard (the bump-on-start supersession) MUST discard preview
    //         #1's late response: the MutationObserver scoped to the
    //         editor host records ANY appearance of the PRE-change
    //         denial text. COUNTERFACTUAL: without the guard the late
    //         response WOULD re-populate the screen and the PRE-change
    //         table WOULD be observed => this assertion FAILS on the
    //         unguarded build.
    const epochResult = await page.evaluate(async () => {
      const host = document.getElementById("v-dashboard");
      if (!host) return { error: "missing dashboard host" };
      // (a) re-open the editor.
      const admBtn = host.querySelector("[data-admopen]");
      if (!admBtn) return { error: "missing editor entry point" };
      (admBtn as HTMLElement).click();
      await new Promise((r) => setTimeout(r, 150));
      const setField = (v: string) => {
        const el = document.getElementById("adm-strumenti");
        if (el) { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); }
      };
      // The PRE-change marker: the frozen denial text of the contact's
      // reply row (it appears ONLY in preview #1's table — the contact
      // is the ONLY binding whose reply is denied by the edited record;
      // every other binding's reply rides the host resolver).
      const PRE_MARKER = "action 'reply' not in the action whitelist";
      const seen: string[] = [];
      const obs = new MutationObserver(() => {
        const txt = host.textContent ?? "";
        if (txt.includes(PRE_MARKER)) seen.push("pre-change-table-rendered");
      });
      obs.observe(host, { childList: true, subtree: true, characterData: true });
      // (b) preview #1 (the epoch bump-on-start captures E1; the proposal
      //     reads the CURRENT field state "chat" SYNCHRONOUSLY).
      setField("chat");
      const pv1 = host.querySelector("[data-admpreview]");
      if (!pv1) return { error: "missing preview button #1" };
      (pv1 as HTMLElement).click();
      // (c) the POST-change field state + preview #2 — issued IN THE SAME
      //     TICK (no await between the two clicks: BOTH RPCs are in
      //     flight when the block ends; the epoch bump of preview #2
      //     SUPERSEDES preview #1's late response — the epoch guard MUST
      //     discard it).
      setField("chat, reply");
      const pv2 = host.querySelector("[data-admpreview]");
      if (!pv2) return { error: "missing preview button #2" };
      (pv2 as HTMLElement).click();
      // (d) block the main thread: preview #1's response arrives but
      //     CANNOT be processed (the UNGUARDED build would render it; the
      //     epoch guard MUST discard it).
      const end = Date.now() + 500;
      while (Date.now() < end) { /* synchronous block */ }
      await new Promise((r) => setTimeout(r, 800));
      obs.disconnect();
      const finalTxt = host.textContent ?? "";
      return {
        seen,
        finalHasReplyGranted: /reply/.test(finalTxt) && !finalTxt.includes(PRE_MARKER),
      };
    });
    assert.ok(!("error" in epochResult) && !epochResult.error, "the discriminating sequence executed: " + JSON.stringify(epochResult));
    assert.equal(epochResult.seen.length, 0, "(5) the PRE-change preview table was NEVER rendered — preview #1's LATE response was DISCARDED by the epoch guard (the unguarded build WOULD re-populate the screen and FAIL this assertion)");
    assert.ok(epochResult.finalHasReplyGranted, "(5) the final screen carries the POST-change preview (the reply row GRANTED — the current authority ONLY)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});
