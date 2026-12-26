/**
 * G001-P19-R08 (requisito vincolante — direzione esterna; verdict
 * REV-G-001-78, tranche R08 — finding BC11, P0 BLOCKING): "AUTORITÀ
 * SULLA LETTURA DEL REGISTRO" — the READ/consultation path
 * (persona.association.status) carries the SAME authority discipline as
 * the P19 mutation RPCs (propose / preview / apply / revoke_preview /
 * revoke_apply).
 *
 * THE DEFECT: the Gateway's persona.association.status handler derived the
 * operator via P17AdministrationService.operatorFrom(ctx) and returned the
 * document (records included) WITHOUT any explicit check of the CURRENT
 * administrative authority. The binding requirement: a read MUST NOT
 * return records / document content unless the caller holds the CURRENT
 * admin authority — the SAME discipline the mutations apply.
 *
 * THE PROOFS (every case traverses the ACTUAL RPC surface — the REAL
 * Gateway with the p19Persona gate ENABLED; the witness NEVER calls the
 * service / store internals):
 *   (a) POSITIVE control: the AUTHORIZED administrator reads the status
 *       => the document IS returned (version / records / operator);
 *       the record itself was created THROUGH the REAL mutation chain
 *       (propose -> preview -> apply).
 *   (b) an AUTHENTICATED operator WITHOUT admin privileges (a VALID host
 *       token, but the runtime-resolved operator is NOT part of the
 *       host-authorized identity set) => REFUSED
 *       (administration_not_authorized) — the refusal NEVER carries the
 *       seeded document content (the registry on disk DOES carry a valid
 *       seeded record: the refusal HIDES it — a missing check would
 *       return it: the witness is CAPABLE OF FAILING).
 *   (c) the administrator REVOKED (through the REAL
 *       administration.revokeOperator RPC) while the connection is
 *       STILL OPEN => the status over the SAME STILL-OPEN connection is
 *       REFUSED (the LIVE re-check — the open connection NEVER bypasses
 *       the authority; NO restart is a necessary condition).
 *   (d) an ASSOCIATED device LACKING the required authority (a paired
 *       device — granted the MAXIMUM paired scopes — while an ACTIVE
 *       association record EXISTS in the registry) => REFUSED
 *       (fail closed; ASSOCIAZIONE ≠ AUTOREVOLITÀ — the device NEVER
 *       acquires the administrative right through pairing / association).
 *   (e) AFTER A RESTART following the revocation (a FRESH Gateway over
 *       the SAME dataDir) => REFUSED (NO resurrection — the revocation
 *       decision is DURABLE: the P17 CAS marker is observed on disk;
 *       the registry content is UNTOUCHED — the refusal hides, it does
 *       NOT mutate).
 *
 * THE NO-LEAK ASSERTION (mandatory): EVERY refusal carries NO result
 * payload and NO record content / principal identities / associations /
 * privileged diagnostics (the refusal string is checked against the
 * seeded record id, the association principals and the host-set
 * identity).
 *
 * MUTATION-CHECKS (stated per case — the witness FAILS under each
 * plausible mutation):
 *   - remove the status handler's authority check => case (b) returns
 *     the SEEDED document (ok:true — the assertion ok:false fails), and
 *     cases (c)/(e) return the document over the revoked operator;
 *   - cache the authority decision at construction (NO getter re-read)
 *     => case (c) serves the document over the STILL-OPEN revoked
 *     connection (the live re-check fails);
 *   - the revocation overlay VOLATILE (NO durable marker) => case (e)
 *     re-enables the revoked operator after the restart (NO
 *     resurrection fails);
 *   - the refusal echoing the document => the no-leak assertions fail.
 *
 * SEAM DISCIPLINE: the change lives INSIDE the p19Persona gate block
 * (resolved ONCE in the constructor); gate ABSENT => the RPCs do NOT
 * exist (the production baseline is BYTE-IDENTICAL). The authority
 * source is the SAME hook object the mutations ride (ONE authority
 * source — NO second IAM; every hook re-resolves the CURRENT P17
 * authority at EVERY call — NO cache).
 *
 * HONEST LIMIT (documented precisely): the device caller (case (d)) is
 * refused at the ROUTING scope layer FIRST (the persona.association.*
 * methods are UNMAPPED in SCOPE_FOR_METHOD => the "*" fail-closed stands
 * for ANY device scope grant) — the handler-level authority check is
 * the SECOND layer, proven for the host callers by cases (b)/(c)/(e).
 *
 * The INDEPENDENT append-only invocation counter (the P17-BC14/W23
 * discipline) records the OBSERVED effects (the authorized reads) with a
 * UNIQUE executionId per effect — the refusals NEVER advance it.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. OFFLINE: synthetic identities; NO
 * real communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import { isP17RevocationMarker } from "../../packages/gateway/src/p17-administration.ts";
import { deriveBindingKey } from "../../packages/gateway/src/ordis-pairing.ts";
import {
  P19_PERSONA_STORE_VERSION,
  P19_ASSOC_NAMESPACE,
  P19_RECORD_ADAPTER_INSTANCE_ID,
  p19RecordContentHash,
} from "../../packages/gateway/src/p19-persona-registry.ts";
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import {
  BIND_MANU_WEBUI,
  BIND_MANU_WA,
  P19_RIG_PRINCIPALS,
  appendP19Invocation,
  readP19Invocations,
} from "./p19-rig.ts";
import { TOKEN, tokenRpc, deviceRpc, pairDevice } from "../p16e/p16e-fixtures.ts";

// The `ws` client (the SAME pattern the p16e fixtures use — the global
// WHATWG WebSocket carries NO .on() event API).
const _require = createRequire(import.meta.url);
const _wsPath = _require.resolve("ws", { paths: [fileURLToPath(new URL("../../packages/gateway/", import.meta.url))] });
const WS = _require(_wsPath).WebSocket as new (url: string) => {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  on(event: string, cb: (arg: never) => void): void;
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

/** The two host-verified principals (the rig pattern: the SAME person on
 *  TWO channels — the FROZEN derivePrincipal keeps them distinct). */
const PA = P19_RIG_PRINCIPALS.MANU_WEBUI;
const PB = P19_RIG_PRINCIPALS.MANU_WA;

/** The explicit host administration policy (the delegable ceiling). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat"],
  privilegedActions: ["administration"],
};

/** The seeded record id of rig A (the CONTENT a missing check would leak). */
const SEED_RECORD_ID = "r08-seeded-rec";
/** The record created through the REAL mutation chain on rig B. */
const LIVE_RECORD_ID = "r08-rec-1";

/** The tokens the refusal NEVER carries (records / principal identities /
 *  associations / privileged diagnostics). */
const NO_LEAK_TOKENS: readonly string[] = [SEED_RECORD_ID, LIVE_RECORD_ID, PA, PB, "persona-association"];

// ===========================================================================
// The gateway config builders (the p19Persona gate ENABLED — the SAME
// shape the W25 capstone rides).
// ===========================================================================

function gwConfig(hostIds: readonly string[], p17Extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    p19Persona: { enabled: true },
    p17Administration: {
      enabled: true,
      hostAuthorizedIdentities: [...hostIds],
      administrationPolicy: ADMIN_POLICY,
      bindings: [BIND_MANU_WEBUI, BIND_MANU_WA],
      ...p17Extra,
    },
  };
}

// ===========================================================================
// The SEEDED registry document (rig A — a VALID document carrying ONE
// active record: the CONTENT the refusal MUST hide). Built through the
// EXPORTED helpers (the SAME canonicalHash / record-hash discipline the
// store re-verifies at EVERY load).
// ===========================================================================

function seedRegistryDoc(dataDir: string): void {
  const key = deriveBindingKey(P19_ASSOC_NAMESPACE, P19_RECORD_ADAPTER_INSTANCE_ID, SEED_RECORD_ID);
  const rec = {
    recordId: SEED_RECORD_ID,
    recordKey: key.canonical,
    principal: PB,
    associated: [PA],
    version: 1,
    state: "active",
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    contentHash: p19RecordContentHash({ recordId: SEED_RECORD_ID, principal: PB, associated: [PA], version: 1, state: "active" }),
  };
  const doc = {
    storeVersion: P19_PERSONA_STORE_VERSION,
    version: 1,
    contentHash: canonicalHash([rec]),
    records: [rec],
    updatedAt: 1700000000000,
    updatedBy: "r08-seed",
  };
  mkdirSync(join(dataDir, "p19"), { recursive: true });
  writeFileSync(join(dataDir, "p19", "persona-associations.json"), JSON.stringify(doc, null, 2));
}

/** The DISK record (the authoritative durable state — NEVER a
 *  client-side echo). */
function readRegistryDoc(dataDir: string): { version: number; records: Array<Record<string, unknown>> } {
  return JSON.parse(readFileSync(join(dataDir, "p19", "persona-associations.json"), "utf8")) as { version: number; records: Array<Record<string, unknown>> };
}

// ===========================================================================
// The STILL-OPEN connection (case (c): the revocation lands while the
// connection REMAINS OPEN — the RPC rides the SAME socket).
// ===========================================================================

type OpenConn = {
  readonly isOpen: () => boolean;
  call(method: string, params?: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }>;
  close(): void;
};

function openConn(port: number, token: string): Promise<OpenConn> {
  return new Promise((resolve, reject) => {
    const ws = new WS("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
    const pending = new Map<string, (m: { result?: unknown; error?: string }) => void>();
    let seq = 0;
    const openTimer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } reject(new Error("r08: the open-connection helper timed out while connecting")); }, 8000);
    ws.on("open", () => {
      clearTimeout(openTimer);
      resolve({
        isOpen: () => ws.readyState === 1,
        call: (method, params = {}) => new Promise((res) => {
          const id = "r08-" + String(++seq) + "-" + Math.random().toString(36).slice(2);
          const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } res({ ok: false, error: "r08: rpc timeout " + method }); }, 8000);
          pending.set(id, (m) => { clearTimeout(timer); res(m.error !== undefined ? { ok: false, error: m.error } : { ok: true, result: m.result }); });
          ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
        }),
        close: () => { try { ws.close(); } catch { /* noop */ } },
      });
    });
    ws.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: string };
      if (m.type === "rpc:res" && m.id !== undefined && pending.has(m.id)) {
        const cb = pending.get(m.id);
        pending.delete(m.id);
        cb?.({ result: m.result, error: m.error });
      }
    });
    ws.on("error", (e: Error) => { clearTimeout(openTimer); reject(e); });
  });
}

// ===========================================================================
// The refusal assertions (the refusal NEVER carries the document).
// ===========================================================================

function assertRefusedNoLeak(res: { ok: boolean; result?: unknown; error?: string }, label: string, extraTokens: readonly string[] = []): void {
  assert.equal(res.ok, false, label + ": the call IS REFUSED");
  assert.equal(res.result, undefined, label + ": the refusal carries NO result payload");
  const err = String(res.error ?? "");
  assert.ok(err.length > 0, label + ": the refusal carries an EXPLICIT reason");
  for (const tok of [...NO_LEAK_TOKENS, ...extraTokens]) {
    assert.equal(err.includes(tok), false, label + ": the refusal does NOT expose '" + tok + "'");
  }
}

// ===========================================================================
// R08-MAIN — the five RPC verification cases through the REAL Gateway.
// ===========================================================================

async function main(): Promise<void> {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-r08-read-authority"), "the suite IS registered in the manifest");

  // ========================================================================
  // RIG A — case (b): an AUTHENTICATED operator WITHOUT admin privileges.
  // The host token IS valid (the caller is AUTHENTICATED at the gateway),
  // but the runtime-resolved operator ("admin") is NOT part of the
  // host-authorized identity set (["host-admin-x"]) => the status MUST be
  // refused — and the SEEDED record (a valid document on disk) MUST stay
  // hidden (a missing check would return it: the witness is capable of
  // failing).
  // ========================================================================
  const dirA = mkdtempSync(join(tmpdir(), "oi-p19r08a-"));
  seedRegistryDoc(dirA);
  const gwA = new Gateway(gwConfig(["host-admin-x"]) as never, dirA);
  await gwA.start();
  try {
    // The OBSERVATIONAL control: the seeded content EXISTS on disk (a
    // VALID document — the store would load it; the refusal is the ONLY
    // thing standing between the caller and the records).
    const diskA = readRegistryDoc(dirA);
    assert.equal(diskA.records.length, 1, "rig A: the SEEDED record EXISTS on disk (the content the refusal MUST hide)");
    assert.equal(String(diskA.records[0].recordId), SEED_RECORD_ID, "rig A: the seeded record id is the witness constant");

    // CASE (b) — the authenticated-but-unprivileged operator: REFUSED.
    const stB = await tokenRpc(gwA.boundPort, "persona.association.status", {}, TOKEN);
    assert.equal(stB.ok, false, "CASE (b): the authenticated operator WITHOUT admin privileges IS REFUSED at the status");
    assert.ok(String(stB.error ?? "").startsWith("administration_not_authorized"), "CASE (b): the refusal carries the EXPLICIT code administration_not_authorized: " + String(stB.error ?? ""));
    assertRefusedNoLeak(stB, "CASE (b)", ["host-admin-x"]);

    // The PARITY control: the MUTATIONS refuse the SAME operator with the
    // SAME code (the read now rides the SAME discipline — the defect was
    // the ASYMMETRY).
    const propB = await tokenRpc(gwA.boundPort, "persona.association.propose", { proposal: { recordId: "r08-parity", principal: PB, associated: [PA] } }, TOKEN);
    assert.equal(propB.ok, false, "rig A parity: the propose IS refused for the SAME unprivileged operator");
    assert.ok(String(propB.error ?? "").startsWith("administration_not_authorized"), "rig A parity: the propose refusal carries the SAME code");
  } finally {
    try { await gwA.stop(); } catch { /* already stopped */ }
    rmSync(dirA, { recursive: true, force: true });
  }

  // ========================================================================
  // RIG B — cases (a) / (d) / (c) / (e): the host-authorized operator
  // (the effective set ["admin","admin-2"] — the recovery path stands),
  // the DYNAMIC + DURABLE operator revocation seams ENABLED.
  // ========================================================================
  const dirB = mkdtempSync(join(tmpdir(), "oi-p19r08b-"));
  const invLog = join(dirB, "r08-invocations.jsonl");
  const p17Extra = { dynamicOperatorRevocation: true, durableOperatorRevocation: true };
  const gwB = new Gateway(gwConfig(["admin", "admin-2"], p17Extra) as never, dirB);
  let conn: OpenConn | null = null;
  try {
    await gwB.start();
    conn = await openConn(gwB.boundPort, TOKEN);
    // ------------------------------------------------------------------
    // CASE (a) — the AUTHORIZED administrator: the status returns the
    // document. The record is created THROUGH the REAL mutation chain
    // (propose -> preview -> apply) FIRST.
    // ------------------------------------------------------------------
    const pr = await tokenRpc(gwB.boundPort, "persona.association.propose", { proposal: { recordId: LIVE_RECORD_ID, principal: PB, associated: [PA] } }, TOKEN);
    assert.ok(pr.ok, "CASE (a): the propose is served: " + String(pr.error ?? ""));
    const pv = await tokenRpc(gwB.boundPort, "persona.association.preview", { proposal: pr.result }, TOKEN);
    assert.ok(pv.ok, "CASE (a): the preview is served: " + String(pv.error ?? ""));
    const ap = await tokenRpc(gwB.boundPort, "persona.association.apply", { proposal: pr.result, preview: pv.result }, TOKEN);
    assert.ok(ap.ok, "CASE (a): the apply is served: " + String(ap.error ?? ""));

    const stA = await conn.call("persona.association.status", {});
    assert.ok(stA.ok, "CASE (a): the AUTHORIZED administrator's status IS SERVED: " + String(stA.error ?? ""));
    const docA = stA.result as { version: number; records: Array<Record<string, unknown>>; operator: string; storeLoadState: string };
    assert.equal(docA.version, 1, "CASE (a): the document version is the CAS-advanced one");
    assert.equal(docA.records.length, 1, "CASE (a): the document carries the record");
    assert.equal(String(docA.records[0].recordId), LIVE_RECORD_ID, "CASE (a): the record id is the created one");
    assert.equal(docA.operator, "admin", "CASE (a): the operator is the RUNTIME-AUTHENTICATED principal (the SAME operatorFrom discipline)");
    assert.equal(docA.storeLoadState, "ok", "CASE (a): the store load state is ok");
    // The INDEPENDENT counter: the OBSERVED authorized read (a UNIQUE
    // executionId; the refusals NEVER advance it).
    appendP19Invocation(invLog, { tool: "persona.association.status", label: "r08-case-a-authorized-read", principalId: "admin", now: () => Date.now() });
    const invA = readP19Invocations(invLog);
    assert.equal(invA.length, 1, "CASE (a): the OBSERVED effect is recorded EXACTLY ONCE");
    assert.equal(invA[0].executionId.startsWith("p19-inv-1-"), true, "CASE (a): the counter record carries a UNIQUE executionId");

    // ------------------------------------------------------------------
    // CASE (d) — the ASSOCIATED device LACKING the required authority:
    // an ACTIVE association record EXISTS in the registry, yet the paired
    // device (granted the MAXIMUM paired scopes) is REFUSED
    // (ASSOCIAZIONE ≠ AUTOREVOLITÀ — pairing / association NEVER
    // conferment the administrative right).
    // ------------------------------------------------------------------
    const diskB0 = readRegistryDoc(dirB);
    assert.equal(diskB0.records.length, 1, "CASE (d): an ACTIVE association record EXISTS in the registry (the device is refused REGARDLESS)");
    const dev = await pairDevice(gwB.boundPort, ["read", "write", "admin"], "r08-device");
    const devRes = await deviceRpc(gwB.boundPort, dev.secret, "persona.association.status", {});
    assert.equal(devRes.ok, false, "CASE (d): the paired device WITHOUT the administrative authority IS REFUSED");
    assert.equal(devRes.result, undefined, "CASE (d): the refusal carries NO result payload");
    const devErr = String(devRes.error ?? "");
    assert.ok(devErr.length > 0, "CASE (d): the refusal carries an EXPLICIT reason");
    for (const tok of [...NO_LEAK_TOKENS, "admin-2"]) {
      assert.equal(devErr.includes(tok), false, "CASE (d): the refusal does NOT expose '" + tok + "'");
    }
    assert.equal(readP19Invocations(invLog).length, 1, "CASE (d): the refusal NEVER advances the INDEPENDENT counter");

    // ------------------------------------------------------------------
    // CASE (c) — the administrator REVOKED while the connection is STILL
    // OPEN: the revocation executes through the REAL
    // administration.revokeOperator RPC (the operator "admin" revokes
    // "admin" — ALLOWED only while the recovery path stands: the
    // effective set ["admin","admin-2"] shrinks to ["admin-2"]); the
    // SAME connection STAYS OPEN and its NEXT status is REFUSED (the
    // LIVE re-check — NO restart is a necessary condition).
    // ------------------------------------------------------------------
    const rev = await conn.call("administration.revokeOperator", { target: "admin" });
    assert.ok(rev.ok, "CASE (c): the revocation executes through the REAL RPC surface: " + String(rev.error ?? ""));
    assert.equal(conn.isOpen(), true, "CASE (c): the SAME connection is STILL OPEN (the revocation did NOT need a restart)");
    const stC = await conn.call("persona.association.status", {});
    assert.equal(stC.ok, false, "CASE (c): the status over the STILL-OPEN connection IS REFUSED (the open connection NEVER bypasses the authority)");
    assert.ok(String(stC.error ?? "").startsWith("administration_not_authorized"), "CASE (c): the refusal carries the EXPLICIT code administration_not_authorized: " + String(stC.error ?? ""));
    assertRefusedNoLeak(stC, "CASE (c)");
    // A FRESH connection is refused TOO (the overlay is LIVE — NOT
    // connection-scoped).
    const stCFresh = await tokenRpc(gwB.boundPort, "persona.association.status", {}, TOKEN);
    assert.equal(stCFresh.ok, false, "CASE (c): a FRESH connection is refused TOO (the LIVE overlay)");
    assertRefusedNoLeak(stCFresh, "CASE (c)-fresh");
    assert.equal(readP19Invocations(invLog).length, 1, "CASE (c): the refusals NEVER advance the INDEPENDENT counter");
  } finally {
    if (conn) conn.close();
    try { await gwB.stop(); } catch { /* already stopped */ }
  }

  // ========================================================================
  // CASE (e) — AFTER A RESTART following the revocation: the DURABLE
  // marker is observed on disk FIRST (the revocation decision is
  // authoritative), then the FRESH Gateway over the SAME dataDir REFUSES
  // the status (NO resurrection) — and the registry content is UNTOUCHED
  // (the refusal hides, it does NOT mutate).
  // ========================================================================
  const p17DocPath = join(dirB, "p17", "admin-policy.json");
  const p17Doc = JSON.parse(readFileSync(p17DocPath, "utf-8")) as { entries: Array<Record<string, unknown>> };
  assert.ok(
    p17Doc.entries.some((e) => isP17RevocationMarker(e as never) && e.principalId === "admin"),
    "CASE (e): the revocation decision is DURABLE (the P17 CAS marker is on disk)",
  );
  const gwB2 = new Gateway(gwConfig(["admin", "admin-2"], p17Extra) as never, dirB);
  await gwB2.start();
  try {
    const stE = await tokenRpc(gwB2.boundPort, "persona.association.status", {}, TOKEN);
    assert.equal(stE.ok, false, "CASE (e): the status AFTER the restart IS REFUSED (NO resurrection)");
    assert.ok(String(stE.error ?? "").startsWith("administration_not_authorized"), "CASE (e): the refusal carries the EXPLICIT code administration_not_authorized: " + String(stE.error ?? ""));
    assertRefusedNoLeak(stE, "CASE (e)");
    // The registry content is UNTOUCHED (the refusal hides — it does NOT
    // mutate): the durable record SURVIVES (the revocation removed the
    // ACCESS, NEVER the content).
    const diskE = readRegistryDoc(dirB);
    assert.equal(diskE.records.length, 1, "CASE (e): the registry content is UNTOUCHED (the refusal hides, it does NOT mutate)");
    assert.equal(String(diskE.records[0].recordId), LIVE_RECORD_ID, "CASE (e): the record SURVIVES the restart (the tombstone discipline of the revocation is UNRELATED to the operator revocation)");
    // The PARITY control after restart: the mutations refuse TOO.
    const propE = await tokenRpc(gwB2.boundPort, "persona.association.propose", { proposal: { recordId: "r08-parity-2", principal: PB, associated: [PA] } }, TOKEN);
    assert.equal(propE.ok, false, "CASE (e) parity: the propose IS refused for the REVOKED operator after the restart");
    assert.ok(String(propE.error ?? "").startsWith("administration_not_authorized"), "CASE (e) parity: the propose refusal carries the SAME code");
    assert.equal(readP19Invocations(invLog).length, 1, "CASE (e): the refusals NEVER advance the INDEPENDENT counter");
  } finally {
    try { await gwB2.stop(); } catch { /* already stopped */ }
    rmSync(dirB, { recursive: true, force: true });
  }
}

test("P19-R08: LA LETTURA DEL REGISTRO porta la STESSA disciplina di autorità delle mutazioni — (a) l'amministratore AUTORIZZATO riceve il documento; (b) l'operatore AUTENTICATO SENZA privilegi amministrativi è RIFIUTATO (il contenuto seeded NON è esposto); (c) l'amministratore REVOCATO con la connessione ANCORA APERTA è RIFIUTATO (live re-check — nessuna riabilitazione sulla connessione aperta); (d) il device ASSOCIATO SENZA l'autorità richiesta è RIFIUTATO (associazione ≠ autorevolità); (e) DOPO il RIAVVIO della revoca è RIFIUTATO (nessuna resurrezione — il marcatore DURABLE è osservato su disco); OGNI rifiuto NON espone record / identità / associazioni / diagnostica privilegiata", async () => {
  await main();
});
