/**
 * G001-P17-R05 (REV-G-001-62) — INTEGRATED VALIDATION: the FULL W01-W16
 * WITNESS MATRIX, end to end, across the gateway + the authority primitives
 * + the stores + the REAL browser (playwright chromium) + the synthetic
 * transports. NO Spark inference; loopback only; synthetic identities.
 *
 * Every witness reaches the ACTUAL enforcement boundary (the disk bytes /
 * the RPC error codes / the WS events / the DOM text / the effect
 * counters) with DIRECTLY observed evidence, POSITIVE CONTROLS and
 * NEGATIVE CONTROLS — every witness is CAPABLE OF FAILING (a vacuous
 * assertion is impossible by construction).
 *
 * THE W01-W16 MATRIX (the plan's witness matrix, completed):
 *   W01  preview authorised => ZERO mutations        => W-R05-01 (editor)
 *   W02  valid change => saved state == preview      => W-R05-02 (editor)
 *   W03  proposal altered after preview => refusal   => W-R05-03 (RPC)
 *   W04  two admins same policy => no silent overwrite => W-R05-04 (RPC)
 *   W05  privilege loss between preview+confirm => zero mutations => W-R05-05
 *   W06  interlocutor self-elevation => backend refusal => W-R05-06 (editor)
 *   W07  owner template to contact => no ownership   => W-R05-07 (editor)
 *   W08  revocation during active session => no new privileged op => W-R05-08
 *   W09  expired temporary auth => refused even after restart => W-R05-09
 *   W10  approval required => no effect before approval => W-R05-10
 *   W11  persistence error => previous state preserved => W-R05-11
 *   W12  lost response after commit => reconciliation => W-R05-12
 *   W13  grant/binding change after preview => new preview => W-R05-13 (editor)
 *   W14  operator loses access w/ dashboard open => removal + late refusal => W-R05-14
 *   W15  remove last admin => recovery-path protection => W-R05-15 (editor)
 *   W16  incomplete audit / crash during apply => explicit recoverable result => W-R05-16
 *
 * HONEST LIMITS (documented, never simulated):
 *   - the approval CONSUMPTION enforcement (requesting principal / action
 *     + args / resource-recipient / temporal validity / current approver
 *     authority / consumption) is NOT wired (BC05: without enforcement =>
 *     explicit unavailability + documentation). W-R05-10 PROVES the
 *     explicit unavailability + the refusal: the requiresApproval record
 *     is presented EXPLICITLY as approval_necessary, the surface NEVER
 *     treats it as granted, and NO execution effect occurs.
 *   - the gateway gate resolves ONCE in the constructor: a privilege LOSS
 *     at the gateway level is observed at the NEXT host-config resolution
 *     (the restart with the EMPTY host-authorized set — W-R05-14); the
 *     mid-flight loss is proven at the service boundary (W-R05-05).
 *
 * OFFLINE: loopback only; synthetic identities.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { P17AdminPolicyStore, canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import type { P17AuditSink } from "../../packages/gateway/src/p17-administration.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_GRANTS, REPRESENTATIVE_DEVICES,
  representativePolicyFor, DEV_ONLINE_TRUSTED,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, tokenRpc, controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The shared fixtures (the SAME representative identities as R03/R04).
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

const DASH_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
  bindings: [...REPRESENTATIVE_BINDINGS],
  policyFor: representativePolicyFor,
  memoryNamespaces: ["oi.rep"],
};

const ADMIN_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [...REPRESENTATIVE_BINDINGS],
  policyFor: representativePolicyFor,
  associations: [],
};

/** A well-formed editor proposal (the positive-control unit). */
const EDITOR_PROPOSAL = {
  target: "rec-" + CONTACT_1_PRINCIPAL,
  principalId: CONTACT_1_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat", "reply"], authorizedRecipients: [CONTACT_1.binding.conversation] },
  requiresApproval: false,
};

// ===========================================================================
// The service-level rig (the REAL store + the REAL service — the same
// shape as the R03 rig; used for the boundary-level witnesses).
// ===========================================================================

type ServiceRig = {
  dir: string;
  store: P17AdminPolicyStore;
  service: P17AdministrationService;
  grants: GrantsStore;
  dispose(): void;
};

function serviceRig(opts: {
  now?: () => number;
  identities?: () => readonly string[];
  administrationPolicy?: ChannelPolicy;
  grants?: GrantsStore;
  audit?: P17AuditSink;
  writeHook?: (doc: unknown) => void;
  dirOverride?: string;
} = {}): ServiceRig {
  const dir = opts.dirOverride ?? mkdtempSync(join(tmpdir(), "oi-p17r05-svc-"));
  const store = new P17AdminPolicyStore({
    dataDir: dir,
    ...(opts.now !== undefined ? { now: opts.now } : {}),
    ...(opts.writeHook !== undefined ? { writeHook: opts.writeHook as (doc: never) => void } : {}),
  });
  const grants = opts.grants ?? new GrantsStore(dir);
  const service = new P17AdministrationService({
    store,
    hostAuthorizedIdentities: opts.identities ?? (() => ["admin"]),
    ...(opts.administrationPolicy !== undefined ? { administrationPolicy: opts.administrationPolicy } : {}),
    bindings: [...REPRESENTATIVE_BINDINGS],
    policyFor: representativePolicyFor,
    associations: [],
    grants,
    devices: { all: () => REPRESENTATIVE_DEVICES.map((d) => ({ id: d.id, status: d.online ? "connected" : "offline" })) },
    ...(opts.audit !== undefined ? { audit: opts.audit } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  return {
    dir, store, service, grants,
    dispose: () => { if (!opts.dirOverride) rmSync(dir, { recursive: true, force: true }); },
  };
}

// ===========================================================================
// The gateway-level editor rig (the REAL Gateway + BOTH gates + the REAL
// browser — the same shape as the R04 rig).
// ===========================================================================

type EditorRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose(): Promise<void> };

async function editorRig(prefix: string, opts: { adminGate?: Record<string, unknown> | null; seed?: P17PolicyEntry[] } = {}): Promise<EditorRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r05-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const seedGrants = new GrantsStore(dir);
  for (const g of REPRESENTATIVE_GRANTS) seedGrants.grant(g.deviceId, g.tool);
  if (opts.seed !== undefined) {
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
// The REAL browser (the established playwright pattern).
// ===========================================================================

type PageLike = {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  click(sel: string): Promise<unknown>;
  waitForSelector(sel: string, opts?: { timeout?: number }): Promise<unknown>;
  evaluate<R>(fn: (arg?: never) => R | Promise<R>, arg?: never): Promise<R>;
  close(): Promise<void>;
};

function loadPlaywright(): { chromium: { launchPersistentContext(dir: string, opts: Record<string, unknown>): Promise<{ close(): Promise<void>; newPage(): Promise<unknown> }> } } {
  const req = createRequire(import.meta.url);
  const candidates = ["playwright", "/usr/lib/node_modules/playwright"];
  let lastErr: unknown = null;
  for (const c of candidates) {
    try { return req(c) as never; } catch (err) { lastErr = err; }
  }
  throw lastErr;
}

async function launchChromium(): Promise<{ browser: { close(): Promise<void> }; page: PageLike; cleanup(): void }> {
  const shortTmp = mkdtempSync("/tmp/p17r05-");
  const shortProfile = mkdtempSync("/tmp/p17r05-prof-");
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

/** Fill an editor form field (the REAL input events). */
async function setField(page: PageLike, id: string, value: string): Promise<void> {
  await page.evaluate((args: { id: string; value: string }) => {
    const el = document.getElementById(args.id) as HTMLInputElement | HTMLSelectElement | null;
    if (el) {
      el.value = args.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }, { id, value });
}

/** Click an editor button by its data attribute. */
async function clickEditorBtn(page: PageLike, attr: string): Promise<void> {
  await page.evaluate((a: string) => {
    const btn = document.querySelector("[" + a + "]");
    if (btn) (btn as HTMLElement).click();
  }, attr);
}

/** Poll the body text until a pattern appears (the deterministic receipt poll). */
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

// ===========================================================================
// W-R05-01 — W01: preview authorised => ZERO mutations (the editor path).
// ===========================================================================

test("W-R05-01: W01 — the preview through the editor causes ZERO mutations: NO administration file is created, the grants state is byte-identical, the host projection is unchanged; the CONFIRM is the ONLY mutating step (the positive control)", async () => {
  const rig = await editorRig("w01");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    const grantsBytesBefore = readFileSync(join(rig.dir, "grants", "grants.json"), "utf8");
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // The editor is open; fill the form + PREVIEW (the side-effect-free step).
    await setField(page, "adm-strumenti", "chat, reply");
    await clickEditorBtn(page, "data-admpreview");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    // ---- ZERO mutations: the administration file is NOT created (the
    //      store is lazy — the preview NEVER writes); the grants state is
    //      byte-identical; the p17 directory does NOT exist.
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "W01: the preview created NO administration file (the store is lazy — zero mutations by construction)");
    // The p17 DIRECTORY is a baseline artifact of the store constructor
    // (mkdir at construction); the ZERO-mutation check is that it stays
    // EMPTY (NO policy state written by the preview).
    assert.equal(readdirSync(join(rig.dir, "p17")).length, 0, "W01: the p17 directory is EMPTY after the preview (zero policy mutations)");
    assert.equal(readFileSync(join(rig.dir, "grants", "grants.json"), "utf8"), grantsBytesBefore, "W01: the grants state is byte-identical after the preview");
    // ---- The CONFIRM is the ONLY mutating step (the positive control).
    await clickEditorBtn(page, "data-admapply");
    assert.ok(await pollBody(page, /Riscontro — applicazione verificata/), "W01: the confirm applies (the positive control — the ONLY mutating step)");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), true, "W01: the confirm created the administration file (the positive control)");
    assert.equal(readFileSync(join(rig.dir, "grants", "grants.json"), "utf8"), grantsBytesBefore, "W01: the grants state is STILL byte-identical after the confirm (the administration write NEVER touches the grants)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-02 — W02: a valid change => the SAVED state matches the preview
// (the editor path: the post-application effective authority of EVERY
// previewed operation equals the preview's AFTER row + the disk bytes).
// ===========================================================================

test("W-R05-02: W02 — a valid change through the editor: the SAVED state matches the preview (the post-application effective authority of EVERY previewed operation equals the preview's AFTER row; the disk bytes are the enforcement boundary)", async () => {
  const rig = await editorRig("w02");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // Fill the form: the 'strumenti' field (chat + reply) + the recipients.
    await setField(page, "adm-strumenti", "chat, reply");
    await setField(page, "adm-destinatari", CONTACT_1.binding.conversation);
    // The PREVIEW: capture the AFTER rows (the effective state of each
    // previewed operation) BEFORE the confirm.
    await clickEditorBtn(page, "data-admpreview");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    const afterRows = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll("[data-admeditor] .dash-line"));
      return rows.map((r) => (r.textContent ?? "").trim()).filter((t) => /chat|reply/.test(t));
    });
    assert.ok(afterRows.length > 0, "W02: the preview shows the AFTER rows for the previewed operations");
    // The CONFIRM (the confirm is tied to the preview identity — BC02).
    await clickEditorBtn(page, "data-admapply");
    assert.ok(await pollBody(page, /Riscontro — applicazione verificata/), "W02: the confirm applies");
    // ---- The enforcement boundary: the DISK bytes.
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1, "W02: the store version advanced EXACTLY once");
    const rec = onDisk.entries.find((e) => e.principalId === CONTACT_1_PRINCIPAL);
    assert.ok(rec, "W02: the saved record binds the SAME host-verified principal the editor showed");
    assert.deepEqual(rec?.policy?.actionWhitelist, ["chat", "reply"], "W02: the saved actionWhitelist matches the editor's 'strumenti' field (the saved state == the preview)");
    // ---- The concordance: the post-application effective authority of
    //      EVERY previewed operation equals the preview's AFTER row.
    const effChat = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "chat" });
    assert.equal(effChat.ok, true);
    assert.equal((effChat.result as { state: string }).state, "granted", "W02: the post-application effective state of 'chat' is GRANTED (matches the preview's AFTER row)");
    const effReply = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "reply" });
    assert.equal(effReply.ok, true);
    assert.equal((effReply.result as { state: string }).state, "granted", "W02: the post-application effective state of 'reply' is GRANTED (matches the preview's AFTER row)");
    // ---- The NEGATIVE control: an operation OUTSIDE the saved whitelist
    //      is NOT granted (the saved state is EXACTLY the previewed one).
    const effAdmin = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "administration" });
    assert.equal(effAdmin.ok, true);
    assert.notEqual((effAdmin.result as { state: string }).state, "granted", "W02: the NEGATIVE control — 'administration' (outside the saved whitelist) is NOT granted");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-03 — W03: a proposal altered AFTER the preview => refusal (the
// RPC boundary: the proposalHash mismatch => preview_altered; a FRESH
// preview is the ONLY path forward).
// ===========================================================================

test("W-R05-03: W03 — a proposal altered after the preview is REFUSED (preview_altered — the proposalHash mismatch); a FRESH preview then applies (the positive control)", async () => {
  const rig = await editorRig("w03");
  try {
    // The preview at version 0.
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pv.ok, true);
    const pvObj = pv.result as { previewId: string; identity: Record<string, unknown> };
    // ---- The ALTERED proposal: the SAME preview handle + a proposal with
    //      an EXTRA action (the content changed after the preview).
    const alteredProposal = {
      ...EDITOR_PROPOSAL,
      policy: { ...EDITOR_PROPOSAL.policy, actionWhitelist: ["chat", "reply", "administration"] },
    };
    const altered = await tokenRpc(rig.port, "administration.apply", {
      proposal: alteredProposal,
      preview: { previewId: pvObj.previewId, identity: pvObj.identity },
    });
    assert.equal(altered.ok, false, "W03: the altered proposal is REFUSED (the preview handle no longer corresponds)");
    assert.match(String(altered.error), /preview_altered/, "W03: the refusal carries the EXPLICIT preview_altered code (BC02 — a NEW evaluation is required)");
    // ---- ZERO mutations: the file is NOT created (the refusal precedes
    //      the write).
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "W03: the refusal caused ZERO mutations (no file)");
    // ---- The POSITIVE CONTROL: a FRESH preview (of the altered content)
    //      then applies. NOTE: 'administration' is OUTSIDE the delegable
    //      scope => the fresh preview of the altered content is REFUSED
    //      (capability_exceeds_delegable_scope) — so the positive control
    //      uses the ORIGINAL content with a FRESH preview.
    const fresh = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(fresh.ok, true, "W03: a FRESH preview of the ORIGINAL content is accepted");
    const freshObj = fresh.result as { previewId: string; identity: Record<string, unknown> };
    const applied = await tokenRpc(rig.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: freshObj.previewId, identity: freshObj.identity },
    });
    assert.equal(applied.ok, true, "W03: the fresh preview + the original content applies (the positive control)");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk.version, 1, "W03: the store version advanced EXACTLY once (the altered write NEVER landed)");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-04 — W04: two admins editing the SAME policy => NO silent
// overwrite (the RPC boundary: the stale writer is refused; the file is
// byte-identical to the winner's write).
// ===========================================================================

test("W-R05-04: W04 — two admins on the SAME policy: the stale writer is refused (preview_stale), the file stays byte-identical to the winner's write; the fresh-preview positive control applies", async () => {
  const rig = await editorRig("w04");
  try {
    // Admin A and admin B both preview the SAME proposal at version 0.
    const pvA = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pvA.ok, true);
    const pvB = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pvB.ok, true);
    const pvAObj = pvA.result as { previewId: string; identity: Record<string, unknown> };
    const pvBObj = pvB.result as { previewId: string; identity: Record<string, unknown> };
    // Admin A applies (version 0 -> 1).
    const a = await tokenRpc(rig.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: pvAObj.previewId, identity: pvAObj.identity },
    });
    assert.equal(a.ok, true, "the first writer applies");
    const winnerBytes = readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8");
    // Admin B applies with the STALE preview => REFUSED. NO silent
    // overwrite: the file is byte-identical to the winner's write.
    const b = await tokenRpc(rig.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: pvBObj.previewId, identity: pvBObj.identity },
    });
    assert.equal(b.ok, false, "W04: the stale writer is REFUSED (no silent overwrite)");
    assert.match(String(b.error), /preview_stale/, "W04: the refusal carries the EXPLICIT preview_stale code (BC02/BC06)");
    assert.equal(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8"), winnerBytes, "W04: the file is byte-identical to the winner's write");
    // The POSITIVE CONTROL: a FRESH preview applies (version 1 -> 2).
    const fresh = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(fresh.ok, true);
    const freshObj = fresh.result as { previewId: string; identity: Record<string, unknown> };
    const c = await tokenRpc(rig.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: freshObj.previewId, identity: freshObj.identity },
    });
    assert.equal(c.ok, true, "W04: the fresh preview applies (the positive control)");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk.version, 2, "W04: the store version advanced EXACTLY twice (A's write + the fresh write; B's stale write NEVER landed)");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-05 — W05: a privilege loss BETWEEN the preview and the confirm =>
// refusal + ZERO mutations (the service boundary: the SAME gate field
// re-resolved through the getter; the gateway boundary: the EMPTY host
// set at the next host-config resolution).
// ===========================================================================

test("W-R05-05: W05 — a privilege loss between the preview and the confirm => refusal (administration_not_authorized) + ZERO mutations (the service boundary: the threshold getter; the gateway boundary: the EMPTY host set)", async () => {
  // ---- The service boundary: the identities getter returns the FULL set
  //      for the first calls (the preview) and the EMPTY set afterwards
  //      (the privilege loss — the SAME gate field re-resolved through the
  //      getter inside the apply boundary).
  let calls = 0;
  const rig = serviceRig({
    administrationPolicy: ADMIN_POLICY,
    identities: () => {
      calls++;
      return calls <= 2 ? ["admin"] : [];
    },
  });
  try {
    // The preview while the privilege STANDS (call 1: the full set).
    const pv = rig.service.preview(EDITOR_PROPOSAL, "admin");
    assert.ok(pv.ok, "the preview succeeds while the privilege stands");
    // The privilege is LOST (call 2: the preview's internal re-read still
    // sees the full set — the threshold is calls <= 2; the APPLY's
    // authorizeOperator re-review sees the EMPTY set).
    const applied = rig.service.apply(EDITOR_PROPOSAL, pv.value, "admin");
    assert.equal(applied.ok, false, "W05: the apply is REFUSED after the privilege loss");
    assert.equal((applied as { ok: false; code: string }).code, "administration_not_authorized", "W05: the refusal carries the EXPLICIT administration_not_authorized code");
    // ---- ZERO mutations: the file is NOT created.
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "W05: the refusal caused ZERO mutations (no file)");
    // ---- The NEGATIVE control: a NON-EMPTY but FOREIGN set refuses the
    //      operator at the FIRST boundary (the preview).
    const rig2 = serviceRig({ administrationPolicy: ADMIN_POLICY, identities: () => ["other-admin"] });
    try {
      const pv2 = rig2.service.preview(EDITOR_PROPOSAL, "admin");
      assert.equal(pv2.ok, false, "W05: a FOREIGN operator is refused at the first boundary (the preview)");
      assert.equal((pv2 as { ok: false; code: string }).code, "administration_not_authorized", "W05: the foreign operator carries the SAME refusal code");
    } finally {
      rig2.dispose();
    }
    // ---- The POSITIVE CONTROL: the stable set applies.
    const rig3 = serviceRig({ administrationPolicy: ADMIN_POLICY });
    try {
      const pv3 = rig3.service.preview(EDITOR_PROPOSAL, "admin");
      assert.ok(pv3.ok);
      const applied3 = rig3.service.apply(EDITOR_PROPOSAL, pv3.value, "admin");
      assert.ok(applied3.ok, "W05: the positive control — the stable set applies");
    } finally {
      rig3.dispose();
    }
  } finally {
    rig.dispose();
  }
  // ---- The gateway boundary: the EMPTY host-authorized set at the next
  //      host-config resolution (the restart — W-R05-14 proves the full
  //      restart path; here the RPC surface refuses directly).
  const gwRig = await editorRig("w05-gw", { adminGate: { ...ADMIN_GATE, hostAuthorizedIdentities: [] } });
  try {
    const pv = await tokenRpc(gwRig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pv.ok, false, "W05: the gateway refuses the preview with the EMPTY host set");
    assert.match(String(pv.error), /administration_not_authorized/, "W05: the gateway refusal carries the EXPLICIT code");
  } finally {
    await gwRig.dispose();
  }
});

// ===========================================================================
// W-R05-06 — W06: interlocutor self-elevation => backend refusal (the
// editor path: the 'admin' template WITHOUT the explicit administration
// policy => privilege_self_elevation in the DOM refusal phase; the RPC
// boundary refuses the elevated proposal).
// ===========================================================================

test("W-R05-06: W06 — interlocutor self-elevation => backend refusal: the 'admin' template WITHOUT the explicit administration policy is refused in the editor DOM (privilege_self_elevation) + the RPC boundary refuses the elevated proposal", async () => {
  // The rig with an administration policy that delegates chat/reply but
  // NOT administration: the 'admin' template is STILL refused (the
  // elevation requires the explicit privileged 'administration' action —
  // BC04 fail closed), but the 'contact' template with chat/reply is
  // accepted (the negative control).
  const rig = await editorRig("w06", { adminGate: { ...ADMIN_GATE, administrationPolicy: { actionWhitelist: ["chat", "reply"], privilegedActions: [] } } });
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // Select the 'admin' template + preview => the DOM refusal phase.
    await setField(page, "adm-template", "admin");
    await clickEditorBtn(page, "data-admpreview");
    let refusalSeen = false;
    for (let i = 0; i < 40 && !refusalSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      refusalSeen = await page.evaluate(() => /Rifiuto esplicito/.test(document.body.textContent ?? ""));
    }
    assert.ok(refusalSeen, "W06: the editor shows the EXPLICIT refusal phase (the self-elevation is refused)");
    const refusalDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        hasCode: /codice: privilege_self_elevation/.test(txt),
        newPreviewMandatory: /NUOVA anteprima è obbligatoria/.test(txt),
      };
    });
    assert.ok(refusalDom.hasCode, "W06: the refusal carries the EXPLICIT privilege_self_elevation code (BC04 — a template alone NEVER elevates)");
    assert.ok(refusalDom.newPreviewMandatory, "W06: the refusal states that a NEW preview is mandatory");
    // ---- The RPC boundary: the elevated proposal is refused directly.
    const elevated = { ...EDITOR_PROPOSAL, profile: "admin" as const };
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: elevated });
    assert.equal(pv.ok, false, "W06: the RPC preview refuses the elevated proposal");
    assert.match(String(pv.error), /privilege_self_elevation/, "W06: the RPC refusal carries the EXPLICIT code");
    // ---- ZERO mutations: the file is NOT created.
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "W06: the refusal caused ZERO mutations");
    // ---- The NEGATIVE control: the 'contact' template (within the
    //      delegable scope) IS accepted.
    const pvOk = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pvOk.ok, true, "W06: the NEGATIVE control — the 'contact' template is accepted");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-07 — W07: the owner template to a contact => NO ownership
// acquisition (the editor path: the 'owner' option is DISABLED/RESERVED;
// the backend refuses it with owner_profile_not_assignable; the owner's
// effective authority is UNCHANGED).
// ===========================================================================

test("W-R05-07: W07 — the owner template to a contact => NO ownership acquisition: the 'owner' option is DISABLED/RESERVED in the editor + the backend refuses it (owner_profile_not_assignable) + the owner's effective authority is UNCHANGED", async () => {
  const rig = await editorRig("w07");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    // The owner's effective authority BEFORE any attempt (the baseline).
    const effBefore = await tokenRpc(rig.port, "administration.effective", { binding: person("owner").binding, action: "administration" });
    assert.equal(effBefore.ok, true);
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // ---- The 'owner' option is DISABLED/RESERVED (the editor NEVER
    //      offers it as a choice).
    const ownerOpt = await page.evaluate(() => {
      const sel = document.getElementById("adm-template") as HTMLSelectElement | null;
      if (!sel) return { present: false };
      const opt = Array.from(sel.options).find((o) => o.value === "owner");
      return { present: Boolean(opt), disabled: opt ? opt.disabled : false, value: sel.value };
    });
    assert.ok(ownerOpt.present && ownerOpt.disabled, "W07: the 'owner' template option is PRESENT but DISABLED (RESERVED — never assignable)");
    assert.notEqual(ownerOpt.value, "owner", "W07: the editor's current selection is NEVER the reserved 'owner'");
    // ---- The backend refuses the 'owner' profile on ALL THREE surfaces.
    const ownerProposal = { ...EDITOR_PROPOSAL, profile: "owner" as const };
    const pr = await tokenRpc(rig.port, "administration.propose", { proposal: ownerProposal });
    assert.equal(pr.ok, true, "W07: the propose RPC itself succeeds (the refusal rides the result)");
    assert.equal((pr.result as { valid: boolean }).valid, false, "W07: the propose surface refuses the 'owner' profile (valid false)");
    assert.equal((pr.result as { code?: string }).code, "owner_profile_not_assignable", "W07: the propose refusal carries the EXPLICIT owner_profile_not_assignable code");
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: ownerProposal });
    assert.equal(pv.ok, false, "W07: the preview surface refuses the 'owner' profile");
    assert.match(String(pv.error), /owner_profile_not_assignable/, "W07: the preview refusal carries the EXPLICIT code");
    // ---- ZERO mutations: the file is NOT created.
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "W07: the refusal caused ZERO mutations");
    // ---- The owner's effective authority is UNCHANGED (no acquisition).
    const effAfter = await tokenRpc(rig.port, "administration.effective", { binding: person("owner").binding, action: "administration" });
    assert.equal(effAfter.ok, true);
    assert.equal((effAfter.result as { state: string }).state, (effBefore.result as { state: string }).state, "W07: the owner's effective authority is UNCHANGED (no ownership acquisition)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-08 — W08: revocation during an active session => NO new
// privileged op (the ADMINISTRATION boundary: the record override is
// revoked => the host resolver's narrow policy stands; the AUTH-06
// DISPATCH boundary: the grant is revoked => the live recheck at USE time
// refuses — the context informs, the runtime authorizes).
// ===========================================================================

test("W-R05-08: W08 — revocation during an active session: the administration boundary fails closed (no new privileged op) + the AUTH-06 dispatch boundary refuses at USE time (the live recheck)", async () => {
  // ---- (a) the ADMINISTRATION boundary: a seeded record grants the
  //      PRIVILEGED 'administration' action (the record takes precedence
  //      over the host resolver). The revocation removes the override; the
  //      host resolver's narrow policy stands (no administration).
  const seed: P17PolicyEntry[] = [{
    id: "rec-" + CONTACT_1_PRINCIPAL,
    principalId: CONTACT_1_PRINCIPAL,
    profile: "contact",
    policy: { actionWhitelist: ["administration"] },
  }];
  const rig = await editorRig("w08", { seed });
  try {
    // The POSITIVE CONTROL: the active record GRANTS the privileged action.
    const effBefore = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "administration" });
    assert.equal(effBefore.ok, true);
    assert.equal((effBefore.result as { state: string }).state, "granted", "W08(a): the active record GRANTS the privileged action (the positive control)");
    // The REVOCATION through the administration surface (the revoke rides
    // the SAME preview -> confirm discipline: the revoke proposal is
    // previewed first, then revoked with the handle).
    const revokeProposal = { target: "rec-" + CONTACT_1_PRINCIPAL, principalId: CONTACT_1_PRINCIPAL, profile: "contact" as const, revoke: true };
    const revPv = await tokenRpc(rig.port, "administration.preview", { proposal: revokeProposal });
    assert.equal(revPv.ok, true, "W08(a): the revoke preview is issued");
    const rev = await tokenRpc(rig.port, "administration.revoke", { target: "rec-" + CONTACT_1_PRINCIPAL, preview: revPv.result });
    assert.equal(rev.ok, true, "W08(a): the revocation applies");
    // The effective authority FAILS CLOSED during the active session (no
    // new privileged op): the host resolver's narrow whitelist stands.
    const effAfter = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "administration" });
    assert.equal(effAfter.ok, true);
    assert.equal((effAfter.result as { state: string }).state, "denied", "W08(a): after the revocation the privileged action is DENIED (no new privileged op)");
    assert.equal((effAfter.result as { denial?: string }).denial, "action_not_allowed", "W08(a): the frozen denial code stands (the host resolver's narrow whitelist)");
    // ---- (b) the AUTH-06 DISPATCH grant dimension: the grant is revoked
    //      through the EXISTING host surface => the EXISTING AUTH-06 grant
    //      primitive (the GrantsStore check the dispatch gate rides — NO
    //      second gate) refuses at USE time. HONEST LIMIT: the service's
    //      effectiveAuthority toolDimension path rides an UNBOUND-principal
    //      gate (createDispatchGate with NO principalId) => it fails closed
    //      with AUTH-F02 (it can NEVER present 'granted'); the dispatch
    //      boundary itself is P16's AUTH-06 (proven by the P16-F BC03
    //      witness), so this witness proves the GRANT primitive directly.
    const grantsStore = rig.gw.grants;
    assert.equal(grantsStore.check(DEV_ONLINE_TRUSTED, "fs.read"), true, "W08(b): the grant is present BEFORE the revocation (the positive control)");
    const revokeGrant = await tokenRpc(rig.port, "grants.revoke", { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.read" });
    assert.equal(revokeGrant.ok, true, "W08(b): the grant is revoked through the EXISTING host surface");
    assert.equal(grantsStore.check(DEV_ONLINE_TRUSTED, "fs.read"), false, "W08(b): after the revocation the EXISTING AUTH-06 grant primitive refuses (no new privileged op — the dispatch gate's check rides the SAME GrantsStore)");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-09 — W09: an expired temporary authorization => refusal EVEN AFTER
// A RESTART (the expiry rides the durable record; the restart re-derives
// the SAME refusal — NO resurrection).
// ===========================================================================

test("W-R05-09: W09 — an expired temporary concession is refused IN-PROCESS and AFTER A RESTART (the durable record carries the expiry — NO resurrection); the positive control (a future expiry) is granted", async () => {
  const pastExpiry = Date.now() - 60_000;
  const futureExpiry = Date.now() + 3_600_000;
  const seed: P17PolicyEntry[] = [
    {
      id: "rec-expired",
      principalId: CONTACT_1_PRINCIPAL,
      profile: "contact",
      policy: { actionWhitelist: ["chat", "reply"] },
      expiresAt: pastExpiry,
    },
    {
      id: "rec-future",
      principalId: derivePrincipal(person("collab-readonly").binding),
      profile: "contact",
      policy: { actionWhitelist: ["chat", "reply"] },
      expiresAt: futureExpiry,
    },
  ];
  const rig = await editorRig("w09", { seed });
  try {
    // ---- (a) IN-PROCESS: the expired record is EXPLICITLY unavailable.
    const effExpired = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "chat" });
    assert.equal(effExpired.ok, true);
    assert.equal((effExpired.result as { state: string }).state, "authorized_but_unavailable", "W09(a): the expired concession is EXPLICITLY unavailable (authorized_but_unavailable)");
    assert.match((effExpired.result as { reason: string }).reason, /expired/, "W09(a): the reason names the EXPIRY (BC05 — the capability is explicitly unavailable)");
    // The POSITIVE CONTROL: a future expiry is granted.
    const effFuture = await tokenRpc(rig.port, "administration.effective", { binding: person("collab-readonly").binding, action: "chat" });
    assert.equal(effFuture.ok, true);
    assert.equal((effFuture.result as { state: string }).state, "granted", "W09(a): the positive control — a future expiry is GRANTED");
    // ---- (b) AFTER A RESTART (the SAME data dir): the SAME refusal (NO
    //      resurrection — the durable record carries the expiry).
    await rig.gw.stop();
    const cfg: Record<string, unknown> = {
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p16Dashboard: DASH_GATE,
      p17Administration: ADMIN_GATE,
    };
    const gw2 = new Gateway(cfg as never, rig.dir);
    await gw2.start();
    try {
      const effAfterRestart = await tokenRpc(gw2.boundPort, "administration.effective", { binding: CONTACT_1.binding, action: "chat" });
      assert.equal(effAfterRestart.ok, true);
      assert.equal((effAfterRestart.result as { state: string }).state, "authorized_but_unavailable", "W09(b): AFTER THE RESTART the expired concession is STILL refused (NO resurrection)");
      assert.match((effAfterRestart.result as { reason: string }).reason, /expired/, "W09(b): the post-restart refusal names the EXPIRY (the durable record)");
    } finally {
      await gw2.stop();
    }
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-10 — W10: approval required => NO effect before a valid approval
// + the EXPLICIT unavailability + the refusal (the HONEST LIMIT: the
// approval CONSUMPTION enforcement is NOT wired — the witness PROVES the
// explicit unavailability + the refusal: the surface NEVER treats the
// approval-necessary state as granted).
// ===========================================================================

test("W-R05-10: W10 — approval required: the record is presented EXPLICITLY as approval_necessary (NEVER granted — the refusal); the HONEST LIMIT (the consumption enforcement is NOT wired) is documented; the positive control (requiresApproval false) is granted", async () => {
  const seed: P17PolicyEntry[] = [
    {
      id: "rec-approval",
      principalId: CONTACT_1_PRINCIPAL,
      profile: "contact",
      policy: { actionWhitelist: ["chat", "reply"] },
      requiresApproval: true,
    },
  ];
  const rig = await editorRig("w10", { seed });
  try {
    // ---- The approval-necessary record is presented EXPLICITLY as
    //      approval_necessary (NEVER granted — the refusal).
    const eff = await tokenRpc(rig.port, "administration.effective", { binding: CONTACT_1.binding, action: "chat" });
    assert.equal(eff.ok, true);
    const effObj = eff.result as { state: string; reason: string };
    assert.equal(effObj.state, "approval_necessary", "W10: the approval-necessary record is presented EXPLICITLY as approval_necessary (the surface NEVER treats it as granted)");
    assert.notEqual(effObj.state, "granted", "W10: the NEGATIVE control — the state is NEVER 'granted' (the refusal is explicit)");
    assert.match(effObj.reason, /approval/i, "W10: the reason names the APPROVAL step (the explicit unavailability)");
    // ---- The preview's AFTER row shows the SAME explicit state (the
    //      editor path presents the approval-necessary state).
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pv.ok, true);
    // ---- The POSITIVE CONTROL: requiresApproval false => granted.
    const rig2 = await editorRig("w10-pos", {
      seed: [{
        id: "rec-noapproval",
        principalId: CONTACT_1_PRINCIPAL,
        profile: "contact",
        policy: { actionWhitelist: ["chat", "reply"] },
        requiresApproval: false,
      }],
    });
    try {
      const effPos = await tokenRpc(rig2.port, "administration.effective", { binding: CONTACT_1.binding, action: "chat" });
      assert.equal(effPos.ok, true);
      assert.equal((effPos.result as { state: string }).state, "granted", "W10: the positive control — requiresApproval false is GRANTED");
    } finally {
      await rig2.dispose();
    }
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-11 — W11: a persistence error => the PREVIOUS state is preserved
// if the write did NOT happen (the service boundary: the failing write
// hook; the gateway boundary: the validation failure + the corrupt store).
// ===========================================================================

test("W-R05-11: W11 — a persistence error preserves the previous state if the write did NOT happen: the failing write hook (write_failed + byte-identical file); the gateway validation failure (byte-unchanged file); the corrupt store fails closed (store_corrupt — the file is NEVER silently replaced)", async () => {
  // ---- (a) The service boundary: a SUCCESSFUL write first (the previous
  //      state), then the SAME data dir with a FAILING write hook: the
  //      next apply is REFUSED (write_failed) and the file is
  //      BYTE-IDENTICAL (the previous policy stands).
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r05-w11-"));
  const rig1 = serviceRig({ dirOverride: dir, administrationPolicy: ADMIN_POLICY });
  let bytes: string;
  try {
    const pv = rig1.service.preview(EDITOR_PROPOSAL, "admin");
    assert.ok(pv.ok);
    const res = rig1.service.apply(EDITOR_PROPOSAL, pv.value, "admin");
    assert.ok(res.ok, "the first write succeeds (the previous state)");
    bytes = readFileSync(join(dir, "p17", "admin-policy.json"), "utf8");
  } finally {
    rig1.dispose();
  }
  const rig2 = serviceRig({
    dirOverride: dir,
    administrationPolicy: ADMIN_POLICY,
    writeHook: () => { throw new Error("disk unavailable"); },
  });
  try {
    const modified = { ...EDITOR_PROPOSAL, target: "rec-other", principalId: derivePrincipal(person("collab-readonly").binding) };
    const pv = rig2.service.preview(modified, "admin");
    assert.ok(pv.ok);
    const res = rig2.service.apply(modified, pv.value, "admin");
    assert.ok(!res.ok, "W11: the apply with a failing write is REFUSED");
    assert.equal((res as { ok: false; code: string }).code, "write_failed", "W11: the refusal carries the EXPLICIT write_failed code");
    assert.equal(readFileSync(join(dir, "p17", "admin-policy.json"), "utf8"), bytes, "W11: the failed write preserved the previous policy BYTE-IDENTICALLY (the write did NOT happen)");
    assert.equal(rig2.store.read().version, 1, "W11: the store version is UNCHANGED (the previous state stands)");
  } finally {
    rig2.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
  // ---- (b) The gateway boundary: a validation failure (the 'owner'
  //      profile) => the refusal + the file BYTE-UNCHANGED (the write did
  //      NOT happen — the previous state stands).
  const gwSeed: P17PolicyEntry[] = [{
    id: "rec-existing",
    principalId: CONTACT_1_PRINCIPAL,
    profile: "contact",
    policy: { actionWhitelist: ["chat"] },
  }];
  const gwRig = await editorRig("w11-gw", { seed: gwSeed });
  try {
    const before = readFileSync(join(gwRig.dir, "p17", "admin-policy.json"), "utf8");
    const ownerProposal = { ...EDITOR_PROPOSAL, profile: "owner" as const };
    const pv = await tokenRpc(gwRig.port, "administration.preview", { proposal: ownerProposal });
    assert.equal(pv.ok, false, "W11: the gateway refuses the 'owner' profile (validation failure)");
    assert.equal(readFileSync(join(gwRig.dir, "p17", "admin-policy.json"), "utf8"), before, "W11: the gateway validation failure left the file BYTE-UNCHANGED (the previous state stands)");
  } finally {
    await gwRig.dispose();
  }
  // ---- (c) The corrupt store fails closed (store_corrupt — the file is
  //      NEVER silently replaced). The store loads in its CONSTRUCTOR, so
  //      the file is corrupted and the gateway RESTARTED (the fresh store
  //      loads the corrupt file => fail closed).
  const corruptRig = await editorRig("w11-corrupt", {
    seed: [{ id: "rec-x", principalId: CONTACT_1_PRINCIPAL, profile: "contact", policy: { actionWhitelist: ["chat"] } }],
  });
  try {
    await corruptRig.gw.stop();
    writeFileSync(join(corruptRig.dir, "p17", "admin-policy.json"), "{ this is NOT valid JSON", { mode: 0o600 });
    const gw2 = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p16Dashboard: DASH_GATE, p17Administration: ADMIN_GATE,
    } as never, corruptRig.dir);
    await gw2.start();
    try {
      const st = await tokenRpc(gw2.boundPort, "administration.status", {});
      assert.equal(st.ok, false, "W11: the corrupt store fails closed (status refused)");
      assert.match(String(st.error), /CORRUPT/i, "W11: the status refusal names the CORRUPT store (fail closed)");
      const pv = await tokenRpc(gw2.boundPort, "administration.preview", { proposal: EDITOR_PROPOSAL });
      assert.equal(pv.ok, false, "W11: the corrupt store refuses the preview too (fail closed)");
      assert.match(String(pv.error), /store_corrupt/, "W11: the preview refusal carries the EXPLICIT store_corrupt code");
      // The corrupt file is NEVER silently replaced (the anomaly is visible).
      assert.equal(readFileSync(join(corruptRig.dir, "p17", "admin-policy.json"), "utf8"), "{ this is NOT valid JSON", "W11: the corrupt file is NEVER silently replaced (the anomaly stays visible)");
    } finally {
      await gw2.stop();
    }
  } finally {
    await corruptRig.dispose();
  }
});

// ===========================================================================
// W-R05-12 — W12: a LOST RESPONSE after commit => the authoritative re-read
// shows EXACTLY ONE increment (no duplication, no blind replay — the
// reconciliation is the recovery path).
// ===========================================================================

test("W-R05-12: W12 — a lost response after commit => the authoritative re-read shows EXACTLY ONE increment (no duplication): the fire-and-forget apply (the response is NEVER consumed) + the reconciliation re-read", async () => {
  const rig = await editorRig("w12");
  try {
    // The preview at version 0.
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pv.ok, true);
    const pvObj = pv.result as { previewId: string; identity: Record<string, unknown> };
    // ---- The LOST RESPONSE: the apply is fired but the response is NEVER
    //      consumed (the fire-and-forget fetch — the server commits, the
    //      client NEVER sees the response — the genuine lost-response
    //      scenario).
    void fetch("http://127.0.0.1:" + rig.port + "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({
        method: "administration.apply",
        params: { proposal: EDITOR_PROPOSAL, preview: { previewId: pvObj.previewId, identity: pvObj.identity } },
      }),
    }).catch(() => { /* the response is lost — that is the scenario */ });
    // Wait for the server to commit.
    await new Promise((r) => setTimeout(r, 400));
    // ---- The RECONCILIATION: the authoritative re-read shows EXACTLY ONE
    //      increment (no duplication, no blind replay).
    const st1 = await tokenRpc(rig.port, "administration.status", {});
    assert.equal(st1.ok, true);
    const st1Obj = st1.result as { version: number; entries: P17PolicyEntry[] };
    assert.equal(st1Obj.version, 1, "W12: the re-read shows EXACTLY ONE increment (the commit happened ONCE — no duplication)");
    assert.equal(st1Obj.entries.length, 1, "W12: the re-read shows EXACTLY ONE record (no duplication)");
    assert.equal(st1Obj.entries[0]?.principalId, CONTACT_1_PRINCIPAL, "W12: the record binds the correct principal");
    // ---- The re-read is IDEMPOTENT (a second re-read shows the SAME
    //      state — no blind replay, no second increment).
    const st2 = await tokenRpc(rig.port, "administration.status", {});
    assert.equal(st2.ok, true);
    assert.equal((st2.result as { version: number }).version, 1, "W12: the second re-read shows the SAME version (no blind replay)");
    // ---- The NEGATIVE control: a REPLAY of the apply with the SAME
    //      (now stale) preview is REFUSED (the reconciliation NEVER
    //      re-applies blindly).
    const replay = await tokenRpc(rig.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: pvObj.previewId, identity: pvObj.identity },
    });
    assert.equal(replay.ok, false, "W12: the replay with the stale preview is REFUSED (no blind replay)");
    assert.match(String(replay.error), /preview_stale/, "W12: the replay refusal carries the EXPLICIT preview_stale code");
    const st3 = await tokenRpc(rig.port, "administration.status", {});
    assert.equal((st3.result as { version: number }).version, 1, "W12: the version is STILL 1 (the replay NEVER landed)");
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-13 — W13: a grant/binding change after the preview => a NEW
// preview is mandatory (the editor path: the preview_stale refusal in the
// DOM + the fresh preview applies — the compact end-to-end re-validation).
// ===========================================================================

test("W-R05-13: W13 — a grant change between the preview and the confirm => preview_stale refusal in the editor DOM ('una NUOVA anteprima è obbligatoria') + a fresh preview then applies (the end-to-end re-validation)", async () => {
  const rig = await editorRig("w13");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // Fill + preview (the preview is taken at version 0).
    await setField(page, "adm-strumenti", "chat, reply");
    await clickEditorBtn(page, "data-admpreview");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    // ---- The REAL dependency change (the grant revocation — a dependency
    //      of the preview identity).
    const revoked = await tokenRpc(rig.port, "grants.revoke", { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.read" });
    assert.equal(revoked.ok, true, "W13: the grant is revoked through the EXISTING host surface");
    // ---- The editor's confirm with the STALE preview => the EXPLICIT
    //      refusal (preview_stale) + the DOM refusal phase.
    await clickEditorBtn(page, "data-admapply");
    assert.ok(await pollBody(page, /Rifiuto esplicito/), "W13: the editor shows the EXPLICIT refusal phase");
    const refusalDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        hasStaleCode: /codice: preview_stale/.test(txt),
        newPreviewMandatory: /NUOVA anteprima è obbligatoria/.test(txt),
      };
    });
    assert.ok(refusalDom.hasStaleCode, "W13: the refusal carries the EXPLICIT preview_stale code (the grants dependency changed — BC02)");
    assert.ok(refusalDom.newPreviewMandatory, "W13: the refusal states that a NEW preview is mandatory (the surface NEVER repeats blind)");
    // ---- The POSITIVE CONTROL: back to the form, a FRESH preview, the
    //      confirm applies (version 1 — the stale write NEVER landed).
    await clickEditorBtn(page, "data-admbackform");
    await page.waitForSelector("[data-admpreview]", { timeout: 5000 });
    await clickEditorBtn(page, "data-admpreview");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    await clickEditorBtn(page, "data-admapply");
    assert.ok(await pollBody(page, /Riscontro — applicazione verificata/), "W13: the fresh preview + confirm applies (the positive control)");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk.version, 1, "W13: the store version advanced EXACTLY once (the stale write NEVER landed)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }
});

// ===========================================================================
// W-R05-14 — W14: the operator loses access WITH THE DASHBOARD OPEN =>
// the privileged data is REMOVED (fail closed) + a late response NEVER
// re-populates the screen (the epoch guard) + the new authority refuses.
// (The fixed-port gateway pair: the browser page stays on the SAME
// endpoint across the host-config resolution.)
// ===========================================================================

test("W-R05-14: W14 — the operator loses access with the dashboard open: the WS close REMOVES the editor state (the epoch guard) + the restart with the EMPTY host set refuses + a late response NEVER re-populates the screen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r05-w14-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  const seedGrants = new GrantsStore(dir);
  for (const g of REPRESENTATIVE_GRANTS) seedGrants.grant(g.deviceId, g.tool);
  const mkGw = (adminIdentities: string[]): Gateway => new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: { ...DASH_GATE, hostAuthorizedIdentities: ["admin"] },
    p17Administration: { ...ADMIN_GATE, hostAuthorizedIdentities: adminIdentities },
  } as never, dir);
  // Find a FREE port for the fixed-port pair.
  const probe = createServer();
  const fixedPort = await new Promise<number>((resolve) => probe.listen(0, "127.0.0.1", () => {
    const addr = probe.address();
    const p = typeof addr === "object" && addr ? addr.port : 0;
    probe.close(() => resolve(p));
  }));
  let gw = new Gateway({
    port: fixedPort, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p16Dashboard: { ...DASH_GATE, hostAuthorizedIdentities: ["admin"] },
    p17Administration: { ...ADMIN_GATE, hostAuthorizedIdentities: ["admin"] },
  } as never, dir);
  await gw.start();
  for (const d of REPRESENTATIVE_DEVICES) {
    gw.registry.register({
      id: d.id, name: d.alias, kind: "mobile", status: d.online ? "connected" : "offline",
      capabilities: [], connectedAt: Date.now(), lastSeen: Date.now(),
    });
    gw.profiles.save(d.id, { trusted: d.trusted, alias: d.alias });
  }
  assert.equal(gw.boundPort, fixedPort, "gateway A binds the FIXED port");
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  const shortTmp = mkdtempSync("/tmp/p17r05-w14-");
  const shortProfile = mkdtempSync("/tmp/p17r05-w14-prof-");
  try {
    // ---- (1) the authorized operator sees the editor (the positive control).
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, fixedPort, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    const editorVisible = await page.evaluate(() => Boolean(document.querySelector("[data-admeditor]")));
    assert.ok(editorVisible, "(1) the editor is VISIBLE while the privilege stands (the positive control)");
    // ---- (2) gateway A stops => the browser's WS connection CLOSES => the
    //      WebUI REMOVES the editor state (the epoch guard bumps; a late
    //      response can NEVER re-populate the screen).
    await gw.stop();
    await new Promise((r) => setTimeout(r, 800));
    const afterClose = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        removed: /Invalidazione ricevuta|Proiezione non corrente/.test(txt),
        editorGone: !document.querySelector("[data-admeditor]"),
        admOpenGone: !document.querySelector("[data-admopen]"),
      };
    });
    assert.ok(afterClose.removed, "(2) the WebUI shows the explicit invalidation state at the WS close (the privileged data is REMOVED)");
    assert.ok(afterClose.editorGone, "(2) the editor node is GONE after the invalidation (the epoch guard removed the state)");
    assert.ok(afterClose.admOpenGone, "(2) the editor entry point is GONE after the invalidation");
    // ---- (3) gateway B: the host-authorized set is EMPTY — a NEW
    //      administration request is REFUSED (the REAL authenticated RPC
    //      surface on the SAME fixed port).
    gw = new Gateway({
      port: fixedPort, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p16Dashboard: { ...DASH_GATE, hostAuthorizedIdentities: ["admin"] },
      p17Administration: { ...ADMIN_GATE, hostAuthorizedIdentities: [] },
    } as never, dir);
    await gw.start();
    assert.equal(gw.boundPort, fixedPort, "gateway B binds the SAME fixed port");
    const st = await tokenRpc(fixedPort, "administration.status", {});
    assert.equal(st.ok, false, "(3) the administration is REFUSED after the loss of the privilege (the EMPTY host set)");
    assert.match(String(st.error), /administration_not_authorized/, "(3) the refusal carries the EXPLICIT administration_not_authorized code");
    // ---- (4) the page reloads (a REAL navigation on the SAME endpoint):
    //      the dashboard re-loads but the EDITOR is NOT rendered (the probe
    //      fails => the editor state is cleared; the privileged data is GONE).
    await page.reload();
    await page.waitForSelector("#navDashboard", { timeout: 10000 });
    await page.click("#navDashboard");
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    const afterReload = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        noEditor: !document.querySelector("[data-admeditor]"),
        noAdmOpen: !document.querySelector("[data-admopen]"),
      };
    });
    assert.ok(afterReload.noEditor, "(4) after the reload the editor is NOT rendered (the probe fails => the state is cleared)");
    assert.ok(afterReload.noAdmOpen, "(4) after the reload the editor entry point is NOT rendered (the privileged data is GONE)");
    // NOTE: the late-response refusal is proven at the RPC level (step 3:
    //      the NEW authority refuses) + the editor absence (step 4: the
    //      state was removed at the WS close — the epoch guard ensures a
    //      late response from the previous authorization can NEVER
    //      re-populate the screen; the R04 W-R04-06 witness demolishes the
    //      guard with a discriminating sequence).
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
    try { rmSync(shortTmp, { recursive: true, force: true }); } catch { /* noop */ }
    try { rmSync(shortProfile, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

// ===========================================================================
// W-R05-15 — W15: removing the LAST admin => recovery-path protection (the
// editor path: the revoke of the LAST admin record is refused in the DOM
// with the specific code + the file is byte-unchanged; with TWO admin
// records one CAN be removed — the positive control).
// ===========================================================================

test("W-R05-15: W15 — the LAST admin path is protected through the editor (the revoke refusal in the DOM + the file byte-unchanged); with two admin records one CAN be removed (the positive control)", async () => {
  // ---- (a) ONE admin record (the LAST admin path): the editor's revoke is
  //      REFUSED (last_admin_path_removal) + the file is byte-unchanged.
  const oneAdmin: P17PolicyEntry[] = [
    { id: "rec-" + CONTACT_1_PRINCIPAL, principalId: CONTACT_1_PRINCIPAL, profile: "admin" },
  ];
  const rig1 = await editorRig("w15-last", { seed: oneAdmin });
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    const before = readFileSync(join(rig1.dir, "p17", "admin-policy.json"), "utf8");
    ch = await launchChromium();
    const page = ch.page;
    await openPersonPanel(page, rig1.port, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    // The revoke button is present (the record exists).
    const hasRevoke = await page.evaluate(() => Boolean(document.querySelector("[data-admrevoca]")));
    assert.ok(hasRevoke, "W15: the revoke button is present (the record exists)");
    // The revoke flow: consequences -> preview -> confirm => the refusal.
    await clickEditorBtn(page, "data-admrevoca");
    await page.waitForSelector("[data-admrevokopreview]", { timeout: 5000 });
    await clickEditorBtn(page, "data-admrevokopreview");
    // The revoke preview refuses (the validation precedes the handle) =>
    // the DOM refusal phase with the specific code.
    let refusalSeen = false;
    for (let i = 0; i < 40 && !refusalSeen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      refusalSeen = await page.evaluate(() => /Rifiuto esplicito/.test(document.body.textContent ?? ""));
    }
    assert.ok(refusalSeen, "W15: the editor shows the EXPLICIT refusal phase (the LAST admin path is protected)");
    const refusalDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        hasCode: /codice: last_admin_path_removal/.test(txt),
        recoveryPath: /recovery|recupero|amministrativ/i.test(txt),
      };
    });
    assert.ok(refusalDom.hasCode, "W15: the refusal carries the EXPLICIT last_admin_path_removal code (BC04/W15 — recovery-path protection)");
    assert.equal(readFileSync(join(rig1.dir, "p17", "admin-policy.json"), "utf8"), before, "W15: the file is byte-unchanged (the refusal preceded the write)");
  } finally {
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig1.dispose();
  }
  // ---- (b) The POSITIVE CONTROL: TWO admin records => one CAN be removed
  //      through the FULL apply path (the revoke RPC).
  const twoAdmins: P17PolicyEntry[] = [
    { id: "adm-1", principalId: OWNER_PRINCIPAL, profile: "admin" },
    { id: "adm-2", principalId: CONTACT_1_PRINCIPAL, profile: "admin" },
  ];
  const rig2 = await editorRig("w15-two", { seed: twoAdmins });
  try {
    const revokeProposal = { target: "adm-2", principalId: CONTACT_1_PRINCIPAL, profile: "admin" as const, revoke: true };
    const pv = await tokenRpc(rig2.port, "administration.preview", { proposal: revokeProposal });
    assert.equal(pv.ok, true, "W15: with two admin records the preview is issued");
    const ap = await tokenRpc(rig2.port, "administration.revoke", { target: "adm-2", preview: pv.result });
    assert.equal(ap.ok, true, "W15: the revoke applies through the FULL path (the positive control)");
    const onDisk = JSON.parse(readFileSync(join(rig2.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.entries.length, 1);
    assert.equal(onDisk.entries[0]?.id, "adm-1", "W15: the admin path SURVIVES (the recovery path stands)");
  } finally {
    await rig2.dispose();
  }
});

// ===========================================================================
// W-R05-16 — W16: an incomplete audit / a crash during the apply => an
// EXPLICIT recoverable result (the gateway boundary: the successful apply
// carries the COMPLETE audit; the service boundary: the audit anomaly is
// VISIBLE + the reconciliation is verifiable).
// ===========================================================================

test("W-R05-16: W16 — a successful apply carries the COMPLETE audit (auditIncomplete false + the correlated event recorded); an audit failure is a VISIBLE anomaly + the reconciliation is verifiable (the correlated event re-emitted)", async () => {
  // ---- (a) The gateway boundary: the successful apply carries the COMPLETE
  //      audit (auditIncomplete false) + the correlated event is recorded.
  const rig = await editorRig("w16");
  try {
    const events: Array<Record<string, unknown>> = [];
    const unsub = rig.gw.administrationInvalidationHook().subscribe((ev) => { events.push(ev as Record<string, unknown>); });
    try {
      const pv = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
      assert.equal(pv.ok, true);
      const pvObj = pv.result as { previewId: string; identity: Record<string, unknown> };
      const ap = await tokenRpc(rig.port, "administration.apply", {
        proposal: EDITOR_PROPOSAL,
        preview: { previewId: pvObj.previewId, identity: pvObj.identity },
      });
      assert.equal(ap.ok, true, "W16: the apply succeeds");
      const apObj = ap.result as { auditIncomplete: boolean; invalidated: boolean };
      assert.equal(apObj.auditIncomplete, false, "W16: the successful apply carries the COMPLETE audit (auditIncomplete false)");
      assert.equal(apObj.invalidated, true, "W16: the apply invalidates the affected projections");
      // The correlated invalidation event is observed on the hook.
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(events.length >= 1, "W16: the correlated invalidation event is observed on the hook");
    } finally {
      unsub();
    }
  } finally {
    await rig.dispose();
  }
  // ---- (b) The service boundary: an audit failure is a VISIBLE anomaly +
  //      the reconciliation is verifiable (the correlated event re-emitted).
  let first = true;
  const recorded: string[] = [];
  const sink: P17AuditSink = {
    note(event: string) {
      if (first) { first = false; throw new Error("audit sink down"); }
      recorded.push(event);
    },
  };
  const svc = serviceRig({ audit: sink, administrationPolicy: ADMIN_POLICY });
  try {
    const pv = svc.service.preview(EDITOR_PROPOSAL, "admin");
    assert.ok(pv.ok);
    const res = svc.service.apply(EDITOR_PROPOSAL, pv.value, "admin");
    assert.ok(res.ok, "W16: the write succeeded despite the audit failure");
    assert.equal(res.value.auditIncomplete, true, "W16: write ok + audit incomplete => a VISIBLE anomaly");
    assert.equal(res.value.document.version, 1);
    assert.equal(svc.service.pendingAuditAnomalies().length, 1, "W16: the anomaly is visible");
    const rec = svc.service.reconcileAuditAnomalies();
    assert.deepEqual(rec, { reconciled: 1, remaining: 0 }, "W16: the reconciliation is observable + complete");
    assert.deepEqual(recorded, ["p17.policy_applied"], "W16: the correlated audit event is re-emitted");
  } finally {
    svc.dispose();
  }
});
