/**
 * G001-P18-D — OFFLINE WHATSAPP QR CONNECTION DASHBOARD IN THE WEBUI:
 * WITNESS MATRIX W-D1..W-D5 (ADDITIVE + GATED).
 *
 * Every witness runs against the REAL Gateway + the REAL WebUI driven
 * through the REAL playwright chromium (the P17-R04/R11/R14 methodology:
 * the REAL DOM, REAL clicks — the DOM is NEVER altered directly), a
 * CONTROLLED TRANSPORT DOUBLE (synthetic QR; no network; the WhatsApp
 * client library is never imported and never installed) and SYNTHETIC
 * identities. EVERY witness reaches the ACTUAL enforcement boundary
 * (the gated RPCs + the on-disk key store) with directly-observed
 * outcomes, and carries a POSITIVE and a NEGATIVE control capable of
 * failing (never vacuous).
 *
 *  - W-D1: transport ABSENT => NO dashboard section rendered (the
 *    production baseline stands byte-identical: the nav button stays
 *    HIDDEN, the status RPC does NOT exist).
 *  - W-D2: transport PRESENT + disconnected => "Non collegato" state
 *    with the "Collega WhatsApp" button.
 *  - W-D3: pairing triggered => "Associazione" state with the SYNTHETIC
 *    QR (clearly labeled synthetic; UNUSABLE for real association).
 *  - W-D4: connected => "Connesso" state with the masked account + the
 *    last verified sync + the authorized interlocutors.
 *  - W-D5: disassociate triggered => the dashboard returns to "Non
 *    collegato" (the keys are DELETED on disk; NO implicit
 *    reconnection — the terminal state is explicit).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. EXPERIMENTAL ONLY.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { controlledProviderHttp, seedGatewayFiles, rpc, P16C_TOKEN } from "./test-rig.ts";
import {
  createP18Transport,
  createSyntheticQrPayload,
  isSyntheticQrPayload,
  SYNTHETIC_QR_MARKER,
  P18_TRANSPORT_STATES,
  P18_TRANSPORT_CODES,
  type P18Transport,
} from "./p18-transport.ts";

// --------------------------------------------------------------------------
// Fixtures (synthetic identities ONLY; no real communication anywhere)
// --------------------------------------------------------------------------

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const COLLAB = "555@lid";
const MASKED = "39***@s.whatsapp.net";

function keyFileFor(stateDir: string): string {
  return join(stateDir, OWNER_ACCOUNT.replace(/[^0-9A-Za-z._-]/g, "_") + ".auth.json");
}

// --------------------------------------------------------------------------
// The REAL Gateway rig (the P16-C/P18-B pattern) with the P18-D gate
// --------------------------------------------------------------------------

interface P18DRig {
  gw: Gateway; dir: string; port: number;
  provider: { url: string; close: () => void; requests: Array<{ body: string }> };
  transportDir: string;
  transport: P18Transport | undefined;
}

async function p18dRig(opts: {
  prefix: string;
  withGate: boolean;
}, fn: (h: P18DRig) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p18d-" + opts.prefix + "-"));
  const provider = await controlledProviderHttp({});
  seedGatewayFiles(dir, provider.url);
  const transportDir = join(dir, "p18d-transport-state");
  // The transport double is composed ONLY behind the gate (the gate-ABSENT
  // rig NEVER creates it => NO transport state dir is ever created).
  const transport = opts.withGate
    ? createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, authorizedInterlocutors: [COLLAB] })
    : undefined;
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: P16C_TOKEN,
    presenceGoverned: true, presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p18d-deterministic-accounting"),
    ordisGoverned: true, ordisDelegationRemit: ["fs.read", "fs.write"],
    ...(opts.withGate ? { whatsappTransport: { enabled: true, transport } } : {}),
    // P18-R02: the rig wires the CURRENT administrative authority (the
    // EXISTING P17 host control) — an authenticated device NEVER acquires
    // the right to administer the WhatsApp connection automatically.
    ...(opts.withGate ? { p17Administration: { enabled: true, hostAuthorizedIdentities: ["admin"] } } : {}),
  }, dir);
  gw.registry.register({ id: "local", name: "p18d-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"], localHandler: () => ({ ok: true, output: "controlled-local-effect" }) });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  const port = gw.boundPort;
  try {
    await fn({ gw, dir, port, provider, transportDir, transport });
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    try { transport.teardown(); } catch { /* noop */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ===========================================================================
// The REAL browser (the P17-R04/R11/R14 pattern — the REAL playwright
// chromium against the LIVE loopback WebUI; the short-tmp/user-data-dir
// launch; the shared-browser policy is NOT overridden).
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

async function launchChromium(prefix: string): Promise<{ browser: { close(): Promise<void> }; page: PageLike; cleanup(): void }> {
  const shortTmp = mkdtempSync("/tmp/" + prefix + "-");
  const shortProfile = mkdtempSync("/tmp/" + prefix + "-prof-");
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

/** Poll a DOM value through the REAL page until the predicate accepts it
 *  (the deterministic settle of an RPC round; NEVER early-returns on a
 *  stale truthy value). */
async function pollUntil<T>(page: PageLike, read: (...args: unknown[]) => T, done: (v: T) => boolean, tries = 100): Promise<T> {
  let last: T = undefined as unknown as T;
  for (let i = 0; i < tries; i++) {
    last = await page.evaluate(read);
    if (done(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

/** Poll until the attribute of [data-wa-state] reaches the expected value. */
async function pollWaState(page: PageLike, expected: string): Promise<string> {
  return pollUntil(page,
    () => {
      const el = document.querySelector("[data-wa-state]");
      return el ? String(el.getAttribute("data-wa-state")) : "";
    },
    (v) => v === expected);
}

/** Wait until the WS connection is OPEN (the probe path has run). */
async function waitOpen(page: PageLike): Promise<void> {
  const opened = await pollUntil(page, () => Boolean(window.OH && window.OH.ws && window.OH.ws.readyState === 1), (v) => v === true);
  assert.equal(opened, true, "the WebUI WS MUST connect (the probe path runs on open)");
}

/** Open the WhatsApp view through the REAL nav button. */
async function openWhatsAppView(page: PageLike, port: number): Promise<void> {
  await page.goto("http://127.0.0.1:" + port + "/?token=" + encodeURIComponent(P16C_TOKEN));
  await waitOpen(page);
  // The nav button is revealed ONLY by the gated probe (the SAME epoch
  // discipline; the reveal is the gate-PRESENT signal).
  const revealed = await pollUntil(page, () => {
    const b = document.getElementById("navWhatsApp");
    return Boolean(b && !b.classList.contains("hidden"));
  }, (v) => v === true);
  assert.equal(revealed, true, "the WhatsApp nav button MUST be revealed by the gated probe when the gate is PRESENT");
  await page.click("#navWhatsApp");
  await page.waitForSelector(".wa-card", { timeout: 10000 });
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

/** The body text of the REAL page. */
async function bodyText(page: PageLike): Promise<string> {
  return page.evaluate(() => document.body.textContent ?? "");
}

// ===========================================================================
// W-D1 — Trasporto ASSENTE => nessuna dashboard (baseline preservata)
// ===========================================================================

test("W-D1: transport ABSENT => NO dashboard section rendered (baseline preserved)", async () => {
  await p18dRig({ prefix: "wd1", withGate: false }, async (h) => {
    // POSITIVE (the enforcement boundary — the REAL authenticated RPC):
    // the gateway is operational, but the transport RPC does NOT exist.
    const dev = await rpc(h.port, "devices.list");
    assert.equal(dev.ok, true, "the gateway MUST be operational with the transport ABSENT");
    const st = await rpc(h.port, "whatsapp.transport.status");
    assert.equal(st.ok, false, "whatsapp.transport.status MUST NOT exist when the gate is ABSENT");
    assert.match(String(st.error), /unknown method/);
    // NEGATIVE: NO transport state file/dir is ever created.
    assert.equal(existsSync(h.transportDir), false, "NO transport state dir is created when the gate is ABSENT");

    // NEGATIVE (the REAL DOM): the nav button stays HIDDEN and NO dashboard
    // section is rendered (the production baseline stands unchanged).
    const ch = await launchChromium("p18d-wd1");
    try {
      await ch.page.goto("http://127.0.0.1:" + h.port + "/?token=" + encodeURIComponent(P16C_TOKEN));
      await waitOpen(ch.page);
      // Give the probe path a settle window: the probe MUST have run and
      // FAILED (the rpc refuses "unknown method") => the button stays hidden.
      await new Promise((r) => setTimeout(r, 1500));
      const navHidden = await ch.page.evaluate(() => {
        const b = document.getElementById("navWhatsApp");
        return Boolean(b && b.classList.contains("hidden"));
      });
      assert.equal(navHidden, true, "the WhatsApp nav button MUST stay HIDDEN when the gate is ABSENT");
      const noSection = await ch.page.evaluate(() => Boolean(document.querySelector("[data-wa-state]") || document.querySelector(".wa-card")));
      assert.equal(noSection, false, "NO WhatsApp dashboard section MUST be rendered when the gate is ABSENT");
      const noNavAttr = await ch.page.evaluate(() => Boolean(document.querySelector("[data-wapair]") || document.querySelector("[data-wadisconnect]")));
      assert.equal(noNavAttr, false, "NO WhatsApp control MUST exist when the gate is ABSENT");
    } finally {
      await ch.browser.close();
      ch.cleanup();
    }
  });
});

// ===========================================================================
// W-D2 — Trasporto PRESENTE + disconnect => "Non collegato"
// ===========================================================================

test("W-D2: transport PRESENT + disconnected => the 'Non collegato' state with the 'Collega WhatsApp' button", async () => {
  await p18dRig({ prefix: "wd2", withGate: true }, async (h) => {
    // POSITIVE (the enforcement boundary): the gated RPC EXISTS and
    // returns the READ-ONLY transport status projection.
    const st = await rpc(h.port, "whatsapp.transport.status");
    assert.equal(st.ok, true, "whatsapp.transport.status MUST exist when the gate is PRESENT");
    const proj = st.result as { state: string; stateLabel: string; maskedAccount: string; lastSyncVerified: boolean; authorizedInterlocutors: string[] };
    assert.equal(proj.state, P18_TRANSPORT_STATES.DISCONNECTED);
    assert.equal(proj.stateLabel, "Non collegato");
    assert.equal(proj.maskedAccount, MASKED);
    assert.equal(proj.lastSyncVerified, false);
    assert.deepEqual(proj.authorizedInterlocutors, [COLLAB]);

    // POSITIVE (the REAL DOM): the nav button is revealed; the view shows
    // the "Non collegato" state with the "Collega WhatsApp" button.
    const ch = await launchChromium("p18d-wd2");
    try {
      await openWhatsAppView(ch.page, h.port);
      const state = await pollWaState(ch.page, "disconnected");
      assert.equal(state, "disconnected", "the dashboard MUST render the disconnected state");
      const txt = await bodyText(ch.page);
      assert.match(txt, /Non collegato/, "the 'Non collegato' label MUST be visible");
      const pairBtn = await ch.page.evaluate(() => {
        const b = document.querySelector("[data-wapair]");
        return b ? (b.textContent ?? "") : null;
      });
      assert.equal(pairBtn, "Collega WhatsApp", "the 'Collega WhatsApp' button MUST be present");
      // NEGATIVE controls: NO connected-only surface is rendered, and the
      // synthetic QR block is NOT present before pairing.
      const neg = await ch.page.evaluate(() => ({
        conn: Boolean(document.querySelector("[data-wa-state='connected']")),
        disc: Boolean(document.querySelector("[data-wadisconnect]")),
        qr: Boolean(document.querySelector("[data-waqr]")),
      }));
      assert.deepEqual(neg, { conn: false, disc: false, qr: false }, "the disconnected view MUST NOT render connected-only surfaces or the QR");
    } finally {
      await ch.browser.close();
      ch.cleanup();
    }
  });
});

// ===========================================================================
// W-D3 — Pairing innescato => "Associazione" + QR SINTETICO etichettato
// ===========================================================================

test("W-D3: pairing triggered => the 'Associazione' state with the synthetic QR (labeled synthetic)", async () => {
  await p18dRig({ prefix: "wd3", withGate: true }, async (h) => {
    const ch = await launchChromium("p18d-wd3");
    try {
      await openWhatsAppView(ch.page, h.port);
      // NEGATIVE (before the action): NO QR block exists yet.
      const qrBefore = await ch.page.evaluate(() => Boolean(document.querySelector("[data-waqr]")));
      assert.equal(qrBefore, false, "NO QR block MUST exist BEFORE pairing");

      // POSITIVE: the REAL click on "Collega WhatsApp" triggers the gated
      // pair RPC (the REAL enforcement boundary) => the pairing state with
      // the SYNTHETIC QR.
      await clickAttr(ch.page, "[data-wapair]");
      const state = await pollWaState(ch.page, "pairing");
      assert.equal(state, "pairing", "the dashboard MUST render the pairing state after the REAL click");
      const qr = await ch.page.evaluate(() => {
        const block = document.querySelector("[data-waqr]");
        const payload = document.querySelector("[data-waqrpayload]");
        return {
          present: Boolean(block),
          cells: block ? block.querySelectorAll(".wa-qr-cell").length : 0,
          onCells: block ? block.querySelectorAll(".wa-qr-on").length : 0,
          payload: payload ? (payload.textContent ?? "") : "",
        };
      });
      assert.equal(qr.present, true, "the synthetic QR block MUST be rendered");
      assert.equal(qr.cells, 625, "the QR visual is a 25x25 module grid");
      assert.ok(qr.onCells > 0, "the QR visual carries modules (never a blank block)");
      // The payload is EXACTLY the deterministic synthetic double (the
      // marker + the digest) — UNUSABLE for real association.
      const expected = createSyntheticQrPayload(OWNER_ACCOUNT + ":0").payload;
      assert.equal(qr.payload, expected, "the rendered payload MUST be the deterministic synthetic double");
      assert.ok(isSyntheticQrPayload(qr.payload), "the payload MUST carry the explicit synthetic marker");
      assert.ok(qr.payload.startsWith(SYNTHETIC_QR_MARKER + ":"), "the payload MUST start with the synthetic marker");
      // The synthetic label is EXPLICIT in the panel.
      const txt = await bodyText(ch.page);
      assert.match(txt, /QR SINTETICO/, "the panel MUST label the QR as synthetic");
      assert.match(txt, /NON è un QR WhatsApp reale/, "the panel MUST state the QR is NOT a real WhatsApp QR");
      assert.match(txt, /NON è utilizzabile per l'associazione reale/, "the panel MUST state the QR is unusable for real association");
      // The "Annulla" control is present.
      const cancel = await ch.page.evaluate(() => Boolean(document.querySelector("[data-wacancel]")));
      assert.equal(cancel, true, "the 'Annulla' button MUST be present in the pairing state");
      // NEGATIVE: the synthetic payload NEVER embeds the account JID and
      // NEVER resembles a real association reference (marker-only shape).
      assert.equal(qr.payload.includes(OWNER_ACCOUNT), false, "the synthetic payload NEVER embeds the account JID");
      assert.match(qr.payload, /^OI-P18-SYNTHETIC-QR:[0-9a-f]{32}$/, "the payload is EXACTLY the marker + digest shape");
    } finally {
      await ch.browser.close();
      ch.cleanup();
    }
    // NEGATIVE (the enforcement boundary): the pairing is ONLY reachable
    // from disconnected — a SECOND pair (from the transport directly) is
    // refused (fail closed).
    const again = h.transport!.beginPairing();
    assert.equal(again.ok, false);
    assert.equal(again.code, P18_TRANSPORT_CODES.INVALID_STATE);
  });
});

// ===========================================================================
// W-D4 — Connesso => "Connesso" + account mascherato + sync + interlocutori
// ===========================================================================

test("W-D4: connected => the 'Connesso' state with the masked account + last sync + authorized interlocutors", async () => {
  await p18dRig({ prefix: "wd4", withGate: true }, async (h) => {
    // The host-side pairing completion (the scan simulation — the ONLY
    // way the controlled double leaves the pairing state).
    const bp = h.transport!.beginPairing();
    assert.equal(bp.ok, true);
    const cp = await h.transport!.completePairing();
    assert.equal(cp.ok, true);
    assert.equal(h.transport!.state(), P18_TRANSPORT_STATES.CONNECTED);
    // The synthetic key material EXISTS on disk (the enforcement boundary).
    assert.equal(existsSync(keyFileFor(h.transportDir)), true, "pairing persists the synthetic key material");

    const ch = await launchChromium("p18d-wd4");
    try {
      await openWhatsAppView(ch.page, h.port);
      // The view renders the DISCONNECTED-at-armed state? No: the transport
      // is CONNECTED => the explicit fresh read renders "Connesso".
      await clickAttr(ch.page, "[data-wareload]");
      const state = await pollWaState(ch.page, "connected");
      assert.equal(state, "connected", "the dashboard MUST render the connected state");
      const facts = await ch.page.evaluate(() => ({
        account: (document.querySelector("[data-wa-account]") || {}).textContent ?? "",
        sync: (document.querySelector("[data-wa-sync]") || {}).textContent ?? "",
        interlocutorsOrdinary: (document.querySelector("[data-wa-interlocutors]") || {}).textContent ?? "",
        interlocutorsDiag: (document.querySelector("[data-wa-interlocutors-full]") || {}).textContent ?? "",
        suspend: Boolean(document.querySelector("[data-wasuspend]")),
        disconn: Boolean(document.querySelector("[data-wadisconnect]")),
        disconnLabel: ((document.querySelector("[data-wadisconnect]") || {}).textContent ?? "").trim(),
        p17: Boolean(document.querySelector("[data-wagop17]")),
        diag: Boolean(document.querySelector("[data-wadiag]")),
      }));
      assert.equal(facts.account, MASKED, "the masked account MUST be shown (never the full JID)");
      assert.match(facts.sync, /sì/, "the last verified sync MUST be shown");
      assert.match(facts.sync, /verificata/, "the last verified sync MUST be shown");
      // P18-UI03: the JIDs stay in the DIAGNOSTICS ONLY — the ordinary
      // surface uses reliable aliases (distinguishable interlocutors).
      assert.equal(facts.interlocutorsOrdinary.includes(COLLAB), false, "the interlocutor JID MUST NOT be on the ordinary surface (UI03)");
      assert.match(facts.interlocutorsOrdinary, /Interlocutore/, "the ordinary surface shows a reliable alias");
      assert.ok(facts.interlocutorsDiag.includes(COLLAB), "the interlocutor JID lives in the technical diagnostics (UI03)");
      assert.equal(facts.suspend, true, "the 'Sospendi' control MUST be present (UI04)");
      assert.equal(facts.disconn, true, "the disconnection control MUST be present");
      assert.equal(facts.disconnLabel, "Scollega dispositivo", "the ambiguous red 'Disconnetti' MUST be replaced by the explicit 'Scollega dispositivo' (UI04)");
      assert.equal(facts.p17, true, "the 'Gestisci permessi (P17)' link MUST be present (UI01)");
      assert.equal(facts.diag, true, "the expandable 'Dettagli tecnici' MUST be present (UI01/UI03)");
      // NEGATIVE: the FULL account JID is NEVER rendered (masked only).
      const txt = await bodyText(ch.page);
      assert.equal(txt.includes(OWNER_ACCOUNT), false, "the full account JID MUST NEVER be rendered");
      assert.equal(txt.includes("Collega WhatsApp"), false, "the disconnected controls MUST NOT be rendered while connected");
      assert.equal(txt.includes("Disconnetti"), false, "the ambiguous 'Disconnetti' label MUST be GONE (UI04)");
    } finally {
      await ch.browser.close();
      ch.cleanup();
    }
  });
});

// ===========================================================================
// W-D5 — Disassociate => "Non collegato" (chiavi eliminate; NO implicit
// reconnection)
// ===========================================================================

test("W-D5: disassociate triggered => returns to 'Non collegato' (keys deleted, no implicit reconnection)", async () => {
  await p18dRig({ prefix: "wd5", withGate: true }, async (h) => {
    // Arm the connection (pairing completed host-side).
    const bp = h.transport!.beginPairing();
    assert.equal(bp.ok, true);
    const cp = await h.transport!.completePairing();
    assert.equal(cp.ok, true);
    const kf = keyFileFor(h.transportDir);
    assert.equal(existsSync(kf), true, "the synthetic key material EXISTS before the disassociation");

    const ch = await launchChromium("p18d-wd5");
    try {
      await openWhatsAppView(ch.page, h.port);
      await clickAttr(ch.page, "[data-wareload]");
      const armed = await pollWaState(ch.page, "connected");
      assert.equal(armed, "connected", "the view MUST show the connected state before the disconnection");

      // P18-UI04: the destructive operation requires an EXPLICIT
      // confirmation dialog — the ambiguous red button is GONE.
      await clickAttr(ch.page, "[data-wadisconnect]");
      const modal = await ch.page.evaluate(() => {
        const m = document.querySelector("[data-wamodal]");
        return m && !m.hasAttribute("hidden") ? (m.textContent ?? "") : "";
      });
      assert.ok(modal.includes("Scollegare WhatsApp da OI?"), "the EXPLICIT confirmation dialog MUST appear (UI04)");
      assert.ok(modal.includes("Annulla"), "the dialog MUST offer [Annulla]");
      assert.ok(modal.includes("Scollega dispositivo"), "the dialog MUST offer [Scollega dispositivo]");
      // NEGATIVE control: [Annulla] does NOT disassociate.
      await clickAttr(ch.page, "[data-wacancelscollega]");
      await new Promise((r) => setTimeout(r, 250));
      const stillConnected = await ch.page.evaluate(() => Boolean(document.querySelector("[data-wa-state='connected']")));
      assert.equal(stillConnected, true, "[Annulla] MUST NOT disassociate (the connection stays)");
      // POSITIVE: the REAL confirm through the REAL DOM triggers the
      // gated disassociate RPC (the REAL enforcement boundary).
      await clickAttr(ch.page, "[data-wadisconnect]");
      await clickAttr(ch.page, "[data-waconfirmscollega]");
      const state = await pollWaState(ch.page, "disassociated");
      assert.equal(state, "disassociated", "the dashboard MUST render the disassociated state");
      // The dashboard returns to "Non collegato" (the terminal notice is
      // EXPLICIT: keys deleted; NO implicit reconnection).
      const txt = await bodyText(ch.page);
      assert.match(txt, /Non collegato/, "the dashboard MUST return to 'Non collegato'");
      assert.match(txt, /chiavi eliminate/, "the terminal notice MUST state the keys are deleted");
      assert.match(txt, /NESSUNA riconnessione implicita/, "the terminal notice MUST forbid implicit reconnection");
      // NEGATIVE: NO re-association path is offered through the UI (the
      // transport refuses pairing from the terminal state — fail closed).
      const neg = await ch.page.evaluate(() => ({
        pair: Boolean(document.querySelector("[data-wapair]")),
        disc: Boolean(document.querySelector("[data-wadisconnect]")),
        account: Boolean(document.querySelector("[data-wa-account]")),
      }));
      assert.deepEqual(neg, { pair: false, disc: false, account: false }, "NO connected/re-pair surface MUST remain after the disassociation");
    } finally {
      await ch.browser.close();
      ch.cleanup();
    }

    // The DISK enforcement boundary: the keys are DELETED.
    assert.equal(existsSync(kf), false, "the key material MUST be DELETED by the disassociation");
    // The RPC enforcement boundary: the status is the terminal state and
    // NO implicit reconnection is possible (fail closed).
    const st = await rpc(h.port, "whatsapp.transport.status");
    assert.equal(st.ok, true);
    const proj = st.result as { state: string; lastSyncVerified: boolean };
    assert.equal(proj.state, P18_TRANSPORT_STATES.DISASSOCIATED);
    assert.equal(proj.lastSyncVerified, false);
    const rec = h.transport!.reconnect();
    assert.equal(rec.ok, false);
    assert.equal(rec.code, P18_TRANSPORT_CODES.DISASSOCIATED_NO_RECONNECT);
    const again = h.transport!.disassociate();
    assert.equal(again.ok, false, "a SECOND disassociation is refused (already terminal)");
    // The session state file is DELETED too (the disassociation is
    // PERMANENT): a FRESH transport over the SAME stateDir finds NO
    // session to restore (SESSION_ABSENT — fail closed; NOTHING comes
    // back implicitly).
    const fresh = createP18Transport({ account: OWNER_ACCOUNT, stateDir: h.transportDir });
    const rest = fresh.restore();
    assert.equal(rest.ok, false);
    assert.equal(rest.code, P18_TRANSPORT_CODES.SESSION_ABSENT);
    fresh.teardown();
  });
});
