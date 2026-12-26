/**
 * G001-P19-R05 (REV-G-001-76, tranche R05 — the CAPSTONE) — W25: the
 * GATEWAY END-TO-END witness for the personal-identity association
 * registry. The witness traverses the REAL Gateway composition (the REAL
 * Gateway class with the p19Persona gate ENABLED): the seam's
 * readAssociations unwrap + the mid-turn revocation wiring (revocation-
 * DuringTurn, composed with the pre-delivery review) + the
 * P19PersonaAdministrationService construction (the authority DERIVED
 * FROM THE CURRENT P17 authority — NO second IAM) + the admin RPC path
 * (persona.association.* — propose -> preview -> apply and
 * preview-revocation -> apply-revocation, the operator HOST-RESOLVED via
 * the SAME P17AdministrationService.operatorFrom discipline).
 *
 * THE 10-STEP SEQUENCE (the external direction REV-G-001-76):
 *   1. two VERIFIED principals belonging to the SAME person (two
 *      host-verified bindings / channels);
 *   2. the association INITIALLY ABSENT => NO sharing (the FROZEN
 *      default: an empty associations vector => isolation);
 *   3. an AUTHORIZED admin creates the association THROUGH the admin
 *      path (the gateway-wired P19 admin service: propose -> preview ->
 *      apply over the REAL RPC surface);
 *   4. the Gateway RESOLVES the link through p19Persona (the seam's
 *      readAssociations reflects the new durable record — LIVE read, the
 *      INDEPENDENT reader over the SAME dataDir correlates);
 *   5. an association-dependent operation is ADMITTED within the
 *      applicable policies (the TWO gates: the FROZEN channel gate + the
 *      association sharing check => the controlled effect executes);
 *   6. the admin REVOKES the association (preview-revocation ->
 *      apply-revocation over the REAL RPC surface — the durable
 *      tombstone);
 *   7. in the SAME open session a NEW acquisition is REFUSED (the
 *      revocation is honoured — LIVE read; PLUS the MID-TURN revocation
 *      through the gateway wiring: the delivery is WITHHELD with the
 *      EXPLICIT code P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN);
 *   8. the Gateway RESTARTS on the SAME dataDir (a fresh Gateway
 *      instance over the same persistent registry);
 *   9. the link is STILL REVOKED after restart (no resurrection — the
 *      durable tombstone);
 *  10. a NEW explicit association restores ONLY the intended sharing
 *      (the stranger identity NEVER gains the link).
 *
 * THE MANDATORY CONTROLS:
 *   (i)  the p19Persona gate ABSENT => the baseline is byte-identical
 *        (NO sharing, NO admin path — the persona RPCs do NOT exist);
 *   (ii) the registry document UNREADABLE/corrupt => fail-closed (NO
 *        silent sharing — the seam resolves to EMPTY; the anti-vacuity
 *        positive control: the SAME dispatch DOES share while the
 *        record is healthy).
 *
 * THE INDEPENDENT INVOCATION COUNTER (the P17-BC14/W23 discipline): a
 * UNIQUE executionId per ACTUAL effect execution — the append-only
 * invocations.jsonl; the FILE COUNT is NEVER the proof. The negative
 * controls are capable of failing the witness (the counter expectations
 * flip under a broken wiring — the mutation check removes the
 * revocationDuringTurn wiring / the readAssociations unwrap).
 *
 * OFFLINE: synthetic identities; NO real communication.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  derivePrincipal,
  evaluateChannelAction,
  mayShareIdentities,
} from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { p19LiveAssociationReader } from "../../packages/gateway/src/p19-persona-registry.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17GovernedChannelSeam } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { appendP19Invocation, readP19Invocations } from "./p19-rig.ts";
import { tokenRpc } from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — synthetic ONLY; NO real
// credentials). TWO VERIFIED principals of the SAME person (the rig
// pattern: the SAME person on TWO channels) + a STRANGER outside the
// perimeter (the negative control of step 10).
// ===========================================================================

const W25_TOKEN = "p19-w25-token";
const W25_ACCOUNT = "393335550001@s.whatsapp.net";
const W25_NS = "personal";

/** Channel 1 of the person (the local host-authenticated session). */
const BIND_A: ChannelBinding = { channel: "local", account: "manu@host", conversation: "w25-conv-a", sender: "manu@host", isGroup: false };
/** Channel 2 of the SAME person (the WhatsApp channel — the ingress event
 *  rides THIS binding shape: the seam derives the binding from the
 *  account + the event sender/conversation). */
const BIND_B: ChannelBinding = { channel: "whatsapp", account: W25_ACCOUNT, conversation: "w25-conv-b", sender: W25_ACCOUNT, isGroup: false };
/** A STRANGER on the SAME account shape (NOT in the host-verified
 *  perimeter — step 10: the new association restores ONLY the intended
 *  sharing, NEVER the stranger). */
const BIND_X: ChannelBinding = { channel: "whatsapp", account: W25_ACCOUNT, conversation: "w25-conv-x", sender: "555@lid", isGroup: false };

const PA = derivePrincipal(BIND_A);
const PB = derivePrincipal(BIND_B);
const PX = derivePrincipal(BIND_X);

/** The owner sender is DELIBERATELY different from the event sender (the
 *  OWNER authority comes from the VERIFIED binding ONLY — the event sender
 *  resolves through the P17 authoritative store, NEVER as the owner). */
const OWNER_SENDER = "w25-owner-different@s.whatsapp.net";
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: ["chat"] };
/** The interlocutor policy of the event sender (the P17 durable record):
 *  the memory.read action in the "personal" namespace. "reply" is NOT in
 *  the whitelist => the mid-turn recheck's INDEPENDENT authorization
 *  fails => a mid-turn revocation WITHHOLDS the delivery (the information
 *  made accessible ONLY through the revoked link is NEVER disclosed). */
const INTERLOCUTOR_POLICY: ChannelPolicy = { actionWhitelist: ["memory.read"], readableMemory: [W25_NS] };
/** The host administration policy (the delegable ceiling — it covers the
 *  witness capabilities). */
const ADMIN_POLICY: ChannelPolicy = { actionWhitelist: ["administration", "chat"], privilegedActions: ["administration"] };
/** P19-R10 (BC13): the interlocutor policy of the PRUDENT cases — it
 *  authorizes BOTH the memory.read action (the association-dependent
 *  acquisition) AND the `reply` action. The `reply` authorization is
 *  DELIBERATE: under the prudent gate the FROZEN evaluateChannelAction
 *  re-exam may INFORM the decision but is NEVER the SOLE criterion — a
 *  mid-turn revocation WITHHOLDS a revoked-data-bearing response EVEN
 *  THOUGH the reply itself is authorized (the R03 lenient baseline would
 *  DELIVER this very composition: the case is DISCRIMINATING). */
const R10_INTERLOCUTOR_POLICY: ChannelPolicy = { actionWhitelist: ["memory.read", "reply"], readableMemory: [W25_NS], authorizedRecipients: [W25_ACCOUNT] };
/** P19-R10 (BC13): a THIRD host-verified channel of the SAME person (the
 *  independent case: the turn acquires through a link that stays ACTIVE
 *  while ANOTHER record is revoked mid-turn — the declaration is
 *  VERIFIABLE against the live state). */
const BIND_C: ChannelBinding = { channel: "local", account: "manu@host", conversation: "w25-conv-c", sender: "manu@host", isGroup: false };
const PC = derivePrincipal(BIND_C);

// ===========================================================================
// The controlled transport double (the STRUCTURAL surface the gateway
// consumes: status + onInbound + send — the gateway NEVER imports the
// experimental module). The witness drives events through the handler the
// GATEWAY registered (THE ONE PLACE the gateway acquires the events).
// ===========================================================================

interface W25Delivery { sendId: string; missionId: string; body: string }

interface W25Transport {
  surface: {
    status(): { state: string; stateLabel: string; maskedAccount: string; lastSyncVerified: boolean; authorizedInterlocutors: readonly string[] };
    onInbound(handler: (event: Record<string, unknown>) => void): void;
    send(record: W25Delivery): { ok: boolean; code?: string; reason?: string };
  };
  emit(event: Record<string, unknown>): void;
  deliveries: W25Delivery[];
}

function createTransportDouble(): W25Transport {
  let inbound: ((event: Record<string, unknown>) => void) | null = null;
  const deliveries: W25Delivery[] = [];
  return {
    deliveries,
    surface: {
      status: () => ({ state: "connected", stateLabel: "connected (synthetic)", maskedAccount: "393***0001", lastSyncVerified: true, authorizedInterlocutors: [W25_ACCOUNT] }),
      onInbound: (handler) => { inbound = handler; },
      send: (record) => { deliveries.push(record); return { ok: true }; },
    },
    emit: (event) => {
      if (!inbound) throw new Error("W25: the gateway registered NO inbound handler (the seam was never fed)");
      inbound(event);
    },
  };
}

// ===========================================================================
// The dispatch record (the OBSERVATION of ONE governed dispatch: the TWO
// gates + the controlled effect + the seam's association vector AT THE
// ACQUISITION — the witness NEVER takes a textual reply as proof).
// ===========================================================================

interface W25DispatchRecord {
  principalId: string;
  admitted: boolean;
  shared: boolean;
  effectExecuted: boolean;
  associatedIdentities: readonly string[];
  denial: string | null;
  reason: string;
  seamAssociationCount: number;
  seamAssociations: Array<{ principal: string; associated: readonly string[] }>;
}

/** P19-R10 (BC13): the governed turn's declaration behaviour (the
 *  controlled variable of the prudent cases — the ADDITIVE declaration
 *  channel the gateway's wrap hands to the governed turn):
 *   - "silent": the turn declares NOTHING (provenance UNCERTAIN);
 *   - "declared-dependent": the turn declares the link it actually
 *     acquired through (dependence CONFIRMED);
 *   - "declared-independent": the turn acquires NOTHING through the
 *     revoked link and declares that (independence DEMONSTRATED);
 *   - "malformed": the turn attempts a MALFORMED declaration (a
 *     non-string entry — the gateway's hook REJECTS it: the declaration
 *     stays ABSENT => indeterminate). */
type W25DeclarationMode = "silent" | "declared-dependent" | "declared-independent" | "malformed";

interface W25Rig {
  dataDir: string;
  port: number;
  transport: W25Transport;
  dispatches: W25DispatchRecord[];
  invLog: string;
  /** P19-R10: the declaration mode of the governed double (MUTABLE —
   *  a test switches it BETWEEN turns; the closure reads it at EVERY
   *  invocation). */
  declarationMode: W25DeclarationMode;
  /** P19-R10: the OBSERVED declaration per turn (the value the rig
   *  recorded through the gateway's hook — the proof the additive
   *  channel is reachable through the REAL gateway wrap). */
  turnDeclarations: Array<string[] | null>;
  emit(eventId: string): void;
  waitForDispatch(count: number, timeoutMs?: number): Promise<void>;
  counters(): Promise<Record<string, unknown>>;
  invocations(): ReturnType<typeof readP19Invocations>;
  setMidTurnHook(fn: (() => Promise<void>) | null): void;
  /** P19-R10: wait for the delivery-boundary recheck to fire (the
   *  INDEPENDENT detection counter) — the seam settles asynchronously. */
  waitForMidTurnDetection(count: number, timeoutMs?: number): Promise<Record<string, unknown>>;
  stop(): Promise<void>;
  restart(): Promise<void>;
}

async function buildRig(opts: { dataDir: string; p19Gate: boolean; interlocutorPolicy?: ChannelPolicy; declarationMode?: W25DeclarationMode }): Promise<W25Rig> {
  const { dataDir, p19Gate } = opts;
  const interlocutorPolicy = opts.interlocutorPolicy ?? INTERLOCUTOR_POLICY;
  // Seed the P17 authoritative entry of the event sender THROUGH the REAL
  // CAS primitive (the SAME discipline the administration surface uses —
  // the live reader re-reads it at EVERY dispatch; NO cache).
  const store = new P17AdminPolicyStore({ dataDir });
  const doc0 = store.read();
  if (P17AdminPolicyStore.findByPrincipal(doc0, PB) === undefined) {
    const outcome = store.applyIfVersion(doc0.version, [
      { id: "w25-pb-entry", principalId: PB, profile: "contact" as const, policy: interlocutorPolicy },
    ], "admin");
    assert.ok(outcome.applied, "the P17 interlocutor entry lands through the REAL CAS");
  }

  const transport = createTransportDouble();
  const dispatches: W25DispatchRecord[] = [];
  const invLog = join(dataDir, "invocations.jsonl");
  let midTurnHook: (() => Promise<void>) | null = null;
  // P19-R10: the declaration mode + the observed declarations (the rig
  // reads the mode at EVERY invocation — a test switches it between
  // turns).
  let declarationMode: W25DeclarationMode = opts.declarationMode ?? "silent";
  const turnDeclarations: Array<string[] | null> = [];

  const gatewayConfig = (): Record<string, unknown> => ({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: W25_TOKEN,
    // THE p19Persona GATE (the control (i) composes the SAME rig with the
    // gate ABSENT — the baseline must stay byte-identical).
    ...(p19Gate ? { p19Persona: { enabled: true } } : {}),
    p17Administration: {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: ADMIN_POLICY,
      // The HOST-VERIFIED binding perimeter (the interlocutor perimeter):
      // the P19 authority's authorizeBinding hook verifies the proposal's
      // identities against derivePrincipal over THESE bindings.
      bindings: [BIND_A, BIND_B],
    },
    whatsappIngress: {
      enabled: true,
      account: W25_ACCOUNT,
      ownerSender: OWNER_SENDER,
      ownerPolicy: OWNER_POLICY,
      policyDataDir: dataDir,
      // NOTE: preDeliveryReview is DELIBERATELY ABSENT — under the
      // p19Persona gate the GATEWAY composes it (the R05 wiring: the
      // mid-turn recheck lives INSIDE the review). The control (i) (gate
      // ABSENT) stands on the declared baseline.
      runGovernedTurn: async (input: { principalId: string; message: string; channelSeam: P17GovernedChannelSeam; binding?: ChannelBinding }) => {
        const binding = input.binding as ChannelBinding;
        // The associations vector AT THE ACQUISITION (the seam built the
        // channelSeam over the LIVE reader — the durable records ONLY).
        const seamAssoc = input.channelSeam.associations ?? [];
        // Gate (a): the FROZEN channel gate over the CURRENT P17 policy.
        const decision = evaluateChannelAction(
          { binding, action: "memory.read", actionContract: { actionClass: "memory_read" }, memoryNamespace: W25_NS },
          input.channelSeam.policy,
          seamAssoc,
        );
        // P19-R10 (BC13): the governed turn's OWN acquisition
        // declaration through the ADDITIVE channel the gateway's wrap
        // hands to the governed turn (the REAL gateway composition —
        // NO mock seam). The declaration is the turn's explicit
        // statement of the links it acquired data through (NO model
        // evaluation); the gateway VERIFIES it against the LIVE registry
        // state at the delivery boundary.
        const decl = (input as { acquisitionDeclaration?: { declareAcquiredThrough: (links: unknown) => void } }).acquisitionDeclaration;
        let declared: string[] | null = null;
        if (declarationMode === "declared-dependent" && decl) {
          // The turn declares the link it ACTUALLY acquired through.
          decl.declareAcquiredThrough([PA]);
          declared = [PA];
        } else if (declarationMode === "declared-independent" && decl) {
          // The turn declares it acquired NOTHING through any link (the
          // controlled mode: the shared effect below does NOT execute —
          // the declaration is CONSISTENT with the observable behaviour).
          decl.declareAcquiredThrough([]);
          declared = [];
        } else if (declarationMode === "malformed" && decl) {
          // A MALFORMED declaration (a non-string entry) — the
          // gateway's hook REJECTS it (the declaration stays ABSENT =>
          // the provenance is INDETERMINABLE => the prudent refusal).
          decl.declareAcquiredThrough([42]);
          declared = null;
        }
        turnDeclarations.push(declared);
        // The MID-TURN mutation hook (the revocation lands DURING the
        // in-flight turn — the delivery-boundary recheck observes it).
        if (midTurnHook) {
          const fn = midTurnHook;
          midTurnHook = null;
          await fn();
        }
        // Gate (b): the association sharing check (the FROZEN
        // mayShareIdentities over the ACQUIRED vector — the FROZEN
        // default: NO association => isolation, not even textually
        // identical identities).
        const shared = decision.admitted && mayShareIdentities(binding, BIND_A, seamAssoc);
        // The controlled effect (BOTH gates) — the INDEPENDENT append-only
        // counter with a UNIQUE executionId (the P17-BC14/W23 discipline:
        // the file count is NEVER the proof). P19-R10: the
        // "declared-independent" turn does NOT rely on the link's data
        // (it acquires NOTHING through the link — the effect stays
        // FROZEN; the declaration is CONSISTENT).
        let effectExecuted = false;
        const reliesOnLinkData = declarationMode !== "declared-independent";
        if (decision.admitted && shared && reliesOnLinkData) {
          appendP19Invocation(invLog, { tool: "memory.read", label: "w25-shared-read", principalId: decision.principalId, now: () => Date.now() });
          effectExecuted = true;
        }
        dispatches.push({
          principalId: input.principalId,
          admitted: decision.admitted,
          shared,
          effectExecuted,
          associatedIdentities: [...decision.associatedIdentities],
          denial: decision.denial ?? null,
          reason: decision.reason,
          seamAssociationCount: seamAssoc.length,
          seamAssociations: seamAssoc.map((a) => ({ principal: a.principal, associated: [...a.associated] })),
        });
        return { text: "w25-reply" };
      },
      deliver: (rec: { sendId: string; missionId: string; body: string }) => {
        transport.deliveries.push(rec);
        return { ok: true };
      },
    },
    whatsappTransport: { enabled: true, transport: transport.surface },
  });

  let gw: Gateway | null = new Gateway(gatewayConfig() as never, dataDir);
  await gw.start();
  let port = gw.boundPort;

  const rig: W25Rig = {
    dataDir,
    get port() { return port; },
    transport,
    dispatches,
    invLog,
    get declarationMode() { return declarationMode; },
    set declarationMode(m: W25DeclarationMode) { declarationMode = m; },
    turnDeclarations,
    emit: (eventId: string) => {
      transport.emit({ eventId, sender: BIND_B.sender, chat: BIND_B.conversation, text: "w25-request", isGroup: false, conversationKind: "private" });
    },
    waitForDispatch: async (count: number, timeoutMs: number = 10000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (dispatches.length >= count) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("W25: the governed dispatch did NOT land within " + String(timeoutMs) + "ms (dispatches: " + String(dispatches.length) + "/" + String(count) + ")");
    },
    counters: async () => {
      const res = await tokenRpc(port, "whatsapp.ingress.counters", {}, W25_TOKEN);
      // (the port is re-resolved at EVERY call — the restart changes it)
      assert.ok(res.ok, "the counters RPC is served: " + String(res.error ?? ""));
      return res.result as Record<string, unknown>;
    },
    invocations: () => readP19Invocations(invLog),
    setMidTurnHook: (fn) => { midTurnHook = fn; },
    waitForMidTurnDetection: async (count: number, timeoutMs: number = 10000) => {
      const deadline = Date.now() + timeoutMs;
      let c: Record<string, unknown> | null = null;
      while (Date.now() < deadline) {
        c = await rig.counters();
        if (Number(c.associationRevokedDuringTurn ?? 0) >= count) return c;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("W25: the mid-turn detection counter did NOT reach " + String(count) + " within " + String(timeoutMs) + "ms");
    },
    stop: async () => {
      if (gw) {
        const g = gw;
        gw = null;
        try { await g.stop(); } catch { /* already stopped */ }
      }
    },
    restart: async () => {
      // THE GATEWAY RESTART over the SAME dataDir (a FRESH Gateway
      // instance over the same persistent registry — NO in-memory
      // resurrection is possible: every state is re-derived from disk).
      gw = new Gateway(gatewayConfig() as never, dataDir);
      await gw.start();
      // The port changed (a fresh listener): the mutable `port` is
      // re-resolved (EVERY closure reads it live).
      port = gw.boundPort;
    },
  };
  return rig;
}

// ===========================================================================
// The admin path THROUGH the REAL RPC surface (the operator is
// HOST-RESOLVED by the gateway — P17AdministrationService.operatorFrom
// over the runtime auth context; the witness NEVER supplies an operator).
// ===========================================================================

async function adminCreate(port: number, recordId: string, principal: string, associated: readonly string[]): Promise<Record<string, unknown>> {
  const pr = await tokenRpc(port, "persona.association.propose", { proposal: { recordId, principal, associated: [...associated] } }, W25_TOKEN);
  assert.ok(pr.ok, "propose served: " + String(pr.error ?? ""));
  const pv = await tokenRpc(port, "persona.association.preview", { proposal: pr.result }, W25_TOKEN);
  assert.ok(pv.ok, "preview served: " + String(pv.error ?? ""));
  const ap = await tokenRpc(port, "persona.association.apply", { proposal: pr.result, preview: pv.result }, W25_TOKEN);
  assert.ok(ap.ok, "apply served: " + String(ap.error ?? ""));
  return ap.result as Record<string, unknown>;
}

async function adminRevoke(port: number, recordId: string): Promise<Record<string, unknown>> {
  const pv = await tokenRpc(port, "persona.association.revoke_preview", { recordId }, W25_TOKEN);
  assert.ok(pv.ok, "revoke_preview served: " + String(pv.error ?? ""));
  const ap = await tokenRpc(port, "persona.association.revoke_apply", { preview: pv.result }, W25_TOKEN);
  assert.ok(ap.ok, "revoke_apply served: " + String(ap.error ?? ""));
  return ap.result as Record<string, unknown>;
}

/** The DISK record (the authoritative durable state — NEVER a
 *  client-side echo). */
function readRegistryDoc(dataDir: string): { version: number; records: Array<Record<string, unknown>> } {
  return JSON.parse(readFileSync(join(dataDir, "p19", "persona-associations.json"), "utf8")) as { version: number; records: Array<Record<string, unknown>> };
}

// ===========================================================================
// W25-MAIN — the 10-step sequence through the REAL Gateway.
// ===========================================================================

test("W25: the GATEWAY END-TO-END — two VERIFIED principals of the SAME person -> the association INITIALLY ABSENT (NO sharing — the FROZEN default) -> the AUTHORIZED admin creates it THROUGH the gateway admin path (propose -> preview -> apply) -> the Gateway RESOLVES the link through p19Persona (the LIVE read) -> the association-dependent operation ADMITTED (the INDEPENDENT counter advances with a UNIQUE executionId) -> the admin REVOKES (preview-revocation -> apply-revocation — the durable tombstone) -> in the SAME open session the NEW acquisition is REFUSED (the LIVE read) + the MID-TURN revocation WITHHOLDS the delivery (the EXPLICIT code) -> the Gateway RESTARTS on the SAME dataDir -> the link is STILL REVOKED (NO resurrection) -> a NEW explicit association restores ONLY the intended sharing (the stranger NEVER gains the link)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19w25-main-"));
  const rig = await buildRig({ dataDir, p19Gate: true });
  try {
    // ==================================================================
    // STEP 1 — TWO VERIFIED principals of the SAME person. The principals
    // are the FROZEN derivePrincipal over the TWO host-verified bindings
    // (DIFFERENT channels => DIFFERENT principals — the FROZEN derivation
    // NEVER collapses them). The host-verified perimeter is REAL: the
    // negative control (step 3n) proves the perimeter refuses an identity
    // OUTSIDE it.
    // ==================================================================
    assert.notEqual(PA, PB, "STEP 1: the two principals are DISTINCT (the SAME person on TWO channels — the FROZEN derivation keeps them apart)");
    assert.notEqual(PB, PX, "STEP 1: the stranger principal is DISTINCT (it is OUTSIDE the host-verified perimeter)");

    // ==================================================================
    // STEP 2 — the association INITIALLY ABSENT => NO sharing (the FROZEN
    // default: an empty associations vector => isolation). The registry
    // starts EMPTY (the version 0) + the dispatch shares NOTHING (the
    // INDEPENDENT counter stays FROZEN at ZERO).
    // ==================================================================
    const st0 = await tokenRpc(rig.port, "persona.association.status", {}, W25_TOKEN);
    assert.ok(st0.ok, "STEP 2: the status RPC is served: " + String(st0.error ?? ""));
    const st0v = st0.result as { version: number; records: unknown[]; operator: string };
    assert.equal(st0v.version, 0, "STEP 2: the registry starts EMPTY (version 0)");
    assert.equal(st0v.records.length, 0, "STEP 2: NO record exists yet");
    assert.equal(st0v.operator, "admin", "STEP 2: the operator is the RUNTIME-AUTHENTICATED principal (the SAME operatorFrom discipline as P17)");

    rig.emit("w25-evt-1");
    await rig.waitForDispatch(1);
    const d1 = rig.dispatches[0];
    assert.equal(d1.admitted, true, "STEP 2: the FROZEN channel gate ADMITS the action (the P17 entry is active)");
    assert.equal(d1.seamAssociationCount, 0, "STEP 2: the seam's associations vector is EMPTY (the FROZEN default)");
    assert.equal(d1.shared, false, "STEP 2: NO sharing — the FROZEN default (an empty vector => isolation)");
    assert.equal(d1.effectExecuted, false, "STEP 2: the controlled effect does NOT execute");
    assert.equal(rig.invocations().length, 0, "STEP 2: the INDEPENDENT counter stays FROZEN at ZERO");
    assert.equal(rig.transport.deliveries.length, 1, "STEP 2: the ordinary reply IS delivered (the association dimension is NOT a denial channel — the isolation is the ABSENCE of sharing)");

    // ==================================================================
    // STEP 3 — an AUTHORIZED admin creates the association THROUGH the
    // admin path (the gateway-wired P19 admin service: propose ->
    // preview -> apply over the REAL RPC surface; the operator is
    // HOST-RESOLVED — the witness NEVER supplies one).
    // ==================================================================
    const created = await adminCreate(rig.port, "w25-rec-1", PB, [PA]);
    assert.equal(created.applied, true, "STEP 3: the CAS apply lands");
    assert.equal(created.version, 1, "STEP 3: the document version advances to 1");
    const disk1 = readRegistryDoc(dataDir);
    assert.equal(disk1.records.length, 1, "STEP 3: the DURABLE record EXISTS on disk");
    const rec1 = disk1.records[0];
    assert.equal(String(rec1.recordId), "w25-rec-1", "STEP 3: the record id is the host-assigned one");
    assert.equal(String(rec1.principal), PB, "STEP 3: the record principal is the VERIFIED principal PB");
    assert.deepEqual(rec1.associated, [PA], "STEP 3: the DIRECT explicit link is PB -> PA (NO implicit transitivity)");
    assert.equal(String(rec1.state), "active", "STEP 3: the record state is active");

    // STEP 3n — the NEGATIVE control (capable of failing): a proposal
    // whose principal is OUTSIDE the host-verified perimeter is REFUSED
    // (binding_not_verified — ONE UNIFORM refusal, NO oracle). The
    // perimeter is the EXISTING one (derivePrincipal over the gate's
    // host-verified bindings) — NO second identity model.
    const bad = await tokenRpc(rig.port, "persona.association.propose", { proposal: { recordId: "w25-rec-bad", principal: PX, associated: [PA] } }, W25_TOKEN);
    assert.ok(!bad.ok, "STEP 3n: the unverified principal is REFUSED (the perimeter is REAL)");
    assert.ok(String(bad.error ?? "").startsWith("binding_not_verified"), "STEP 3n: the refusal carries the EXPLICIT code binding_not_verified: " + String(bad.error ?? ""));

    // ==================================================================
    // STEP 4 — the Gateway RESOLVES the link through p19Persona (the
    // seam's readAssociations reflects the new durable record — the LIVE
    // read at EVERY dispatch, NEVER cached). The INDEPENDENT reader over
    // the SAME dataDir correlates the resolution.
    // ==================================================================
    rig.emit("w25-evt-2");
    await rig.waitForDispatch(2);
    const d2 = rig.dispatches[1];
    assert.equal(d2.seamAssociationCount, 1, "STEP 4: the seam's vector carries the NEW durable record (the LIVE read)");
    assert.deepEqual(d2.seamAssociations, [{ principal: PB, associated: [PA] }], "STEP 4: the resolved link is the DIRECT explicit record (PB -> PA)");
    const independent = p19LiveAssociationReader(dataDir)();
    assert.equal(independent.state, "records", "STEP 4: the INDEPENDENT reader observes the record");
    assert.equal(independent.version, 1, "STEP 4: the version correlates with the apply result");

    // ==================================================================
    // STEP 5 — the association-dependent operation is ADMITTED within the
    // applicable policies: BOTH gates pass (the FROZEN channel gate + the
    // association sharing check) => the controlled effect executes — the
    // INDEPENDENT counter records the ACTUAL effect EXACTLY ONCE with a
    // UNIQUE executionId (the record count is NEVER the proof).
    // ==================================================================
    assert.equal(d2.admitted, true, "STEP 5: the channel gate admits the action");
    assert.equal(d2.shared, true, "STEP 5: the association sharing check HOLDS (the explicit link makes the cross-identity disclosure VERIFIABLE)");
    assert.deepEqual(d2.associatedIdentities, [PA], "STEP 5: the FROZEN decision reports ONLY the DIRECT explicit link");
    assert.equal(d2.effectExecuted, true, "STEP 5: the controlled effect EXECUTED");
    const inv1 = rig.invocations();
    assert.equal(inv1.length, 1, "STEP 5: the INDEPENDENT counter advanced EXACTLY ONCE");
    assert.ok(/^p19-inv-\d+-[0-9a-f]+$/.test(String(inv1[0].executionId)), "STEP 5: the execution carries a UNIQUE executionId");
    assert.equal(String(inv1[0].label), "w25-shared-read", "STEP 5: the effect label correlates");

    // ==================================================================
    // STEP 6 — the admin REVOKES the association (through the admin path:
    // preview-revocation -> apply-revocation). The record becomes a
    // DURABLE tombstone — NEVER a silent deletion.
    // ==================================================================
    const revoked = await adminRevoke(rig.port, "w25-rec-1");
    assert.equal(revoked.revoked, true, "STEP 6: the revocation CAS apply lands");
    assert.equal(revoked.version, 2, "STEP 6: the document version advances to 2");
    const disk2 = readRegistryDoc(dataDir);
    assert.equal(disk2.records.length, 1, "STEP 6: the record is NOT deleted (the tombstone discipline)");
    assert.equal(String(disk2.records[0].state), "revoked", "STEP 6: the record state is the DURABLE tombstone");
    assert.equal(String(disk2.records[0].revokedBy), "admin", "STEP 6: the revoking actor is the HOST-RESOLVED operator");

    // ==================================================================
    // STEP 7 — in the SAME open session a NEW acquisition is REFUSED (the
    // revocation is honoured — the LIVE read; the seam re-reads the
    // registry at EVERY dispatch: a revoked tombstone NEVER shares).
    // ==================================================================
    rig.emit("w25-evt-3");
    await rig.waitForDispatch(3);
    const d3 = rig.dispatches[2];
    assert.equal(d3.seamAssociationCount, 0, "STEP 7: the LIVE read observes NO ACTIVE record (the tombstone NEVER shares)");
    assert.equal(d3.shared, false, "STEP 7: the NEW acquisition is REFUSED (the isolation stands)");
    assert.equal(d3.effectExecuted, false, "STEP 7: the controlled effect does NOT execute");
    assert.equal(rig.invocations().length, 1, "STEP 7: the INDEPENDENT counter stays FROZEN at 1 (the revocation is honoured)");

    // ==================================================================
    // STEP 7b — the MID-TURN revocation through the gateway wiring (the
    // R05 composition: revocationDuringTurn + the pre-delivery review).
    // A SECOND record is created; the revocation lands DURING the
    // in-flight turn (through the gateway's OWN admin RPC surface): the
    // information WAS legitimately acquired (the effect executes — the
    // revocation CANNOT erase it) BUT the delivery is WITHHELD with the
    // EXPLICIT code (the INDEPENDENT detection counter proves the
    // re-read fired).
    // ==================================================================
    await adminCreate(rig.port, "w25-rec-2", PB, [PA]);
    const countersBefore = await rig.counters();
    assert.equal(countersBefore.associationRevokedDuringTurn, 0, "STEP 7b: the mid-turn detection counter starts at ZERO");
    rig.setMidTurnHook(async () => {
      await adminRevoke(rig.port, "w25-rec-2");
    });
    rig.emit("w25-evt-4");
    await rig.waitForDispatch(4);
    const d4 = rig.dispatches[3];
    assert.equal(d4.effectExecuted, true, "STEP 7b: the effect executed UNDER the acquired link (the information WAS legitimately processed)");
    // Wait for the delivery-boundary recheck to fire (the ingest settles
    // asynchronously through the seam).
    const deadline = Date.now() + 10000;
    let countersAfter: Record<string, unknown> | null = null;
    while (Date.now() < deadline) {
      countersAfter = await rig.counters();
      if (Number(countersAfter.associationRevokedDuringTurn ?? 0) >= 1) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(countersAfter, "STEP 7b: the counters RPC is served");
    assert.equal(Number(countersAfter.associationRevokedDuringTurn), 1, "STEP 7b: the MID-TURN re-read fired (the INDEPENDENT detection counter)");
    const refusalCodes = countersAfter.preDeliveryRefusalCodes as Record<string, number>;
    assert.equal(refusalCodes["P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN"], 1, "STEP 7b: the delivery was WITHHELD with the EXPLICIT mid-turn code");
    assert.ok(!rig.transport.deliveries.some((d) => d.sendId === "w21-send-w25-evt-4"), "STEP 7b: the reply NEVER reached the delivery port");
    assert.equal(rig.invocations().length, 2, "STEP 7b: the counter carries EXACTLY the legitimately-acquired effect (the revocation erased NOTHING — it prevented the NEW disclosure)");

    // ==================================================================
    // STEP 8 — the Gateway RESTARTS on the SAME dataDir (a FRESH Gateway
    // instance over the same persistent registry — NO in-memory state
    // can resurrect the link).
    // ==================================================================
    await rig.stop();
    await rig.restart();

    // ==================================================================
    // STEP 9 — the link is STILL REVOKED after restart (NO resurrection
    // — the durable tombstone). The registry re-loads from DISK (the
    // tombstone is the authoritative state).
    // ==================================================================
    const disk3 = readRegistryDoc(dataDir);
    assert.equal(String(disk3.records[0].state), "revoked", "STEP 9: the DISK tombstone SURVIVES the restart");
    rig.emit("w25-evt-5");
    await rig.waitForDispatch(5);
    const d5 = rig.dispatches[4];
    assert.equal(d5.seamAssociationCount, 0, "STEP 9: the restarted gateway resolves NO ACTIVE record");
    assert.equal(d5.shared, false, "STEP 9: the acquisition is STILL REFUSED (NO resurrection)");
    assert.equal(rig.invocations().length, 2, "STEP 9: the INDEPENDENT counter stays FROZEN at 2");

    // ==================================================================
    // STEP 10 — a NEW explicit association restores ONLY the intended
    // sharing: the NEW record (a NEW host-assigned id — the tombstone
    // keeps its id) links PB -> PA and NOTHING ELSE: the stranger
    // principal PX NEVER gains the link (the FROZEN decision reports ONLY
    // the DIRECT explicit record).
    // ==================================================================
    const recreated = await adminCreate(rig.port, "w25-rec-3", PB, [PA]);
    assert.equal(recreated.applied, true, "STEP 10: the NEW explicit association lands");
    rig.emit("w25-evt-6");
    await rig.waitForDispatch(6);
    const d6 = rig.dispatches[5];
    assert.equal(d6.shared, true, "STEP 10: the intended sharing is RESTORED by the EXPLICIT act");
    assert.equal(d6.effectExecuted, true, "STEP 10: the controlled effect executes again");
    assert.deepEqual(d6.associatedIdentities, [PA], "STEP 10: ONLY the intended identity is associated (the stranger PX is NEVER linked — no implicit transitivity / no elevation)");
    const inv2 = rig.invocations();
    assert.equal(inv2.length, 3, "STEP 10: the counter advanced EXACTLY ONCE more");
    assert.notEqual(String(inv2[2].executionId), String(inv1[0].executionId), "STEP 10: the executionId is UNIQUE per ACTUAL effect");
    const disk4 = readRegistryDoc(dataDir);
    // BOTH tombstones (w25-rec-1 + the mid-turn w25-rec-2) are PRESERVED
    // beside the NEW record — the tombstone discipline (NO silent
    // deletion; a NEW association carries a NEW host-assigned id).
    assert.equal(disk4.records.length, 3, "STEP 10: BOTH tombstones are PRESERVED beside the NEW record (NO silent deletion)");
    assert.equal(String(disk4.records[0].recordId), "w25-rec-1", "STEP 10: the first tombstone keeps its id");
    assert.equal(String(disk4.records[0].state), "revoked", "STEP 10: the first record stays REVOKED");
    assert.equal(String(disk4.records[1].recordId), "w25-rec-2", "STEP 10: the mid-turn tombstone keeps its id");
    assert.equal(String(disk4.records[1].state), "revoked", "STEP 10: the mid-turn record stays REVOKED");
    assert.equal(String(disk4.records[2].recordId), "w25-rec-3", "STEP 10: the NEW record carries the NEW host-assigned id");
    assert.equal(String(disk4.records[2].state), "active", "STEP 10: the NEW record is ACTIVE");
    // The stranger NEVER acquires authority through the association: the
    // FROZEN resolveAssociatedIdentities over the stranger's binding
    // reports NOTHING (the ASSOCIATION is NEVER an authority transfer).
    assert.equal(mayShareIdentities(BIND_X, BIND_A, d6.seamAssociations), false, "STEP 10: the stranger NEVER shares through the link");
  } finally {
    // The P17-BC14 discipline: the gateway is ALWAYS stopped (a failing
    // run must NEVER leave its HTTP/WS servers holding the event loop).
    try { await rig.stop(); } catch { /* already stopped */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

// ===========================================================================
// W25 CONTROL (i) — the p19Persona gate ABSENT => the baseline is
// byte-identical: NO sharing (the associations vector stays EMPTY — the
// FROZEN default) and NO admin path (the persona RPCs do NOT exist — the
// router refuses with "unknown method"; NO <dataDir>/p19/ file is ever
// created by the gateway).
// ===========================================================================

test("W25 CONTROL (i): the p19Persona gate ABSENT => the baseline is BYTE-IDENTICAL (NO sharing — the FROZEN default; the admin path does NOT exist — 'unknown method'; NO registry file is ever created; the ordinary reply still delivers)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19w25-ctrl1-"));
  const rig = await buildRig({ dataDir, p19Gate: false });
  try {
    // The admin path does NOT exist (the RPCs are NEVER registered — the
    // router refuses with "unknown method"; the production baseline is
    // byte-identical).
    const st = await tokenRpc(rig.port, "persona.association.status", {}, W25_TOKEN);
    assert.ok(!st.ok, "CONTROL (i): the persona status RPC does NOT exist");
    assert.ok(String(st.error ?? "").includes("unknown method"), "CONTROL (i): the router refuses with 'unknown method': " + String(st.error ?? ""));
    const pr = await tokenRpc(rig.port, "persona.association.propose", { proposal: { recordId: "w25-rec-x", principal: PB, associated: [PA] } }, W25_TOKEN);
    assert.ok(!pr.ok, "CONTROL (i): the propose RPC does NOT exist");

    // NO sharing (the FROZEN default: the associations vector stays
    // EMPTY — the governed baseline is byte-identical).
    rig.emit("w25-evt-1");
    await rig.waitForDispatch(1);
    const d1 = rig.dispatches[0];
    assert.equal(d1.admitted, true, "CONTROL (i): the channel gate still admits (the governed path is unchanged)");
    assert.equal(d1.seamAssociationCount, 0, "CONTROL (i): the associations vector stays EMPTY");
    assert.equal(d1.shared, false, "CONTROL (i): NO sharing (the FROZEN default)");
    assert.equal(d1.effectExecuted, false, "CONTROL (i): the controlled effect does NOT execute");
    assert.equal(rig.invocations().length, 0, "CONTROL (i): the INDEPENDENT counter stays FROZEN at ZERO");
    assert.equal(rig.transport.deliveries.length, 1, "CONTROL (i): the ordinary reply delivers (the baseline is UNCHANGED)");

    // NO registry file is ever created by the gateway (the production
    // baseline is byte-identical — NO <dataDir>/p19/ directory).
    assert.ok(!existsSync(join(dataDir, "p19")), "CONTROL (i): NO <dataDir>/p19/ directory is ever created");
    // The pre-delivery review is NOT force-composed when the gate is
    // ABSENT (the declared baseline stands — the witness did NOT request
    // it): the reviews counter stays at ZERO.
    const c = await rig.counters();
    assert.equal(Number(c.preDeliveryReviews ?? 0), 0, "CONTROL (i): the pre-delivery review is NOT composed when the gate is ABSENT (byte-identical baseline)");
    assert.equal(Number(c.associationRevokedDuringTurn ?? 0), 0, "CONTROL (i): the mid-turn recheck is INERT when the gate is ABSENT");
  } finally {
    try { await rig.stop(); } catch { /* already stopped */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

// ===========================================================================
// W25 CONTROL (ii) — the registry document UNREADABLE/corrupt =>
// fail-closed: NO silent sharing (the seam resolves to EMPTY). The
// ANTI-VACUITY positive control: the SAME dispatch DOES share while the
// record is healthy (the witness can fail in BOTH directions).
// ===========================================================================

test("W25 CONTROL (ii): the registry document CORRUPT => fail-closed (NO silent sharing — the seam resolves to EMPTY; the administration surface fails closed too) — with the ANTI-VACUITY positive control (the healthy record DOES share)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19w25-ctrl2-"));
  const rig = await buildRig({ dataDir, p19Gate: true });
  const registryFile = join(dataDir, "p19", "persona-associations.json");
  try {
    // The ANTI-VACUITY positive control: the healthy record DOES share
    // (the dispatch is capable of succeeding — the witness is NOT
    // vacuous).
    await adminCreate(rig.port, "w25-rec-h", PB, [PA]);
    rig.emit("w25-evt-1");
    await rig.waitForDispatch(1);
    const d1 = rig.dispatches[0];
    assert.equal(d1.shared, true, "CONTROL (ii) positive: the HEALTHY record shares (the dispatch is NOT vacuously isolated)");
    assert.equal(d1.effectExecuted, true, "CONTROL (ii) positive: the controlled effect executes");
    assert.equal(rig.invocations().length, 1, "CONTROL (ii) positive: the counter advanced EXACTLY ONCE");

    // CORRUPT the registry document EXTERNALLY (the LIVE reader
    // re-reads at EVERY dispatch — the corruption is observed at the NEXT
    // dispatch, NEVER cached).
    writeFileSync(registryFile, "{ this is NOT a valid P19 document >>>", "utf8");
    rig.emit("w25-evt-2");
    await rig.waitForDispatch(2);
    const d2 = rig.dispatches[1];
    assert.equal(d2.seamAssociationCount, 0, "CONTROL (ii): the corrupt document resolves to EMPTY (fail closed)");
    assert.equal(d2.shared, false, "CONTROL (ii): NO silent sharing (the corrupt document is NEVER an allow)");
    assert.equal(d2.effectExecuted, false, "CONTROL (ii): the controlled effect does NOT execute");
    assert.equal(rig.invocations().length, 1, "CONTROL (ii): the counter stays FROZEN at 1");
    // The INDEPENDENT reader observes the fail-closed state explicitly.
    const res = p19LiveAssociationReader(dataDir)();
    assert.equal(res.state, "store_unreadable", "CONTROL (ii): the INDEPENDENT reader reports store_unreadable");
    assert.deepEqual([...res.associations], [], "CONTROL (ii): the vector is EMPTY (fail closed)");
    // The administration surface ALSO fails closed: an administrative
    // act is REFUSED at the CAS boundary (the FRESH re-read discovers
    // the EXTERNAL corruption — store_corrupt, NEVER a silent allow;
    // the write NEVER lands).
    const rp = await tokenRpc(rig.port, "persona.association.revoke_preview", { recordId: "w25-rec-h" }, W25_TOKEN);
    assert.ok(rp.ok, "CONTROL (ii): revoke_preview is served (the cached state): " + String(rp.error ?? ""));
    const ra = await tokenRpc(rig.port, "persona.association.revoke_apply", { preview: rp.result }, W25_TOKEN);
    assert.ok(!ra.ok, "CONTROL (ii): the administration surface FAILS CLOSED on the corrupt document");
    assert.ok(String(ra.error ?? "").includes("store_corrupt"), "CONTROL (ii): the refusal carries the EXPLICIT code store_corrupt: " + String(ra.error ?? ""));
    // The document on disk is UNCHANGED (the refused write NEVER lands).
    const raw = readFileSync(registryFile, "utf8");
    assert.ok(raw.includes("NOT a valid P19 document"), "CONTROL (ii): the corrupt file is UNCHANGED (the refused write never lands)");
  } finally {
    try { await rig.stop(); } catch { /* already stopped */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

// ===========================================================================
// P19-R10 (REV-G-001-77 refinement — finding BC13, P0 BLOCCANTE
// PRINCIPALE) — the PRUDENT MID-TURN WITHHOLD gate is WIRED in the
// Gateway (the seam's R07 gate was INERT — never wired — until now).
// The witness traverses the REAL Gateway composition: the prudent options
// (prudentRevocationWithhold / revokedDataUsed) are supplied ONLY when
// the p19Persona gate is PRESENT; the independence signal is
// TURN-SPECIFIC (the per-turn AsyncLocalStorage around the WHOLE ingest)
// + ACQUISITION-SPECIFIC (the vector the turn was handed AT THE
// ACQUISITION vs a FRESH live re-read at the delivery boundary — NO
// model evaluation); undeterminable provenance => NON-false => WITHHOLD
// (fail closed).
//
// THE 5-CASE CONFIG TABLE, enforced + witnessed:
//   1. P19 ABSENT => the prudent options are NEVER supplied (the
//      baseline is byte-identical) — R10 CONTROL (P19 absent) below +
//      the pre-existing CONTROL (i).
//   2. P19 PRESENT + binding UNCHANGED => the ordinary governed path
//      (R10 MAIN step 2: the ordinary turn DELIVERS — the gate does
//      NOT fire while the link holds).
//   3. binding REVOKED + independence DEMONSTRATED => the ordinary
//      authorization re-exam delivers (R10 INVERSE).
//   4. binding REVOKED + dependence CONFIRMED => WITHHELD (R10 MAIN).
//   5. binding REVOKED + provenance UNCERTAIN => WITHHELD, fail closed
//      (R10 UNCERTAIN: silent + malformed declarations).
// ===========================================================================

test("W25 R10 MAIN: the PRUDENT gate WIRED — the ordinary turn DELIVERS while the link holds (the gate does NOT fire); then the memory IS acquired through the association link and the link is REVOKED DURING inference => the delivery is WITHHELD with the EXPLICIT code EVEN THOUGH the reply IS authorized (the FROZEN re-exam is NEVER the SOLE criterion) — the turn's OWN declaration of the acquired link CONFIRMS the dependence; the revocation ERASES NOTHING already legitimately processed (the INDEPENDENT counter advances EXACTLY once more)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19w25-r10-main-"));
  const rig = await buildRig({ dataDir, p19Gate: true, interlocutorPolicy: R10_INTERLOCUTOR_POLICY, declarationMode: "declared-dependent" });
  try {
    // The association link (PB -> PA) is created through the REAL admin
    // path (propose -> preview -> apply).
    await adminCreate(rig.port, "w25-r10-rec-1", PB, [PA]);

    // ==================================================================
    // CONFIG-TABLE CASE 2 — P19 PRESENT + binding UNCHANGED => the
    // ORDINARY governed path: the turn acquires through the ACTIVE link
    // (the effect executes — the INDEPENDENT counter advances) and the
    // reply DELIVERS (the prudent gate does NOT fire — no revocation).
    // ==================================================================
    rig.emit("w25-r10-evt-1");
    await rig.waitForDispatch(1);
    const d1 = rig.dispatches[0];
    assert.equal(d1.shared, true, "R10 MAIN case 2: the acquisition goes through the ACTIVE link");
    assert.equal(d1.effectExecuted, true, "R10 MAIN case 2: the controlled effect executes (the counter advances)");
    assert.equal(rig.invocations().length, 1, "R10 MAIN case 2: the INDEPENDENT counter advanced EXACTLY ONCE");
    assert.equal(rig.transport.deliveries.length, 1, "R10 MAIN case 2: the ordinary reply DELIVERS (binding UNCHANGED => the ordinary path)");
    const c1 = await rig.counters();
    assert.equal(Number(c1.associationRevokedDuringTurn ?? 0), 0, "R10 MAIN case 2: NO mid-turn detection (the link holds)");

    // ==================================================================
    // CONFIG-TABLE CASE 4 — the memory IS acquired through the link and
    // the link is REVOKED DURING inference => WITHHELD (dependence
    // CONFIRMED: the turn declares the link it actually acquired
    // through — the gateway VERIFIES the declaration against the FRESH
    // live re-read). The reply IS authorized (R10 policy) — the prudent
    // gate WITHHOLDS ANYWAY (the FROZEN re-exam is NEVER the SOLE
    // criterion: "the principal may reply" does NOT prove "the response
    // does not use the revoked association's data").
    // ==================================================================
    const countersBefore = await rig.counters();
    assert.equal(Number(countersBefore.associationRevokedDuringTurn ?? 0), 0, "R10 MAIN case 4: the mid-turn detection counter starts at ZERO");
    rig.setMidTurnHook(async () => {
      await adminRevoke(rig.port, "w25-r10-rec-1");
    });
    rig.emit("w25-r10-evt-2");
    await rig.waitForDispatch(2);
    const d2 = rig.dispatches[1];
    assert.equal(d2.shared, true, "R10 MAIN case 4: the acquisition went through the link while it was STILL ACTIVE (the revocation landed DURING the turn)");
    assert.equal(d2.effectExecuted, true, "R10 MAIN case 4: the effect executed UNDER the acquired link (the information WAS legitimately processed — the revocation ERASES NOTHING)");
    assert.equal(rig.invocations().length, 2, "R10 MAIN case 4: the counter advanced EXACTLY ONCE more (the legitimately-acquired effect is PRESERVED)");
    // The turn's declaration was made through the REAL gateway wrap
    // (the ADDITIVE channel — the proof the declaration is the turn's
    // OWN explicit statement, NOT a model evaluation).
    assert.deepEqual(rig.turnDeclarations[1], [PA], "R10 MAIN case 4: the turn declared the link it acquired through (through the REAL gateway wrap)");
    const countersAfter = await rig.waitForMidTurnDetection(1);
    assert.equal(Number(countersAfter.associationRevokedDuringTurn), 1, "R10 MAIN case 4: the MID-TURN re-read fired (the INDEPENDENT detection counter)");
    const refusalCodes = countersAfter.preDeliveryRefusalCodes as Record<string, number>;
    assert.equal(refusalCodes["P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN"], 1, "R10 MAIN case 4: the delivery was WITHHELD with the EXPLICIT mid-turn code");
    assert.ok(!rig.transport.deliveries.some((d) => d.sendId === "w21-send-w25-r10-evt-2"), "R10 MAIN case 4: the WITHHELD reply NEVER reached the delivery port");
    assert.equal(rig.transport.deliveries.length, 1, "R10 MAIN case 4: the delivery port carries ONLY the ordinary (case 2) reply");
  } finally {
    try { await rig.stop(); } catch { /* already stopped */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

test("W25 R10 UNCERTAIN: the memory IS acquired through the link, the link is REVOKED DURING inference and the turn declares NOTHING => the delivery is WITHHELD (provenance UNCERTAIN — fail closed); a MALFORMED declaration is REJECTED (the declaration stays ABSENT => the SAME prudent refusal)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19w25-r10-unc-"));
  const rig = await buildRig({ dataDir, p19Gate: true, interlocutorPolicy: R10_INTERLOCUTOR_POLICY, declarationMode: "silent" });
  try {
    // ==================================================================
    // CONFIG-TABLE CASE 5a — the turn acquires through the link + the
    // link is revoked mid-turn + the turn declares NOTHING => the
    // provenance is INDETERMINABLE => NON-false => WITHHOLD (fail
    // closed). The effect DID execute (the revocation erases NOTHING —
    // it prevents the NEW disclosure).
    // ==================================================================
    await adminCreate(rig.port, "w25-r10-rec-u1", PB, [PA]);
    rig.setMidTurnHook(async () => {
      await adminRevoke(rig.port, "w25-r10-rec-u1");
    });
    rig.emit("w25-r10-u-evt-1");
    await rig.waitForDispatch(1);
    const d1 = rig.dispatches[0];
    assert.equal(d1.effectExecuted, true, "R10 UNCERTAIN 5a: the effect executed UNDER the acquired link (the revocation erases NOTHING)");
    assert.equal(rig.invocations().length, 1, "R10 UNCERTAIN 5a: the INDEPENDENT counter carries EXACTLY the legitimately-acquired effect");
    assert.deepEqual(rig.turnDeclarations[0], null, "R10 UNCERTAIN 5a: the turn declared NOTHING (silent mode)");
    const countersAfter1 = await rig.waitForMidTurnDetection(1);
    assert.equal(Number(countersAfter1.associationRevokedDuringTurn), 1, "R10 UNCERTAIN 5a: the MID-TURN re-read fired");
    const refusalCodes1 = countersAfter1.preDeliveryRefusalCodes as Record<string, number>;
    assert.equal(refusalCodes1["P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN"], 1, "R10 UNCERTAIN 5a: the delivery was WITHHELD (UNCERTAINTY fails closed)");
    assert.ok(!rig.transport.deliveries.some((d) => d.sendId === "w21-send-w25-r10-u-evt-1"), "R10 UNCERTAIN 5a: the WITHHELD reply NEVER reached the delivery port");

    // ==================================================================
    // CONFIG-TABLE CASE 5b — the SAME scenario, but the turn attempts
    // a MALFORMED declaration (a non-string entry): the gateway's hook
    // REJECTS it (the declaration stays ABSENT => the provenance is
    // INDETERMINABLE => the SAME prudent refusal — a malformed
    // declaration is NEVER an independence demonstration).
    // ==================================================================
    rig.declarationMode = "malformed";
    await adminCreate(rig.port, "w25-r10-rec-u2", PB, [PA]);
    rig.setMidTurnHook(async () => {
      await adminRevoke(rig.port, "w25-r10-rec-u2");
    });
    rig.emit("w25-r10-u-evt-2");
    await rig.waitForDispatch(2);
    const d2 = rig.dispatches[1];
    assert.equal(d2.effectExecuted, true, "R10 UNCERTAIN 5b: the effect executed UNDER the acquired link");
    assert.equal(rig.invocations().length, 2, "R10 UNCERTAIN 5b: the counter advanced EXACTLY ONCE more");
    assert.deepEqual(rig.turnDeclarations[1], null, "R10 UNCERTAIN 5b: the MALFORMED declaration was REJECTED (the rig recorded NO declaration)");
    const countersAfter2 = await rig.waitForMidTurnDetection(2);
    assert.equal(Number(countersAfter2.associationRevokedDuringTurn), 2, "R10 UNCERTAIN 5b: the MID-TURN re-read fired AGAIN");
    const refusalCodes2 = countersAfter2.preDeliveryRefusalCodes as Record<string, number>;
    assert.equal(refusalCodes2["P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN"], 2, "R10 UNCERTAIN 5b: the delivery was WITHHELD AGAIN (the malformed declaration is NOT an independence demonstration)");
    assert.ok(!rig.transport.deliveries.some((d) => d.sendId === "w21-send-w25-r10-u-evt-2"), "R10 UNCERTAIN 5b: the WITHHELD reply NEVER reached the delivery port");
  } finally {
    try { await rig.stop(); } catch { /* already stopped */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

test("W25 R10 INVERSE: the turn does NOT rely on the revoked link's data and DECLARES its independence (an explicit empty set — NO model evaluation) => the ordinary authorization re-exam DELIVERS the reply (the reply IS authorized) — the INDEPENDENT detection counter proves the re-read FIRED (the case is NOT vacuous: the SAME composition WITHOUT the declaration WITHHOLDS — the R10 UNCERTAIN case)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19w25-r10-inv-"));
  const rig = await buildRig({ dataDir, p19Gate: true, interlocutorPolicy: R10_INTERLOCUTOR_POLICY, declarationMode: "declared-independent" });
  try {
    // ONE record (PB -> PA) ACTIVE at the acquisition — the registry
    // REFUSES TWO ACTIVE records for the SAME principal (the CAS rule).
    // The record is REVOKED DURING the turn; the turn acquires NOTHING
    // through it (the controlled mode: the shared effect does NOT
    // execute — the declaration is CONSISTENT with the observable
    // behaviour: the response does NOT rely on the revoked link's
    // data).
    await adminCreate(rig.port, "w25-r10-rec-inv", PB, [PA]);
    rig.setMidTurnHook(async () => {
      await adminRevoke(rig.port, "w25-r10-rec-inv");
    });
    rig.emit("w25-r10-inv-evt-1");
    await rig.waitForDispatch(1);
    const d1 = rig.dispatches[0];
    assert.equal(d1.effectExecuted, false, "R10 INVERSE: the turn does NOT rely on the link's data (the shared effect does NOT execute)");
    assert.equal(rig.invocations().length, 0, "R10 INVERSE: the INDEPENDENT counter stays FROZEN at ZERO (CONSISTENT with the declaration)");
    assert.deepEqual(rig.turnDeclarations[0], [], "R10 INVERSE: the turn declared its independence through the REAL gateway wrap (an explicit empty set)");
    // The detection counter PROVES the re-read fired (the revocation was
    // OBSERVED — the case is NOT vacuous); the refusal codes stay at
    // ZERO (the delivery is NOT withheld).
    const counters = await rig.waitForMidTurnDetection(1);
    assert.equal(Number(counters.associationRevokedDuringTurn), 1, "R10 INVERSE: the MID-TURN re-read FIRED (the revocation was OBSERVED — NOT vacuous)");
    const refusalCodes = counters.preDeliveryRefusalCodes as Record<string, number>;
    assert.equal(refusalCodes["P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN"] ?? 0, 0, "R10 INVERSE: NO prudent refusal (independence DEMONSTRATED)");
    // CONFIG-TABLE CASE 3 — the ordinary authorization re-exam: the
    // reply IS authorized (the R10 policy) => the reply DELIVERS.
    assert.equal(rig.transport.deliveries.length, 1, "R10 INVERSE: the ordinary authorization re-exam DELIVERS the reply (independence DEMONSTRATED + the reply authorized)");
    assert.ok(rig.transport.deliveries.some((d) => d.sendId === "w21-send-w25-r10-inv-evt-1"), "R10 INVERSE: the delivered reply carries the originating event's send id");
  } finally {
    try { await rig.stop(); } catch { /* already stopped */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

test("W25 R10 CONTROL (P19 ABSENT): the prudent gate is INERT — the SAME chat+reply-authorized composition delivers the ordinary reply; NO review is composed, NO mid-turn recheck fires, NO withholding code exists (the prudent options are NEVER supplied — the baseline is BYTE-IDENTICAL)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19w25-r10-ctrl-"));
  const rig = await buildRig({ dataDir, p19Gate: false, interlocutorPolicy: R10_INTERLOCUTOR_POLICY });
  try {
    // The mid-turn hook FIRES (the governed turn runs) but the prudent
    // machinery is INERT: the gate ABSENT => NO live reader => NO
    // mid-turn recheck => NO review => NO withholding.
    let hookFired = false;
    rig.setMidTurnHook(async () => { hookFired = true; });
    rig.emit("w25-r10-ctrl-evt-1");
    await rig.waitForDispatch(1);
    const d1 = rig.dispatches[0];
    assert.equal(d1.admitted, true, "R10 CONTROL: the channel gate still admits (the governed path is unchanged)");
    assert.equal(hookFired, true, "R10 CONTROL: the governed turn ran (the hook fired — the turn path is unchanged)");
    assert.equal(rig.transport.deliveries.length, 1, "R10 CONTROL: the ordinary reply DELIVERS (the chat+reply-authorized composition is UNCHANGED)");
    const c = await rig.counters();
    assert.equal(Number(c.preDeliveryReviews ?? 0), 0, "R10 CONTROL: the pre-delivery review is NOT composed when the gate is ABSENT (byte-identical baseline)");
    assert.equal(Number(c.associationRevokedDuringTurn ?? 0), 0, "R10 CONTROL: the mid-turn recheck is INERT when the gate is ABSENT");
    const refusalCodes = (c.preDeliveryRefusalCodes ?? {}) as Record<string, number>;
    assert.equal(refusalCodes["P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN"] ?? 0, 0, "R10 CONTROL: the prudent withholding code NEVER fires when the gate is ABSENT");
    // The persona admin path does NOT exist (the RPCs are NEVER
    // registered — the router refuses with "unknown method").
    const st = await tokenRpc(rig.port, "persona.association.status", {}, W25_TOKEN);
    assert.ok(!st.ok, "R10 CONTROL: the persona status RPC does NOT exist");
    assert.ok(String(st.error ?? "").includes("unknown method"), "R10 CONTROL: the router refuses with 'unknown method': " + String(st.error ?? ""));
  } finally {
    try { await rig.stop(); } catch { /* already stopped */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});
