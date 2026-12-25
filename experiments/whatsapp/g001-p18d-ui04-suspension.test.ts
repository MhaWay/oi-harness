/**
 * G001-P18-D/UI04-UI05 — WITNESS MATRIX W-D6..W-D8: the P18-UI01..UI05
 * WebUI refinements (REV-G-001-69 authorized) against the REAL Gateway +
 * the REAL WebUI driven through the REAL playwright chromium (the P17-R04/
 * R11/R14 methodology: the REAL DOM, REAL clicks — the DOM is NEVER
 * altered directly), a CONTROLLED TRANSPORT DOUBLE (synthetic QR; no
 * network) and SYNTHETIC identities. EVERY witness reaches the ACTUAL
 * enforcement boundary (the gated RPCs + the on-disk key store) with
 * directly-observed outcomes and carries a POSITIVE and a NEGATIVE
 * control capable of failing (never vacuous).
 *
 *  - W-D6: UI04 — Sospendi via the REAL WebUI => "Sospeso" (credentials
 *    KEPT on disk); the suspension SURVIVES the gateway restart (the
 *    restore keeps the persisted SUSPENDED state — NO implicit
 *    reconnection); [Riprendi] via the REAL WebUI => "Connesso"
 *    (credentials REUSED). NEGATIVE control: the restore NEVER silently
 *    resumes (the persisted suspension is honored).
 *  - W-D7: UI05 — "Credenziali non utilizzabili": after a suspension, a
 *    CORRUPT credential file makes resume an EXPLICIT refusal; the view
 *    derives the "Credenziali non utilizzabili" state from the LAST
 *    VERIFIED ERROR (the internal state machine is NOT expanded).
 *  - W-D8: UI05 — "Trasporto non installato": the gate ENABLED but the
 *    transport ABSENT => the status RPC refuses EXPLICITLY
 *    (NOT-COMPOSED) and the view renders the explicit "Trasporto non
 *    installato" state (never silent). Gate ABSENT => the nav button
 *    stays HIDDEN (the production baseline stands unchanged — W-D1).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. EXPERIMENTAL ONLY.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { controlledProviderHttp, seedGatewayFiles, rpc, P16C_TOKEN } from "./test-rig.ts";
import {
  createP18Transport,
  P18_TRANSPORT_STATES,
  type P18Transport,
} from "./p18-transport.ts";

// --------------------------------------------------------------------------
// Fixtures (synthetic identities ONLY; no real communication anywhere)
// --------------------------------------------------------------------------

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const COLLAB = "555@lid";

function keyFileFor(stateDir: string): string {
  return join(stateDir, OWNER_ACCOUNT.replace(/[^0-9A-Za-z._-]/g, "_") + ".auth.json");
}

// --------------------------------------------------------------------------
// The REAL Gateway rig WITH restart support (the same state dir across
// gateway lifetimes — the suspension MUST survive the restart).
// --------------------------------------------------------------------------

interface RigHandle {
  gw: Gateway;
  transport: P18Transport;
  port: number;
}

interface Ui04Rig {
  dir: string;
  transportDir: string;
  build(): Promise<RigHandle>;
  dispose(): Promise<void>;
}

async function ui04Rig(prefix: string, fn: (h: Ui04Rig) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p18d-ui04-" + prefix + "-"));
  const provider = await controlledProviderHttp({});
  seedGatewayFiles(dir, provider.url);
  const transportDir = join(dir, "p18d-ui04-transport-state");

  const build = async (): Promise<RigHandle> => {
    const transport = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, authorizedInterlocutors: [COLLAB] });
    const gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: P16C_TOKEN,
      presenceGoverned: true, presenceOwnerPrincipalId: "admin",
      presenceOwnerAuthorizations: ["fs.read", "fs.write"],
      presencePrincipalPolicy: ["fs.read", "fs.write"],
      presenceMissionEnvelope: { inferences: 16 },
      accountingAdapter: createDeterministicAccountingAdapter("exact", "p18d-ui04-accounting"),
      ordisGoverned: true, ordisDelegationRemit: ["fs.read", "fs.write"],
      whatsappTransport: { enabled: true, transport },
      p17Administration: { enabled: true, hostAuthorizedIdentities: ["admin"] },
    }, dir);
    gw.registry.register({ id: "local", name: "p18d-ui04-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"], localHandler: () => ({ ok: true, output: "controlled-local-effect" }) });
    gw.grants.grant("local", "fs.read");
    gw.grants.grant("local", "fs.write");
    await gw.start();
    return { gw, transport, port: gw.boundPort };
  };

  let current: RigHandle | null = null;
  const rig: Ui04Rig = {
    dir, transportDir,
    build: async () => { current = await build(); return current; },
    dispose: async () => {
      if (current) {
        try { await current.gw.stop(); } catch { /* already stopped */ }
        try { current.transport.teardown(); } catch { /* noop */ }
        current = null;
      }
      provider.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  try {
    await fn(rig);
  } finally {
    await rig.dispose();
  }
}

// --------------------------------------------------------------------------
// The REAL browser (the P17-R04/R11/R14 pattern).
// --------------------------------------------------------------------------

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

async function pollUntil<T>(page: PageLike, read: (...args: unknown[]) => T, done: (v: T) => boolean, tries = 100): Promise<T> {
  let last: T = undefined as unknown as T;
  for (let i = 0; i < tries; i++) {
    last = await page.evaluate(read);
    if (done(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

async function pollWaState(page: PageLike, expected: string): Promise<string> {
  return pollUntil(page,
    () => {
      const el = document.querySelector("[data-wa-state]");
      return el ? String(el.getAttribute("data-wa-state")) : "";
    },
    (v) => v === expected);
}

async function waitOpen(page: PageLike): Promise<void> {
  const opened = await pollUntil(page, () => Boolean(window.OH && window.OH.ws && window.OH.ws.readyState === 1), (v) => v === true);
  assert.equal(opened, true, "the WebUI WS MUST connect (the probe path runs on open)");
}

async function openWhatsAppView(page: PageLike, port: number): Promise<void> {
  await page.goto("http://127.0.0.1:" + port + "/?token=" + encodeURIComponent(P16C_TOKEN));
  await waitOpen(page);
  const revealed = await pollUntil(page, () => {
    const b = document.getElementById("navWhatsApp");
    return Boolean(b && !b.classList.contains("hidden"));
  }, (v) => v === true);
  assert.equal(revealed, true, "the WhatsApp nav button MUST be revealed by the gated probe when the gate is PRESENT");
  await page.click("#navWhatsApp");
  await page.waitForSelector(".wa-card", { timeout: 10000 });
}

async function clickAttr(page: PageLike, sel: string): Promise<void> {
  const clicked = await page.evaluate((s: string) => {
    const btn = document.querySelector(s);
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }, sel);
  assert.ok(clicked, "the element " + sel + " EXISTS in the REAL DOM");
}

async function bodyText(page: PageLike): Promise<string> {
  return page.evaluate(() => document.body.textContent ?? "");
}

/** Arm the connection through the REAL transport primitives. */
async function armConnection(transport: P18Transport): Promise<void> {
  const bp = transport.beginPairing();
  assert.equal(bp.ok, true, "the transport MUST arm the pairing");
  const cp = await transport.completePairing();
  assert.equal(cp.ok, true, "the pairing MUST complete");
  assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED);
}

// ===========================================================================
// W-D6 — UI04: Sospendi via la WebUI; la sospensione SOPRAVVIVE al
// riavvio del gateway; Riprendi esplicito => Connesso.
// ===========================================================================

test("W-D6: UI04 — suspension via the REAL WebUI survives the gateway restart; explicit resume reconnects", async () => {
  await ui04Rig("wd6", async (rig) => {
    const a = await rig.build();
    await armConnection(a.transport);
    const kf = keyFileFor(rig.transportDir);
    assert.equal(existsSync(kf), true, "the synthetic key material EXISTS after the pairing");

    // --- the FIRST gateway lifetime: suspend via the REAL WebUI. ---
    const ch1 = await launchChromium("p18d-ui04-wd6-a");
    try {
      await openWhatsAppView(ch1.page, a.port);
      await clickAttr(ch1.page, "[data-wareload]");
      const armed = await pollWaState(ch1.page, "connected");
      assert.equal(armed, "connected", "the view MUST render the connected state before the suspension");
      await clickAttr(ch1.page, "[data-wasuspend]");
      const suspended = await pollWaState(ch1.page, "suspended");
      assert.equal(suspended, "suspended", "the REAL WebUI suspension MUST reach the suspended state");
    } finally {
      await ch1.browser.close();
      ch1.cleanup();
    }
    // The enforcement boundary: the transport state is SUSPENDED and the
    // credentials are KEPT on disk (the functional distinction).
    assert.equal(a.transport.state(), P18_TRANSPORT_STATES.SUSPENDED, "the transport MUST be suspended");
    assert.equal(existsSync(kf), true, "the credentials MUST be KEPT on suspension (UI04)");
    const suspCounters = a.transport.counters();
    assert.ok(suspCounters.suspends >= 1, "the suspend counter MUST record the REAL WebUI action");

    // --- THE GATEWAY RESTART (the same state dir; a NEW transport
    // instance restores from the persisted session). ---
    try { await a.gw.stop(); } catch { /* already stopped */ }
    a.transport.teardown();
    const b = await rig.build();
    const restored = b.transport.restore();
    assert.equal(restored.ok, true, "the restore from the persisted session MUST succeed");
    // THE NEGATIVE CONTROL (never vacuous): the restore NEVER silently
    // resumes — the persisted SUSPENDED state is honored (NO implicit
    // reconnection).
    assert.equal(b.transport.state(), P18_TRANSPORT_STATES.SUSPENDED, "the suspension MUST survive the gateway restart (UI04)");

    // --- the SECOND gateway lifetime: the view shows "Sospeso"; the
    // explicit [Riprendi] reconnects (credentials REUSED). ---
    const ch2 = await launchChromium("p18d-ui04-wd6-b");
    try {
      await openWhatsAppView(ch2.page, b.port);
      await clickAttr(ch2.page, "[data-wareload]");
      const st = await pollWaState(ch2.page, "suspended");
      assert.equal(st, "suspended", "the view MUST render the suspended state after the restart");
      const txt = await bodyText(ch2.page);
      assert.match(txt, /Sospeso/, "the suspended state MUST be explicit");
      assert.match(txt, /CONSERVATE/, "the suspension MUST state the credentials are KEPT");
      assert.match(txt, /Riprendi/, "the explicit resume control MUST be offered");
      // The NEGATIVE control: NO implicit resume happened (the state is
      // still suspended — the transport refused any implicit path).
      assert.equal(b.transport.state(), P18_TRANSPORT_STATES.SUSPENDED, "NO implicit reconnection (the state stays suspended)");
      await clickAttr(ch2.page, "[data-waresume]");
      const resumed = await pollWaState(ch2.page, "connected");
      assert.equal(resumed, "connected", "the explicit resume MUST reconnect (credentials reused)");
      assert.equal(existsSync(kf), true, "the credentials are REUSED (never deleted by the resume)");
    } finally {
      await ch2.browser.close();
      ch2.cleanup();
    }
  });
});

// ===========================================================================
// W-D7 — UI05: "Credenziali non utilizzabili" derivato dall'errore
// verificato (la macchina a stati interna NON è espansa).
// ===========================================================================

test("W-D7: UI05 — corrupt credentials after suspension => the explicit 'Credenziali non utilizzabili' state", async () => {
  await ui04Rig("wd7", async (rig) => {
    const a = await rig.build();
    await armConnection(a.transport);
    // Suspend (credentials kept), then CORRUPT the credential file.
    const susp = a.transport.suspend();
    assert.equal(susp.ok, true, "the suspension MUST succeed before the corruption");
    const kf = keyFileFor(rig.transportDir);
    assert.equal(existsSync(kf), true, "the credential file EXISTS before the corruption");
    writeFileSync(kf, "{ CORRUUT — NOT JSON", "utf-8");

    // The enforcement boundary: the resume is an EXPLICIT refusal with
    // the corrupt-credential code (never silent; never a fabricated
    // success).
    const res = a.transport.resume();
    assert.equal(res.ok, false, "the resume with CORRUPT credentials MUST be refused");
    assert.match(String(res.code), /CREDS-CORRUPT/, "the refusal MUST carry the corrupt-credential code");
    const st = a.transport.status();
    assert.equal(st.lastError, "P18-TRANSPORT-CREDS-CORRUPT", "the LAST VERIFIED ERROR MUST be recorded on the status");

    // The REAL WebUI derives the state from the last verified error.
    const ch = await launchChromium("p18d-ui04-wd7");
    try {
      await openWhatsAppView(ch.page, a.port);
      await clickAttr(ch.page, "[data-wareload]");
      const derived = await pollWaState(ch.page, "creds-unusable");
      assert.equal(derived, "creds-unusable", "the view MUST derive the 'Credenziali non utilizzabili' state");
      const txt = await bodyText(ch.page);
      assert.match(txt, /Credenziali non utilizzabili/, "the state MUST be explicit");
      assert.match(txt, /NUOVA associazione/, "the state MUST state a NEW association is needed");
      // The NEGATIVE control: the transport state is STILL suspended —
      // the UI derivation NEVER expands the internal state machine.
      assert.equal(a.transport.state(), P18_TRANSPORT_STATES.SUSPENDED, "the internal state machine is NOT expanded by the derivation");
    } finally {
      await ch.browser.close();
      ch.cleanup();
    }
  });
});

// ===========================================================================
// W-D8 — UI05: "Trasporto non installato" (gate presente, trasporto
// ascente => rifiuto esplicito; il baseline produzione resta invariato).
// ===========================================================================

test("W-D8: UI05 — gate ENABLED but transport ABSENT => the explicit 'Trasporto non installato' state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p18d-ui04-wd8-"));
  const provider = await controlledProviderHttp({});
  seedGatewayFiles(dir, provider.url);
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: P16C_TOKEN,
    presenceGoverned: true, presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p18d-ui04-wd8-accounting"),
    ordisGoverned: true, ordisDelegationRemit: ["fs.read", "fs.write"],
    // The gate ENABLED but the transport ABSENT (the structural option is
    // simply not supplied): every transport RPC refuses fail-closed.
    whatsappTransport: { enabled: true },
    p17Administration: { enabled: true, hostAuthorizedIdentities: ["admin"] },
  }, dir);
  gw.registry.register({ id: "local", name: "p18d-ui04-wd8-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"], localHandler: () => ({ ok: true, output: "controlled-local-effect" }) });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  const port = gw.boundPort;
  try {
    // The enforcement boundary: the status RPC refuses EXPLICITLY with
    // NOT-COMPOSED (never silent; never a fabricated state).
    const st = await rpc(port, "whatsapp.transport.status");
    assert.equal(st.ok, false, "the status RPC MUST refuse when the transport is ABSENT");
    assert.match(String(st.error), /NOT-COMPOSED/, "the refusal MUST carry the NOT-COMPOSED code");
    // The suspend/resume RPCs refuse the SAME way (the gate is present).
    const susp = await rpc(port, "whatsapp.transport.suspend");
    assert.equal(susp.ok, false, "the suspend RPC MUST refuse when the transport is ABSENT");
    assert.match(String(susp.error), /NOT-COMPOSED/, "the suspend refusal MUST carry the NOT-COMPOSED code");

    // The REAL WebUI: the nav button is REVEALED (the gate is PRESENT)
    // and the view renders the explicit "Trasporto non installato".
    const ch = await launchChromium("p18d-ui04-wd8");
    try {
      await openWhatsAppView(ch.page, port);
      await clickAttr(ch.page, "[data-wareload]");
      const derived = await pollWaState(ch.page, "transport-not-installed");
      assert.equal(derived, "transport-not-installed", "the view MUST render the explicit 'Trasporto non installato' state");
      const txt = await bodyText(ch.page);
      assert.match(txt, /Trasporto non installato/, "the state MUST be explicit");
      assert.match(txt, /fail closed/, "the refusal discipline MUST be stated");
    } finally {
      await ch.browser.close();
      ch.cleanup();
    }
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
