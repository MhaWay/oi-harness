/**
 * G001-P17-R10 (REV-G-001-63, tranche 10) — DYNAMIC INVALIDATION
 * (P17-BC11, P1 BLOCKING FOR PERMANENT ADOPTION).
 *
 * THE GAP (P17-BC11): the Gateway CONSTRUCTOR LIMIT (transferred
 * P16 -> P17-R01): the host-authorized identity set resolved from the
 * constructor config surface ONCE, so an operator revocation was
 * observable at the RPC boundary ONLY after a NEW host-config
 * resolution — i.e. ONLY with a RESTART (the W18-5 / W14 witnesses
 * documented exactly this limit: W05 proved the re-review aspect and
 * W14 the browser-removal aspect, but each on a RESTARTED instance).
 * The R10 correction — the OPT-IN seam `dynamicOperatorRevocation`:
 *   1. the service maintains a HOST-SIDE runtime revocation overlay:
 *      the EFFECTIVE identity set = the base set (RE-READ through the
 *      getter at EVERY call — the R07 discipline) MINUS the overlay;
 *   2. administration.revokeOperator (registered ONLY behind the
 *      EXISTING p17Administration gate AND the sub-seam) lets a
 *      CURRENTLY authorized operator revoke an identity AT RUNTIME —
 *      the revocation REUSES the EXISTING authority (authorizeOperator;
 *      NO second IAM, NO new effect kernel);
 *   3. the LAST-ADMIN protection is PRESERVED: the revocation can
 *      NEVER empty the effective set (the recovery-path discipline,
 *      BC04/W15, extended to the runtime identity set);
 *   4. the revocation audits through the EXISTING sink (a failure is a
 *      VISIBLE anomaly — BC06) and invalidates the projections through
 *      the EXISTING host-authenticated direction (the reason
 *      "operator_privilege_loss" — the EXISTING vocabulary; the WebUI
 *      epoch guard — R04 — consumes the event).
 *
 * THE W21 WITNESS (the SAME operational instance, NO restart as a
 * necessary condition — MANDATORY):
 *   W21-1  the gateway STARTED                    => the administration
 *          surface responds for the authorized operator (positive
 *          control);
 *   W21-2  the administrative dashboard OPEN      => the REAL chromium
 *          renders the person cards (the REAL DOM);
 *   W21-3  the editor OPEN with a VALID PREVIEW    => the REAL DOM shows
 *          the editor + the Operazione/Prima/Dopo table; the browser WS
 *          is OPEN; the backend issues the preview handle;
 *   W21-4  the operator revocation via the
 *          AUTHORITATIVE HOST mechanism           => administration.
 *          revokeOperator executes (the SAME authority — authorizeOperator
 *          re-resolves the effective set through the getter); the
 *          invalidation event is observed on the hook (the reason
 *          "operator_privilege_loss"; the gateIdentities = the
 *          re-resolved effective-set SIZE);
 *   W21-5  the gateway + the browser REMAIN ACTIVE => the SAME instance
 *          (the bound port UNCHANGED — NO restart), the WS REMAINS OPEN;
 *   W21-6  the invalidation OBSERVED BY THE BROWSER => the epoch guard
 *          consumes the WS event: the explicit notice is rendered in
 *          the REAL DOM;
 *   W21-7  the privileged data ELIMINATED         => the editor node /
 *          the entry point / the CONFIRM button are GONE from the DOM
 *          + the administration surface REFUSES the revoked operator;
 *   W21-8  the previous confirmation REFUSED by the backend => the
 *          apply with the PRE-revocation preview handle (valid moments
 *          before) is refused with administration_not_authorized (the
 *          authority re-review — BC01 step 1 — lands FIRST) + ZERO
 *          mutations (NO administration file);
 *   W21-9  NO late response restores the data    => the eliminated DOM
 *          state PERSISTS over time; EVERY further administration RPC
 *          (preview / invalidate) is refused; the EXPLICIT fresh-
 *          resolution path (the reload button) does NOT restore the
 *          editor (the probe fails — the authority is GONE, not just
 *          the projection); EXACTLY ONE invalidation event.
 *   The POSITIVE CONTROL (the witness is CAPABLE OF FAILING): the SAME
 *   proposal + the SAME preview discipline APPLIES on a rig WITHOUT the
 *   revocation (the handle was genuinely valid — the W21-8 refusal is
 *   AUTHORITY-driven, never handle-driven).
 *
 * The SEAM ABSENT-by-default is proven by dedicated rows (W21-BASELINE:
 * the sub-seam ABSENT => administration.revokeOperator is "unknown
 * method" and the baseline administration surface stands byte-identical;
 * the gate ABSENT => NO administration RPC + NO <dataDir>/p17/ file;
 * the service-level contrast: the option ABSENT => the revocation entry
 * refuses with revocation_not_enabled). W21-PROTECTION proves the
 * last-admin protection + the authority reuse + the uniform target
 * refusal (NO oracle).
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the runtime revocation overlay is HOST-SIDE RUNTIME state (the
 *     host process owns it): the DURABLE authoritative state remains
 *     the host configuration (re-resolved at the NEXT host-config
 *     resolution — a restart re-derives the base set; the revocation is
 *     NOT persisted by this tranche).
 *   - the token/session RPC surface resolves the operator identity to
 *     "admin" (AUTH-F02 shape — operatorFrom): the W21 revocation is
 *     executed by the runtime-authenticated operator "admin" targeting
 *     "admin" (self-revocation — ALLOWED only while the recovery path
 *     stands: the effective set ["admin","admin-2"] shrinks to
 *     ["admin-2"]; the LAST-admin protection refuses the emptying).
 *     A SECOND distinct RPC operator identity is NOT reachable on the
 *     token surface (a paired device is refused at the ROUTING scope
 *     layer — administration.* is UNMAPPED => "*").
 *   - the revocation removes the ACCESS at the administration surface
 *     (the RPC boundary + the projection invalidation); it does NOT
 *     close the WS connections (the gateway stays ACTIVE — the browser
 *     observes the invalidation EVENT, which is the W21 necessary
 *     condition) and does NOT touch the governed dispatch authorities
 *     (the AUTH-06 grants / the channel bindings are UNRELATED to the
 *     host-authorized administration set).
 *
 * OFFLINE: loopback only; synthetic identities; the controlled provider
 * double is the ONLY double; NO Spark inference; NO real communication.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { canonicalHash, P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_GRANTS, REPRESENTATIVE_DEVICES,
  representativePolicyFor,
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
const CONTACT_1 = person("contact-1");
const CONTACT_1_PRINCIPAL = derivePrincipal(CONTACT_1.binding);

/** The explicit host administration policy (the BC04 delegable ceiling). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", "reply"],
  privilegedActions: ["administration"],
};

/** The p16Dashboard gate (the consolidated dashboard the editor builds
 *  ON — the SAME shape the R04/R05 witnesses use). */
const DASH_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
  bindings: [...REPRESENTATIVE_BINDINGS],
  policyFor: representativePolicyFor,
  memoryNamespaces: ["oi.rep"],
};

/** The host-authorized identity set for the W21 rig: TWO identities —
 *  the recovery path stands (the last-admin protection: the effective
 *  set can NEVER become EMPTY). */
const IDENTITIES = ["admin", "admin-2"];

/** The p17Administration gate WITH the R10 sub-seam (the dynamic
 *  operator revocation). */
function adminGateR10(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    hostAuthorizedIdentities: [...IDENTITIES],
    administrationPolicy: ADMIN_POLICY,
    bindings: [...REPRESENTATIVE_BINDINGS],
    policyFor: representativePolicyFor,
    associations: [],
    dynamicOperatorRevocation: true,
    ...overrides,
  };
}

/** A well-formed editor proposal (the positive-control unit — the SAME
 *  shape the R04/R05 editor builds from its ten fields). */
const EDITOR_PROPOSAL = {
  target: "rec-" + CONTACT_1_PRINCIPAL,
  principalId: CONTACT_1_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat", "reply"], authorizedRecipients: [CONTACT_1.binding.conversation] },
  requiresApproval: false,
};

// ===========================================================================
// The gateway-level rig (the REAL Gateway over loopback with BOTH gates;
// the dynamic port; the temp dir; the host grants/devices state through
// the EXISTING host surfaces — the SAME shape as the R04/R05 rigs).
// ===========================================================================

type DynRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose(): Promise<void> };

async function dynRig(prefix: string, opts: { adminGate?: Record<string, unknown> | null; seed?: P17PolicyEntry[] } = {}): Promise<DynRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r10-" + prefix + "-"));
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
    cfg.p17Administration = opts.adminGate === undefined ? adminGateR10() : opts.adminGate;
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
// The REAL browser (the established playwright pattern — the R04/R05
// chromium loaders).
// ===========================================================================

type PageLike = {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  click(sel: string): Promise<unknown>;
  waitForSelector(sel: string, o?: { timeout?: number }): Promise<unknown>;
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
  const shortTmp = mkdtempSync("/tmp/p17r10-");
  const shortProfile = mkdtempSync("/tmp/p17r10-prof-");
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

/** Open the dashboard + a person's panel (the REAL UI flow — the
 *  R04/R05 pattern). */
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

/** Click an editor button by its data attribute. */
async function clickEditorBtn(page: PageLike, attr: string): Promise<void> {
  await page.evaluate((a: string) => {
    const btn = document.querySelector("[" + a + "]");
    if (btn) (btn as HTMLElement).click();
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

// ===========================================================================
// W21 — THE SAME OPERATIONAL INSTANCE, NO RESTART (the MANDATORY
// witness: every step reaches the ACTUAL enforcement boundary with a
// DIRECTLY-OBSERVED outcome).
// ===========================================================================

test("W21: the dynamic invalidation — the gateway STARTED / the dashboard OPEN / the editor OPEN with a VALID PREVIEW / the operator revocation via the AUTHORITATIVE HOST mechanism / the gateway + the browser REMAIN ACTIVE / the invalidation OBSERVED BY THE BROWSER / the privileged data ELIMINATED / the previous confirmation REFUSED by the backend / NO late response restores the data (the SAME instance — NO restart; the positive control applies the SAME handle without the revocation)", async () => {
  const rig = await dynRig("w21");
  const events: Array<Record<string, unknown>> = [];
  const unsub = rig.gw.administrationInvalidationHook().subscribe((ev) => { events.push(ev as Record<string, unknown>); });
  let ch: { browser: { close(): Promise<void> }; page: PageLike; cleanup(): void } | null = null;
  try {
    // ---- W21-1: the gateway is STARTED (the positive control: the
    //      operator "admin" IS authorized — the administration surface
    //      responds on the REAL authenticated RPC surface).
    assert.ok(rig.port > 0, "W21-1: the gateway is STARTED (the dynamic port is bound)");
    const st = await tokenRpc(rig.port, "administration.status", {});
    assert.equal(st.ok, true, "W21-1: the administration surface responds for the authorized operator: " + String(st.error ?? ""));

    // ---- W21-2: the administrative dashboard is OPEN (the REAL
    //      chromium on the REAL dashboard).
    ch = await launchChromium();
    const page = ch.page;
    await page.goto("http://127.0.0.1:" + rig.port + "/?token=" + encodeURIComponent(TOKEN));
    await page.waitForSelector("#navDashboard", { timeout: 10000 });
    await page.click("#navDashboard");
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    const dashOpen = await page.evaluate(() => document.querySelectorAll(".dash-pcard").length);
    assert.ok(dashOpen > 0, "W21-2: the administrative dashboard is OPEN (the person cards are rendered in the REAL DOM)");

    // ---- W21-3: the editor is OPEN with a VALID PREVIEW (the REAL DOM:
    //      the editor panel + the Operazione/Prima/Dopo table; the
    //      browser WS is OPEN — the active session).
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    await clickEditorBtn(page, "data-admopen");
    await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
    await clickEditorBtn(page, "data-admpreview");
    await page.waitForSelector("[data-admapply]", { timeout: 5000 });
    const previewDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        table: /Operazione \/ Prima \/ Dopo/.test(txt),
        primaDopo: /Prima:/.test(txt) && /Dopo:/.test(txt),
        wsOpen: Boolean((window as { OH?: { ws?: { readyState: number } } }).OH?.ws) && (window as { OH?: { ws?: { readyState: number } } }).OH!.ws!.readyState === 1,
      };
    });
    assert.ok(previewDom.table && previewDom.primaDopo, "W21-3: the editor is OPEN with a VALID PREVIEW (the Operazione/Prima/Dopo table is rendered in the REAL DOM)");
    assert.ok(previewDom.wsOpen, "W21-3: the browser WS connection is OPEN (the active session)");
    // The backend-level preview handle (the SAME proposal — the
    // "previous confirmation" unit for W21-8).
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pv.ok, true, "W21-3: the backend issues the VALID preview handle: " + String(pv.error ?? ""));
    const pvObj = pv.result as { previewId: string; identity: Record<string, unknown> };

    // ---- W21-4: the OPERATOR REVOCATION via the AUTHORITATIVE HOST
    //      mechanism (administration.revokeOperator — the SAME
    //      authority: authorizeOperator re-resolves the host-authorized
    //      identity set through the getter; NO second IAM).
    const rev = await tokenRpc(rig.port, "administration.revokeOperator", { target: "admin" });
    assert.equal(rev.ok, true, "W21-4: the revocation is executed through the authoritative host mechanism: " + String(rev.error ?? ""));
    const revObj = rev.result as { revoked: boolean; invalidated: boolean };
    assert.equal(revObj.revoked, true, "W21-4: the revocation landed on the host-side runtime overlay");
    assert.equal(revObj.invalidated, true, "W21-4: the revocation invalidated the projections through the EXISTING host-authenticated direction");
    // The host-authenticated invalidation event (the hook — the
    // in-process observation; the event carries the re-resolved
    // effective-set SIZE — the set itself is NEVER echoed).
    assert.ok(events.length >= 1, "W21-4: the invalidation event is observed on the hook");
    const ev = events[events.length - 1] as { reason: string; operator: string; gateIdentities: number };
    assert.equal(ev.reason, "operator_privilege_loss", "W21-4: the event carries the EXISTING-vocabulary reason (the invalidation REUSES the existing direction)");
    assert.equal(ev.operator, "admin", "W21-4: the event carries the RUNTIME-AUTHENTICATED operator (never a client-declared state)");
    assert.equal(ev.gateIdentities, 1, "W21-4: the event carries the re-resolved effective-set SIZE (the set itself is NEVER echoed)");
    // The RPC response NEVER echoes the identity set (the BC04
    // discipline — the same discipline as the event's SIZE field).
    const revTxt = JSON.stringify(rev.result);
    assert.ok(!revTxt.includes("admin-2"), "W21-4: the RPC response NEVER echoes the identity set");

    // ---- W21-5: the gateway + the browser REMAIN ACTIVE (NO restart —
    //      the SAME operational instance: the bound port is UNCHANGED,
    //      the gateway still RESPONDS, the WS is still OPEN).
    assert.equal(rig.gw.boundPort, rig.port, "W21-5: the SAME gateway instance (the bound port is UNCHANGED — NO restart as a necessary condition)");
    const wsStill = await page.evaluate(() => Boolean((window as { OH?: { ws?: { readyState: number } } }).OH?.ws) && (window as { OH?: { ws?: { readyState: number } } }).OH!.ws!.readyState === 1);
    assert.ok(wsStill, "W21-5: the browser WS connection REMAINS OPEN (NO restart, NO reconnect)");

    // ---- W21-6: the invalidation is OBSERVED BY THE BROWSER (the
    //      epoch guard consumes the administration.invalidated WS event:
    //      the explicit notice is rendered in the REAL DOM).
    const invalidatedSeen = await pollBody(page, /Invalidazione ricevuta/);
    assert.ok(invalidatedSeen, "W21-6: the browser OBSERVES the invalidation (the explicit notice is rendered in the REAL DOM)");
    const noticeDom = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        reason: /operator_privilege_loss/.test(txt),
        removed: /RIMOSI/.test(txt),
        editorGone: document.querySelectorAll("[data-admeditor]").length === 0,
        admOpenGone: document.querySelectorAll("[data-admopen]").length === 0,
        applyGone: document.querySelectorAll("[data-admapply]").length === 0,
      };
    });
    assert.ok(noticeDom.reason, "W21-6: the notice carries the host reason (operator_privilege_loss)");
    assert.ok(noticeDom.removed, "W21-6: the notice states the privileged data is REMOVED (fail closed)");

    // ---- W21-7: the PRIVILEGED DATA is ELIMINATED (the DOM: the editor
    //      node, the entry point and the CONFIRM button are GONE; the
    //      backend: the administration surface REFUSES the revoked
    //      operator + the refused confirmation caused ZERO mutations).
    assert.ok(noticeDom.editorGone, "W21-7: the editor node is GONE (the privileged data is REMOVED — fail closed)");
    assert.ok(noticeDom.admOpenGone, "W21-7: the editor entry point is GONE");
    assert.ok(noticeDom.applyGone, "W21-7: the CONFIRM button is GONE (the confirmation action itself is removed)");
    const stAfter = await tokenRpc(rig.port, "administration.status", {});
    assert.equal(stAfter.ok, false, "W21-7: the administration surface REFUSES the revoked operator");
    assert.match(String(stAfter.error), /administration_not_authorized/, "W21-7: the refusal carries the EXPLICIT administration_not_authorized code");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "W21-7: ZERO mutations (the proposal was NEVER applied — NO administration file)");

    // ---- W21-8: the PREVIOUS CONFIRMATION is REFUSED by the backend
    //      (the apply with the PRE-revocation preview handle — VALID
    //      moments before — is refused: the authority re-review (BC01
    //      step 1) lands BEFORE the preview verification).
    const ap = await tokenRpc(rig.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: pvObj.previewId, identity: pvObj.identity },
    });
    assert.equal(ap.ok, false, "W21-8: the previous confirmation (the pre-revocation preview handle) is REFUSED by the backend");
    assert.match(String(ap.error), /administration_not_authorized/, "W21-8: the refusal is the AUTHORITY refusal (the operator lost the host authorization — the re-review lands FIRST, BC01 step 1)");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "W21-8: the refused confirmation caused ZERO mutations (NO administration file)");

    // ---- W21-9: NO late response restores the data.
    //  (a) the eliminated DOM state PERSISTS over time (the epoch bump
    //      at the invalidation discarded every in-flight editor response
    //      belonging to the previous authority — a late response can
    //      NEVER re-populate the screen).
    await new Promise((r) => setTimeout(r, 1000));
    const stillGone = await page.evaluate(() => {
      const txt = document.body.textContent ?? "";
      return {
        notice: /Invalidazione ricevuta/.test(txt),
        editorGone: document.querySelectorAll("[data-admeditor]").length === 0,
        admOpenGone: document.querySelectorAll("[data-admopen]").length === 0,
      };
    });
    assert.ok(stillGone.notice && stillGone.editorGone && stillGone.admOpenGone, "W21-9(a): the eliminated state PERSISTS (no late response re-populates the screen)");
    //  (b) the backend refuses EVERY further administration RPC from
    //      the revoked operator (the preview + the invalidation push
    //      itself — the revoked operator can NEVER push again).
    const pvLate = await tokenRpc(rig.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pvLate.ok, false, "W21-9(b): the late preview request from the revoked operator is REFUSED");
    assert.match(String(pvLate.error), /administration_not_authorized/);
    const invLate = await tokenRpc(rig.port, "administration.invalidate", { reason: "operator_privilege_loss" });
    assert.equal(invLate.ok, false, "W21-9(b): the revoked operator can NEVER push another invalidation");
    assert.match(String(invLate.error), /administration_not_authorized/);
    //  (c) the EXPLICIT fresh-resolution path (the reload button) does
    //      NOT restore the editor: the NEW resolution re-probes the gate
    //      and the probe FAILS (the authority is GONE — not just the
    //      projection cache).
    await page.evaluate(() => {
      const b = document.querySelector("[data-dashreload]");
      if (b) (b as HTMLElement).click();
    });
    await page.waitForSelector(".dash-pcard", { timeout: 10000 });
    await openPersonPanel(page, rig.port, CONTACT_1_PRINCIPAL);
    const admAfterReload = await page.evaluate(() => document.querySelectorAll("[data-admopen]").length);
    assert.equal(admAfterReload, 0, "W21-9(c): the fresh resolution does NOT restore the editor (the probe fails — the authority is GONE)");
    //  (d) EXACTLY ONE invalidation event (the revocation pushed ONE —
    //      no re-push, no duplicate).
    assert.equal(events.length, 1, "W21-9(d): EXACTLY ONE invalidation event (the revocation pushed ONE)");
  } finally {
    unsub();
    if (ch) { await ch.browser.close().catch(() => { /* already closed */ }); ch.cleanup(); }
    await rig.dispose();
  }

  // ---- The POSITIVE CONTROL (the witness is CAPABLE OF FAILING): the
  //      SAME proposal + the SAME preview discipline APPLIES on a rig
  //      WITHOUT the revocation (the handle was genuinely valid — the
  //      W21-8 refusal is AUTHORITY-driven, never handle-driven).
  const rig2 = await dynRig("w21-control");
  try {
    const pv2 = await tokenRpc(rig2.port, "administration.preview", { proposal: EDITOR_PROPOSAL });
    assert.equal(pv2.ok, true, "the positive control: the preview is issued on the unrevoked rig");
    const pv2Obj = pv2.result as { previewId: string; identity: Record<string, unknown> };
    const ap2 = await tokenRpc(rig2.port, "administration.apply", {
      proposal: EDITOR_PROPOSAL,
      preview: { previewId: pv2Obj.previewId, identity: pv2Obj.identity },
    });
    assert.equal(ap2.ok, true, "the positive control: the SAME proposal + the SAME preview discipline APPLIES without the revocation");
    const onDisk2 = JSON.parse(readFileSync(join(rig2.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk2.version, 1, "the positive control: the store version advanced EXACTLY once");
  } finally {
    await rig2.dispose();
  }
});

// ===========================================================================
// W21-BASELINE — the SEAM ABSENT-by-default proof: the sub-seam ABSENT
// => administration.revokeOperator is "unknown method" (NEVER
// registered) + the baseline administration surface stands
// byte-identical; the gate ABSENT => NO administration RPC + NO
// <dataDir>/p17/ file; the SERVICE-level contrast: the option ABSENT =>
// the revocation entry refuses with revocation_not_enabled (INERT).
// ===========================================================================

test("W21-BASELINE: the seam is ABSENT-by-default (the sub-seam ABSENT => administration.revokeOperator is 'unknown method' and the baseline stands byte-identical; the gate ABSENT => NO RPC + NO p17 file; the service option ABSENT => the revocation entry refuses with revocation_not_enabled; the PRESENCE contrast => the revocation executes)", async () => {
  // ---- (a) the GATE PRESENT + the SUB-SEAM ABSENT: the revocation RPC
  //      is NEVER registered ("unknown method") + the baseline
  //      administration surface responds UNCHANGED (the R01-R09
  //      behaviour stands byte-identically).
  const gateNoSeam: Record<string, unknown> = adminGateR10();
  delete gateNoSeam.dynamicOperatorRevocation;
  const rig = await dynRig("baseline-noseam", { adminGate: gateNoSeam });
  try {
    const st = await tokenRpc(rig.port, "administration.status", {});
    assert.equal(st.ok, true, "the baseline administration surface responds (the R01-R09 behaviour is intact)");
    const rev = await tokenRpc(rig.port, "administration.revokeOperator", { target: "admin" });
    assert.equal(rev.ok, false, "the sub-seam ABSENT => administration.revokeOperator is UNAVAILABLE");
    assert.match(String(rev.error), /unknown method/, "the router refuses with 'unknown method' (the handler was NEVER registered)");
    // The revocation is IMPOSSIBLE in-process too: the operator stays
    // authorized (the identity set resolves from the constructor config
    // ONLY — the documented R01 honest limit: a restart was the only
    // revocation path in the baseline).
    const st2 = await tokenRpc(rig.port, "administration.status", {});
    assert.equal(st2.ok, true, "the operator RETAINS the access (no revocation happened — the baseline stands)");
  } finally {
    await rig.dispose();
  }

  // ---- (b) the GATE ABSENT (the production default): NO administration
  //      RPC exists + NO <dataDir>/p17/ file is ever created.
  const rigAbsent = await dynRig("baseline-gateabsent", { adminGate: null });
  try {
    const rev = await tokenRpc(rigAbsent.port, "administration.revokeOperator", { target: "admin" });
    assert.equal(rev.ok, false, "the gate ABSENT => the revocation RPC does NOT exist");
    assert.match(String(rev.error), /unknown method/);
    assert.equal(existsSync(join(rigAbsent.dir, "p17")), false, "the gate ABSENT => NO <dataDir>/p17/ directory is ever created (the baseline is byte-identical)");
  } finally {
    await rigAbsent.dispose();
  }

  // ---- (c) the SERVICE-level contrast: the option ABSENT => the
  //      revocation entry is INERT (the EXPLICIT refusal
  //      revocation_not_enabled); the option PRESENT (strictly true) =>
  //      the revocation executes.
  const svcDir = mkdtempSync(join(tmpdir(), "oi-p17r10-svc-"));
  try {
    const mk = (seam: boolean | undefined): P17AdministrationService => new P17AdministrationService({
      store: new P17AdminPolicyStore({ dataDir: svcDir }),
      hostAuthorizedIdentities: () => [...IDENTITIES],
      grants: new GrantsStore(svcDir),
      devices: { all: () => [] },
      ...(seam !== undefined ? { dynamicOperatorRevocation: seam } : {}),
    });
    const svcOff = mk(undefined);
    const rOff = svcOff.revokeOperator("admin", "admin");
    assert.equal(rOff.ok, false, "the service option ABSENT => the revocation entry is INERT");
    assert.equal((rOff as { ok: false; code: string }).code, "revocation_not_enabled", "the EXPLICIT refusal code (the seam is opt-in)");
    // The seam PRESENT (strictly true) => the revocation executes (the
    // SAME service state — the contrast).
    const svcOn = mk(true);
    const rOn = svcOn.revokeOperator("admin", "admin");
    assert.equal(rOn.ok, true, "the service option PRESENT => the revocation executes");
    assert.equal((rOn as { ok: true; value: { effectiveIdentities: readonly string[] } }).value.effectiveIdentities.length, 1, "the effective set SHRANK to the recovery path");
    // The fail-closed seam discipline: a NON-true value leaves the seam
    // INERT (any other value => the baseline behaviour).
    const svcWeird = new P17AdministrationService({
      store: new P17AdminPolicyStore({ dataDir: svcDir }),
      hostAuthorizedIdentities: () => [...IDENTITIES],
      grants: new GrantsStore(svcDir),
      devices: { all: () => [] },
      dynamicOperatorRevocation: "yes" as never,
    });
    const rWeird = svcWeird.revokeOperator("admin", "admin");
    assert.equal(rWeird.ok, false, "a NON-true seam value leaves the seam INERT (fail closed)");
    assert.equal((rWeird as { ok: false; code: string }).code, "revocation_not_enabled");
  } finally {
    rmSync(svcDir, { recursive: true, force: true });
  }

  // ---- (d) the PRESENCE contrast at the GATEWAY boundary: the SAME
  //      state with the sub-seam PRESENT => the revocation EXECUTES +
  //      the revoked operator is REFUSED at the RPC boundary WITHOUT
  //      any restart (the W21 mechanism, minimal form).
  const rigPresent = await dynRig("baseline-present");
  try {
    const rev = await tokenRpc(rigPresent.port, "administration.revokeOperator", { target: "admin" });
    assert.equal(rev.ok, true, "the sub-seam PRESENT => the revocation RPC responds");
    assert.equal((rev.result as { revoked: boolean }).revoked, true);
    const st = await tokenRpc(rigPresent.port, "administration.status", {});
    assert.equal(st.ok, false, "the revoked operator is REFUSED at the RPC boundary — NO restart");
    assert.match(String(st.error), /administration_not_authorized/);
  } finally {
    await rigPresent.dispose();
  }
});

// ===========================================================================
// W21-PROTECTION — the last-admin protection (PRESERVED) + the authority
// reuse (the revoker must be CURRENTLY authorized) + the uniform target
// refusal (NO oracle) + the recovery path stands.
// ===========================================================================

test("W21-PROTECTION: the last-admin protection is PRESERVED (the effective set can NEVER become EMPTY) + the revoker must be CURRENTLY authorized (the EXISTING authority is REUSED) + the target refusal is UNIFORM (NO oracle) + the recovery path stands", async () => {
  // ---- (a) the LAST-admin protection: ONE identity => the revocation
  //      of the LAST host-authorized administrative identity is REFUSED
  //      (the recovery path stands — BC04/W15 extended to the runtime
  //      identity set) + the operator RETAINS the access.
  const rigOne = await dynRig("protect-last", { adminGate: adminGateR10({ hostAuthorizedIdentities: ["admin"] }) });
  try {
    const rev = await tokenRpc(rigOne.port, "administration.revokeOperator", { target: "admin" });
    assert.equal(rev.ok, false, "the revocation of the LAST identity is REFUSED");
    assert.match(String(rev.error), /last_admin_operator_removal/, "the refusal carries the EXPLICIT last_admin_operator_removal code");
    const st = await tokenRpc(rigOne.port, "administration.status", {});
    assert.equal(st.ok, true, "the operator RETAINS the access (the refusal preceded any mutation)");
  } finally {
    await rigOne.dispose();
  }

  // ---- (b) the AUTHORITY REUSE: a caller OUTSIDE the host-authorized
  //      set is REFUSED FIRST (administration_not_authorized — the
  //      revoker must be CURRENTLY authorized; the SAME authorizeOperator
  //      every entry reuses).
  const rigForeign = await dynRig("protect-foreign", { adminGate: adminGateR10({ hostAuthorizedIdentities: ["operator-x"] }) });
  try {
    const rev = await tokenRpc(rigForeign.port, "administration.revokeOperator", { target: "admin" });
    assert.equal(rev.ok, false, "a caller OUTSIDE the host-authorized set is REFUSED");
    assert.match(String(rev.error), /administration_not_authorized/, "the authority refusal lands BEFORE any target information");
  } finally {
    await rigForeign.dispose();
  }

  // ---- (c) the UNIFORM target refusal (NO oracle): an unknown /
  //      foreign / already-revoked / missing target yields the IDENTICAL
  //      refusal (the caller CANNOT probe the host configuration); a
  //      revoked operator can NEVER revoke anyone else (the authority
  //      re-resolution).
  const rigThree = await dynRig("protect-uniform", { adminGate: adminGateR10({ hostAuthorizedIdentities: ["admin", "admin-2", "admin-3"] }) });
  try {
    const unknown = await tokenRpc(rigThree.port, "administration.revokeOperator", { target: "nobody-here" });
    const missing = await tokenRpc(rigThree.port, "administration.revokeOperator", {});
    assert.equal(unknown.ok, false);
    assert.match(String(unknown.error), /revocation_target_unknown/);
    assert.equal(missing.ok, false);
    assert.equal(String(missing.error), String(unknown.error), "the missing target is INDISTINGUISHABLE from the unknown target (NO oracle)");
    // The revocation of admin-2 SUCCEEDS (the recovery path stands).
    const rev2 = await tokenRpc(rigThree.port, "administration.revokeOperator", { target: "admin-2" });
    assert.equal(rev2.ok, true, "the revocation of a NON-LAST identity executes");
    // The ALREADY-REVOKED target: the revoker "admin" is STILL
    // authorized; the target is NO LONGER in the effective set => the
    // SAME uniform refusal (the already-revoked state is
    // INDISTINGUISHABLE from the unknown state — NO oracle).
    const again = await tokenRpc(rigThree.port, "administration.revokeOperator", { target: "admin-2" });
    assert.equal(again.ok, false);
    assert.equal(String(again.error), String(unknown.error), "the already-revoked target is INDISTINGUISHABLE from the unknown target (NO oracle)");
    // The REVOKED operator can NEVER revoke anyone else: "admin-2" is
    // revoked — but the token surface resolves the operator to "admin"
    // (AUTH-F02), so the in-process equivalent is proven here: the
    // effective set shrank and the revoker's OWN subsequent
    // administration access is UNAFFECTED (the recovery path for the
    // still-authorized identities stands).
    const st = await tokenRpc(rigThree.port, "administration.status", {});
    assert.equal(st.ok, true, "the still-authorized operator RETAINS the access (the revocation shrank the set — the recovery path stands)");
  } finally {
    await rigThree.dispose();
  }

  // ---- (d) the in-process proof: the revoked operator can NEVER
  //      revoke anyone else (the authority re-resolution lands FIRST) +
  //      the LAST-ADMIN protection at the service boundary.
  const svcDir = mkdtempSync(join(tmpdir(), "oi-p17r10-protect-svc-"));
  try {
    const svc = new P17AdministrationService({
      store: new P17AdminPolicyStore({ dataDir: svcDir }),
      hostAuthorizedIdentities: () => ["admin", "admin-2"],
      grants: new GrantsStore(svcDir),
      devices: { all: () => [] },
      dynamicOperatorRevocation: true,
    });
    const r1 = svc.revokeOperator("admin", "admin");
    assert.equal(r1.ok, true, "the revocation executes (the recovery path 'admin-2' stands)");
    // The revoked operator "admin" can NEVER revoke anyone else (the
    // authority re-resolution — authorizeOperator — lands FIRST).
    const r2 = svc.revokeOperator("admin-2", "admin");
    assert.equal(r2.ok, false, "the revoked operator is REFUSED as a revoker");
    assert.equal((r2 as { ok: false; code: string }).code, "administration_not_authorized");
    // The recovery path "admin-2" CAN still revoke "admin-3"-like
    // targets — but the set is now ["admin-2"] => the LAST-admin
    // protection stands for the remaining identity.
    const r3 = svc.revokeOperator("admin-2", "admin-2");
    assert.equal(r3.ok, false, "the LAST remaining identity cannot be revoked (the last-admin protection is PRESERVED)");
    assert.equal((r3 as { ok: false; code: string }).code, "last_admin_operator_removal");
  } finally {
    rmSync(svcDir, { recursive: true, force: true });
  }
});
