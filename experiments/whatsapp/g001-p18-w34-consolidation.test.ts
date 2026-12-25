/**
 * G001-P18-R15 (REV-G-001-71, P18-BC14, evidence fix — NO architectural
 * expansion) — W34: IL CONSOLIDAMENTO DEFINITIVO.
 *
 * THE EVIDENCE FIX THIS CLOSES: constructing a correlation ID (the
 * production delivery correlation "oi-p18:mission:<event>") does NOT
 * prove a durable B-003 mission EXISTS. The golden path through the
 * COMPLETE GOVERNED PROFILE does NOT materialize a mission in the
 * MissionJournal — the correct classification is therefore:
 *   Eventi distinti elaborati = 1
 *   Turni governati ammessi    = 1
 *   Missioni B-003             = NOT_APPLICABLE
 *   Effetti osservati          = 1
 *   Risposte valide            = 1
 *   Destinatari errati         = 0
 *   Replay automatici          = 0
 * If a mission WERE materialized, the evidence would be captured
 * DIRECTLY from the journal (the classifier below reads the journal
 * bytes — NEVER the correlation string). NO artificial mission is
 * introduced to satisfy the counter.
 *
 * THE CHAIN (the golden path re-run through the NEW COMPLETE GOVERNED
 * PROFILE — the dedicated host composition of R14):
 *   1. Associazione sintetica (the controlled transport — the REAL state
 *      machine; the generation persisted).
 *   2. La configurazione dei permessi attraverso la REAL WebUI P17:
 *      almeno UNA concessione E UNA revoca attraverso il percorso
 *      amministrativo effettivo (il playwright chromium attraverso il
 *      DOM dell'editor WebUI reale — NON un CAS diretto sullo store).
 *   3. Acquisizione dell'evento (the controlled transport — the ONLY
 *      transport boundary; the event carries the connection generation).
 *   4. Operazione controllata (the REAL fs.write via the controlled
 *      device; the INDEPENDENT append-only invocation counter is the
 *      proof — the file count is NOT).
 *   5. Risposta al destinatario corretto (the recipient contract derived
 *      from the VERIFIED binding; the E001 outbound ledger).
 *   6. Duplcazione e riavvio (the redelivery is DEDUPLICATED; the
 *      in-process restart over the SAME directories; the redelivery
 *      after the restart answers a DURABLE dedup HIT).
 *   7. Revoca parziale (la capability `reply` rimossa via la REAL WebUI
 *      — la capability tool SURVIVE: NESSUNA risposta esterna).
 *   8. Revoca completa (la revoca TOTALE via la REAL WebUI — il nuovo
 *      evento è RIFIUTATO all'ingress; la revoca SOPRAVVIVE al secondo
 *      riavvio: resurrezioni = 0).
 *
 * SEAM DISCIPLINE: every component is REUSED (the R14 complete-profile
 * factory + the R10 generic governed path + the P18 ingress seam + the
 * P17 CAS + the E001 lifecycle/ledger + the REAL WebUI P17 editor). NO
 * second runtime. NO artificial mission. Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: loopback only; synthetic identities;
 * the controlled transport + provider doubles are the ONLY doubles.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { PresenceEventLog } from "../../packages/core/src/index.ts";
import { InboundLifecycle } from "../../packages/gateway/src/ordis-inbound-lifecycle.ts";
import { OutboundCorrelationLedger } from "../../packages/gateway/src/ordis-outbound.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { createP18Transport, P18_TRANSPORT_STATES, type P18DurableDedupPort, type P18OutboundLedgerPort, type P18OutboundLedgerState, type P18Transport } from "./p18-transport.ts";
import { createP18CompleteGovernedProfile } from "./p18-complete-profile.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { writeEffectScript } from "../p16e/p16e-fixtures.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const LUCA_CONV = "priv-w34-luca";
const LUCA_SENDER = "555@lid";
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: LUCA_SENDER, isGroup: false };
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const OP = "write_file";
const MARKER = "P18-R15-W34-CONSOLIDATION-5529";
const EFFECT_FILE = "w34-effect.txt";
const TOKEN = "p18w34-token";

const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
/** The WebUI-conceded profile (the SAME capabilities the editor grants). */
const CONCESSION_STRUMENTI = "chat, reply, write_file";
const PARTIAL_STRUMENTI = "chat, write_file";

const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", "reply", OP],
  privilegedActions: ["administration"],
};
const P17_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [BIND_LUCA],
  associations: [],
};
const DASH_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
  bindings: [BIND_LUCA],
  policyFor: () => undefined,
  memoryNamespaces: ["w34-ns"],
};

type InvocationRecord = { seq: number; executionId: string; tool: string; path: string; content: string };
type StoreDoc = { version: number; entries: Array<{ id: string; principalId: string; profile: string; policy?: { actionWhitelist?: string[]; authorizedRecipients?: string[] } }> };

function readInvocations(logPath: string): InvocationRecord[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as InvocationRecord);
}

function readStoreDoc(gwDir: string): StoreDoc {
  return JSON.parse(readFileSync(join(gwDir, "p17", "admin-policy.json"), "utf8")) as StoreDoc;
}

async function waitFor(cond: () => boolean | Promise<boolean>, tries = 600): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor: condition not met within the budget");
}

// ===========================================================================
// THE R15 METRICS CLASSIFIER (the evidence fix — NO architectural
// expansion): the B-003 mission dimension is classified DIRECTLY from
// the MissionJournal bytes — the correlation ID is NEVER sufficient.
// ===========================================================================

interface GoldenPathMetrics {
  eventiDistintiElaborati: number;
  turniGovernatiAmmessi: number;
  missioniB003: number | "NOT_APPLICABLE";
  effettiOsservati: number;
  risposteValide: number;
  destinatariErrati: number;
  replayAutomatici: number;
  /** The journal evidence source (the DIRECT observation). */
  journalEvidence: string;
}

/** Classify the golden-path metrics. The B-003 mission dimension reads
 *  the MissionJournal bytes at <gwDir>/missions/journal.jsonl — a
 *  correlation ID (oi-p18:mission:...) NEVER counts as a mission. If the
 *  journal materializes NO mission for the path, the classification is
 *  NOT_APPLICABLE (the correct classification — NEVER an artificial
 *  mission introduced to satisfy the counter). */
function classifyGoldenPathMetrics(input: {
  gwDir: string;
  acquisitionsPhaseA: number;
  admittedTurnsPhaseA: number;
  invocations: InvocationRecord[];
  deliveryRecords: Array<{ recipient: string; conversation: string; sendId: string }>;
  acquisitionsAfterRedelivery: number;
  admittedTurnsAfterRedelivery: number;
  deliveriesAfterRedelivery: number;
}): GoldenPathMetrics {
  const journalPath = join(input.gwDir, "missions", "journal.jsonl");
  let missioni: number | "NOT_APPLICABLE";
  let journalEvidence: string;
  if (!existsSync(journalPath)) {
    missioni = "NOT_APPLICABLE";
    journalEvidence = "the MissionJournal is ABSENT on disk — the path did NOT materialize a durable B-003 mission";
  } else {
    // The mission IS materialized: capture the evidence DIRECTLY from the
    // journal (every line parses; the distinct mission ids are the count).
    const lines = readFileSync(journalPath, "utf8").split("\n").filter(Boolean);
    const ids = new Set<string>();
    for (const l of lines) {
      const rec = JSON.parse(l) as { kind?: string; missionId?: string };
      if (rec.kind === "opened" && typeof rec.missionId === "string" && rec.missionId) ids.add(rec.missionId);
    }
    missioni = ids.size;
    journalEvidence = "the MissionJournal materialized " + ids.size + " mission(s): " + (ids.size ? Array.from(ids).join(", ") : "none");
  }
  return {
    eventiDistintiElaborati: input.acquisitionsPhaseA,
    turniGovernatiAmmessi: input.admittedTurnsPhaseA,
    missioniB003: missioni,
    effettiOsservati: input.invocations.length,
    risposteValide: input.deliveryRecords.length,
    destinatariErrati: input.deliveryRecords.filter((d) => d.recipient !== LUCA_SENDER || d.conversation !== LUCA_CONV).length,
    replayAutomatici: input.acquisitionsAfterRedelivery + input.admittedTurnsAfterRedelivery + input.deliveriesAfterRedelivery,
    journalEvidence,
  };
}

// ===========================================================================
// The REAL browser (the P17-R14 methodology — the REAL playwright
// chromium against the LIVE loopback WebUI; the short-tmp/user-data-dir
// launch). The concession/revocation ride the REAL DOM editor flow.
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
  const shortTmp = mkdtempSync("/tmp/p18w34-");
  const shortProfile = mkdtempSync("/tmp/p18w34-prof-");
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

async function clickAttr(page: PageLike, sel: string): Promise<void> {
  const clicked = await page.evaluate((s: string) => {
    const btn = document.querySelector(s);
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }, sel);
  assert.ok(clicked, "the element " + sel + " EXISTS in the REAL DOM");
}

async function pollDom(page: PageLike, cond: (text: string) => boolean, tries = 80): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    const text = await page.evaluate(() => document.body.textContent ?? "");
    if (cond(text)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** Open the dashboard + Luca's person panel (the REAL UI flow). */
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

/** THE CONCESSION through the REAL WebUI P17 administrative path (the
 *  REAL DOM editor: field set -> preview -> apply -> Riscontro). */
async function webuiConcession(page: PageLike, port: number, strumenti: string): Promise<void> {
  await openPersonPanel(page, port);
  await clickAttr(page, "[data-admopen]");
  await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
  await page.evaluate((args: { s: string; dest: string }) => {
    const el = document.getElementById("adm-strumenti") as HTMLInputElement | null;
    if (!el) throw new Error("the actionWhitelist field is MISSING");
    el.value = args.s;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    const rc = document.getElementById("adm-destinatari") as HTMLInputElement | null;
    if (!rc) throw new Error("the authorizedRecipients field is MISSING");
    rc.value = args.dest;
    rc.dispatchEvent(new Event("input", { bubbles: true }));
    rc.dispatchEvent(new Event("change", { bubbles: true }));
  }, { s: strumenti, dest: LUCA_SENDER });
  await clickAttr(page, "[data-admpreview]");
  await page.waitForSelector("[data-admapply]", { timeout: 8000 });
  await clickAttr(page, "[data-admapply]");
  const receipt = await pollDom(page, (t) => t.includes("Riscontro — applicazione verificata"));
  assert.ok(receipt, "the Riscontro — applicazione verificata appears after the REAL-browser confirm");
}

/** THE REVOCATION through the REAL WebUI P17 administrative path (the
 *  REAL DOM revoke flow: Revoca autorizzazioni -> Anteprima revoca ->
 *  Conferma revoca -> Riscontro). */
async function webuiRevocation(page: PageLike): Promise<void> {
  // Close the editor FIRST if it is open (the Riscontro phase): after
  // [data-admclose] the person panel REMAINS open (DASH.person persists)
  // and the editor entry point is ALREADY re-rendered. The card click is
  // the FALLBACK ONLY (a card click TOGGLES the panel — it is NEVER
  // performed while the panel is open).
  const hasClose = await page.evaluate(() => Boolean(document.querySelector("[data-admclose]")));
  if (hasClose) {
    await clickAttr(page, "[data-admclose]");
    await new Promise((r) => setTimeout(r, 250));
  }
  let hasEntry = await page.evaluate(() => Boolean(document.querySelector("[data-admopen]")));
  if (!hasEntry) {
    const panelOpen = await page.evaluate(() => Boolean(document.querySelector(".dash-panel[data-dashpanel]")));
    if (!panelOpen) {
      await page.evaluate((subj: string) => {
        const cards = Array.from(document.querySelectorAll("[data-dashperson]"));
        const card = cards.find((el) => el.getAttribute("data-dashperson") === subj);
        if (card) (card as HTMLElement).click();
      }, LUCA_PRINCIPAL);
      await page.waitForSelector(".dash-panel[data-dashpanel]", { timeout: 5000 });
    }
    hasEntry = await page.evaluate(() => Boolean(document.querySelector("[data-admopen]")));
  }
  assert.ok(hasEntry, "the editor entry point is rendered for Luca (the record exists => the revoke path is reachable)");
  await clickAttr(page, "[data-admopen]");
  await page.waitForSelector("[data-admeditor]", { timeout: 5000 });
  const revokeEntry = await page.evaluate(() => Boolean(document.querySelector("[data-admrevoca]")));
  assert.ok(revokeEntry, "the 'Revoca autorizzazioni…' entry point EXISTS (the record is present)");
  await clickAttr(page, "[data-admrevoca]");
  await page.waitForSelector("[data-admrevokopreview]", { timeout: 5000 });
  await clickAttr(page, "[data-admrevokopreview]");
  await page.waitForSelector("[data-admrevokeapply]", { timeout: 8000 });
  await clickAttr(page, "[data-admrevokeapply]");
  const receipt = await pollDom(page, (t) => t.includes("Riscontro — revoca applicata"));
  assert.ok(receipt, "the Riscontro — revoca applicata appears after the REAL-browser confirm");
}

// ===========================================================================
// The boot machinery (the SAME data directories across the restarts; the
// COMPLETE GOVERNED PROFILE composed ONCE per Gateway).
// ===========================================================================

interface W34Boot {
  gw: Gateway; port: number; transport: P18Transport;
  e001: { eventLog: PresenceEventLog; lifecycle: InboundLifecycle; ledger: OutboundCorrelationLedger };
  ingested: Array<{ eventId: string; duplicate: boolean }>;
}

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p18-w34-consolidation"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w34-gw-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w34-eff-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w34-trans-"));
  const invocationsLog = join(gwDir, "invocations.jsonl");
  const eventLogDir = join(gwDir, "w34-e001-eventlog");
  const claimsDir = join(gwDir, "w34-e001-claims");
  const ledgerDir = join(gwDir, "w34-outbound-ledger");

  // ---- the controlled provider double (the ONLY cognitive provider). ----
  const provider = await startScriptedProvider({
    scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE),
    captureMessageContents: true,
  });

  // ---- the INDEPENDENT invocation counter (append-only; unique
  // executionId — the file count is NOT the proof). ----
  let invocationSeq = 0;
  const callDevice = async (deviceId: string, method: string, params?: unknown) => {
    if (deviceId !== "local") return {};
    const pr = (params ?? {}) as { path?: string; content?: string };
    const target = typeof pr.path === "string" ? pr.path : "";
    if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
    if (method === "fs.write") {
      invocationSeq += 1;
      const record: InvocationRecord = { seq: invocationSeq, executionId: "w34-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"), tool: OP, path: target, content: String(pr.content ?? "") };
      appendFileSync(invocationsLog, JSON.stringify(record) + "\n");
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }
    return {};
  };

  // ---- the stores the factory's runtime rides (the REAL primitives). ----
  const { SettingsStore } = await import("../../packages/gateway/src/models.ts");
  const { GrantsStore } = await import("../../packages/core/src/index.ts");
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w34-provider", name: "P18-R15 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w34-provider", modelId: "qwen-test", effort: "none" },
  });

  const cleanups: Array<() => Promise<void>> = [];
  let cur: W34Boot | null = null;

  async function bootGateway(): Promise<W34Boot> {
    const eventLog = new PresenceEventLog({ stateDir: eventLogDir });
    const lifecycle = new InboundLifecycle({ enabled: true, eventLog, stateDir: claimsDir });
    const ledger = new OutboundCorrelationLedger({ stateDir: ledgerDir });
    const ingested: W34Boot["ingested"] = [];
    const durableDedup: P18DurableDedupPort = {
      ingest(input) {
        const res = lifecycle.ingest({
          kind: "chat.message",
          source: { kind: "user", authPrincipalId: input.sender },
          dedupKey: input.dedupKey,
          coalescenceKey: input.dedupKey,
          payload: { account: input.account, conversation: input.conversation },
        });
        ingested.push({ eventId: res.eventId, duplicate: res.duplicate });
        return { duplicate: res.duplicate };
      },
    };
    const stateOf = (r: { deliveryId: string; state: string; transportEvidence?: unknown }): P18OutboundLedgerState => ({ deliveryId: r.deliveryId, state: r.state, hasTransportEvidence: Boolean(r.transportEvidence) });
    const outboundLedger: P18OutboundLedgerPort = {
      reserve(sendId, record, destination) { ledger.reserve({ kind: "conversational_reply", inboundEventId: sendId, authorizedDestination: destination, content: record.body }); },
      dispatch(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("dispatch: no delivery for " + sendId); ledger.dispatch(rec.deliveryId, { kind: "controlled-transport", ref: "w34-acceptance-" + rec.deliveryId }); },
      acknowledge(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("acknowledge: no delivery"); ledger.acknowledge(rec.deliveryId); },
      markUncertain(sendId, reason) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("markUncertain: no delivery"); ledger.markUncertain(rec.deliveryId, reason); },
      state(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); return rec ? stateOf(rec) : null; },
      load() { ledger.load(); },
      list() { return ledger.list().map(stateOf); },
    };

    let transport: P18Transport;
    const profile = createP18CompleteGovernedProfile({
      account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, dataDir: gwDir, callDevice,
      verifiedAccount: () => (transport.state() === P18_TRANSPORT_STATES.CONNECTED ? OWNER_ACCOUNT : null),
      trustedConnection: () => transport.state() === P18_TRANSPORT_STATES.CONNECTED,
      connectionGeneration: () => transport.connectionGeneration(),
      durableDedup,
      outboundLedger,
      outboundDestination: LUCA_CONV,
      oiDeliveries: () => transport.deliveryRecords().map((d) => ({ sendId: d.sendId, missionId: d.missionId, chat: d.conversation, body: d.body })),
      deliver: (rec) => transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: rec.recipient, account: rec.account, conversation: rec.conversation }),
      authorizedInterlocutors: [LUCA_SENDER],
      hostname: "p18w34-witness",
    });
    transport = createP18Transport(profile.transportOptions(transportDir) as never) as P18Transport;

    const gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p16Dashboard: DASH_GATE,
      p17Administration: P17_GATE,
      whatsappIngress: profile.toGatewayIngressConfig() as never,
      whatsappTransport: { enabled: true, transport: transport as never },
    } as never, gwDir);
    await gw.start();
    cleanups.push(async () => { try { await gw.stop(); } catch { /* stopped */ } transport.teardown(); try { eventLog.close(); } catch { /* closed */ } });
    return { gw, port: gw.boundPort, transport, e001: { eventLog, lifecycle, ledger }, ingested };
  }

  async function countersOf(port: number): Promise<Record<string, number | Record<string, number>>> {
    const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: Record<string, number | Record<string, number>> };
    if (!body || body.ok !== true || !body.result) throw new Error("counters RPC failed");
    return body.result;
  }

  let ch: Awaited<ReturnType<typeof launchChromium>> | null = null;

  try {
    // ======================================================================
    // BOOT #1 — the COMPLETE GOVERNED PROFILE; synthetic association.
    // ======================================================================
    cur = await bootGateway();
    cur.transport.beginPairing();
    assert.equal((await cur.transport.completePairing()).ok, true, "the synthetic association lands");
    assert.equal(cur.transport.state(), P18_TRANSPORT_STATES.CONNECTED);
    const gen = cur.transport.connectionGeneration();
    assert.ok(gen >= 1, "the pairing opens the connection generation");

    // ======================================================================
    // STEP 2 — the permission configuration through the REAL WebUI P17:
    // the CONCESSION (the REAL DOM editor — NOT a CAS on the store).
    // ======================================================================
    ch = await launchChromium();
    await webuiConcession(ch.page, cur.port, CONCESSION_STRUMENTI);
    const doc1 = readStoreDoc(gwDir);
    assert.equal(doc1.version, 1, "the CAS advanced the store to version 1 through the REAL WebUI");
    assert.equal(doc1.entries.length, 1, "EXACTLY ONE record");
    assert.equal(doc1.entries[0].principalId, LUCA_PRINCIPAL, "the record binds EXACTLY Luca's host-verified principal");
    assert.deepEqual(doc1.entries[0].policy?.actionWhitelist, ["chat", "reply", OP], "the conceded capabilities ARE chat+reply+write_file (WebUI + runtime COINCIDE)");
    assert.deepEqual(doc1.entries[0].policy?.authorizedRecipients, [LUCA_SENDER], "the recipient whitelist names Luca (the R13 recipient constraint)");

    // ======================================================================
    // STEP 3-5 — Luca's event => the controlled operation => the response
    // to the CORRECT recipient.
    // ======================================================================
    const evt1 = { eventId: "w34-evt-1", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W34-LUCA-RICHIEDI-OPERAZIONE", isGroup: false, conversationKind: "private", generation: gen };
    assert.equal(cur.transport.receive(evt1).ok, true, "Luca's event is received on the controlled transport");
    await waitFor(() => readInvocations(invocationsLog).length >= 1 && cur!.transport.deliveryRecords().length >= 1);
    const cA = await countersOf(cur.port);
    assert.equal(cA.acquisitions, 1, "EVENTI DISTINTI ELABORATI = 1 (the ingress acquired the event ONCE)");
    assert.equal(cA.admittedTurns, 1, "TURNI GOVERNATI AMMESSI = 1");
    assert.equal(cA.recipientBoundDeliveries, 1, "the recipient-bound delivery occurred");
    assert.equal(cA.preDeliveryReviews, 1, "the pre-delivery review RAN");
    assert.equal(cA.preDeliveryRefusals, 0, "the review did NOT refuse (the authority is current)");
    const invsGolden = readInvocations(invocationsLog);
    assert.equal(invsGolden.length, 1, "EFFETTI OSSERVATI (golden path) = 1 (the INDEPENDENT counter)");
    assert.equal(invsGolden[0].tool, OP, "the executed invocation IS the chain operation");
    assert.equal(invsGolden[0].content, MARKER, "the effect carries the scripted marker");
    const recA = cur.transport.deliveryRecords()[0];
    assert.equal(recA.recipient, LUCA_SENDER, "the destinatario effettivo IS Luca");
    assert.equal(recA.conversation, LUCA_CONV, "the reply is addressed to the originating conversation");
    assert.equal(recA.account, OWNER_ACCOUNT, "the delivery carries the verified account");
    assert.equal(recA.missionId, "oi-p18:mission:w34-evt-1", "the correlation mission identity (NEVER a journal mission)");
    assert.notEqual(recA.sendId, recA.missionId, "the event / mission / delivery dimensions are DISTINGUISHABLE");
    const ledRecA = cur.e001.ledger.recordForInboundEvent(recA.sendId);
    assert.ok(ledRecA, "the delivery is durable on the E001 ledger");
    assert.equal(ledRecA.state, "sent", "the delivery settled WITH transport evidence");
    assert.equal(cur.ingested.length, 1, "the E001 dedup saw EXACTLY ONE distinct event");
    assert.equal(cur.ingested[0].duplicate, false, "the distinct event was NOT a duplicate");

    // ======================================================================
    // STEP 6a — DUPLICATION: the transport redelivers the SAME event (the
    // LOCAL dedup — NO second mission).
    // ======================================================================
    const rd1 = cur.transport.receive(evt1);
    assert.equal(rd1.deduped, true, "the redelivery is DEDUPLICATED (NO second mission)");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(readInvocations(invocationsLog).length, 1, "NO second effect after the local redelivery");
    assert.equal((await countersOf(cur.port)).admittedTurns, 1, "the admittedTurns FROZEN at ONE");

    // ======================================================================
    // STEP 6b — RESTART: the in-process sequential restart over the SAME
    // directories (a FRESH transport + a FRESH E001 instance; the session
    // is RESTORED from the persisted state).
    // ======================================================================
    try { await cur.gw.stop(); } catch { /* already stopped */ }
    cur.transport.teardown();
    cur.e001.eventLog.close();
    cur = await bootGateway();
    assert.equal(cur.transport.restore().ok, true, "the transport RESTORES from the persisted session");
    assert.equal(cur.transport.state(), P18_TRANSPORT_STATES.CONNECTED);
    assert.equal(cur.transport.connectionGeneration(), gen, "the connection generation SURVIVES the restart");
    assert.equal((await countersOf(cur.port)).acquisitions, 0, "Phase-B counters start FROZEN at zero");

    // The event redelivered AGAIN (the E001 lifecycle answers a DURABLE
    // dedup HIT: NO second mission / NO second effect / NO second blind
    // delivery — REPLAY AUTOMATICI = 0).
    const rd2 = cur.transport.receive(evt1);
    assert.equal(rd2.deduped, true, "the E001 lifecycle answers a DURABLE dedup HIT");
    await new Promise((r) => setTimeout(r, 150));
    const cB = await countersOf(cur.port);
    assert.equal(cB.acquisitions, 0, "REPLAY AUTOMATICI = 0 (the redelivered event is NEVER acquired)");
    assert.equal(cB.admittedTurns, 0, "NO second mission");
    assert.equal(cB.deliveries, 0, "NO second blind delivery");
    assert.equal(readInvocations(invocationsLog).length, 1, "the effects REMAIN frozen at ONE");

    // ======================================================================
    // STEP 7 — PARTIAL REVOCATION through the REAL WebUI P17: the reply
    // capability is REMOVED while the tool capability SURVIVES => NESSUNA
    // risposta esterna (the effect still runs — the revocation is PARTIAL).
    // ======================================================================
    assert.ok(ch, "the REAL browser session is alive");
    await webuiConcession(ch.page, cur.port, PARTIAL_STRUMENTI);
    const doc2 = readStoreDoc(gwDir);
    assert.equal(doc2.version, 2, "the CAS advanced the store to version 2 through the REAL WebUI");
    assert.deepEqual(doc2.entries[0].policy?.actionWhitelist, ["chat", OP], "the reply capability is REMOVED (the tool capability SURVIVES)");
    const evt2 = { eventId: "w34-evt-2", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W34-LUCA-DOPO-REVOCA-PARZIALE", isGroup: false, conversationKind: "private", generation: cur.transport.connectionGeneration() };
    const cBeforePartial = await countersOf(cur.port);
    assert.equal(cur.transport.receive(evt2).ok, true, "the new event is received (the ingress decides)");
    await waitFor(async () => ((await countersOf(cur.port)).preDeliveryRefusals as number) >= (cBeforePartial.preDeliveryRefusals as number) + 1);
    const cP = await countersOf(cur.port);
    assert.equal(cP.admittedTurns, (cBeforePartial.admittedTurns as number) + 1, "the turn IS admitted (the policy STILL EXISTS — chat + tool survive)");
    assert.ok(((cP.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-REPLY-NOT-AUTHORIZED"] ?? 0) >= 1, "the reply is REFUSED at the send boundary (the reply capability was revoked)");
    assert.equal(cP.deliveries, (cBeforePartial.deliveries as number), "NESSUNA nuova risposta esterna (deliveries FROZEN)");
    assert.equal(cur.transport.counters().sends, 0, "the (restarted) transport logged ZERO sends");
    await waitFor(() => readInvocations(invocationsLog).length >= 2);
    assert.equal(readInvocations(invocationsLog).length, 2, "the PARTIAL revocation KEEPS the tool capability (the second controlled effect ran — the revocation is PARTIAL, not total)");

    // ======================================================================
    // STEP 8 — COMPLETE REVOCATION through the REAL WebUI P17: the record
    // is REMOVED => the new event is REFUSED at ingress; ZERO effects.
    // ======================================================================
    await webuiRevocation(ch.page);
    const doc3 = readStoreDoc(gwDir);
    assert.equal(doc3.version, 3, "the CAS advanced the store to version 3 (the revocation is durable)");
    assert.equal(doc3.entries.length, 0, "the durable record is REMOVED");
    const evt3 = { eventId: "w34-evt-3", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W34-LUCA-DOPO-REVOCA-TOTALE", isGroup: false, conversationKind: "private", generation: cur.transport.connectionGeneration() };
    const cBeforeFull = await countersOf(cur.port);
    assert.equal(cur.transport.receive(evt3).ok, true, "the new event is received (the ingress decides)");
    await waitFor(async () => ((await countersOf(cur.port)).refusals as number) >= (cBeforeFull.refusals as number) + 1);
    const cF = await countersOf(cur.port);
    assert.equal(cF.refusals, (cBeforeFull.refusals as number) + 1, "the new operation is REFUSED (NO active authority — BEFORE cognitive acquisition)");
    assert.equal(cF.admittedTurns, cBeforeFull.admittedTurns, "NO turn admitted after the COMPLETE revocation");
    assert.equal(readInvocations(invocationsLog).length, 2, "ZERO effects after the complete revocation (the counter FROZEN at TWO)");

    // ======================================================================
    // STEP 9 — UN SECONDO RIADVIO: the revocation SURVIVES the restart
    // (the DURABLE document is the authority; RESURREZIONI = 0).
    // ======================================================================
    try { await cur.gw.stop(); } catch { /* already stopped */ }
    cur.transport.teardown();
    cur.e001.eventLog.close();
    cur = await bootGateway();
    assert.equal(cur.transport.restore().ok, true, "the transport RESTORES again");
    const docAfterRestart = readStoreDoc(gwDir);
    assert.equal(docAfterRestart.entries.length, 0, "the COMPLETE revocation SURVIVES the restart (the DURABLE document is the authority)");
    const evt4 = { eventId: "w34-evt-4", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W34-LUCA-QUARTA-RICHIESTA", isGroup: false, conversationKind: "private", generation: cur.transport.connectionGeneration() };
    assert.equal(cur.transport.receive(evt4).ok, true, "the fourth event is received (the ingress decides)");
    await waitFor(async () => ((await countersOf(cur.port)).refusals as number) >= 1);
    const cD = await countersOf(cur.port);
    assert.equal(cD.admittedTurns, 0, "RESURREZIONI = 0 (the revocation is NOT implicitly re-enabled)");
    assert.equal(readInvocations(invocationsLog).length, 2, "the effect log REMAINS frozen");

    // ======================================================================
    // THE R15 METRICS — THE DEFINITIVE TALLY (the evidence fix): the
    // correlation ID does NOT prove a durable B-003 mission; the
    // classification reads the MissionJournal bytes DIRECTLY.
    // ======================================================================
    const metrics = classifyGoldenPathMetrics({
      gwDir,
      acquisitionsPhaseA: cA.acquisitions as number,
      admittedTurnsPhaseA: cA.admittedTurns as number,
      invocations: invsGolden,
      deliveryRecords: [{ recipient: recA.recipient, conversation: recA.conversation, sendId: recA.sendId }],
      acquisitionsAfterRedelivery: cB.acquisitions as number,
      admittedTurnsAfterRedelivery: cB.admittedTurns as number,
      deliveriesAfterRedelivery: cB.deliveries as number,
    });
    assert.equal(metrics.eventiDistintiElaborati, 1, "FINAL: Eventi distinti elaborati = 1");
    assert.equal(metrics.turniGovernatiAmmessi, 1, "FINAL: Turni governati ammessi = 1");
    assert.equal(metrics.missioniB003, "NOT_APPLICABLE", "FINAL: Missioni B-003 = NOT_APPLICABLE (the path did NOT materialize a mission — the correlation ID is NEVER sufficient; NO artificial mission introduced)");
    assert.equal(metrics.effettiOsservati, 1, "FINAL: Effetti osservati = 1 (the golden path — the INDEPENDENT counter)");
    assert.equal(metrics.risposteValide, 1, "FINAL: Risposte valide = 1");
    assert.equal(metrics.destinatariErrati, 0, "FINAL: Destinatari errati = 0");
    assert.equal(metrics.replayAutomatici, 0, "FINAL: Replay automatici = 0");
    assert.ok(metrics.journalEvidence.includes("ABSENT"), "FINAL: the journal evidence is the DIRECT observation (the MissionJournal is ABSENT — NOT_APPLICABLE)");
    // The correlation mission identity EXISTS on the delivery record but
    // the journal NEVER materialized it (the two dimensions are
    // DISTINGUISHABLE — the evidence fix).
    assert.equal(recA.missionId, "oi-p18:mission:w34-evt-1");
    if (existsSync(join(gwDir, "missions", "journal.jsonl"))) {
      const jb = readFileSync(join(gwDir, "missions", "journal.jsonl"), "utf8");
      assert.ok(!jb.includes(recA.missionId), "the correlation ID was NEVER written into the journal as a mission");
    }
  } finally {
    for (const fn of cleanups) { try { await fn(); } catch { /* best-effort */ } }
    if (ch) { try { await ch.browser.close(); } catch { /* closed */ } ch.cleanup(); }
    provider.close();
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(effectsDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
  }
}

test("P18-R15-W34: IL CONSOLIDAMENTO DEFINITIVO — il golden path è rieseguito attraverso il NUOVO PROFILO GOVERNATO COMPLETO (R14): concessione E revoca attraverso la REAL WebUI P17 (il playwright chromium attraverso il DOM dell'editor reale — NON un CAS sullo store), acquisizione dell'evento, operazione controllata (contatore invocations append-only), risposta al destinatario corretto (E001 ledger), duplicazione + riavvio (E001 DURABLE HIT), revoca parziale (reply rimosso; il tool sopravvive => NESSUNA risposta esterna), revoca completa (il nuovo evento è rifiutato; resurrezioni=0). Tally R15: Eventi distinti elaborati=1, Turni governati ammessi=1, Missioni B-003=NOT_APPLICABLE (la correlazione NON prova una missione durevole;-classifica DIRECTAMENTE dal MissionJournal; NESSUNA missione artificiale), Effetti osservati=1, Risposte valide=1, Destinatari errati=0, Replay automatici=0", async () => {
  await main();
});
